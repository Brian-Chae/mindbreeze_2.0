// SDD-347 — 측정은 기기 번호 확정 뒤에만 시작, 첫 패킷 감시, 입장 전 밴드 게이트(순수 로직 + 가짜 이벤트 순서)
import { describe, expect, it } from 'vitest';
import { evaluateFirstPacket, shouldStartNative, NATIVE_FIRST_PACKET_MS } from '../src/lib/measurement-web/use-native-measurement';
import { needsBandGate } from '../src/lib/class/flow/live-band-gate';
import { describeNativeStartFailure } from '../src/lib/native-measurement/device-status';
import type { MeasurementSnapshot } from '../src/lib/native-measurement/types';

const base = { path: 'native' as const, hasIds: true, platform: 'ios', bandConnected: false, latched: false, knownDeviceId: null as string | null };
const snap = (eeg: string | undefined): Pick<MeasurementSnapshot, 'collection'> => ({
  collection: eeg === undefined ? ({} as MeasurementSnapshot['collection'])
    : ({ band_state: 'connected', last_committed_sample_sequence: null, counters: { packets: { eeg, ppg: '0', acc: '0' }, samples: { eeg: '0', ppg: '0', acc: '0' }, native_metric_windows: '0', native_heartbeat: '0', js_heartbeat_independent: true } }),
});

describe('A1~A4 기기 ID 확정 전 시작 금지', () => {
  it('start-before-band: iOS ID 없음·미래치 → false', () => { expect(shouldStartNative(base)).toBe(false); });
  it('band-late: 밴드 연결/캐시 ID/보류 ID 가 생기면 → true', () => {
    expect(shouldStartNative({ ...base, bandConnected: true })).toBe(true);
    expect(shouldStartNative({ ...base, knownDeviceId: 'UUID' })).toBe(true);
    expect(shouldStartNative({ ...base, latched: true })).toBe(true);
  });
  it('Android 동일', () => {
    expect(shouldStartNative({ ...base, platform: 'android' })).toBe(false);
    expect(shouldStartNative({ ...base, platform: 'android', knownDeviceId: 'AA:BB' })).toBe(true);
  });
  it('경로·참가자 없음 → false', () => {
    expect(shouldStartNative({ ...base, knownDeviceId: 'X', path: 'off' })).toBe(false);
    expect(shouldStartNative({ ...base, knownDeviceId: 'X', hasIds: false })).toBe(false);
  });
});

describe('A5~A8 첫 EEG 패킷 판정', () => {
  it('카운터 없음 → unknown(재시작 안 함)', () => { expect(evaluateFirstPacket(snap(undefined), 99_999)).toBe('unknown'); expect(evaluateFirstPacket(null, 99_999)).toBe('unknown'); });
  it('eeg=0: 제한 전 pending, 제한 이상 missing', () => {
    expect(evaluateFirstPacket(snap('0'), NATIVE_FIRST_PACKET_MS - 1)).toBe('pending');
    expect(evaluateFirstPacket(snap('0'), NATIVE_FIRST_PACKET_MS)).toBe('missing');
  });
  it('eeg>0 → ok(경과 무관), 문자열 카운터 해석', () => {
    expect(evaluateFirstPacket(snap('12'), 0)).toBe('ok');
    expect(evaluateFirstPacket(snap('12'), 999_999)).toBe('ok');
  });
  it('해석 불가 값 → unknown', () => { expect(evaluateFirstPacket(snap('abc'), 99_999)).toBe('unknown'); });
  it('시간 상수는 10~15초', () => { expect(NATIVE_FIRST_PACKET_MS).toBeGreaterThanOrEqual(10_000); expect(NATIVE_FIRST_PACKET_MS).toBeLessThanOrEqual(15_000); });
});

describe('A9~A10 입장 전 밴드 게이트', () => {
  const g = { native: true, linkbandMode: 'opt', eegConsent: true, bandSkipped: false, jsConnected: false, held: false, passed: false };
  it('앱·밴드 사용·동의·미skip·미연결 → 게이트', () => { expect(needsBandGate(g)).toBe(true); });
  it.each([
    ['연결됨', { jsConnected: true }], ['보류 인계', { held: true }], ['밴드 없이 입장 선택', { bandSkipped: true }],
    ['밴드 미사용 수업', { linkbandMode: 'none' }], ['EEG 비동의', { eegConsent: false }], ['웹', { native: false }], ['이미 통과', { passed: true }],
  ])('%s → 게이트 없음', (_n, patch) => { expect(needsBandGate({ ...g, ...patch })).toBe(false); });
});

describe('A11 실패 안내 문구', () => {
  it.each(['native_no_first_packet', 'native_stream_unconfirmed'])('%s 는 안내 문구', (code) => {
    const t = describeNativeStartFailure('native', 'failed', code);
    expect(t).toMatch(/밴드/);
  });
});

describe('SDD-347 N4 네이티브 BLE 단계 합류', () => {
  it('알려진 단계만 고르고 모르는 값·비배열은 버린다', async () => {
    const { pickBleStages } = await import('../src/lib/native-measurement/stage-report');
    expect(pickBleStages(['native_scan', 'native_notify_ok', 'x', 3, 'native_first_packet'])).toEqual(['native_scan', 'native_notify_ok', 'native_first_packet']);
    expect(pickBleStages(undefined)).toEqual([]);
    expect(pickBleStages('native_scan')).toEqual([]);
  });
  it('device_id_required 는 안내 문구', () => {
    expect(describeNativeStartFailure('native', 'failed', 'device_id_required')).toMatch(/밴드/);
  });
});
