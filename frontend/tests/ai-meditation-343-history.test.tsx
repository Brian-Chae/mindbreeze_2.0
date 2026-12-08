// @vitest-environment jsdom
// SDD-343 — 내 명상 기록: 순수 함수 · 패널/상세/마침 화면 · 페이지 흐름(다시 듣기·삭제). ID: QA343-FE-NN (verify.md F1~F8).
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiMedHistoryItem, AiMedSession } from '../src/lib/api/ai-meditation';
import { flowReducer, initialFlow } from '../src/lib/ai-meditation/flow';
import { daypartOf, formatHistoryWhen, historyNarrative, isReplayable } from '../src/lib/ai-meditation/history';

const m = vi.hoisted(() => ({
  api: {
    getAiMedStatus: vi.fn(), agreeAiMed: vi.fn(), createAiMedSession: vi.fn(), postAiMedMessage: vi.fn(),
    planAiMed: vi.fn(), getAiMedSession: vi.fn(), finishAiMed: vi.fn(), getAiMedLiveToken: vi.fn(), postAiMedUtterances: vi.fn(),
    listAiMedHistory: vi.fn(), deleteAiMed: vi.fn(),
  },
}));
vi.mock('../src/lib/api/ai-meditation', async (original) => ({ ...(await original<object>()), ...m.api }));
vi.mock('../src/pages/client/ai-meditation/wave-canvas', () => ({ WaveCanvas: () => null }));
vi.mock('../src/lib/ai-meditation/mic-capture', () => ({ MicCapture: class { open() { return Promise.resolve(); } stop() {} setMuted() {} getLevel = () => 0; start() { return Promise.resolve(); } } }));
vi.mock('../src/lib/ai-meditation/pcm-player', () => ({ PcmPlayer: class { resume() {} close() {} clear() {} enqueue() {} isPlaying = false; getLevel = () => 0; onActiveChange = null; } }));

import { ApiError } from '../src/lib/api/client';
import { useAuthStore } from '../src/stores/authStore';
import type { User } from '../src/lib/api/auth';
import AiMeditationPage from '../src/pages/client/ai-meditation/ai-meditation-page';
import { HistoryDetailSheet, HistoryPanelBody, ReplayDoneScreen, UNPLAYABLE_TEXT, type HistoryView } from '../src/pages/client/ai-meditation/history-ui';
import { PrepScreen } from '../src/pages/client/ai-meditation/screens-meditation';

const FORBIDDEN = ['점수', '등급', '스트레스', '우울', '진단', '치료', '위험', '보장', '완치'];

const item = (n: number, over: Partial<AiMedHistoryItem> = {}): AiMedHistoryItem => ({
  id: `h${n}`, started_at: new Date(2026, 11, 7 - n, 20, 10).toISOString(), minutes: n % 2 ? 5 : 10,
  title: `명상 ${n}`, line: `그날 이야기 ${n}`, tags: ['호흡', '몸 살피기'], ...over,
});

describe('QA343-FE-01 순수 함수', () => {
  it('시간대 구분', () => {
    expect([4, 5, 10, 11, 16, 17, 20, 21, 23].map(daypartOf)).toEqual(['밤', '아침', '아침', '낮', '낮', '저녁', '저녁', '밤', '밤']);
  });
  it('날짜 표기', () => {
    expect(formatHistoryWhen(new Date(2026, 11, 7, 20, 5).toISOString())).toBe('12/7 (월) 저녁');
    expect(formatHistoryWhen('이상한 값')).toBe('');
  });
  it('서사 한 줄은 이번 달 3건 이상일 때만, 점수 없이', () => {
    const now = new Date(2026, 11, 8, 12);
    expect(historyNarrative([item(1), item(2)], now)).toBeNull();
    const text = historyNarrative([item(1), item(2), item(3), item(4)], now)!;
    expect(text).toContain('이번 달 4번');
    expect(text).toContain('평균 8분'); // (5+10+5+10)/4 = 7.5 → 8
    expect(text).toContain('저녁에 자주 찾았어요');
    for (const w of FORBIDDEN) expect(text).not.toContain(w);
  });
  it('지난 달 기록은 이번 달 횟수에 세지 않는다', () => {
    const now = new Date(2027, 0, 5, 12);
    expect(historyNarrative([item(1), item(2), item(3)], now)).toBeNull();
  });
  it('재생 가능 판정: 모든 구간에 audio_url', () => {
    const seg = (url: string | null) => ({ index: 0, text: 't', pause_after_s: 0, audio_url: url, duration_s: 1 });
    expect(isReplayable({ segments: [seg('u'), seg('v')] })).toBe(true);
    expect(isReplayable({ segments: [seg('u'), seg(null)] })).toBe(false);
    expect(isReplayable({ segments: [] })).toBe(false);
  });
  it('REPLAY 는 새로 만들지 않고 준비 화면으로', () => {
    expect(flowReducer(initialFlow, { type: 'REPLAY' }).stage).toBe('preparing');
  });
});

// ── 화면 조각 ─────────────────────────────────────────
let host: HTMLDivElement | null = null; let rootEl: Root | null = null;
function mountEl(el: ReturnType<typeof createElement>): HTMLElement {
  host = document.createElement('div'); document.body.append(host); rootEl = createRoot(host);
  act(() => rootEl!.render(el));
  return host;
}
afterEach(() => { if (rootEl) act(() => rootEl!.unmount()); host?.remove(); rootEl = null; host = null; });

const view = (over: Partial<HistoryView> = {}): HistoryView => ({
  status: 'ready', items: [item(1), item(2), item(3)], hasMore: false, busyId: null, unplayable: new Set(),
  onReplay: vi.fn(), onOpen: vi.fn(), onRetry: vi.fn(), onMore: vi.fn(), ...over,
});

describe('QA343-FE-02 패널(F1·F2·F3·F7·F8)', () => {
  it('F1 기록이 있으면 항목마다 날짜·제목·길이·한 줄·태그·다시 듣기', () => {
    const v = view();
    const h = mountEl(createElement(HistoryPanelBody, { view: v, freeLeft: 5 }));
    expect(h.querySelector('h2')?.textContent).toBe('내 명상 기록');
    expect(h.querySelectorAll('[data-testid="aim-hist-card"]')).toHaveLength(3);
    const first = h.querySelector('[data-testid="aim-hist-card"]')!;
    expect(first.textContent).toContain('명상 1');
    expect(first.textContent).toContain('5분');
    expect(first.textContent).toContain('그날 이야기 1');
    expect(first.textContent).toContain('호흡');
    (first.querySelector('.aim-hist-play') as HTMLButtonElement).click();
    expect(v.onReplay).toHaveBeenCalledWith('h1');
    (first.querySelector('.aim-hist-open') as HTMLButtonElement).click();
    expect(v.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'h1' }));
    expect(h.textContent).toContain('총 3번');
    expect(h.textContent).toContain('무료 명상 5회 남음');
  });
  it('F1b 처음엔 5개만, 전체 기록 보기를 누르면 모두', () => {
    const items = Array.from({ length: 8 }, (_, i) => item(i + 1));
    const h = mountEl(createElement(HistoryPanelBody, { view: view({ items }) }));
    expect(h.querySelectorAll('[data-testid="aim-hist-card"]')).toHaveLength(5);
    act(() => { (h.querySelector('.aim-hist-all') as HTMLButtonElement).click(); });
    expect(h.querySelectorAll('[data-testid="aim-hist-card"]')).toHaveLength(8);
  });
  it('F1c 서버에 더 있으면 전체 보기 때 더 불러온다', () => {
    const v = view({ items: [item(1)], hasMore: true });
    const h = mountEl(createElement(HistoryPanelBody, { view: v }));
    act(() => { (h.querySelector('.aim-hist-all') as HTMLButtonElement).click(); });
    expect(v.onMore).toHaveBeenCalledTimes(1);
  });
  it('F2 기록 0건 — 첫 이용 안내, 고정 명상 구성 문구 없음', () => {
    const h = mountEl(createElement(HistoryPanelBody, { view: view({ items: [] }) }));
    expect(h.textContent).toContain('아직 기록이 없어요');
    expect(h.textContent).not.toContain('호흡 안정');
    expect(h.querySelector('[data-testid="aim-hist-card"]')).toBeNull();
  });
  it('F3 목록 실패 — 안내와 다시 시도', () => {
    const v = view({ status: 'error', items: [] });
    const h = mountEl(createElement(HistoryPanelBody, { view: v }));
    expect(h.querySelector('[role="alert"]')?.textContent).toContain('기록을 불러오지 못했어요');
    act(() => { (h.querySelector('.aim-ghost') as HTMLButtonElement).click(); });
    expect(v.onRetry).toHaveBeenCalled();
  });
  it('F7 재생 불가 항목 — 문구, 다시 듣기 버튼 없음', () => {
    const h = mountEl(createElement(HistoryPanelBody, { view: view({ unplayable: new Set(['h2']) }) }));
    const cards = h.querySelectorAll('[data-testid="aim-hist-card"]');
    expect(cards[1].textContent).toContain(UNPLAYABLE_TEXT);
    expect(cards[1].querySelector('.aim-hist-play')).toBeNull();
    expect(cards[0].querySelector('.aim-hist-play')).not.toBeNull();
  });
  it('F1d 다시 듣기 준비 중에는 모든 다시 듣기 버튼이 잠긴다(중복 요청 방지)', () => {
    const h = mountEl(createElement(HistoryPanelBody, { view: view({ busyId: 'h1' }) }));
    const plays = [...h.querySelectorAll<HTMLButtonElement>('.aim-hist-play')];
    expect(plays.every((b) => b.disabled)).toBe(true);
    expect(plays[0].textContent).toContain('불러오는 중');
  });
  it('F8 화면 문구에 금지어 없음', () => {
    const texts = [
      mountEl(createElement(HistoryPanelBody, { view: view(), freeLeft: 3 })).textContent,
    ];
    act(() => rootEl!.unmount()); host!.remove();
    texts.push(mountEl(createElement(HistoryPanelBody, { view: view({ items: [] }) })).textContent);
    act(() => rootEl!.unmount()); host!.remove();
    texts.push(mountEl(createElement(HistoryDetailSheet, { item: item(1), busy: false, unplayable: false, error: null, onReplay: vi.fn(), onDelete: vi.fn(), onClose: vi.fn() })).textContent);
    for (const t of texts) for (const w of FORBIDDEN) expect(t, w).not.toContain(w);
  });
});

describe('QA343-FE-03 상세 시트·마침·준비', () => {
  it('삭제는 확인 1회 뒤에만 호출된다', () => {
    const onDelete = vi.fn();
    const h = mountEl(createElement(HistoryDetailSheet, { item: item(1), busy: false, unplayable: false, error: null, onReplay: vi.fn(), onDelete, onClose: vi.fn() }));
    act(() => { (h.querySelector('.aim-hist-danger') as HTMLButtonElement).click(); });
    expect(onDelete).not.toHaveBeenCalled();
    expect(h.querySelector('[role="alertdialog"]')?.textContent).toContain('되돌릴 수 없어요');
    act(() => { [...h.querySelectorAll('button')].find((b) => b.textContent === '취소')!.click(); });
    expect(h.querySelector('[role="alertdialog"]')).toBeNull();
    act(() => { (h.querySelector('.aim-hist-danger') as HTMLButtonElement).click(); });
    act(() => { [...h.querySelectorAll('button')].find((b) => b.textContent === '지우기')!.click(); });
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
  it('Esc 로 닫고, 재생 불가면 다시 듣기 버튼이 없다', () => {
    const onClose = vi.fn();
    const h = mountEl(createElement(HistoryDetailSheet, { item: item(1), busy: false, unplayable: true, error: '오류 안내', onReplay: vi.fn(), onDelete: vi.fn(), onClose }));
    expect(h.querySelector('.aim-cta')).toBeNull();
    expect(h.textContent).toContain(UNPLAYABLE_TEXT);
    expect(h.querySelector('[role="alert"]')?.textContent).toBe('오류 안내');
    act(() => { h.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(onClose).toHaveBeenCalled();
  });
  it('F5 다시 듣기 마침 화면에는 소감 입력이 없고 세 갈래만 있다', () => {
    const fns = { onAgain: vi.fn(), onNew: vi.fn(), onHome: vi.fn() };
    const h = mountEl(createElement(ReplayDoneScreen, { title: '머리를 비우는 시간', ...fns }));
    expect(h.textContent).toContain('다시 들었어요');
    expect(h.querySelector('input,textarea')).toBeNull();
    expect(h.textContent).not.toContain('지금은 어때요');
    const click = (t: string) => act(() => { [...h.querySelectorAll('button')].find((b) => b.textContent?.includes(t))!.click(); });
    click('다시 듣기'); click('새 명상 시작'); click('홈으로');
    expect(fns.onAgain).toHaveBeenCalled(); expect(fns.onNew).toHaveBeenCalled(); expect(fns.onHome).toHaveBeenCalled();
  });
  it('F4 준비 화면(replay): 문구가 바뀌고 길이 변경 버튼이 없다', () => {
    const session: AiMedSession = {
      id: 's', mode: 'text', status: 'done', started_at: '', turn_count: 3, summary: { tags: ['호흡'], line: 'x', technique: 'breath' },
      plan: { minutes: 10, title: '저장된 명상' }, segments: [{ index: 0, text: 't', pause_after_s: 0, audio_url: 'u', duration_s: 1 }],
      segments_total: 1, segments_ready: 1, feeling: null,
    };
    const props = { session, canStart: true, busy: false, notice: null, onStart: vi.fn(), onChangeMinutes: vi.fn(), onClose: vi.fn() };
    const h = mountEl(createElement(PrepScreen, { ...props, replay: true }));
    expect(h.textContent).toContain('다시 듣는 명상');
    expect(h.textContent).not.toContain('만들고 있어요');
    expect(h.textContent).not.toContain('5분으로 줄이기');
    act(() => rootEl!.unmount()); host!.remove();
    const h2 = mountEl(createElement(PrepScreen, props));
    expect(h2.textContent).toContain('오늘 이야기로 명상을 만들고 있어요');
    expect(h2.textContent).toContain('5분으로 줄이기');
  });
});

// ── 페이지 흐름 ─────────────────────────────────────────
class StubAudio {
  private source = '';
  get src(): string { return this.source; }
  set src(v: string) { this.source = v; queueMicrotask(() => this.oncanplay?.()); }
  oncanplay: (() => void) | null = null; onloadedmetadata: (() => void) | null = null; preload = '';
  currentTime = 0; duration = 5; volume = 1; loop = false; onended: (() => void) | null = null; onerror: (() => void) | null = null;
  removeAttribute() { this.source = ''; } load() {}
  play() { queueMicrotask(() => this.onended?.()); return Promise.resolve(); }
  pause() {}
}
const saved: AiMedSession = {
  id: 'h1', mode: 'text', status: 'done', started_at: '', turn_count: 4, generation: 1,
  summary: { tags: ['호흡'], line: '그날 이야기 1', technique: 'breath' },
  plan: { minutes: 5, title: '명상 1' },
  segments: [{ index: 0, text: '편안하게 숨을 쉬어 봅니다.', pause_after_s: 0, audio_url: 'https://a/0.mp3', duration_s: 5 }],
  segments_total: 1, segments_ready: 1, feeling: null,
};
let container: HTMLDivElement; let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const stage = () => container.querySelector('[data-testid="ai-meditation-page"]')?.getAttribute('data-stage');
function btn(text: string, scope: ParentNode = container): HTMLButtonElement {
  const b = [...scope.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`버튼 없음: ${text}`);
  return b as HTMLButtonElement;
}
async function click(el: HTMLElement) { await act(async () => { el.click(); }); await flush(); }
async function mount() {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/app/ai'] }, createElement(Routes, null,
    createElement(Route, { path: '/app/ai', element: createElement(AiMeditationPage) }),
    createElement(Route, { path: '/app', element: createElement('p', null, '회원 홈') })))));
  await flush();
}

describe('QA343-FE-04 페이지 흐름', () => {
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    vi.stubGlobal('Audio', StubAudio);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(['x']) })));
    URL.createObjectURL = vi.fn(() => 'blob:fake'); URL.revokeObjectURL = vi.fn();
    m.api.getAiMedStatus.mockResolvedValue({ consented: true, free_total: 3, free_used: 1, free_left: 2 });
    m.api.listAiMedHistory.mockResolvedValue({ items: [item(1), item(2)], next_cursor: null });
    m.api.getAiMedSession.mockResolvedValue(saved);
    m.api.deleteAiMed.mockResolvedValue({ deleted: true });
    useAuthStore.setState({ user: { id: 'u', role: 'client', name: '지은' } as User, isAuthenticated: true, isInitialized: true });
    container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

  it('시작 화면 패널에 내 명상 기록이 보인다', async () => {
    await mount();
    expect(stage()).toBe('start');
    const panel = container.querySelector('[data-testid="aim-panel"]')!;
    expect(panel.getAttribute('aria-label')).toBe('내 명상 기록');
    expect(panel.querySelectorAll('[data-testid="aim-hist-card"]')).toHaveLength(2);
    expect(panel.textContent).not.toContain('명상 구성');
  });

  it('F4 다시 듣기: 세션을 만들지도 plan 을 부르지도 않고 저장된 세션으로 준비 화면', async () => {
    await mount();
    await click(container.querySelector('[data-testid="aim-hist-card"] .aim-hist-play') as HTMLElement);
    expect(m.api.getAiMedSession).toHaveBeenCalledWith('h1');
    expect(m.api.createAiMedSession).not.toHaveBeenCalled();
    expect(m.api.planAiMed).not.toHaveBeenCalled();
    expect(stage()).toBe('preparing');
    expect(container.textContent).toContain('다시 듣는 명상');
    expect(container.textContent).not.toContain('5분으로 줄이기');
    expect(container.textContent).not.toContain('10분으로 늘리기');
  });

  it('F5 끝까지 들으면 소감 없이 다시 듣기 마침 화면, finish 호출 없음', async () => {
    await mount();
    await click(container.querySelector('[data-testid="aim-hist-card"] .aim-hist-play') as HTMLElement);
    await click(btn('명상 시작'));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(stage()).toBe('done');
    expect(container.textContent).toContain('다시 들었어요');
    expect(container.textContent).not.toContain('지금은 어때요');
    expect(m.api.finishAiMed).not.toHaveBeenCalled();
    await click(btn('새 명상 시작'));
    expect(stage()).toBe('start');
    expect(m.api.listAiMedHistory).toHaveBeenCalledTimes(2); // 시작 화면으로 돌아오면 목록을 다시 읽는다
  });

  it('일부 구간 오디오가 없으면 재생 불가로 표시하고 화면을 넘기지 않는다', async () => {
    m.api.getAiMedSession.mockResolvedValue({ ...saved, segments: [{ ...saved.segments[0], audio_url: null }] });
    await mount();
    await click(container.querySelector('[data-testid="aim-hist-card"] .aim-hist-play') as HTMLElement);
    expect(stage()).toBe('start');
    expect(container.querySelector('[data-testid="aim-hist-card"]')!.textContent).toContain(UNPLAYABLE_TEXT);
  });

  it('F6 삭제: 상세 시트에서 확인 후 deleteAiMed → 목록에서 사라짐', async () => {
    await mount();
    await click(container.querySelector('[data-testid="aim-hist-card"] .aim-hist-open') as HTMLElement);
    const sheet = document.querySelector('[data-testid="aim-hist-sheet"]') ?? container.querySelector('[data-testid="aim-hist-sheet"]')!;
    expect(sheet).not.toBeNull();
    await click(btn('삭제', sheet));
    expect(m.api.deleteAiMed).not.toHaveBeenCalled();
    await click(btn('지우기', sheet));
    expect(m.api.deleteAiMed).toHaveBeenCalledWith('h1');
    expect(container.querySelector('[data-testid="aim-hist-sheet"]')).toBeNull();
    const titles = [...container.querySelectorAll('[data-testid="aim-hist-card"] strong')].map((e) => e.textContent);
    expect(titles).toEqual(['명상 2']);
  });

  it('F6b 삭제가 실패하면 항목을 지키고 안내한다', async () => {
    m.api.deleteAiMed.mockRejectedValue(new ApiError(502, 'x', { detail: { code: 'AI_MED_DELETE_FAILED', message: 'x' } }));
    await mount();
    await click(container.querySelector('[data-testid="aim-hist-card"] .aim-hist-open') as HTMLElement);
    const sheet = container.querySelector('[data-testid="aim-hist-sheet"]')!;
    await click(btn('삭제', sheet));
    await click(btn('지우기', sheet));
    expect(container.querySelector('[data-testid="aim-hist-sheet"] [role="alert"]')?.textContent).toContain('삭제하지 못했어요');
    expect(container.querySelectorAll('[data-testid="aim-hist-card"]')).toHaveLength(2);
  });

  it('F3 목록 호출이 실패해도 시작 화면은 정상, 다시 시도하면 불러온다', async () => {
    m.api.listAiMedHistory.mockRejectedValueOnce(new Error('network'));
    await mount();
    expect(stage()).toBe('start');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('기록을 불러오지 못했어요');
    expect(container.textContent).toContain('말로 시작하기');
    await click(btn('다시 시도'));
    expect(container.querySelectorAll('[data-testid="aim-hist-card"]')).toHaveLength(2);
  });
});
