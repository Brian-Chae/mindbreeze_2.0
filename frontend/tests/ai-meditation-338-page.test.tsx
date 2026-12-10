// @vitest-environment jsdom
// SDD-338 — /app/ai 화면 흐름 검증(QA338-31/34/35/36). API·마이크·실시간 연결은 모킹한다.
import { act, createElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  live: { last: null as null | { opts: Record<string, (...a: unknown[]) => unknown>; close: ReturnType<typeof vi.fn> } },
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
    consumeTurn() { return null; }
    constructor(public opts: Record<string, (...a: unknown[]) => unknown>) { m.live.last = this as never; }
    start() { this.opts.onReady?.(); return Promise.resolve(); }
  },
}));

import { ApiError } from '../src/lib/api/client';
import { useAuthStore } from '../src/stores/authStore';
import type { User } from '../src/lib/api/auth';
import AiMeditationPage from '../src/pages/client/ai-meditation/ai-meditation-page';
import { AiMeditationHomeCard } from '../src/pages/client/ai-meditation/home-card';

let container: HTMLDivElement; let root: Root;
const sessionBase: AiMedSession = {
  id: 's1', mode: 'text', status: 'talking', started_at: '', turn_count: 0, summary: null, plan: null,
  segments: [], segments_total: 0, segments_ready: 0, feeling: null,
};
const readySession: AiMedSession = {
  ...sessionBase, status: 'ready', turn_count: 4,
  summary: { tags: ['피곤한 하루', '어깨 긴장'], line: '오늘 이야기로 만든 명상', technique: 'body_scan' },
  plan: { minutes: 5, title: '어깨를 내려놓는 바디스캔' },
  segments: [{ index: 0, text: '편안하게 숨을 쉬어 봅니다.', pause_after_s: 0, audio_url: 'https://a/0.mp3', duration_s: 5 }],
  segments_total: 1, segments_ready: 1,
};
const err = (status: number, code: string) => new ApiError(status, 'x', { detail: { code } });

class StubAudio {
  private source = '';
  // 첫 구간 canplay 확인(probe)이 통과하도록 src 지정 즉시 canplay 를 낸다.
  get src(): string { return this.source; }
  set src(v: string) { this.source = v; queueMicrotask(() => this.oncanplay?.()); }
  oncanplay: (() => void) | null = null; onloadedmetadata: (() => void) | null = null; preload = '';
  removeAttribute() { this.source = ''; } load() {}
  currentTime = 0; duration = 5; volume = 1; loop = false; onended: (() => void) | null = null; onerror: (() => void) | null = null;
  play() { queueMicrotask(() => this.onended?.()); return Promise.resolve(); }
  pause() {}
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  vi.stubGlobal('Audio', StubAudio);
  // 낭독 구간은 fetch → Blob → Object URL 로 재생한다.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(['x']) })));
  URL.createObjectURL = vi.fn(() => 'blob:fake');
  URL.revokeObjectURL = vi.fn();
  m.api.getAiMedStatus.mockResolvedValue({ consented: true, free_total: 3, free_used: 0, free_left: 3 });
  m.api.getAiMedSession.mockResolvedValue(readySession);
  m.api.finishAiMed.mockResolvedValue({ ...readySession, status: 'done' });
  m.micOpen.mockResolvedValue(undefined);
  m.live.last = null;
  useAuthStore.setState({ user: { id: 'u', role: 'client', name: '지은' } as User, isAuthenticated: true, isInitialized: true });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function mount() {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/app/ai'] }, createElement(Routes, null,
    createElement(Route, { path: '/app/ai', element: createElement(AiMeditationPage) }),
    createElement(Route, { path: '/app', element: createElement('p', null, '회원 홈') })))));
  await flush();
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

describe('QA338-31 플래그', () => {
  it('플래그가 꺼져 있으면 홈 카드가 없고, 켜면 /app/ai 로 가는 카드가 보인다', async () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'false');
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(AiMeditationHomeCard))));
    expect(container.querySelector('[data-testid="ai-meditation-card"]')).toBeNull();
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(AiMeditationHomeCard))));
    expect(container.querySelector('[data-testid="ai-meditation-card"]')?.getAttribute('href')).toBe('/app/ai');
    expect(container.textContent).toContain('오늘 이야기로 만드는 나만의 명상');
  });
  it('App 라우트는 빌드 상수 플래그가 켜졌을 때만 등록된다', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(src).toMatch(/const AiMeditationPage = import\.meta\.env\.VITE_AI_MEDITATION_ENABLED === 'true' \?/);
    expect(src).toMatch(/\{AiMeditationPage && <Route path="\/app\/ai"/);
  });
});

describe('시작 화면', () => {
  it('이름과 무료 횟수 문구를 보여 준다', async () => {
    await mount();
    expect(stage()).toBe('start');
    expect(container.textContent).toContain('지은님,');
    expect(container.textContent).toContain('무료 3회 중 첫 번째');
    expect(container.textContent).toContain('AI와 나누는 대화예요');
  });
  it('무료 횟수가 0 이면 한도 안내가 바로 보인다', async () => {
    m.api.getAiMedStatus.mockResolvedValue({ consented: true, free_total: 3, free_used: 3, free_left: 0 });
    await mount();
    expect(stage()).toBe('limit');
    expect(container.textContent).toContain('무료 체험을 모두 쓰셨어요');
  });
});

describe('QA338-34 글 대화 → 명상 준비 → 재생 → 마침', () => {
  it('동의 시트 → 글 대화 → 명상 만들기 → 재생 → 마침 → 홈', async () => {
    m.api.getAiMedStatus.mockResolvedValue({ consented: false, free_total: 3, free_used: 0, free_left: 3 });
    m.api.agreeAiMed.mockResolvedValue({ consented: true });
    m.api.createAiMedSession.mockResolvedValue(sessionBase);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '아이고, 고생했어요.', stop: false, crisis: false, suggest_meditation: true });
    m.api.planAiMed.mockResolvedValue({ ...readySession, status: 'preparing' });
    await mount();
    await click('글로 할게요');
    expect(stage()).toBe('consent');
    expect(container.textContent).toContain('내 목소리 원본은 저장하지 않아요');
    expect(container.textContent).toContain('109');
    await click('동의하고 시작');
    expect(m.api.agreeAiMed).toHaveBeenCalled();
    expect(m.api.createAiMedSession).toHaveBeenCalledWith('text');
    expect(stage()).toBe('text');
    await typeAndSend('어깨가 뭉쳤어요');
    expect(m.api.postAiMedMessage).toHaveBeenCalledWith('s1', '어깨가 뭉쳤어요');
    expect(container.textContent).toContain('아이고, 고생했어요.');
    expect(container.textContent).toContain('오늘 이야기로 만든 명상');
    await click('시작하기');
    expect(m.api.planAiMed).toHaveBeenCalledWith('s1', undefined, undefined);
    expect(stage()).toBe('preparing');
    await flush(); await flush();
    expect(container.textContent).toContain('피곤한 하루');
    await click('명상 시작');
    await flush();
    expect(stage()).toBe('done');
    expect(container.textContent).toContain('지금은 어때요?');
    await click('조금 가벼워졌어요');
    await click('홈으로');
    expect(m.api.finishAiMed).toHaveBeenCalledWith('s1', '조금 가벼워졌어요');
    expect(container.textContent).toContain('회원 홈');
  });

  it('직접 쓰는 한 마디는 40자로 제한된다', async () => {
    m.api.createAiMedSession.mockResolvedValue(sessionBase);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
    m.api.planAiMed.mockResolvedValue({ ...readySession, status: 'preparing' });
    await mount();
    await click('글로 할게요');
    await typeAndSend('안녕');
    await click('시작하기'); await flush(); await flush(); await click('명상 시작'); await flush();
    await click('직접 쓸게요');
    const input = container.querySelector('input[aria-label="지금 느낌 한 마디"]') as HTMLInputElement;
    expect(input.maxLength).toBe(40);
  });
});

describe('QA338-35 오류·위기 화면', () => {
  it('402 → 무료 체험 소진 안내', async () => {
    m.api.createAiMedSession.mockRejectedValue(err(402, 'AI_MED_FREE_LIMIT'));
    await mount();
    await click('글로 할게요');
    expect(stage()).toBe('limit');
    expect(container.textContent).toContain('무료 체험을 모두 쓰셨어요');
  });
  it('403 동의 필요 → 동의 시트', async () => {
    m.api.createAiMedSession.mockRejectedValue(err(403, 'AI_MED_CONSENT_REQUIRED'));
    await mount();
    await click('글로 할게요');
    expect(stage()).toBe('consent');
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  });
  it('글 대화에서 crisis 응답 → 109 안내 화면(대화 중단)', async () => {
    m.api.createAiMedSession.mockResolvedValue(sessionBase);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '', stop: true, crisis: true, suggest_meditation: false });
    await mount();
    await click('글로 할게요');
    await typeAndSend('힘든 말');
    expect(stage()).toBe('crisis');
    expect(container.querySelector('a[href="tel:109"]')).not.toBeNull();
    expect(container.querySelector('a[href="/crisis-help"]')).not.toBeNull();
  });
  it('AI 응답 지연(503) → 대화에 안내 문구, 화면 유지', async () => {
    m.api.createAiMedSession.mockResolvedValue(sessionBase);
    m.api.postAiMedMessage.mockRejectedValue(err(503, 'AI_MED_LLM_UNAVAILABLE'));
    await mount();
    await click('글로 할게요');
    await typeAndSend('안녕하세요');
    expect(stage()).toBe('text');
    expect(container.textContent).toContain('답이 늦어지고 있어요');
  });
  it('명상 생성 실패(failed) → 오류 화면', async () => {
    m.api.createAiMedSession.mockResolvedValue(sessionBase);
    m.api.postAiMedMessage.mockResolvedValue({ reply: '네', stop: false, crisis: false, suggest_meditation: true });
    m.api.planAiMed.mockResolvedValue({ ...readySession, status: 'preparing', segments: [], segments_ready: 0 });
    m.api.getAiMedSession.mockResolvedValue({ ...readySession, status: 'failed', segments: [] });
    await mount();
    await click('글로 할게요');
    await typeAndSend('안녕');
    await click('시작하기'); await flush();
    expect(stage()).toBe('error');
  });
});

describe('QA338-36 마이크', () => {
  it('마이크 거부 → 시작 화면에 남고, 글로 하기를 고를 때만 글 세션을 연다', async () => {
    m.micOpen.mockRejectedValue(new Error('denied'));
    m.api.createAiMedSession.mockResolvedValue(sessionBase);
    await mount();
    await click('말로 시작하기');
    expect(m.api.createAiMedSession).not.toHaveBeenCalled();
    expect(stage()).toBe('start');
    await click('글로 하기');
    expect(m.api.createAiMedSession).toHaveBeenCalledTimes(1);
    expect(m.api.createAiMedSession).toHaveBeenCalledWith('text');
    expect(stage()).toBe('text');
  });
});

describe('음성 대화', () => {
  it('마이크 허용 → 음성 세션 → 연결 → 끝내기 → 명상 준비', async () => {
    m.api.createAiMedSession.mockResolvedValue({ ...sessionBase, mode: 'voice' });
    m.api.planAiMed.mockResolvedValue({ ...readySession, status: 'preparing', mode: 'voice' });
    await mount();
    await click('말로 시작하기');
    expect(m.api.createAiMedSession).toHaveBeenCalledWith('voice');
    expect(stage()).toBe('voice');
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(m.live.last).not.toBeNull();
    expect(container.textContent).toContain('대화 중');
    // 한 턴이 끝났다고 알리면 발화가 서버에 저장된다
    m.api.postAiMedUtterances.mockResolvedValue({ stop: false, crisis: false });
    await act(async () => { m.live.last!.opts.onTurn({ user: '어깨가 뭉쳤어요', ai: '아이고' }); });
    await flush();
    expect(m.api.postAiMedUtterances).toHaveBeenCalledWith('s1', [{ role: 'user', text: '어깨가 뭉쳤어요' }, { role: 'ai', text: '아이고' }], undefined);
    await click('끝내기'); await flush();
    expect(m.api.planAiMed).toHaveBeenCalled();
    expect(stage()).toBe('preparing');
  });
  it('발화 저장 응답이 stop 이면 연결을 닫고 109 안내로 간다', async () => {
    m.api.createAiMedSession.mockResolvedValue({ ...sessionBase, mode: 'voice' });
    await mount();
    await click('말로 시작하기');
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    m.api.postAiMedUtterances.mockResolvedValue({ stop: true, crisis: true });
    await act(async () => { m.live.last!.opts.onTurn({ user: '힘든 말', ai: '' }); });
    await flush();
    expect(m.live.last!.close).toHaveBeenCalled();
    expect(stage()).toBe('crisis');
  });
  it('이야기 없이 끝내기 → 명상을 만들지 않고 처음으로', async () => {
    m.api.createAiMedSession.mockResolvedValue({ ...sessionBase, mode: 'voice' });
    await mount();
    await click('말로 시작하기');
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    await click('끝내기');
    expect(m.api.planAiMed).not.toHaveBeenCalled();
    expect(stage()).toBe('start');
  });
  it('연결이 끊기면 글로 이어가기 안내', async () => {
    m.api.createAiMedSession.mockResolvedValue({ ...sessionBase, mode: 'voice' });
    await mount();
    await click('말로 시작하기');
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    await act(async () => { m.live.last!.opts.onFail('closed'); });
    expect(container.textContent).toContain('연결이 끊겼어요');
    expect(button('글로 이어가기')).toBeTruthy();
  });
});

describe('SDD-338 홈 진입 카드 — 두 홈 모두', () => {
  // dev 는 VITE_UI_V2=true 라 D안 홈(ui-v2-home-page)을 쓴다. 기존 홈에만 넣으면 dev 에서 카드가 안 보인다.
  it.each([
    'src/pages/client/member-structure-home-page.tsx',
    'src/pages/client/ui-v2/ui-v2-home-page.tsx',
  ])('%s 에 AiMeditationHomeCard 가 있다', (file) => {
    const src = readFileSync(resolve(__dirname, '..', file), 'utf8');
    expect(src).toContain('<AiMeditationHomeCard />');
  });
});
