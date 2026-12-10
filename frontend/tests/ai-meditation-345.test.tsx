// @vitest-environment jsdom
// SDD-345 — 5~60분: 재생기(침묵 구간·대기·마무리 건너뛰기·URL 재발급)와 준비/재생 화면.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiMedSegment, AiMedSession } from '../src/lib/api/ai-meditation';
import { MeditationPlayer, type PlayerAudio, type PlayerState } from '../src/lib/ai-meditation/player';
import { SegmentLoader } from '../src/lib/ai-meditation/segment-loader';
import { PlayerScreen, PrepScreen } from '../src/pages/client/ai-meditation/screens-meditation';

vi.mock('../src/pages/client/ai-meditation/wave-canvas', () => ({ WaveCanvas: () => null }));

class FakeAudio implements PlayerAudio {
  src = ''; currentTime = 0; duration = 10; volume = 1; loop = false;
  onended: (() => void) | null = null; onerror: (() => void) | null = null;
  plays = 0;
  play() { this.plays += 1; return Promise.resolve(); }
  pause() {}
}

const seg = (index: number, over: Partial<AiMedSegment> = {}): AiMedSegment => ({
  index, text: `문장 ${index}`, pause_after_s: 5, audio_url: `u${index}`, duration_s: 10, state: 'ready', section: 'middle', ...over,
});
const pending = (index: number): AiMedSegment => seg(index, { audio_url: null, duration_s: null, state: 'pending', text: '' });

const loader = () => new SegmentLoader({
  fetchBlob: async () => new Blob(['a']),
  createUrl: () => 'blob:x', revokeUrl: () => {},
});
const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); };

function make(refresh?: () => Promise<{ segments: AiMedSegment[]; complete: boolean } | null>) {
  const audio = new FakeAudio();
  const bgm = { play: vi.fn(), pause: vi.fn() };
  const states: PlayerState[] = [];
  const p = new MeditationPlayer({ audio, bgm, loader: loader(), refreshSegments: refresh, onChange: (s) => states.push(s) });
  return { audio, bgm, p, states };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('QA345-FE 재생기', () => {
  it('침묵 구간은 음원 없이 쉼만큼 기다린 뒤 넘어간다', async () => {
    const { p, audio } = make();
    p.setSegments([seg(0, { pause_after_s: 0 }), seg(1, { state: 'silent', audio_url: null, duration_s: null, pause_after_s: 20 }), seg(2)], { complete: true, long: true });
    p.start(); await flush();
    audio.onended?.(); await flush();
    expect(p.getState().phase).toBe('resting');
    await vi.advanceTimersByTimeAsync(20_000); await flush();
    expect(p.getState().index).toBe(2);
    expect(audio.plays).toBe(2);
  });

  it('긴 명상은 기다리는 동안 배경음을 끄지 않고, 90초에 선택지를 내고, 300초에 마무리로 넘어간다', async () => {
    const { p, audio, bgm } = make();
    const segs = [seg(0, { pause_after_s: 0 }), pending(1), pending(2), seg(3, { section: 'closing' })];
    p.setSegments(segs, { complete: false, long: true });
    p.start(); await flush();
    audio.onended?.(); await flush();
    expect(p.getState().phase).toBe('waiting');
    expect(bgm.pause).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    p.setSegments(segs, { complete: false, long: true }); // 폴링 갱신이 대기 시계를 되돌리지 않는다
    expect(p.getState().waitingLong).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(p.getState().waitingLong).toBe(true);
    p.keepWaiting();
    expect(p.getState().waitingLong).toBe(false);
    await vi.advanceTimersByTimeAsync(210_000); await flush();
    expect(p.getState().index).toBe(3);
    expect(p.getState().listened).toBeLessThan(p.getState().elapsed); // 건너뛴 구간은 들은 시간에서 뺀다
  });

  it('10분 이하는 기존처럼 대기 중 배경음을 멈춘다', async () => {
    const { p, audio, bgm } = make();
    p.setSegments([seg(0, { pause_after_s: 0 }), pending(1)], { complete: false });
    p.start(); await flush();
    audio.onended?.(); await flush();
    expect(bgm.pause).toHaveBeenCalled();
  });

  it('생성이 실패하면(finishEarly) 마무리 구간으로 간다', async () => {
    const { p, audio } = make();
    p.setSegments([seg(0, { pause_after_s: 0 }), pending(1), seg(2, { section: 'closing' })], { complete: false, long: true });
    p.start(); await flush();
    p.finishEarly();
    expect(p.getState().index).toBe(0); // 듣던 문장은 끊지 않는다
    audio.onended?.(); await flush();
    expect(p.getState().index).toBe(2);
  });

  it('서명 URL 이 만료될 때가 되면 새로 받은 뒤 불러온다', async () => {
    const fresh = [seg(0, { pause_after_s: 600 }), seg(1, { pause_after_s: 0 }), seg(2, { audio_url: 'new2' })];
    const refresh = vi.fn(async () => ({ segments: fresh, complete: true }));
    const { p, audio } = make(refresh);
    p.setSegments([seg(0, { pause_after_s: 600 }), seg(1, { pause_after_s: 0 }), seg(2)], { complete: true, long: true, urlTtlSeconds: 600 });
    p.start(); await flush();
    audio.onended?.(); await vi.advanceTimersByTimeAsync(600_000); await flush();
    expect(p.getState().index).toBe(1);
    audio.onended?.(); await flush();
    expect(refresh).toHaveBeenCalled();
    expect(p.getState().index).toBe(2);
  });
});

let host: HTMLDivElement | null = null; let rootEl: Root | null = null;
function mount(el: ReturnType<typeof createElement>): HTMLElement {
  host = document.createElement('div'); document.body.append(host); rootEl = createRoot(host);
  act(() => rootEl!.render(el));
  return host;
}
afterEach(() => { if (rootEl) act(() => rootEl!.unmount()); host?.remove(); rootEl = null; host = null; });

const session = (over: Partial<AiMedSession> = {}): AiMedSession => ({
  id: 's', mode: 'text', status: 'preparing', started_at: '', turn_count: 1, summary: null,
  plan: { minutes: 30, title: '쉼' }, segments: [], segments_total: 46, segments_ready: 7, feeling: null, ...over,
});
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === text);

describe('QA345-FE 화면', () => {
  const prep = (s: AiMedSession, onChange = vi.fn()) => mount(createElement(PrepScreen, {
    session: s, canStart: false, busy: false, notice: null, onStart: vi.fn(), onChangeMinutes: onChange, onClose: vi.fn(),
  }));

  it('길이 선택지는 5~60분, 지금 길이는 눌림 표시', () => {
    const onChange = vi.fn();
    const el = prep(session(), onChange);
    for (const m of [5, 10, 20, 30, 45, 60]) expect(button(el, `${m}분`)).toBeTruthy();
    expect(button(el, '30분')!.getAttribute('aria-pressed')).toBe('true');
    act(() => button(el, '60분')!.click());
    expect(onChange).toHaveBeenCalledWith(60);
    act(() => button(el, '30분')!.click());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('7/46 준비');
  });

  it('60분 넘게 말했으면 알린다', () => {
    const el = prep(session({ plan: { minutes: 60, title: '쉼', requested_minutes: 90 } }));
    expect(el.textContent).toContain('한 번에 60분까지라 60분으로 만들었어요');
  });

  it('오래 기다리면 기다리기 · 마무리하고 끝내기', () => {
    const onFinishEarly = vi.fn(); const onKeepWaiting = vi.fn();
    const el = mount(createElement(PlayerScreen, {
      session: session({ segments: [seg(0)] }), getLevel: () => 0, onToggle: vi.fn(), onSkip: vi.fn(), onClose: vi.fn(),
      onFinishEarly, onKeepWaiting,
      state: { index: 0, phase: 'waiting', elapsed: 0, total: 100, failure: null, recovering: false, needsGesture: false, waitingLong: true, listened: 0 },
    }));
    act(() => button(el, '기다리기')!.click());
    act(() => button(el, '마무리하고 끝내기')!.click());
    expect(onKeepWaiting).toHaveBeenCalled();
    expect(onFinishEarly).toHaveBeenCalled();
  });
});
