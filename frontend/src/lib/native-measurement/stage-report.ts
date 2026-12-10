// SDD-347 — 네이티브 측정 단계를 서버에 보고한다(원인을 서버 로그만으로 가리기 위함). 개인정보 없음: 단계 코드·플랫폼만.
export type NativeStage = 'start_attempt' | 'stream_confirmed' | 'first_packet' | 'no_first_packet' | 'gate_shown' | 'gate_connected' | 'gate_skipped' | 'retry_limit_reached' | 'manual_retry_shown' | 'manual_retry_clicked'
  | NativeBleStage;

/** SDD-347 N4: 네이티브가 스냅샷 collection.ble_stages 로 알려 주는 BLE 단계(같은 이름을 서버 native-stage 가 받는다) */
export const NATIVE_BLE_STAGES = ['native_scan', 'native_connected', 'native_discovered', 'native_notify_ok', 'native_notify_failed', 'native_notify_timeout', 'native_discover_failed', 'native_discover_timeout', 'native_first_packet', 'native_device_id_missing'] as const;
export type NativeBleStage = (typeof NATIVE_BLE_STAGES)[number];
const BLE_SET: ReadonlySet<string> = new Set(NATIVE_BLE_STAGES);
/** 스냅샷의 ble_stages 중 알려진 단계만 골라 낸다(순수). 모르는 값·비배열은 버린다. */
export function pickBleStages(stages: unknown): NativeBleStage[] {
  return Array.isArray(stages) ? stages.filter((x): x is NativeBleStage => typeof x === 'string' && BLE_SET.has(x)) : [];
}

const sent = new Set<string>();

/** 실패해도 측정·화면에 영향 없다(fire-and-forget). 같은 회차·단계는 한 번만 보낸다. */
export function reportNativeStage(sessionId: string, participantId: string | null, accountId: string | null, stage: NativeStage, platform: string): void {
  if (!accountId) return; // 게스트는 보고하지 않는다
  const key = `${sessionId}:${participantId ?? ''}:${stage}`;
  const repeatable = stage === 'no_first_packet' || stage === 'start_attempt' || stage === 'retry_limit_reached' || stage === 'manual_retry_shown' || stage === 'manual_retry_clicked';
  if (!repeatable && sent.has(key)) return;
  sent.add(key);
  // 지연 로드: 보고는 부가 기능이라 api 클라이언트 로드 실패가 측정 훅 로드를 깨지 않게 한다
  void import('../api/client')
    .then(({ apiClient }) => apiClient.post(`/sessions/${encodeURIComponent(sessionId)}/native-stage`, { participant_id: participantId, stage, platform }))
    .catch(() => undefined);
}
