// @vitest-environment jsdom
// SDD-347 A13 — 훅 수준 시나리오: ID 없으면 start 0회 / ID 생기면 시작 / 첫 패킷 없음 → stop 후 재시작 / 3회 실패 → 수동 재시도 대기(웹 하강 없음)
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  start: vi.fn(), stop: vi.fn(), deviceId: '' as string, eeg: '0',
}));
vi.mock('../src/lib/native/app-lifecycle', () => ({ subscribeAppResume: () => () => undefined, subscribeAppPause: () => () => undefined, RESUME_ORDER: { ble: 30 } }));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'ios' } }));
vi.mock('../src/lib/session-live/live-flag', () => ({ isLiveProtocolV2Enabled: () => true }));
vi.mock('../src/lib/api/client', () => ({ BASE_URL: 'https://api/api/v1', getNativeRefreshBody: () => ({ refresh_token: 'rt' }), tokenStorage: { getAccess: () => 'at' }, apiClient: { post: async () => ({}) } }));
vi.mock('../src/lib/socket', () => ({ SOCKET_URL: 'https://api' }));
vi.mock('../src/lib/eeg/eegPersonalScore', () => ({ getActiveModelCache: () => null, refreshActiveModel: async () => null }));
vi.mock('../src/lib/eeg/bluetoothService', () => ({
  bluetoothService: { getDeviceId: () => h.deviceId, getCachedDeviceId: () => null, releaseForNative: async () => 'DEV-1' },
}));
vi.mock('../src/lib/native-measurement', () => ({
  isNativeMeasurementAvailable: () => true, buildNativeModelPayload: () => null,
  getNativeMeasurement: () => ({
    getSnapshot: async () => ({
      state: 'CAPTURING', streamId: 'abcdef12-0000-4000-8000-000000000000',
      collection: { band_state: 'connected', counters: { packets: { eeg: h.eeg, ppg: '0', acc: '0' } } },
    }),
    attach: async () => undefined, detach: async () => undefined, onMeasurement: () => () => undefined, onUploadProgress: () => () => undefined,
    stop: async (r: unknown) => { h.stop(r); return { accepted: true }; },
    startForSession: async () => { h.start(); return {}; },
  }),
}));

import { useNativeMeasurementV2 } from '../src/lib/measurement-web/use-native-measurement';

type Opts = Parameters<typeof useNativeMeasurementV2>[0];
const opts = (bandConnected: boolean): Opts => ({ v2: true, sessionId: '00000001-0000-4000-8000-000000000001', participantId: '00000002-0000-4000-8000-000000000002', accountId: 'u1', bandOptIn: true, eegConsent: true, bandConnected, enabled: true });
let last: ReturnType<typeof useNativeMeasurementV2> | null = null;
function Probe(p: Opts) { last = useNativeMeasurementV2(p); useEffect(() => undefined); return null; }
let root: Root;
// 재시작은 React 재렌더(act 종료)를 거쳐야 다음 타이머가 걸리므로 1초씩 나눠 진행한다
const tick = async (ms: number) => { for (let t = 0; t < ms; t += 1000) await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); };

describe('SDD-347 시작 흐름', () => {
  beforeEach(() => { vi.useFakeTimers(); h.deviceId = ''; h.eeg = '0'; h.start.mockClear(); h.stop.mockClear(); last = null; root = createRoot(document.createElement('div')); });
  afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

  it('start-before-band: iOS 에서 ID·연결이 없으면 시간이 지나도 start 0회', async () => {
    await act(async () => { root.render(<Probe {...opts(false)} />); });
    await tick(60_000);
    expect(h.start).not.toHaveBeenCalled();
  });

  it('band-late + 첫 패킷 수신: 연결되면 시작하고 running', async () => {
    await act(async () => { root.render(<Probe {...opts(false)} />); });
    h.eeg = '25';
    await act(async () => { root.render(<Probe {...opts(true)} />); });
    await tick(5_000);
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(last?.status).toBe('running');
  });

  it('첫 패킷 없음: 15초 뒤 stop 으로 정리하고 새로 시작, 3회째 수동 재시도 대기(웹 하강 없음)(native_no_first_packet)', async () => {
    h.deviceId = 'DEV-1'; h.eeg = '0';
    await act(async () => { root.render(<Probe {...opts(true)} />); });
    await tick(16_000);
    expect(h.stop).toHaveBeenCalled();           // 완전 정리
    await tick(10_000);                           // 재시작 백오프 3s
    expect(h.start.mock.calls.length).toBeGreaterThanOrEqual(2);
    await tick(120_000);                          // 반복 실패 → 수동 재시도 대기
    expect(last?.diagnostics.code).toBe('native_no_first_packet');
    expect(last?.manualRetryNeeded).toBe(true);
    expect(last?.path).toBe('native');
    const startsAtHalt = h.start.mock.calls.length;
    await tick(60_000);
    expect(h.start.mock.calls.length).toBe(startsAtHalt); // 자동으로 계속 재시작하지 않음
    h.eeg = '25';                                          // 사용자가 밴드를 다시 켠 상황
    await act(async () => { last?.manualRetry(); });
    await tick(5_000);
    expect(h.start.mock.calls.length).toBe(startsAtHalt + 1);
    expect(last?.manualRetryNeeded).toBe(false);
    expect(last?.status).toBe('running');
  });
});
