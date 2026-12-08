// @vitest-environment jsdom
// SDD-342 — 글 대화: 그래픽은 배경, 대화 영역 확대, 제안 카드는 목록 밖. ID: QA342-NN.
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/pages/client/ai-meditation/wave-canvas', () => ({ WaveCanvas: () => null }));
import { TextScreen } from '../src/pages/client/ai-meditation/screens-talk';

const css = readFileSync('src/pages/client/ai-meditation/ai-meditation.css', 'utf8');
const rule = (sel: string): string => {
  const i = css.indexOf(sel);
  expect(i, sel).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf('}', i) + 1);
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => { if (root) act(() => root!.unmount()); host?.remove(); root = null; host = null; });

function render(suggest: boolean): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const messages = [{ id: 1, role: 'ai' as const, text: '오늘 어땠어요?' }, { id: 2, role: 'me' as const, text: '피곤해요' }];
  act(() => {
    root!.render(createElement(TextScreen, { messages, sending: false, suggest, notice: null, busy: false, onSend: vi.fn(), onPlan: vi.fn(), onClose: vi.fn() }));
  });
  return host;
}

const lum = (hex: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

describe('QA342 글 대화 가림 수정', () => {
  it('V1 제안 카드는 말풍선 목록 밖', () => {
    const h = render(true);
    const ready = h.querySelector('.aim-ready');
    expect(ready).not.toBeNull();
    expect(ready!.closest('.aim-thread')).toBeNull();
    expect(ready!.parentElement?.classList.contains('aim-read--thread')).toBe(true);
  });
  it('V1b 제안이 없으면 카드도 없다', () => { expect(render(false).querySelector('.aim-ready')).toBeNull(); });
  it('V2 대화 영역에 text 변형', () => { expect(render(false).querySelector('.aim-lower')?.classList.contains('aim-lower--text')).toBe(true); });
  it('V3 대화 영역은 물결 높이에 의존하지 않고, scrim 은 물결 위·대화 아래', () => {
    const lower = rule('.aim-lower--text{');
    expect(lower).toContain('top:68px');
    expect(lower).not.toContain('--aim-gh');
    const z = (r: string): number => Number(/z-index:(\d+)/.exec(r)![1]);
    expect(z(rule('canvas.aim-pf{'))).toBeLessThan(z(rule('.aim-scrim--text{')));
    expect(z(rule('.aim-scrim--text{'))).toBeLessThan(z(lower));
  });
  it('V4 위쪽 페이드 + 말풍선 거의 불투명', () => {
    expect(rule('.aim-lower--text .aim-thread{')).toContain('mask-image');
    expect(rule('.aim-root .aim-msg--ai{')).toContain('#29353ef7');
    expect(rule('.aim-root .aim-msg--me{')).toContain('#44354cf7');
  });
  it('V5 글자 대비 4.5:1 이상', () => {
    expect(ratio('#29353e', '#ede6f2')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('#44354c', '#faf7fc')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('#f5edfc', '#5f0080')).toBeGreaterThanOrEqual(4.5);
  });
});
