// SDD-347 — 네이티브 측정 단계를 서버에 보고한다(원인을 서버 로그만으로 가리기 위함). 개인정보 없음: 단계 코드·플랫폼만.
export type NativeStage = 'start_attempt' | 'stream_confirmed' | 'first_packet' | 'no_first_packet' | 'gate_shown' | 'gate_connected' | 'gate_skipped' | 'retry_limit_reached' | 'manual_retry_shown' | 'manual_retry_clicked';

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
