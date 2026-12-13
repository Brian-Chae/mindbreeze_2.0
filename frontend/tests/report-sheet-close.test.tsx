// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UiV2ReportSheet } from '../src/components/ui-v2/ui-v2-report-sheet';

vi.mock('../src/lib/api/reports', async (original) => ({
  ...(await original<typeof import('../src/lib/api/reports')>()),
  getReport: vi.fn().mockResolvedValue({ id: 'report', content: {}, session_type: 'meditation' }),
}));
vi.mock('../src/components/reports/PastReportsCompare', () => ({ default: () => null }));
vi.mock('../src/components/ui-v2/ui-v2-report-body', () => ({
  UiV2ReportBody: ({ onClose }: { onClose: () => void }) => <button data-testid="body-close" onClick={onClose}>리포트 닫기</button>,
}));

let root: Root;
let host: HTMLDivElement;
const onClose = vi.fn();
const dialog = () => document.querySelector<HTMLDialogElement>('dialog')!;
const endAnimation = (animationName: string, target: Element = dialog()) =>
  target.dispatchEvent(Object.assign(new Event('animationend', { bubbles: true }), { animationName }));

beforeEach(() => {
  vi.useFakeTimers();
  onClose.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const render = () => act(async () => { root.render(<UiV2ReportSheet reportId="report" onClose={onClose} />); });
const routes = {
  '상단 버튼': () => dialog().querySelector<HTMLButtonElement>('[aria-label="리포트 닫기"]')!.click(),
  ESC: () => expect(dialog().dispatchEvent(new Event('cancel', { cancelable: true }))).toBe(false),
  '배경': () => dialog().click(),
  '본문 버튼': () => dialog().querySelector<HTMLButtonElement>('[data-testid="body-close"]')!.click(),
};

it.each(Object.entries(routes))('%s 경로는 시트 애니메이션 종료 후 한 번 닫는다', async (_name, close) => {
  await render();
  act(close);
  expect(dialog().open).toBe(true);
  expect(document.body.style.overflow).toBe('hidden');
  act(() => {
    close();
    endAnimation('u2-sheet-in');
    endAnimation('u2-sheet-out', dialog().querySelector('button')!);
  });
  expect(onClose).not.toHaveBeenCalled();
  act(() => { endAnimation('u2-sheet-out'); endAnimation('u2-sheet-out'); vi.runAllTimers(); });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it.each(Object.entries(routes))('모션 감소에서 %s 경로는 즉시 한 번 닫는다', async (_name, close) => {
  vi.mocked(matchMedia).mockImplementation((query) => ({ matches: query.includes('reduce') }) as MediaQueryList);
  await render();
  act(() => { close(); close(); });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('애니메이션 종료 이벤트가 없어도 안전 타임아웃에서 한 번 닫는다', async () => {
  await render();
  act(routes['상단 버튼']);
  act(() => { vi.advanceTimersByTime(250); });
  expect(onClose).not.toHaveBeenCalled();
  act(() => { vi.runAllTimers(); endAnimation('u2-sheet-out'); });
  expect(onClose).toHaveBeenCalledTimes(1);
});
