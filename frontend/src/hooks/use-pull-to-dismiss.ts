// 바텀시트 pull-to-dismiss: 스크롤이 맨 위인 상태에서 시작한 아래 드래그만 시트를 끌어내려 닫는다.
// 모바일 폭(<768px)에서만 동작하며 transform 을 직접 갱신한다(리렌더 없음).
import { useEffect, useRef, type RefObject } from 'react';
import { PULL_DISMISS, canStartPull, classifyMove, resolveRelease } from '../lib/pull-to-dismiss';

interface Options {
  sheetRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  enabled?: boolean;
}

type Phase = 'idle' | 'pending' | 'pulling' | 'ignored';
interface Sample { t: number; y: number }

/** 시작 지점부터 스크롤 컨테이너까지 가로 스크롤 영역·제외 표식이 있으면 true. */
function startsInsideIgnored(target: EventTarget | null, boundary: HTMLElement): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== boundary.parentElement) {
    if (node instanceof HTMLElement) {
      if (node.hasAttribute('data-pull-dismiss-ignore')) return true;
      if (node.scrollWidth > node.clientWidth + 1) {
        const overflowX = getComputedStyle(node).overflowX;
        if (overflowX === 'auto' || overflowX === 'scroll') return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

export function usePullToDismiss({ sheetRef, scrollRef, onDismiss, enabled = true }: Options): void {
  const dismissRef = useRef(onDismiss);
  useEffect(() => { dismissRef.current = onDismiss; }, [onDismiss]);

  useEffect(() => {
    const sheet = sheetRef.current;
    const scroller = scrollRef.current;
    if (!enabled || !sheet || !scroller || typeof window === 'undefined') return undefined;

    let phase: Phase = 'idle';
    let startX = 0; let startY = 0; let offset = 0;
    let samples: Sample[] = [];
    let lastScrollAt = Number.NEGATIVE_INFINITY;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isMobile = () => typeof window.matchMedia !== 'function' || window.matchMedia(PULL_DISMISS.mobileQuery).matches;
    const reduceMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clearTimer = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
    const reset = () => { sheet.style.transform = ''; sheet.style.transition = ''; sheet.style.willChange = ''; };

    const onScroll = () => { lastScrollAt = Date.now(); };
    const onStart = (event: TouchEvent) => {
      clearTimer();
      phase = 'idle';
      if (event.touches.length !== 1 || !isMobile()) return;
      const inScroller = event.target instanceof Node && scroller.contains(event.target);
      const scrollTop = inScroller ? scroller.scrollTop : 0;
      if (!canStartPull({ scrollTop, msSinceScroll: Date.now() - lastScrollAt })) { phase = 'ignored'; return; }
      if (inScroller && startsInsideIgnored(event.target, scroller)) { phase = 'ignored'; return; }
      const touch = event.touches[0];
      startX = touch.clientX; startY = touch.clientY; offset = 0;
      samples = [{ t: Date.now(), y: touch.clientY }];
      phase = 'pending';
      reset();
    };
    const onMove = (event: TouchEvent) => {
      if (phase !== 'pending' && phase !== 'pulling') return;
      const touch = event.touches[0];
      if (!touch) return;
      const dx = touch.clientX - startX; const dy = touch.clientY - startY;
      if (phase === 'pending') {
        const decision = classifyMove({ dx, dy });
        if (decision === 'abort') { phase = 'ignored'; return; }
        if (decision === 'pending') return;
        phase = 'pulling';
        sheet.style.willChange = 'transform';
        sheet.style.transition = 'none';
      }
      if (event.cancelable) event.preventDefault();
      offset = Math.max(0, dy);
      const now = Date.now();
      samples = samples.filter((s) => now - s.t <= 100).concat({ t: now, y: touch.clientY });
      sheet.style.transform = `translateY(${offset}px)`;
    };
    const onEnd = () => {
      if (phase !== 'pulling') { phase = 'idle'; return; }
      phase = 'idle';
      const now = Date.now();
      const recent = samples.filter((s) => now - s.t <= 100);
      const first = recent[0]; const last = recent[recent.length - 1];
      const velocity = first && last && last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0;
      const height = sheet.offsetHeight || window.innerHeight;
      const decision = resolveRelease({ dy: offset, velocity, height });
      const instant = reduceMotion();
      if (decision === 'dismiss') {
        if (instant) { sheet.style.transition = 'none'; dismissRef.current(); return; }
        sheet.style.transition = `transform ${PULL_DISMISS.transitionMs}ms ease-out`;
        sheet.style.transform = `translateY(${height}px)`;
        timer = setTimeout(() => { timer = undefined; dismissRef.current(); }, PULL_DISMISS.transitionMs);
        return;
      }
      if (instant) { reset(); return; }
      sheet.style.transition = `transform ${PULL_DISMISS.transitionMs}ms ease-out`;
      sheet.style.transform = 'translateY(0px)';
      timer = setTimeout(() => { timer = undefined; reset(); }, PULL_DISMISS.transitionMs);
    };

    scroller.addEventListener('scroll', onScroll, { passive: true });
    sheet.addEventListener('touchstart', onStart, { passive: true });
    sheet.addEventListener('touchmove', onMove, { passive: false });
    sheet.addEventListener('touchend', onEnd, { passive: true });
    sheet.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      clearTimer();
      scroller.removeEventListener('scroll', onScroll);
      sheet.removeEventListener('touchstart', onStart);
      sheet.removeEventListener('touchmove', onMove);
      sheet.removeEventListener('touchend', onEnd);
      sheet.removeEventListener('touchcancel', onEnd);
      reset();
    };
  }, [sheetRef, scrollRef, enabled]);
}
