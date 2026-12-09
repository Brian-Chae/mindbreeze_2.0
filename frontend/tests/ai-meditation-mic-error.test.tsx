// @vitest-environment jsdom
// [FIX] AI 명상 마이크 실패 안내·재시도 — verify V1~V9.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  api: {
    getAiMedStatus: vi.fn(), agreeAiMed: vi.fn(), createAiMedSession: vi.fn(), getAiMedLiveToken: vi.fn(),
  },
  getUserMedia: vi.fn(),
  players: [] as { closed: boolean }[],
  live: { last: null as null | { opts: Record<string, (...a: unknown[]) => unknown> } },
}));

vi.mock('../src/lib/api/ai-meditation', async (original) => ({ ...(await original<object>()), ...m.api }));
vi.mock('../src/pages/client/ai-meditation/wave-canvas', () => ({ WaveCanvas: () => null }));
vi.mock('../src/lib/ai-meditation/pcm-player', () => ({
  PcmPlayer: class {
    closed = false; constructor() { m.players.push(this); }
    resume() {} close() { this.closed = true; } clear() {} enqueue() {} isPlaying = false; getLevel = () => 0; onActiveChange = null;
  },
}));
vi.mock('../src/lib/ai-meditation/live-client', async (original) => ({
  ...(await original<object>()),
  LiveClient: class {
    close = vi.fn(); consumeTurn() { return null; }
    constructor(public opts: Record<string, (...a: unknown[]) => unknown>) { m.live.last = this as never; }
    start() { this.opts.onReady?.(); return Promise.resolve(); }
  },
}));

import { MicCapture, MicError } from '../src/lib/ai-meditation/mic-capture';
import { useAuthStore } from '../src/stores/authStore';
import type { User } from '../src/lib/api/auth';
import AiMeditationPage from '../src/pages/client/ai-meditation/ai-meditation-page';

let container: HTMLDivElement; let root: Root; let info: ReturnType<typeof vi.spyOn>;
const session = {
  id: 's1', mode: 'voice', status: 'talking', started_at: '', turn_count: 0, summary: null, plan: null,
  segments: [], segments_total: 0, segments_ready: 0, feeling: null,
};
const stream = () => ({ getTracks: () => [{ stop: vi.fn() }], getAudioTracks: () => [] });
const domError = (name: string) => new DOMException('비밀 장치 라벨 USB Mic', name);
const micLogs = () => info.mock.calls.filter((c) => c[0] === '[aim]').map((c) => c[1]);

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  m.players.length = 0;
  m.live.last = null;
  info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: m.getUserMedia } });
  m.getUserMedia.mockResolvedValue(stream());
  m.api.getAiMedStatus.mockResolvedValue({ consented: true, free_total: 3, free_used: 0, free_left: 3 });
  m.api.agreeAiMed.mockResolvedValue({ consented: true });
  m.api.createAiMedSession.mockResolvedValue(session);
  useAuthStore.setState({ user: { id: 'u', role: 'client', name: '지은' } as User, isAuthenticated: true, isInitialized: true });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); info.mockRestore(); });

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
async function mount() {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/app/ai'] }, createElement(Routes, null,
    createElement(Route, { path: '/app/ai', element: createElement(AiMeditationPage) })))));
  await flush();
}
const stage = () => container.querySelector('[data-testid="ai-meditation-page"]')?.getAttribute('data-stage');
const find = (text: string) => [...container.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
async function click(text: string) {
  const b = find(text);
  if (!b) throw new Error(`버튼 없음: ${text}`);
  await act(async () => { b.click(); });
  await flush();
}

const CASES = [
  ['NotAllowedError', 'denied', '마이크가 차단되어 있어요'],
  ['NotFoundError', 'notfound', '마이크를 찾지 못했어요'],
  ['NotReadableError', 'busy', '다른 앱이 마이크를 쓰고 있'],
  ['AbortError', 'failed', '마이크를 열지 못했어요'],
] as const;

describe('MicError', () => {
  it.each(CASES)('%s → kind %s, name 보존', async (name, kind) => {
    m.getUserMedia.mockRejectedValue(domError(name));
    const e = await new MicCapture().open().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MicError);
    expect(e).toMatchObject({ kind, domName: name });
  });
});

describe('시작 화면의 마이크 실패', () => {
  it.each(CASES)('%s → 세션 없이 사유 안내·재시도, 이름만 기록', async (name, _kind, text) => {
    m.getUserMedia.mockRejectedValue(domError(name));
    await mount();
    await click('말로 시작하기');
    expect(stage()).toBe('start');
    expect(m.api.createAiMedSession).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(text);
    expect(find('다시 시도')).toBeTruthy();
    expect(find('글로 하기')).toBeTruthy();
    expect(micLogs()).toEqual([{ event: 'mic', stage: 'open', name }]);
  });
  it('미지원 브라우저', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    await mount();
    await click('말로 시작하기');
    expect(stage()).toBe('start');
    expect(container.textContent).toContain('이 브라우저에서는 마이크를 쓸 수 없어요');
    expect(m.api.createAiMedSession).not.toHaveBeenCalled();
  });
  it('다시 시도 → 새 핸들, 이전 것 해제, 음성 세션 1회', async () => {
    m.getUserMedia.mockRejectedValueOnce(domError('NotAllowedError'));
    await mount();
    await click('말로 시작하기');
    await click('다시 시도');
    expect(m.players).toHaveLength(2);
    expect(m.players[0].closed).toBe(true);
    expect(m.players[1].closed).toBe(false);
    expect(m.api.createAiMedSession.mock.calls).toEqual([['voice']]);
    expect(stage()).toBe('voice');
  });
  it('글로 하기 → 그때만 글 세션', async () => {
    m.getUserMedia.mockRejectedValue(domError('NotAllowedError'));
    await mount();
    await click('말로 시작하기');
    await click('글로 하기');
    expect(m.api.createAiMedSession.mock.calls).toEqual([['text']]);
    expect(stage()).toBe('text');
  });
  it('동의 시트를 거친 최초 경로도 시작 화면에 남는다', async () => {
    m.api.getAiMedStatus.mockResolvedValue({ consented: false, free_total: 3, free_used: 0, free_left: 3 });
    m.getUserMedia.mockRejectedValue(domError('NotFoundError'));
    await mount();
    await click('말로 시작하기');
    await click('동의하고 시작');
    expect(stage()).toBe('start');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain('마이크를 찾지 못했어요');
    expect(find('다시 시도')?.disabled).toBe(false);
    expect(m.api.createAiMedSession).not.toHaveBeenCalled();
  });
  it('권한 대기 중 화면을 벗어나면 세션을 만들지 않는다', async () => {
    let allow: (s: unknown) => void = () => undefined;
    m.getUserMedia.mockReturnValue(new Promise((r) => { allow = r; }));
    await mount();
    await click('말로 시작하기');
    await act(async () => { root.render(null); });
    await act(async () => { allow(stream()); });
    await flush();
    expect(m.api.createAiMedSession).not.toHaveBeenCalled();
  });
});

describe('대화 중 실패 문구', () => {
  const status = () => container.querySelector('.aim-state')?.textContent;
  it('mic 실패는 마이크 문구', async () => {
    await mount();
    await click('말로 시작하기');
    await act(async () => { m.live.last!.opts.onFail('mic'); });
    expect(status()).toBe('마이크를 쓸 수 없어요');
    expect(container.textContent).not.toContain('연결이 끊겼어요');
    expect(find('글로 이어가기')).toBeTruthy();
  });
  it('그 외 실패는 기존 문구', async () => {
    await mount();
    await click('말로 시작하기');
    await act(async () => { m.live.last!.opts.onFail('closed'); });
    expect(status()).toBe('연결이 끊겼어요');
  });
});

describe('mic.start 실패 기록', () => {
  it('stage start 와 name 만 남긴다', async () => {
    const { LiveClient } = await vi.importActual<typeof import('../src/lib/ai-meditation/live-client')>('../src/lib/ai-meditation/live-client');
    let socket: { readyState: number; onmessage: ((e: { data: unknown }) => void) | null; send(): void; close(): void } | null = null;
    const onFail = vi.fn();
    const client = new LiveClient({
      getToken: async () => ({ token: 't', ws_url: 'wss://x', model: 'm' }) as never,
      player: { enqueue() {}, clear() {}, close() {}, isPlaying: false, getLevel: () => 0, onActiveChange: null },
      mic: { start: () => Promise.reject(domError('NotSupportedError')), stop() {}, getLevel: () => 0, setMuted() {}, isMuted: false },
      onTurn: () => undefined, onFail,
      createSocket: () => { socket = { readyState: 1, onmessage: null, send() {}, close() {} }; return socket as never; },
    });
    await client.start();
    socket!.onmessage!({ data: JSON.stringify({ setupComplete: {} }) });
    await flush();
    expect(onFail).toHaveBeenCalledWith('mic');
    expect(micLogs()).toEqual([{ event: 'mic', stage: 'start', name: 'NotSupportedError' }]);
  });
});
