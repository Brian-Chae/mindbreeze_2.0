// SDD-337 — 임시 회원 기기 보관(재입장용). 이 앱은 Capacitor Preferences 플러그인이 없고 인증 보조값을 WebView localStorage 에
// 두는 관례(mb_native_refresh 등)라 같은 방식을 쓴다. 기기 토큰(서버는 해시만 보관)과 입력 정보(이름·성별·생년월)만 담는다.
import type { EntryGender } from '../api/class-flow';

const KEY = 'mb_temp_device';

export interface TempDeviceRecord {
  deviceToken: string;
  name: string;
  gender: EntryGender;
  birthYm: string;
}

function isRecord(value: unknown): value is TempDeviceRecord {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.deviceToken === 'string' && v.deviceToken.length > 0 && typeof v.name === 'string'
    && (v.gender === 'male' || v.gender === 'female' || v.gender === 'other') && typeof v.birthYm === 'string';
}

export function loadTempDevice(): TempDeviceRecord | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 첫 요청이 서버에 도착한 뒤 응답만 유실돼도 같은 기기 토큰으로 이어간다. */
export function prepareTempDevice(info: Omit<TempDeviceRecord, 'deviceToken'>): TempDeviceRecord {
  const current = loadTempDevice();
  if (current && current.name === info.name && current.gender === info.gender && current.birthYm === info.birthYm) return current;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const deviceToken = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const record = { ...info, deviceToken };
  // 저장할 수 없는 경우 요청 전에 오류를 내서 복구할 수 없는 참가자 행 생성을 막는다.
  localStorage.setItem(KEY, JSON.stringify(record));
  return record;
}

export function saveTempDevice(record: TempDeviceRecord): void {
  try { localStorage.setItem(KEY, JSON.stringify(record)); } catch { /* 저장 실패는 재입장 편의만 포기한다 */ }
}

/** '다른 사람으로 참여'·승격·합치기 후 호출 — 이 기기에서 이전 참여자 정보를 지운다. */
export function clearTempDevice(): void {
  try { localStorage.removeItem(KEY); } catch { /* 무시 */ }
}
