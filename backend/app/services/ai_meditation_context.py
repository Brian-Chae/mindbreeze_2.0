"""SDD-339: AI 명상 대화용 '지금 상황' 맥락(시간·날씨·대략적 지역) 생성.

- 입력: 클라이언트가 보낸 선택 필드 `context = {local_time, tz}`(lat/lon 은 받아도 무시 — 브라우저 위치 권한은 쓰지 않는다)
  + 요청 IP(서버가 직접 확인). 이상하면 시간 맥락은 통째로 무시(None).
- 지역: 요청 IP 를 서버 로컬 DB-IP City Lite mmdb 로 조회해 시/도(가능하면 시군구)만 추정한다. IP 는 외부로 보내지 않는다.
  사설·루프백 IP, mmdb 파일 없음, 조회 실패는 모두 조용히 지명 없이 시간만 쓴다.
- 날씨: 추정된 도시 중심 좌표(소수 2자리)로 Open-Meteo 조회. 좌표는 외부 호출에만 쓰고 저장·로그하지 않는다.
- 개인정보: IP·추정 지역·좌표는 DB·로그에 남기지 않는다. 저장되는 것은 문자열(context_line·opening_line)뿐.
  외부 호출은 urllib 로 직접 해서 httpx INFO 로그에 URL(좌표)이 찍히지 않게 한다.
- 날씨 호출은 1.5초 타임아웃, 실패하면 조용히 생략한다. 같은 반올림 좌표는 30분 캐시.
"""

from __future__ import annotations

import json
import logging
import math
import re
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
import ipaddress
import os
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.config import settings
from app.services import ai_meditation_prompts as prompts

logger = logging.getLogger(__name__)

EXTERNAL_TIMEOUT_SEC = 1.5
TOTAL_BUDGET_SEC = 1.8  # 병렬 호출 전체 상한 — 세션 생성 응답이 2초를 넘지 않게
CACHE_TTL_SEC = 30 * 60
CACHE_MAX = 500
MAX_CLOCK_SKEW = timedelta(hours=26)  # 클라이언트 시계가 서버와 이만큼 어긋나면 시간 맥락을 믿지 않는다

WEATHER_URL = "https://api.open-meteo.com/v1/forecast"
USER_AGENT = "MindBreeze-AIMeditation/1.0"

# DB-IP IP to City Lite (CC BY 4.0) — 이 데이터를 쓰는 화면·문서에 출처를 표기한다.
DBIP_ATTRIBUTION = "IP geolocation by DB-IP.com (CC BY 4.0)"

WEEKDAYS = ("월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일")

# WMO weather code → 한국어 표현
WMO_KO: dict[int, str] = {
    0: "맑음",
    1: "대체로 맑음",
    2: "구름 조금",
    3: "흐림",
    45: "안개",
    48: "안개",
    51: "이슬비",
    53: "이슬비",
    55: "이슬비",
    56: "이슬비",
    57: "이슬비",
    61: "비",
    63: "비",
    65: "비",
    66: "비",
    67: "비",
    71: "눈",
    73: "눈",
    75: "눈",
    77: "눈",
    80: "소나기",
    81: "소나기",
    82: "소나기",
    85: "눈",
    86: "눈",
    95: "천둥번개",
    96: "천둥번개",
    99: "천둥번개",
}
# 첫인사에 한 단어로 얹어도 어색하지 않은 날씨(나머지는 context_line 에만 둔다)
_OPENING_WEATHER = {"비": "비 오는", "이슬비": "이슬비 내리는", "소나기": "소나기 오는", "눈": "눈 오는", "안개": "안개 낀", "천둥번개": "천둥 치는"}


# ---------------------------------------------------------------------------
# 입력 해석
# ---------------------------------------------------------------------------


def _finite_number(v: Any) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if math.isfinite(f) else None


def parse_context(raw: Any, now: datetime | None = None) -> dict | None:
    """요청 context → {"local": aware datetime}. 이상하면 None. lat/lon 은 받아도 무시한다(하위호환)."""
    if not isinstance(raw, dict):
        return None
    now_utc = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    local: datetime | None = None
    lt = raw.get("local_time")
    if isinstance(lt, str) and 10 <= len(lt) <= 40:
        try:
            parsed = datetime.fromisoformat(lt.strip())
        except ValueError:
            parsed = None
        if parsed is not None and parsed.tzinfo is not None and abs(parsed.astimezone(timezone.utc) - now_utc) <= MAX_CLOCK_SKEW:
            local = parsed
    if local is None:
        tz = raw.get("tz")
        if isinstance(tz, str) and 1 <= len(tz) <= 64 and re.fullmatch(r"[A-Za-z0-9_+\-/]+", tz):
            try:
                local = now_utc.astimezone(ZoneInfo(tz))
            except (ZoneInfoNotFoundError, ValueError, OSError):
                local = None
    if local is None:
        return None
    return {"local": local}


# ---------------------------------------------------------------------------
# 시간 표현
# ---------------------------------------------------------------------------


def daypart(hour: int) -> str:
    if hour < 5:
        return "새벽"
    if hour < 11:
        return "아침"
    if hour < 14:
        return "점심"
    if hour < 18:
        return "오후"
    if hour < 22:
        return "저녁"
    return "밤"


def time_phrase(local: datetime) -> str:
    """예: '금요일 저녁 7시'. 분은 쓰지 않는다."""
    h = local.hour
    h12 = h % 12 or 12
    return f"{WEEKDAYS[local.weekday()]} {daypart(h)} {h12}시"


# ---------------------------------------------------------------------------
# 외부 호출 (날씨·지명) — 캐시·타임아웃·조용한 실패
# ---------------------------------------------------------------------------

_cache: dict[tuple[float, float], tuple[float, dict]] = {}
_cache_lock = threading.Lock()
_reader_lock = threading.Lock()
_reader: Any = None
_reader_path: str | None = None
_reader_mtime: float | None = None  # 파일 교체(update_dbip.sh) 감지용 — 바뀌면 다시 연다


def _http_get_json(url: str, timeout: float = EXTERNAL_TIMEOUT_SEC) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as res:  # noqa: S310 — https 고정 URL
        return json.loads(res.read(200_000).decode("utf-8", errors="replace"))


def _cache_get(key: tuple[float, float]) -> dict | None:
    with _cache_lock:
        hit = _cache.get(key)
        if hit and time.monotonic() - hit[0] < CACHE_TTL_SEC:
            return hit[1]
        if hit:
            _cache.pop(key, None)
    return None


def _cache_put(key: tuple[float, float], value: dict) -> None:
    with _cache_lock:
        if len(_cache) >= CACHE_MAX:
            oldest = min(_cache, key=lambda k: _cache[k][0])
            _cache.pop(oldest, None)
        _cache[key] = (time.monotonic(), value)


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def _wind_phrase(kmh: float) -> str | None:
    if kmh >= 40:
        return "바람 세게"
    if kmh >= 20:
        return "바람 꽤"
    if kmh >= 10:
        return "바람 조금"
    return None


def _temp_phrase(t: float) -> str:
    n = int(round(t))
    if n < 0:
        return f"영하 {abs(n)}도"
    return f"{n}도"


def fetch_weather(lat2: float, lon2: float) -> dict | None:
    """Open-Meteo current → {"sky": 맑음, "temp": 영하 2도, "wind": 바람 조금|None}. 실패는 None."""
    try:
        qs = urllib.parse.urlencode(
            {"latitude": f"{lat2:.2f}", "longitude": f"{lon2:.2f}", "current": "temperature_2m,weather_code,wind_speed_10m", "timezone": "auto"}
        )
        data = _http_get_json(f"{WEATHER_URL}?{qs}")
        cur = data["current"]
        temp = _finite_number(cur.get("temperature_2m"))
        code = cur.get("weather_code")
        wind = _finite_number(cur.get("wind_speed_10m"))
        sky = WMO_KO.get(code) if isinstance(code, int) else None
        if temp is None and sky is None:
            return None
        return {
            "sky": sky,
            "temp": _temp_phrase(temp) if temp is not None else None,
            "wind": _wind_phrase(wind) if wind is not None else None,
        }
    except Exception as exc:  # noqa: BLE001
        logger.info("[ai_meditation] 날씨 생략: %s", type(exc).__name__)
        return None


_PLACE_OK = re.compile(r"[가-힣0-9 ]+")

# DB-IP 영문 지역명 → 한국어(시/도). 목록에 없으면 지명 없이 날씨만 쓴다.
_KR_REGIONS: dict[str, str] = {
    "seoul": "서울", "busan": "부산", "daegu": "대구", "incheon": "인천", "gwangju": "광주", "daejeon": "대전", "ulsan": "울산",
    "sejong": "세종", "gyeonggi-do": "경기", "gyeonggi": "경기", "gangwon-do": "강원", "gangwon": "강원", "north chungcheong": "충북",
    "chungcheongbuk-do": "충북", "south chungcheong": "충남", "chungcheongnam-do": "충남", "north jeolla": "전북",
    "jeollabuk-do": "전북", "south jeolla": "전남", "jeollanam-do": "전남", "north gyeongsang": "경북", "gyeongsangbuk-do": "경북",
    "south gyeongsang": "경남", "gyeongsangnam-do": "경남", "jeju": "제주", "jeju-do": "제주",
}
# 광역시·특별시급은 시/도 이름이 곧 도시 — 시/도 + 시군구 를 이중으로 쓰지 않는다.
_METRO = {"서울", "부산", "대구", "인천", "광주", "대전", "울산", "세종", "제주"}


def _clean_place(s: Any) -> str | None:
    """지명 문자열 정리 — 한글·숫자·공백만 남기고 짧게(프롬프트 주입 방지)."""
    if not isinstance(s, str):
        return None
    kept = "".join(_PLACE_OK.findall(s)).strip()
    return kept[:12] if kept else None


def is_public_ip(ip: str | None) -> bool:
    """공인 IP 인지 — 사설·루프백·링크로컬·예약 대역은 조회하지 않는다."""
    if not ip or not isinstance(ip, str):
        return False
    try:
        addr = ipaddress.ip_address(ip.strip())
    except ValueError:
        return False
    return addr.is_global and not addr.is_multicast


def _geoip_path() -> str:
    configured = (getattr(settings, "ai_med_geoip_path", "") or "").strip()
    if configured:
        return configured
    return os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "data", "dbip-city-lite.mmdb")


def _get_reader() -> Any:
    """mmdb 리더(프로세스 1개 재사용). 파일이 없거나 열 수 없으면 None — 조용한 폴백.

    파일 mtime 이 바뀌면(월간 DB 교체) 백엔드 재시작 없이 다시 연다.
    """
    global _reader, _reader_path, _reader_mtime
    path = _geoip_path()
    with _reader_lock:
        try:
            mtime = os.stat(path).st_mtime
        except OSError:
            _reader, _reader_path, _reader_mtime = None, None, None
            return None
        if _reader is not None and _reader_path == path and _reader_mtime == mtime:
            return _reader
        try:
            import maxminddb  # 지연 import — 미설치 환경에서도 서비스는 뜬다

            _reader = maxminddb.open_database(path)
            _reader_path, _reader_mtime = path, mtime
            return _reader
        except Exception as exc:  # noqa: BLE001
            logger.info("[ai_meditation] 지역 DB 열기 실패: %s", type(exc).__name__)
            return None


def reset_reader() -> None:
    global _reader, _reader_path, _reader_mtime
    with _reader_lock:
        _reader, _reader_path, _reader_mtime = None, None, None


def _place_from_record(rec: dict) -> tuple[str | None, float | None, float | None]:
    """DB-IP 레코드 → (한글 지명, lat2, lon2). 대한민국이 아니면 전부 None(지명·날씨 생략)."""
    loc = rec.get("location") or {}
    lat, lon = _finite_number(loc.get("latitude")), _finite_number(loc.get("longitude"))
    lat2 = round(lat, 2) if lat is not None and -90 <= lat <= 90 else None
    lon2 = round(lon, 2) if lon is not None and -180 <= lon <= 180 else None
    if lat2 is None or lon2 is None:
        lat2 = lon2 = None
    country = ((rec.get("country") or {}).get("iso_code") or "").upper()
    if country != "KR":
        # VPN·로밍 등 해외 IP — 지명도 날씨도 쓰지 않는다(엉뚱한 곳의 날씨를 인사에 쓰지 않게). 시간만 쓴다.
        return None, None, None
    subs = rec.get("subdivisions") or []
    region_en = ""
    if subs and isinstance(subs[0], dict):
        region_en = str((subs[0].get("names") or {}).get("en") or "").lower().strip()
    region = _KR_REGIONS.get(region_en)
    if region is None:
        region = _KR_REGIONS.get(region_en.replace(" province", "").replace(" special city", "").replace(" metropolitan city", "").strip())
    city = _clean_place(((rec.get("city") or {}).get("names") or {}).get("ko"))
    parts: list[str] = []
    if region:
        parts.append(region)
        # 시군구는 한국어 이름이 있을 때만(영문 로마자는 쓰지 않는다). 광역시는 구까지 내려가지 않는다.
        if city and region not in _METRO and city != region:
            parts.append(city)
    elif city:
        parts.append(city)
    return (" ".join(parts) or None), lat2, lon2


def lookup_ip_location(ip: str | None) -> dict | None:
    """공인 IP → {"place": str|None, "lat2": float, "lon2": float}. 불가능·실패는 None(IP 는 외부로 나가지 않는다)."""
    if not is_public_ip(ip):
        return None
    reader = _get_reader()
    if reader is None:
        return None
    try:
        rec = reader.get(ip.strip())
        if not isinstance(rec, dict):
            return None
        place, lat2, lon2 = _place_from_record(rec)
        if lat2 is None and place is None:
            return None
        return {"place": place, "lat2": lat2, "lon2": lon2}
    except Exception as exc:  # noqa: BLE001
        logger.info("[ai_meditation] 지역 조회 생략: %s", type(exc).__name__)
        return None


def lookup_weather(lat2: float, lon2: float) -> dict | None:
    """반올림 좌표 기준 날씨 — 캐시·총 시간 상한(타임아웃 1.5초). 실패는 None(캐시하지 않음)."""
    key = (lat2, lon2)
    cached = _cache_get(key)
    if cached is not None:
        return cached
    # 세션 생성 응답이 늦어지지 않게 총 시간을 상한으로 막는다(타임아웃을 못 지키는 호출 대비).
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        weather = pool.submit(fetch_weather, lat2, lon2).result(timeout=TOTAL_BUDGET_SEC)
    except (FutureTimeout, Exception):  # noqa: BLE001
        weather = None
    finally:
        pool.shutdown(wait=False)
    if weather:
        _cache_put(key, weather)
    return weather


# ---------------------------------------------------------------------------
# 조립
# ---------------------------------------------------------------------------


def _weather_text(w: dict | None) -> str | None:
    if not w:
        return None
    head = ", ".join(p for p in (w.get("sky"), w.get("temp")) if p)
    tail = w.get("wind")
    return " · ".join(p for p in (head, tail) if p) or None


def build_opening_line(local: datetime, sky: str | None = None) -> str:
    """AI 고지 + 시간대·요일(+날씨 한 단어) 인사 — 결정적 템플릿."""
    intro = "안녕하세요, 저는 MIND BREEZE 명상 친구 AI예요."
    part = daypart(local.hour)
    day = WEEKDAYS[local.weekday()]
    wx = _OPENING_WEATHER.get(sky or "", "")
    wx = f"{wx} " if wx else ""
    if part == "새벽":
        hook = f"{wx}새벽이네요, 아직 깨어 계셨네요. 오늘은 어떻게 지내셨어요?"
    elif part == "아침":
        hook = f"{wx}{day} 아침이네요, 오늘은 어떻게 시작하고 있어요?"
    elif part == "점심":
        hook = f"{wx}{day} 점심 즈음이네요, 오늘 하루 어때요?"
    elif part == "오후":
        hook = f"{wx}{day} 오후네요, 오늘 하루 어때요?"
    elif part == "저녁":
        hook = f"{wx}{day} 저녁이네요, 오늘 하루 어땠어요?"
    else:
        hook = f"{wx}{day} 밤이네요, 오늘 하루 어땠어요?"
    return f"{intro} {hook}"


# 날씨 백그라운드 조회 — 세션 생성 응답을 막지 않는다(SDD-339 L2-10).
_pending: dict[str, tuple[float, dict]] = {}
_pending_lock = threading.Lock()
_bg_slots = threading.BoundedSemaphore(8)  # 동시 백그라운드 조회 상한 — 넘으면 날씨 없이 간다
PENDING_TTL_SEC = 15 * 60


def _fetch_in_background(lat2: float, lon2: float, session_key: str | None) -> bool:
    """날씨를 별도 스레드에서 가져와 캐시에 넣고, 세션이 있으면 '다음 메시지에 반영할 날씨'로 남긴다. 시작했으면 True."""
    if not _bg_slots.acquire(blocking=False):
        return False

    def run() -> None:
        try:
            weather = fetch_weather(lat2, lon2)
            if weather:
                _cache_put((lat2, lon2), weather)
                if session_key:
                    with _pending_lock:
                        now = time.monotonic()
                        for k in [k for k, (t, _) in _pending.items() if now - t > PENDING_TTL_SEC]:
                            _pending.pop(k, None)
                        _pending[session_key] = (now, weather)
        except Exception as exc:  # noqa: BLE001
            logger.info("[ai_meditation] 날씨 백그라운드 생략: %s", type(exc).__name__)
        finally:
            _bg_slots.release()

    try:
        threading.Thread(target=run, name="aim-weather", daemon=True).start()
    except Exception:  # noqa: BLE001
        _bg_slots.release()
        return False
    return True


def take_pending_weather(session_key: str) -> dict | None:
    """백그라운드로 채워진 날씨를 한 번만 꺼낸다(없으면 None)."""
    with _pending_lock:
        hit = _pending.pop(session_key, None)
    if hit and time.monotonic() - hit[0] <= PENDING_TTL_SEC:
        return hit[1]
    return None


def context_line_with_weather(context_line: str, weather: dict) -> str:
    """이미 저장된 context_line(시간·지명)에 날씨 문구를 덧붙인다."""
    text = _weather_text(weather)
    if not text or text in context_line or any(b in text for b in prompts.FORBIDDEN_WORDS):
        return context_line
    return f"{context_line} · {text}" if context_line else text


def build_context(raw: Any, now: datetime | None = None, client_ip: str | None = None, session_key: str | None = None) -> dict | None:
    """요청 context(+요청 IP) → {"context_line", "opening_line"}. 시간 맥락조차 없으면 None(기존 폴백 인사 사용).

    시간·(국내 IP 의) 지명은 즉시 만든다. 날씨는 캐시 히트일 때만 바로 쓰고, 미스면 백그라운드로 채워
    session_key 로 `take_pending_weather` 가 넘겨받는다 — 세션 생성 응답에 외부 호출 대기를 넣지 않는다.
    """
    parsed = parse_context(raw, now)
    if parsed is None:
        return None
    local: datetime = parsed["local"]
    place = weather = None
    loc = lookup_ip_location(client_ip)
    if loc is not None:
        place = loc["place"]
        if loc["lat2"] is not None:
            weather = _cache_get((loc["lat2"], loc["lon2"]))
            if weather is None:
                _fetch_in_background(loc["lat2"], loc["lon2"], session_key)
    parts = [p for p in (time_phrase(local), place, _weather_text(weather)) if p]
    context_line = " · ".join(parts)
    opening = build_opening_line(local, (weather or {}).get("sky"))
    # 방어: 출력 문구에 금지어가 섞이지 않게(지명 등 외부 값 대비)
    if any(b in context_line or b in opening for b in prompts.FORBIDDEN_WORDS):
        context_line, opening = time_phrase(local), build_opening_line(local)
    return {"context_line": context_line, "opening_line": opening}
