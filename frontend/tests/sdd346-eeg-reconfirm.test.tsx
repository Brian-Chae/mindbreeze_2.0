// @vitest-environment jsdom
// SDD-346 verify V1~V4, V5~V8, V12 — 뇌파 동의 재확인 판정·상태·모달
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shouldReconfirmEeg } from '../src/lib/class/flow/eeg-reconfirm';
import { useEegReconfirm } from '../src/hooks/useEegReconfirm';
import { EegReconfirmModal } from '../src/components/class/flow/member/EegReconfirmModal';

const base = { linkbandMode: 'optional', eegChoice: false as boolean | null | undefined, bandPresent: true, asked: false };

describe('shouldReconfirmEeg', () => {
  it('V1 동의 false + 밴드 사용 + 밴드 있음 + 아직 안 물음 → true', () => {
    expect(shouldReconfirmEeg(base)).toBe(true);
  });
  it('V2 동의 true/null/undefined → false', () => {
    for (const eegChoice of [true, null, undefined]) expect(shouldReconfirmEeg({ ...base, eegChoice })).toBe(false);
  });
  it('V3 밴드 없는 회차·밴드 미연결 → false', () => {
    expect(shouldReconfirmEeg({ ...base, linkbandMode: 'none' })).toBe(false);
    expect(shouldReconfirmEeg({ ...base, linkbandMode: undefined })).toBe(false);
    expect(shouldReconfirmEeg({ ...base, bandPresent: false })).toBe(false);
  });
  it('V4 이미 물음 → false', () => {
    expect(shouldReconfirmEeg({ ...base, asked: true })).toBe(false);
  });
});

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

interface HarnessProps { choice: boolean | null; band: boolean; save: () => Promise<void>; mode?: string }
function Harness({ choice, band, save, mode = 'optional' }: HarnessProps) {
  const r = useEegReconfirm({ linkbandMode: mode, eegChoice: choice, bandPresent: band, save });
  return <EegReconfirmModal open={r.open} saving={r.saving} error={r.error} onAgree={r.agree} onDecline={r.decline} />;
}
const modal = () => container.querySelector('[data-testid="eeg-reconfirm-modal"]');
const btn = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
const render = (p: HarnessProps) => act(async () => root.render(<Harness {...p} />));

describe('useEegReconfirm + 모달', () => {
  it('V5 문구와 두 선택지가 보인다', async () => {
    await render({ choice: false, band: true, save: vi.fn().mockResolvedValue(undefined) });
    expect(modal()).not.toBeNull();
    expect(container.textContent).toContain('동의하지 않으면 뇌파가 측정되지 않아요. 측정을 위해 동의하시겠습니까?');
    expect(btn('동의하고 측정하기')).toBeTruthy();
    expect(btn('동의하지 않고 계속')).toBeTruthy();
  });
  it('V6 동의 → 저장 1회 호출, 모달 닫힘', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    await render({ choice: false, band: true, save });
    await act(async () => btn('동의하고 측정하기').click());
    expect(save).toHaveBeenCalledTimes(1);
    expect(modal()).toBeNull();
  });
  it('V7·V12 거절 → 저장 없음, 닫힘, 같은 입장에서 다시 열리지 않음', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    await render({ choice: false, band: true, save });
    await act(async () => btn('동의하지 않고 계속').click());
    expect(save).not.toHaveBeenCalled();
    expect(modal()).toBeNull();
    await render({ choice: false, band: false, save });
    await render({ choice: false, band: true, save });
    expect(modal()).toBeNull();
  });
  it('V8 저장 실패 → 오류 표시, 모달 유지', async () => {
    const save = vi.fn().mockRejectedValue(new Error('x'));
    await render({ choice: false, band: true, save });
    await act(async () => btn('동의하고 측정하기').click());
    expect(modal()).not.toBeNull();
    expect(container.textContent).toContain('동의를 저장하지 못했어요');
  });
  it('V9 동의 true → 모달 없음', async () => {
    await render({ choice: true, band: true, save: vi.fn() });
    expect(modal()).toBeNull();
  });
  it('V10 밴드 없음 → 모달 없음, 나중에 밴드가 붙으면 그때 1회', async () => {
    await render({ choice: false, band: false, save: vi.fn() });
    expect(modal()).toBeNull();
    await render({ choice: false, band: true, save: vi.fn() });
    expect(modal()).not.toBeNull();
  });
  it('V13 새 입장(재마운트)이면 다시 물을 수 있다', async () => {
    const save = vi.fn();
    await render({ choice: false, band: true, save });
    await act(async () => btn('동의하지 않고 계속').click());
    await act(async () => root.unmount());
    root = createRoot(container);
    await render({ choice: false, band: true, save });
    expect(modal()).not.toBeNull();
  });
});
