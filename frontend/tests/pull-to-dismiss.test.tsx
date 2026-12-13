// @vitest-environment jsdom
// [FIX] 모바일 리포트 시트 pull-to-dismiss — 순수 로직 + 훅 단위 테스트
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PULL_DISMISS, canStartPull, classifyMove, resolveRelease } from '../src/lib/pull-to-dismiss';
import { usePullToDismiss } from '../src/hooks/use-pull-to-dismiss';

describe('canStartPull — 시작 자격', () => {
  it('scrollTop 0 이고 모멘텀이 끝났으면 true', () => expect(canStartPull({ scrollTop: 0, msSinceScroll: 500 })).toBe(true));
  it('scrollTop>0 이면 false', () => expect(canStartPull({ scrollTop: 1, msSinceScroll: 500 })).toBe(false));
  it('음수(고무줄) scrollTop 도 맨 위로 본다', () => expect(canStartPull({ scrollTop: -3, msSinceScroll: 500 })).toBe(true));
  it('직전 120ms 내 스크롤이 있었으면 false(모멘텀)', () => expect(canStartPull({ scrollTop: 0, msSinceScroll: PULL_DISMISS.momentumGuardMs - 1 })).toBe(false));
  it('스크롤 이력이 없으면(Infinity) true', () => expect(canStartPull({ scrollTop: 0, msSinceScroll: Infinity })).toBe(true));
});

describe('classifyMove — 방향 판정', () => {
  it('슬롭 이내는 pending', () => expect(classifyMove({ dx: 2, dy: PULL_DISMISS.slop - 1 })).toBe('pending'));
  it('아래로 세로 우세면 pull', () => expect(classifyMove({ dx: 3, dy: 20 })).toBe('pull'));
  it('위로 끌면 abort(일반 스크롤)', () => expect(classifyMove({ dx: 0, dy: -20 })).toBe('abort'));
  it('가로 우세면 abort', () => expect(classifyMove({ dx: 30, dy: 12 })).toBe('abort'));
});

describe('resolveRelease — 해제 판정', () => {
  const height = 800;
  it('높이 22% 이상이면 닫힘', () => expect(resolveRelease({ dy: 176, velocity: 0, height })).toBe('dismiss'));
  it('22% 미만 느리면 복귀', () => expect(resolveRelease({ dy: 175, velocity: 0.1, height })).toBe('restore'));
  it('빠른 플릭(≥0.6px/ms, ≥48px)이면 닫힘', () => expect(resolveRelease({ dy: 60, velocity: 0.8, height })).toBe('dismiss'));
  it('빠르지만 48px 미만이면 복귀', () => expect(resolveRelease({ dy: 30, velocity: 2, height })).toBe('restore'));
  it('위로 튕기는 속도(음수)는 복귀', () => expect(resolveRelease({ dy: 100, velocity: -1, height })).toBe('restore'));
});

// ── 훅 ──
let container: HTMLDivElement; let root: Root;
const onDismiss = vi.fn();
function Sheet() {
  const sheetRef = useRef<HTMLDivElement>(null); const scrollRef = useRef<HTMLDivElement>(null);
  usePullToDismiss({ sheetRef, scrollRef, onDismiss });
  return <div ref={sheetRef} data-testid="sheet"><div ref={scrollRef} data-testid="scroll"><p data-testid="body">내용</p></div></div>;
}
function touch(type: string, target: Element, x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const t = { clientX: x, clientY: y, identifier: 1, target };
  Object.assign(ev, { touches: type === 'touchend' ? [] : [t], changedTouches: [t] });
  act(() => { target.dispatchEvent(ev); });
  return ev;
}
function mockMedia(mobile: boolean, reduce = false) {
  window.matchMedia = ((q: string) => ({ matches: q.includes('max-width') ? mobile : q.includes('reduce') ? reduce : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
}
beforeEach(() => {
  vi.useFakeTimers(); onDismiss.mockReset(); mockMedia(true);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  act(() => { root.render(<Sheet />); });
  const sheet = container.querySelector<HTMLElement>('[data-testid=sheet]')!;
  Object.defineProperty(sheet, 'offsetHeight', { value: 800, configurable: true });
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

describe('usePullToDismiss 훅', () => {
  const body = () => container.querySelector('[data-testid=body]')!;
  const sheet = () => container.querySelector<HTMLElement>('[data-testid=sheet]')!;
  const drag = (y1: number, steps = 6) => { touch('touchstart', body(), 100, 100); for (let i = 1; i <= steps; i += 1) { vi.advanceTimersByTime(16); touch('touchmove', body(), 100, 100 + (y1 * i) / steps); } return touch('touchend', body(), 100, 100 + y1); };

  it('맨 위에서 22% 넘게 끌고 놓으면 현재 위치를 유지하며 즉시 닫기를 요청한다', () => {
    vi.advanceTimersByTime(1000); drag(300);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(sheet().style.transform).toBe('translateY(300px)');
  });
  it('끄는 동안 시트가 손가락을 따라 내려간다', () => {
    vi.advanceTimersByTime(1000); touch('touchstart', body(), 100, 100); touch('touchmove', body(), 100, 160);
    expect(sheet().style.transform).toBe('translateY(60px)');
  });
  it('미달이면 원위치로 복귀하고 닫히지 않는다', () => {
    vi.advanceTimersByTime(1000); touch('touchstart', body(), 100, 100); vi.advanceTimersByTime(400); touch('touchmove', body(), 100, 140); touch('touchmove', body(), 100, 150);
    vi.advanceTimersByTime(400); touch('touchend', body(), 100, 150); vi.advanceTimersByTime(500);
    expect(onDismiss).not.toHaveBeenCalled(); expect(sheet().style.transform).toBe('');
  });
  it('scrollTop>0 에서 시작하면 개입하지 않는다', () => {
    vi.advanceTimersByTime(1000); container.querySelector<HTMLElement>('[data-testid=scroll]')!.scrollTop = 40;
    const ev = drag(400); vi.advanceTimersByTime(500);
    expect(onDismiss).not.toHaveBeenCalled(); expect(sheet().style.transform).toBe(''); expect(ev.defaultPrevented).toBe(false);
  });
  it('모멘텀 직후(스크롤 이벤트 120ms 내)에는 개입하지 않는다', () => {
    vi.advanceTimersByTime(1000); act(() => { container.querySelector('[data-testid=scroll]')!.dispatchEvent(new Event('scroll')); });
    vi.advanceTimersByTime(50); drag(400); vi.advanceTimersByTime(500);
    expect(onDismiss).not.toHaveBeenCalled();
  });
  it('모바일 폭이 아니면 동작하지 않는다(데스크톱 무변경)', () => {
    act(() => root.unmount()); mockMedia(false); root = createRoot(container); act(() => { root.render(<Sheet />); });
    vi.advanceTimersByTime(1000); drag(400); vi.advanceTimersByTime(500);
    expect(onDismiss).not.toHaveBeenCalled(); expect(sheet().style.transform).toBe('');
  });
  it('prefers-reduced-motion 이면 트랜지션 없이 즉시 닫는다', () => {
    act(() => root.unmount()); mockMedia(true, true); root = createRoot(container); act(() => { root.render(<Sheet />); });
    vi.advanceTimersByTime(1000); drag(300);
    expect(onDismiss).toHaveBeenCalledTimes(1); expect(sheet().style.transition).toBe('none');
  });
});
