// @vitest-environment jsdom
// SDD-339 루프 2 W-CORE — /app/ai 페이지 수준 결함 재현(L1-01·02·06·07·08·12·18, 첫 인사 opening_line).
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiMedSession } from '../src/lib/api/ai-meditation';
import { ApiError } from '../src/lib/api/client';

const m = vi.hoisted(() => ({
  api: {
    getAiMedStatus: vi.fn(), agreeAiMed: vi.fn(), createAiMedSession: vi.fn(), postAiMedMessage: vi.fn(),
    planAiMed: vi.fn(), getAiMedSession: vi.fn(), finishAiMed: vi.fn(), getAiMedLiveToken: vi.fn(), postAiMedUtterances: vi.fn(),
  },
  micOpen: vi.fn(),
  pending: { turn: null as null | { user: string; ai: string; id: string } },
  live: { last: null as null | { opts: Record<string, (...a: unknown[]) => unknown>; close: ReturnType<typeof vi.fn> } },
  audio: { mode: 'ok' as 'ok' | 'error' | 'hold' },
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
import { useMeditationPlayer } from '../src/pages/client/ai-meditation/use-meditation-player';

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
  play() { if (m.audio.mode !== 'hold') queueMicrotask(() => (m.audio.mode === 'error' ? this.onerror?.() : this.onended?.())); return Promise.resolve(); }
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


const code = (status: number, c: string) => new ApiError(status, 'x', { detail: { code: c } });
const mp3Ready = async () => { await flush(); await flush(); };

async function toPreparing() {
  m.api.createAiMedSession.mockResolvedValue(base);
  m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
  await mount();
  await click('글로 할게요');
  await typeAndSend('안녕');
  await click('시작하기'); await mp3Ready();
}

describe('L1-01 마지막 발화 저장 실패 → 안전 확인 없이 만들지 않는다', () => {
  it('저장 실패 시 plan 0회·전환 화면 유지, 같은 턴(같은 turn_id)을 다시 저장해 성공하면 그때 plan(last_turn_id 포함)', async () => {
    await startVoice();
    m.pending.turn = { user: '좋아', ai: '', id: 'turn-7' };
    // 저장이 두 번(최초 + flush 의 재전송) 모두 실패해야 막힌다
    m.api.postAiMedUtterances.mockRejectedValueOnce(new Error('net')).mockRejectedValueOnce(new Error('net'));
    await act(async () => { m.live.last!.opts.onConsent('tool', ''); });
    await flush(); await flush();
    expect(m.api.planAiMed).not.toHaveBeenCalled();
    expect(stage()).toBe('transition');
    await click('명상 시작'); await mp3Ready();
    expect(m.api.postAiMedUtterances).toHaveBeenCalledTimes(3);
    expect(m.api.postAiMedUtterances).toHaveBeenLastCalledWith('s1', [{ role: 'user', text: '좋아' }], 'turn-7');
    expect(m.api.planAiMed).toHaveBeenCalledTimes(1);
    expect(m.api.planAiMed).toHaveBeenCalledWith('s1', undefined, 'turn-7');
    expect(stage()).toBe('preparing');
  });
});

describe('L1-02 위기·저장 대기 코드', () => {
  it('plan 이 AI_MED_CRISIS 로 거절되면 109 위기 화면', async () => {
    m.api.createAiMedSession.mockResolvedValue(base);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
    m.api.planAiMed.mockRejectedValue(code(409, 'AI_MED_CRISIS'));
    await mount();
    await click('글로 할게요'); await typeAndSend('안녕'); await click('시작하기'); await mp3Ready();
    expect(stage()).toBe('crisis');
  });
  it('AI_MED_TURN_PENDING 은 저장을 다시 확인하고 한 번 재시도해 성공하면 준비 화면', async () => {
    await startVoice();
    m.pending.turn = { user: '좋아', ai: '', id: 'turn-3' };
    m.api.planAiMed.mockRejectedValueOnce(code(409, 'AI_MED_TURN_PENDING'));
    await act(async () => { m.live.last!.opts.onConsent('tool', ''); });
    await mp3Ready(); await mp3Ready();
    expect(m.api.planAiMed).toHaveBeenCalledTimes(2);
    expect(m.api.planAiMed).toHaveBeenLastCalledWith('s1', undefined, 'turn-3');
    expect(stage()).toBe('preparing');
  });
});

describe('L1-06 EMPTY_TALK 뒤에도 글 대화에서 다시 전환할 수 있다', () => {
  it('첫 시도 EMPTY_TALK → 글 화면 → 다시 시작하기 → plan 성공', async () => {
    m.api.createAiMedSession.mockResolvedValue(base);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
    m.api.planAiMed.mockRejectedValueOnce(code(400, 'AI_MED_EMPTY_TALK'));
    await mount();
    await click('글로 할게요'); await typeAndSend('안녕'); await click('시작하기'); await mp3Ready();
    expect(stage()).toBe('text');
    await typeAndSend('오늘 많이 피곤했어요');
    await click('시작하기'); await mp3Ready();
    expect(m.api.planAiMed).toHaveBeenCalledTimes(2);
    expect(stage()).toBe('preparing');
  });
});

describe('L1-12 SESSION_CLOSED 는 실제 상태로 구분', () => {
  it('stopped_safety 면 위기 화면, 그 밖에는 일반 안내(109 아님)', async () => {
    m.api.createAiMedSession.mockResolvedValue(base);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
    m.api.planAiMed.mockRejectedValue(code(409, 'AI_MED_SESSION_CLOSED'));
    m.api.getAiMedSession.mockResolvedValue({ ...base, status: 'done' });
    await mount();
    await click('글로 할게요'); await typeAndSend('안녕'); await click('시작하기'); await mp3Ready();
    expect(stage()).toBe('error');
    expect(container.textContent).not.toContain('109');
  });
  it('stopped_safety 이면 위기 화면', async () => {
    m.api.createAiMedSession.mockResolvedValue(base);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
    m.api.planAiMed.mockRejectedValue(code(409, 'AI_MED_SESSION_CLOSED'));
    m.api.getAiMedSession.mockResolvedValue({ ...base, status: 'stopped_safety' });
    await mount();
    await click('글로 할게요'); await typeAndSend('안녕'); await click('시작하기'); await mp3Ready();
    expect(stage()).toBe('crisis');
  });
});

describe('첫 인사(opening_line)', () => {
  it('서버가 준 opening_line 이 글 대화 첫 AI 말풍선, 없으면 기존 문구', async () => {
    m.api.createAiMedSession.mockResolvedValue({ ...base, opening_line: '비 오는 저녁이네요. 오늘은 어땠어요?' });
    await mount();
    await click('글로 할게요');
    expect(container.textContent).toContain('비 오는 저녁이네요. 오늘은 어땠어요?');
    expect(container.textContent).not.toContain('안녕하세요, 저는 AI예요');
  });
  it('opening_line 이 없으면 기존 인사', async () => {
    m.api.createAiMedSession.mockResolvedValue(base);
    await mount();
    await click('글로 할게요');
    expect(container.textContent).toContain('안녕하세요, 저는 AI예요');
  });
});

describe('L1-07 길이 변경 중에는 시작할 수 없다', () => {
  it('변경 응답 전에는 시작 버튼이 잠기고, 응답 뒤 새 세대 첫 구간을 확인한 뒤 열린다', async () => {
    await toPreparing();
    expect(button('명상 시작').disabled).toBe(false);
    let resolvePlan!: (s: AiMedSession) => void;
    m.api.planAiMed.mockImplementationOnce(() => new Promise<AiMedSession>((r) => { resolvePlan = r; }));
    await click('10분으로 늘리기');
    expect(button('준비하고 있어요').disabled).toBe(true);
    await act(async () => { resolvePlan({ ...readySession, generation: 2, plan: { minutes: 10, title: 't' } }); });
    await mp3Ready(); await mp3Ready();
    expect(button('명상 시작').disabled).toBe(false);
  });
  it('변경이 실패하면 시작 버튼이 다시 열린다', async () => {
    await toPreparing();
    m.api.planAiMed.mockRejectedValueOnce(new Error('net'));
    await click('10분으로 늘리기'); await mp3Ready();
    expect(button('명상 시작').disabled).toBe(false);
  });
});

describe('L1-08 단계 이탈 시 재생기 정리·두 번째 명상 재생', () => {
  // 재생 훅을 직접 붙여, enabled 가 꺼지거나 세션이 바뀐 뒤에도 새 재생이 시작되는지 본다.
  let view: ReturnType<typeof useMeditationPlayer> | null = null;
  function Probe(props: { session: AiMedSession | null; enabled: boolean }) {
    view = useMeditationPlayer(props.session, props.enabled, () => undefined);
    return null;
  }
  const render = async (session: AiMedSession | null, enabled: boolean) => {
    await act(async () => root.render(createElement(Probe, { session, enabled })));
    await mp3Ready(); await mp3Ready();
  };
  it('재생 중 단계가 끝나면(enabled=false) 소리가 멈추고 상태가 초기화된다', async () => {
    m.audio.mode = 'hold';
    await render(readySession, true);
    expect(view!.firstReady).toBe(true);
    await act(async () => { view!.begin(); });
    expect(view!.state.phase).toBe('playing');
    await render(readySession, false);
    expect(view!.state.phase).toBe('idle');
    expect(view!.firstReady).toBe(false);
  });
  it('새 세션(다른 id)에서도 begin() 이 다시 재생을 시작한다', async () => {
    m.audio.mode = 'hold';
    await render(readySession, true);
    await act(async () => { view!.begin(); });
    expect(view!.state.phase).toBe('playing');
    await render(readySession, false);
    const second = { ...readySession, id: 's2' };
    await render(second, true);
    expect(view!.firstReady).toBe(true);
    await act(async () => { view!.begin(); });
    await mp3Ready();
    expect(view!.state.phase).toBe('playing');
  });
});

describe('L1-18 소감 저장 실패', () => {
  it('처음 실패하면 머물러 안내하고, 한 번 더 누르면 저장 없이 홈으로 간다', async () => {
    await toPreparing();
    await click('명상 시작'); await mp3Ready();
    m.api.finishAiMed.mockRejectedValue(new Error('net'));
    // 재생 끝 → 마침
    await act(async () => { /* StubAudio.play 가 곧바로 onended 를 호출한다 */ await new Promise((r) => setTimeout(r, 50)); });
    await mp3Ready();
    expect(stage()).toBe('done');
    const close = () => act(async () => { (container.querySelector('button[aria-label="닫기"]') as HTMLButtonElement).click(); });
    await close(); await mp3Ready();
    expect(stage()).toBe('done');
    expect(container.textContent).toContain('소감을 저장하지 못했어요');
    await close(); await mp3Ready();
    expect(container.textContent).toContain('회원 홈');
  });
});

// ── 루프 3: L2-04 음성→글 전환 저장 · L2-14 소감 저장 실패 DoneScreen 전달 ──
describe('L2-04 음성→글 전환 전에 마지막 발화를 저장한다', () => {
  it('진행 중 턴을 저장하고, 저장 실패면 글 화면에 안내하며 명상 만들기를 막는다', async () => {
    await startVoice();
    expect(stage()).toBe('voice');
    m.pending.turn = { user: '요즘 잠이 안 와요', ai: '', id: 't-9' };
    m.api.postAiMedUtterances.mockRejectedValue(new Error('net'));
    await click('글로'); await mp3Ready();
    expect(m.live.last!.close).toHaveBeenCalled();
    expect(m.api.postAiMedUtterances).toHaveBeenCalled();
    expect(stage()).toBe('text');
    expect(container.textContent).toContain('방금 말을 저장하지 못했어요');
    // 막힘: 명상 만들기를 눌러도 plan 을 호출하지 않는다
    const make = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('시작하기'));
    if (make) { await act(async () => { (make as HTMLButtonElement).click(); }); await flush(); }
    expect(m.api.planAiMed).not.toHaveBeenCalled();
  });
  it('저장에 성공하면 안내 없이 글 화면으로 간다', async () => {
    await startVoice();
    m.pending.turn = { user: '피곤해요', ai: '', id: 't-1' };
    await click('글로'); await mp3Ready();
    expect(stage()).toBe('text');
    expect(container.textContent).not.toContain('방금 말을 저장하지 못했어요');
  });
});

describe('L2-05 last_turn_id 는 회원 글이 있는 턴만', () => {
  it('AI 말만 있는 턴 ID 는 보내지 않는다', async () => {
    const { memberTurnId } = await import('../src/pages/client/ai-meditation/use-live-voice');
    expect(memberTurnId({ id: 'r-3', user: '', ai: '안녕하세요' })).toBeUndefined();
    expect(memberTurnId({ id: 'r-4', user: '피곤해요', ai: '' })).toBe('r-4');
  });
});

describe('L2-14 소감 저장 실패 안내는 DoneScreen 안에 있다', () => {
  it('형제 aim-notice 없이 saveError·저장하지 않고 홈으로 버튼이 나온다', async () => {
    await toPreparing();
    await click('명상 시작'); await mp3Ready();
    m.api.finishAiMed.mockRejectedValue(new Error('net'));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await mp3Ready();
    await act(async () => { (container.querySelector('button[aria-label="닫기"]') as HTMLButtonElement).click(); });
    await mp3Ready();
    expect(container.querySelector('.aim-notice')).toBeNull();
    expect(container.querySelector('.aim-savefail')?.textContent).toContain('소감을 저장하지 못했어요');
    expect(container.textContent).toContain('저장하지 않고 홈으로');
    await click('저장하지 않고 홈으로');
    expect(container.textContent).toContain('회원 홈');
  });
});
