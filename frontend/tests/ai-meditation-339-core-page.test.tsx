// @vitest-environment jsdom
// SDD-339 W-CORE — /app/ai 페이지 수준: 단일 전환(버튼·도구·전사·글 동시 입력도 plan 1회), 안전 중단, 낭독 실패 화면.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiMedSession } from '../src/lib/api/ai-meditation';

const m = vi.hoisted(() => ({
  api: {
    getAiMedStatus: vi.fn(), agreeAiMed: vi.fn(), createAiMedSession: vi.fn(), postAiMedMessage: vi.fn(),
    planAiMed: vi.fn(), getAiMedSession: vi.fn(), finishAiMed: vi.fn(), getAiMedLiveToken: vi.fn(), postAiMedUtterances: vi.fn(),
  },
  micOpen: vi.fn(),
  pending: { turn: null as null | { user: string; ai: string; id: string } },
  live: { last: null as null | { opts: Record<string, (...a: unknown[]) => unknown>; close: ReturnType<typeof vi.fn> } },
  audio: { mode: 'ok' as 'ok' | 'error' },
}));

vi.mock('../src/lib/api/ai-meditation', async (original) => ({ ...(await original<object>()), ...m.api }));
vi.mock('../src/pages/client/ai-meditation/wave-canvas', () => ({ WaveCanvas: () => null }));
vi.mock('../src/lib/ai-meditation/mic-capture', () => ({
  MicCapture: class { open() { return m.micOpen(); } stop() {} setMuted() {} getLevel = () => 0; start() { return Promise.resolve(); } },
}));
vi.mock('../src/lib/ai-meditation/pcm-player', () => ({
  PcmPlayer: class { resume() {} close() {} clear() {} enqueue() {} isPlaying = false; getLevel = () => 0; onActiveChange = null; },
}));
vi.mock('../src/lib/ai-meditation/live-client', () => ({
  LiveClient: class {
    close = vi.fn();
    consumeTurn() { const t = m.pending.turn; m.pending.turn = null; return t; }
    constructor(public opts: Record<string, (...a: unknown[]) => unknown>) { m.live.last = this as never; }
    start() { this.opts.onReady?.(); return Promise.resolve(); }
  },
}));

import { useAuthStore } from '../src/stores/authStore';
import type { User } from '../src/lib/api/auth';
import AiMeditationPage from '../src/pages/client/ai-meditation/ai-meditation-page';

let container: HTMLDivElement; let root: Root;
const base: AiMedSession = {
  id: 's1', mode: 'text', status: 'talking', started_at: '', turn_count: 0, summary: null, plan: null,
  segments: [], segments_total: 0, segments_ready: 0, feeling: null,
};
const readySession: AiMedSession = {
  ...base, status: 'ready', turn_count: 4, generation: 1,
  summary: { tags: ['피곤한 하루'], line: '오늘 이야기로 만든 명상', technique: 'body_scan' },
  plan: { minutes: 5, title: '어깨를 내려놓는 바디스캔' },
  segments: [{ index: 0, text: '편안하게 숨을 쉬어 봅니다.', pause_after_s: 0, audio_url: 'https://a/0.mp3', duration_s: 5 }],
  segments_total: 1, segments_ready: 1,
};

class StubAudio {
  private source = '';
  get src(): string { return this.source; }
  set src(v: string) { this.source = v; queueMicrotask(() => this.oncanplay?.()); }
  oncanplay: (() => void) | null = null; onloadedmetadata: (() => void) | null = null; preload = '';
  currentTime = 0; duration = 5; volume = 1; loop = false; onended: (() => void) | null = null; onerror: (() => void) | null = null;
  removeAttribute() { this.source = ''; } load() {}
  play() { queueMicrotask(() => (m.audio.mode === 'error' ? this.onerror?.() : this.onended?.())); return Promise.resolve(); }
  pause() {}
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const stage = () => container.querySelector('[data-testid="ai-meditation-page"]')?.getAttribute('data-stage');
function button(text: string): HTMLButtonElement {
  const b = [...container.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`버튼 없음: ${text}`);
  return b as HTMLButtonElement;
}
async function click(text: string) { await act(async () => { button(text).click(); }); await flush(); }
async function typeAndSend(value: string) {
  const input = container.querySelector('textarea[aria-label="메시지 입력"]') as HTMLTextAreaElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await flush();
}
async function mount() {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/app/ai'] }, createElement(Routes, null,
    createElement(Route, { path: '/app/ai', element: createElement(AiMeditationPage) }),
    createElement(Route, { path: '/app', element: createElement('p', null, '회원 홈') })))));
  await flush();
}
async function startVoice() {
  m.api.createAiMedSession.mockResolvedValue({ ...base, mode: 'voice' });
  await mount();
  await click('말로 시작하기');
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  m.audio.mode = 'ok'; m.pending.turn = null; m.live.last = null;
  vi.stubGlobal('Audio', StubAudio);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(['x']) })));
  URL.createObjectURL = vi.fn(() => 'blob:fake'); URL.revokeObjectURL = vi.fn();
  m.api.getAiMedStatus.mockResolvedValue({ consented: true, free_total: 3, free_used: 0, free_left: 3 });
  m.api.getAiMedSession.mockResolvedValue(readySession);
  m.api.planAiMed.mockResolvedValue({ ...readySession, status: 'preparing' });
  m.api.postAiMedUtterances.mockResolvedValue({ stop: false, crisis: false });
  m.micOpen.mockResolvedValue(undefined);
  useAuthStore.setState({ user: { id: 'u', role: 'client', name: '지은' } as User, isAuthenticated: true, isInitialized: true });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe('SDD-339 전환 — 글', () => {
  it('서버가 action=start_meditation 을 주면 같은 전환 함수로 plan 을 한 번만 보내고 준비 화면으로 간다', async () => {
    m.api.createAiMedSession.mockResolvedValue(base);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '좋아요, 지금 이야기로 명상을 만들어 볼게요', stop: false, crisis: false, suggest_meditation: false, action: 'start_meditation' });
    await mount();
    await click('글로 할게요');
    await typeAndSend('좋아');
    expect(m.api.planAiMed).toHaveBeenCalledTimes(1);
    expect(m.api.planAiMed).toHaveBeenCalledWith('s1', undefined, undefined);
    expect(stage()).toBe('preparing');
  });
  it('action 이 없으면(거절·일반 대화) 전환하지 않는다', async () => {
    m.api.createAiMedSession.mockResolvedValue(base);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네, 더 이야기해요.', stop: false, crisis: false, suggest_meditation: false, action: null });
    await mount();
    await click('글로 할게요');
    await typeAndSend('아니 더 얘기할래');
    expect(m.api.planAiMed).not.toHaveBeenCalled();
    expect(stage()).toBe('text');
  });
  it('plan 이 EMPTY_TALK 으로 거절되면 글 대화로 돌아가 안내한다', async () => {
    const { ApiError } = await import('../src/lib/api/client');
    m.api.createAiMedSession.mockResolvedValue(base);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
    m.api.planAiMed.mockRejectedValue(new ApiError(400, 'x', { detail: { code: 'AI_MED_EMPTY_TALK' } }));
    await mount();
    await click('글로 할게요');
    await typeAndSend('안녕');
    await click('시작하기');
    expect(stage()).toBe('text');
    expect(container.textContent).toContain('이야기를 조금 더 나눠 주세요');
  });
});

describe('SDD-339 전환 — 음성', () => {
  it('도구 호출·동의 전사·버튼이 겹쳐도 plan 은 1회, 음성은 닫히고 미저장 발화는 멱등 키로 저장된다', async () => {
    await startVoice();
    expect(stage()).toBe('voice');
    m.pending.turn = { user: '좋아', ai: '', id: 'turn-9' };
    await act(async () => {
      m.live.last!.opts.onConsent('tool', '');
      m.live.last!.opts.onConsent('transcript', '좋아');
    });
    await flush(); await flush();
    expect(m.api.planAiMed).toHaveBeenCalledTimes(1);
    expect(m.live.last!.close).toHaveBeenCalled();
    expect(m.api.postAiMedUtterances).toHaveBeenCalledWith('s1', [{ role: 'user', text: '좋아' }], 'turn-9');
    expect(stage()).toBe('preparing');
  });
  it('저장 응답이 stop 이면 plan 없이 위기 화면', async () => {
    await startVoice();
    m.pending.turn = { user: '힘든 말', ai: '', id: 'turn-1' };
    m.api.postAiMedUtterances.mockResolvedValue({ stop: true, crisis: true });
    await act(async () => { m.live.last!.opts.onConsent('transcript', '힘든 말'); });
    await flush(); await flush();
    expect(m.api.planAiMed).not.toHaveBeenCalled();
    expect(stage()).toBe('crisis');
  });
  it('일시 오류로 plan 이 실패하면 전환 화면에 머문다(수동 시작 가능)', async () => {
    await startVoice();
    m.api.planAiMed.mockRejectedValue(new Error('network'));
    m.api.getAiMedSession.mockResolvedValue({ ...base, status: 'talking' });
    await act(async () => { m.live.last!.opts.onConsent('tool', ''); });
    await flush(); await flush();
    expect(stage()).toBe('transition');
  });
});

describe('SDD-339 낭독 실패', () => {
  it('구간 재생 오류는 건너뛰지 않고 재조회→자동 1회 재시도 뒤 실패 화면(failed)', async () => {
    m.api.createAiMedSession.mockResolvedValue(base);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
    await mount();
    await click('글로 할게요');
    await typeAndSend('안녕');
    await click('시작하기'); await flush(); await flush();
    // 첫 구간은 받아 둔 상태에서, 재생 시 미디어 오류가 나고 새 URL 도 받을 수 없다.
    m.audio.mode = 'error';
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ ok: false, status: 403, blob: async () => new Blob([]) }));
    await click('명상 시작');
    await flush(); await flush(); await flush();
    expect(stage()).toBe('failed');
    expect(m.api.getAiMedSession).toHaveBeenCalled(); // 새 URL 을 받으려 세션을 다시 읽었다
  });
});
