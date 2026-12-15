// @vitest-environment jsdom
// SDD-347 FIX — 뇌파 동의 변경과 네이티브 측정/수동 재시도 배너의 관계
//  A. 동의가 꺼진 채 밴드 연결: start 0회·배너 없음 → 동의하면 즉시 시작(코치에게 지표가 가는 전제)
//  B. 재시도 한도 도달 뒤 동의를 철회하면 배너가 사라진다(stale 상태 금지)
//  C. 서버가 consent_missing 으로 막으면(BLOCKED) 재시작 3회·수동 재시도 배너 대신 '동의 필요'로 멈춘다
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), eeg: '0', blocked: false, arming: false }));
vi.mock('../src/lib/native/app-lifecycle', () => ({ subscribeAppResume: () => () => undefined, subscribeAppPause: () => () => undefined, RESUME_ORDER: { ble: 30 } }));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'ios' } }));
vi.mock('../src/lib/session-live/live-flag', () => ({ isLiveProtocolV2Enabled: () => true }));
vi.mock('../src/lib/api/client', () => ({ BASE_URL: 'https://api/api/v1', getNativeRefreshBody: () => ({ refresh_token: 'rt' }), tokenStorage: { getAccess: () => 'at' }, apiClient: { post: async () => ({}) } }));
vi.mock('../src/lib/socket', () => ({ SOCKET_URL: 'https://api' }));
vi.mock('../src/lib/eeg/eegPersonalScore', () => ({ getActiveModelCache: () => null, refreshActiveModel: async () => null }));
vi.mock('../src/lib/eeg/bluetoothService', () => ({
  bluetoothService: { getDeviceId: () => 'DEV-1', getCachedDeviceId: () => null, releaseForNative: async () => 'DEV-1' },
}));
vi.mock('../src/lib/native-measurement', () => ({
  isNativeMeasurementAvailable: () => true, buildNativeModelPayload: () => null,
  getNativeMeasurement: () => ({
    getSnapshot: async () => h.arming ? { state: 'ARMING', streamId: null } : h.blocked
      ? { state: 'BLOCKED', streamId: null, blocked_reason: 'consent_missing', collection: { band_state: 'disconnected', counters: { packets: { eeg: '0', ppg: '0', acc: '0' } } } }
      : { state: 'CAPTURING', streamId: 'abcdef12-0000-4000-8000-000000000000', collection: { band_state: 'connected', counters: { packets: { eeg: h.eeg, ppg: '0', acc: '0' } } } },
    attach: async () => undefined, detach: async () => undefined, onMeasurement: () => () => undefined, onUploadProgress: () => () => undefined,
    stop: async (r: unknown) => { h.stop(r); return { accepted: true }; },
    startForSession: async () => { h.start(); return {}; },
  }),
}));

import { useNativeMeasurementV2 } from '../src/lib/measurement-web/use-native-measurement';

type Opts = Parameters<typeof useNativeMeasurementV2>[0];
const opts = (eegConsent: boolean): Opts => ({ v2: true, sessionId: '00000001-0000-4000-8000-000000000001', participantId: '00000002-0000-4000-8000-000000000002', accountId: 'u1', bandOptIn: true, eegConsent, bandConnected: true, enabled: true });
let last: ReturnType<typeof useNativeMeasurementV2> | null = null;
function Probe(p: Opts) { last = useNativeMeasurementV2(p); useEffect(() => undefined); return null; }
let root: Root;
const tick = async (ms: number) => { for (let t = 0; t < ms; t += 1000) await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); };

describe('SDD-347 FIX 동의 변경 ↔ 네이티브 측정·수동 재시도 배너', () => {
  beforeEach(() => { vi.useFakeTimers(); h.eeg = '0'; h.blocked = false; h.arming = false; h.start.mockClear(); h.stop.mockClear(); last = null; root = createRoot(document.createElement('div')); });
  afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

  it('A. 동의 꺼짐+밴드 연결: 시작 0회·배너 없음, 동의하면 곧바로 시작해 running', async () => {
    await act(async () => { root.render(<Probe {...opts(false)} />); });
    await tick(60_000);
    expect(h.start).not.toHaveBeenCalled();
    expect(last?.manualRetryNeeded).toBe(false);
    h.eeg = '25';
    await act(async () => { root.render(<Probe {...opts(true)} />); });
    await tick(5_000);
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(last?.status).toBe('running');
  });

  it('B. 한도 도달 후 동의 철회: 수동 재시도 배너가 사라지고 자동 재시작도 없다', async () => {
    h.arming = true;
    await act(async () => { root.render(<Probe {...opts(true)} />); });
    await tick(200_000);
    expect(last?.manualRetryNeeded).toBe(true);
    await act(async () => { root.render(<Probe {...opts(false)} />); });
    await tick(5_000);
    expect(last?.manualRetryNeeded).toBe(false);
  });

  it('C. 서버가 동의 없음(consent_missing)으로 막으면 재시작·수동 재시도 배너 없이 멈춘다', async () => {
    h.blocked = true;
    await act(async () => { root.render(<Probe {...opts(true)} />); });
    await tick(120_000);
    expect(h.start.mock.calls.length).toBeLessThanOrEqual(1);
    expect(last?.manualRetryNeeded).toBe(false);
    expect(last?.consentBlocked).toBe(true);
  });
});
