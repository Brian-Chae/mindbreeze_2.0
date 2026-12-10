// @vitest-environment jsdom
// SDD-347 FIX — 동의 재확인 모달·권한 사용 안내·수동 재시도 배너의 톤 통일과 설정 이동 버튼
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({ native: true, openSettings: vi.fn(async () => true) }));
vi.mock('../src/lib/native/platform', () => ({ isNativeApp: () => h.native, getPlatform: () => 'ios' }));
vi.mock('../src/lib/native/app-settings', () => ({ openAppSettings: h.openSettings }));

import { PermissionGuide } from '../src/components/native/permission-guide';
import { EegReconfirmModal } from '../src/components/class/flow/member/EegReconfirmModal';
import { NativeManualRetryBanner } from '../src/components/class/player/member/native-manual-retry-banner';

let host: HTMLDivElement; let root: Root;
const render = async (el: JSX.Element) => { await act(async () => { root.render(el); }); };
beforeEach(() => { h.native = true; h.openSettings.mockClear(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('SDD-347 FIX 다이얼로그 톤·설정 이동', () => {
  it('V6 동의 재확인: 흰 박스 없음(클래스 톤), 버튼 2개 문구·우선순위 유지', async () => {
    const onAgree = vi.fn(); const onDecline = vi.fn();
    await render(<EegReconfirmModal open saving={false} error={null} onAgree={onAgree} onDecline={onDecline} />);
    const html = host.innerHTML;
    expect(html).not.toMatch(/#fff|background:\s*#?fff|bg-white/i);
    const btns = [...host.querySelectorAll('button')];
    expect(btns.map((b) => b.textContent)).toEqual(['동의하고 측정하기', '동의하지 않고 계속']);
    expect(btns[0].className).toContain('mb-dialog__btn--primary');
    expect(btns[1].className).not.toContain('mb-dialog__btn--primary');
    await act(async () => { btns[0].click(); btns[1].click(); });
    expect(onAgree).toHaveBeenCalledTimes(1); expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it('V7 권한 사용 안내: 흰 박스 없음, 앱에서는 설정 열기 → openAppSettings', async () => {
    const onContinue = vi.fn();
    await render(<PermissionGuide kind="bluetooth" onContinue={onContinue}>{(req) => <button type="button" data-testid="open" onClick={req}>연결</button>}</PermissionGuide>);
    await act(async () => { (host.querySelector('[data-testid="open"]') as HTMLButtonElement).click(); });
    expect(host.innerHTML).not.toMatch(/bg-white|#fff/i);
    expect(host.querySelector('.mb-dialog')).not.toBeNull();
    const open = host.querySelector('[data-testid="perm-guide-open-settings"]') as HTMLButtonElement;
    expect(open).not.toBeNull();
    await act(async () => { open.click(); });
    expect(h.openSettings).toHaveBeenCalledTimes(1);
    expect(onContinue).not.toHaveBeenCalled(); // 설정 이동은 권한 요청을 대신하지 않는다
    // 버튼 위계: 주 버튼 1개(보라 채움) + 같은 규격의 보조 버튼들, 순서 = 확인하고 계속 → 설정 열기 → 나중에
    const labeled = [...host.querySelectorAll('.mb-dialog__actions button')];
    expect(labeled.map((b) => b.textContent)).toEqual(['확인하고 계속', '설정 열기', '나중에']);
    expect(labeled.map((b) => b.className)).toEqual(['mb-dialog__btn mb-dialog__btn--primary', 'mb-dialog__btn', 'mb-dialog__btn']);
    const go = [...host.querySelectorAll('button')].find((b) => b.textContent === '확인하고 계속') as HTMLButtonElement;
    await act(async () => { go.click(); });
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('V8 웹(앱 아님)에서는 설정 열기를 보이지 않는다', async () => {
    h.native = false;
    await render(<PermissionGuide kind="bluetooth" onContinue={() => undefined}>{(req) => <button type="button" data-testid="open" onClick={req}>연결</button>}</PermissionGuide>);
    await act(async () => { (host.querySelector('[data-testid="open"]') as HTMLButtonElement).click(); });
    expect(host.querySelector('[data-testid="perm-guide-open-settings"]')).toBeNull();
  });

  it('V9 수동 재시도 배너: 클래스 톤 클래스·다시 시도 버튼', async () => {
    const onRetry = vi.fn();
    await render(<NativeManualRetryBanner visible onRetry={onRetry} />);
    expect(host.querySelector('.mb-retry-banner')).not.toBeNull();
    expect(host.innerHTML).not.toMatch(/bg-white|bg-neutral/);
    await act(async () => { (host.querySelector('button') as HTMLButtonElement).click(); });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('mb-dialog.css 에 시트와 같은 토큰 값(보라 글래스·알약 버튼)이 정의돼 있다', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/native/mb-dialog.css'), 'utf8');
    for (const k of ['--sheet-bg-strong', '--sheet-border', '--r-sheet', '--mb-purple', '--r-pill', '.mb-dialog__btn--primary', '.mb-retry-banner']) expect(css).toContain(k);
  });
});
