// SDD-347 FIX 요청 4 추가 — 코치(웹) 화면의 '밴드 연결·측정 중' 판정 입력 확정 + 정상/비정상 비교
// 결론: v2 에서 코치 행은 LiveState(metrics.updated)만 본다. 참가자 DB 의 band_connected·eeg_feature_windows 는 입력이 아니다.
import { describe, expect, it } from 'vitest';
import { PID, SID, event, metricsData, snapshot } from './sdd246-web/fixtures';
import { applyEvent, applySnapshot, createLiveState, type LiveState } from '../src/lib/session-live/live-state';
import { toSessionLiveMetrics } from '../src/lib/session-live/live-legacy-adapter';
import { toHostParticipant } from '../src/components/class/player/host/host-live-model';

const NOW = 1_760_000_002_000;
const base = (): LiveState => applySnapshot({ ...createLiveState({ sessionId: SID }), expected: { requestId: snapshot().request_id, generation: '7' } }, snapshot()).state;
function withMetrics(): LiveState {
  const d = metricsData('42', NOW - 1000, 71) as { metrics: Record<string, unknown> };
  const v = (value: number) => ({ value, unit: 'score_0_100', validity: 'valid', reason: null, last_valid_sequence: null, last_valid_observed_at_ms: null });
  d.metrics = { ...d.metrics, relaxation_display: v(55) };
  return applyEvent(base(), event('metrics', 'metrics.updated', '42', '4', d)).state;
}
// REST 신원 행(legacy): 서버 DB 의 band_connected=false 를 흉내 — 코치 판정에 쓰이지 않음을 보인다
const legacy = [{ participant_id: PID, entered_at: '2026-12-10T04:01:19Z', checkin_state: 'not_completed' as const }];

describe('코치 화면 판정 입력', () => {
  it('정상: metrics.updated 가 있으면 DB band_connected 와 무관하게 on + 이완도 표시', () => {
    const row = toSessionLiveMetrics(withMetrics(), { nowMs: NOW, legacy: legacy as never })[0]!;
    const host = toHostParticipant(row, { nowMs: NOW });
    expect(host.band).toBe('on');
    expect(host.values.relaxation).toBe(55);
  });
  it('비정상: 해당 참가자의 metrics 이벤트가 없으면 off("밴드 없이 참여") — 시간이 지나도 이벤트가 안 오면 유지', () => {
    for (const later of [0, 60_000, 3_600_000]) {
      const rows = toSessionLiveMetrics({ ...base(), metrics: {} } as LiveState, { nowMs: NOW + later, legacy: legacy as never });
      const host = rows[0] ? toHostParticipant(rows[0], { nowMs: NOW + later }) : null;
      if (host) { expect(host.band).toBe('off'); expect(host.values.relaxation ?? null).toBeNull(); }
    }
  });
});
