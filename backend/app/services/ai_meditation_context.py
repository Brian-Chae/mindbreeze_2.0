"""SDD-339: AI 명상 대화용 '지금 상황' 맥락(시간·날씨·위치) 생성.

- 입력: 클라이언트가 보낸 선택 필드 `context = {local_time, tz, lat?, lon?}`. 이상하면 통째로 무시(None).
- 출력: `{"context_line": "금요일 저녁 7시 · 서울 강남구 · 맑음, 영하 2도", "opening_line": "..."}`.
- 개인정보: 좌표는 소수 2자리로 반올림한 값으로만 외부 호출하고, 원 좌표·반올림 좌표 모두 DB·로그에 남기지 않는다.
  저장되는 것은 문자열(context_line·opening_line)뿐이다. 외부 호출은 urllib 로 직접 해서 httpx INFO 로그에 URL(좌표)이 찍히지 않게 한다.
- 외부 호출(날씨·역지오코딩)은 각 1.5초 타임아웃, 병렬, 실패하면 조용히 생략한다. 같은 반올림 좌표는 30분 캐시.
"""

from __future__ import annotations

import json
import logging
import math
import re
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.services import ai_meditation_prompts as prompts

logger = logging.getLogger(__name__)

EXTERNAL_TIMEOUT_SEC = 1.5
TOTAL_BUDGET_SEC = 1.8  # 병렬 호출 전체 상한 — 세션 생성 응답이 2초를 넘지 않게
CACHE_TTL_SEC = 30 * 60
CACHE_MAX = 500
MAX_CLOCK_SKEW = timedelta(hours=26)  # 클라이언트 시계가 서버와 이만큼 어긋나면 시간 맥락을 믿지 않는다

WEATHER_URL = "https://api.open-meteo.com/v1/forecast"
# Nominatim(OSM) 이용 정책: 서버 호출 허용, 식별 가능한 User-Agent 필수, 초당 1회 이하, 결과 캐시 권장.
# 개인·서비스 식별 정보는 넣지 않는 일반 클라이언트 이름만 쓴다.
GEOCODE_URL = "https://nominatim.openstreetmap.org/reverse"
USER_AGENT = "MindBreeze-AIMeditation/1.0"
GEOCODE_MIN_INTERVAL_SEC = 1.0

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
    """요청 context → {"local": aware datetime, "lat2": float|None, "lon2": float|None}. 이상하면 None.

    lat/lon 은 여기서 곧바로 소수 2자리로 반올림한다(원 좌표는 이 함수 밖으로 나가지 않는다).
    """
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
    lat = _finite_number(raw.get("lat"))
    lon = _finite_number(raw.get("lon"))
    lat2 = lon2 = None
    if lat is not None and lon is not None and -90 <= lat <= 90 and -180 <= lon <= 180:
        lat2, lon2 = round(lat, 2), round(lon, 2)
    return {"local": local, "lat2": lat2, "lon2": lon2}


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
_geocode_lock = threading.Lock()
_last_geocode_at = 0.0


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


def _clean_place(s: Any) -> str | None:
    """지명 문자열 정리 — 한글·숫자·공백만 남기고 짧게(프롬프트 주입 방지)."""
    if not isinstance(s, str):
        return None
    kept = "".join(_PLACE_OK.findall(s)).strip()
    return kept[:12] if kept else None


def _place_from_address(addr: dict) -> str | None:
    """Nominatim address → '서울 강남구' 처럼 시·도 + 구(시) 단위까지만. 동·번지·도로명은 쓰지 않는다."""
    city = _clean_place(addr.get("city") or addr.get("province") or addr.get("state"))
    district = _clean_place(addr.get("borough") or addr.get("city_district") or addr.get("county") or addr.get("town"))
    if city:
        city = re.sub(r"(특별시|광역시|특별자치시|특별자치도)$", "", city).strip() or city
    parts = [p for p in (city, district) if p]
    if len(parts) == 2 and parts[0] == parts[1]:
        parts = parts[:1]
    return " ".join(parts) if parts else None


def fetch_place(lat2: float, lon2: float) -> str | None:
    """Nominatim 역지오코딩 → '서울 강남구'. 정책상 초당 1회 이하 — 너무 붙어서 오면 생략한다. 실패는 None."""
    global _last_geocode_at
    with _geocode_lock:
        now = time.monotonic()
        if now - _last_geocode_at < GEOCODE_MIN_INTERVAL_SEC:
            return None
        _last_geocode_at = now
    try:
        qs = urllib.parse.urlencode(
            {"format": "jsonv2", "lat": f"{lat2:.2f}", "lon": f"{lon2:.2f}", "zoom": 10, "accept-language": "ko", "addressdetails": 1}
        )
        data = _http_get_json(f"{GEOCODE_URL}?{qs}")
        return _place_from_address(data.get("address") or {})
    except Exception as exc:  # noqa: BLE001
        logger.info("[ai_meditation] 지명 생략: %s", type(exc).__name__)
        return None


def lookup_environment(lat2: float, lon2: float) -> dict:
    """반올림 좌표 기준 {"place": str|None, "weather": dict|None} — 병렬·캐시·총 시간 상한."""
    key = (lat2, lon2)
    cached = _cache_get(key)
    if cached is not None:
        return cached
    pool = ThreadPoolExecutor(max_workers=2)
    try:
        fw = pool.submit(fetch_weather, lat2, lon2)
        fp = pool.submit(fetch_place, lat2, lon2)
        deadline = time.monotonic() + TOTAL_BUDGET_SEC
        result: dict = {"place": None, "weather": None}
        for name, fut in (("weather", fw), ("place", fp)):
            try:
                result[name] = fut.result(timeout=max(0.0, deadline - time.monotonic()))
            except (FutureTimeout, Exception):  # noqa: BLE001
                result[name] = None
    finally:
        pool.shutdown(wait=False)
    # 둘 다 실패한 결과는 캐시하지 않는다(일시 장애를 30분 굳히지 않기 위해).
    if result["place"] or result["weather"]:
        _cache_put(key, result)
    return result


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


def build_context(raw: Any, now: datetime | None = None) -> dict | None:
    """요청 context → {"context_line", "opening_line"}. 시간 맥락조차 없으면 None(기존 폴백 인사 사용)."""
    parsed = parse_context(raw, now)
    if parsed is None:
        return None
    local: datetime = parsed["local"]
    place = weather = None
    if parsed["lat2"] is not None:
        env = lookup_environment(parsed["lat2"], parsed["lon2"])
        place, weather = env.get("place"), env.get("weather")
    parts = [p for p in (time_phrase(local), place, _weather_text(weather)) if p]
    context_line = " · ".join(parts)
    opening = build_opening_line(local, (weather or {}).get("sky"))
    # 방어: 출력 문구에 금지어가 섞이지 않게(지명 등 외부 값 대비)
    if any(b in context_line or b in opening for b in prompts.FORBIDDEN_WORDS):
        context_line, opening = time_phrase(local), build_opening_line(local)
    return {"context_line": context_line, "opening_line": opening}
