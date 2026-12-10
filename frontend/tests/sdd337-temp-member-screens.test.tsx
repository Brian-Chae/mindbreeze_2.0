// SDD-337 — 임시 회원 화면 렌더(웹 앱 안내·간단 정보·종료 3선택·합치기 확인)와 코치 라이브 '임시' 칩.
// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppGuideView } from '../src/components/temp-member/AppGuideView';
import { TempInfoView } from '../src/components/temp-member/TempInfoView';
import { TempChoiceView, TempConfirmView, TempEmailView, TempSentView } from '../src/components/temp-member/TempEndView';
import { toHostParticipant } from '../src/components/class/player/host/host-live-model';
import { APP_STORE_URL, PLAY_STORE_URL } from '../src/lib/update/update-config';
import { emptyTempInfo } from '../src/lib/temp-member/logic';
import type { SessionLiveMetric } from '../src/lib/api/session';

let container: HTMLDivElement; let root: Root;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false, onchange: null })) as typeof window.matchMedia; container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });
const render = (node: React.ReactElement) => act(async () => root.render(node));
const buttons = () => [...container.querySelectorAll('button')];
const byText = (t: string) => buttons().find((b) => b.textContent?.includes(t));

describe('웹 앱 안내(시안 12·13)', () => {
  it("'앱에서 참여해 주세요'·QR·스토어 버튼", async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await render(createElement(AppGuideView));
    expect(container.textContent).toContain('앱에서 참여해 주세요');
    expect(container.querySelector('img[alt*="QR"]')).not.toBeNull();
    await act(async () => byText('App Store')!.click());
    await act(async () => byText('Google Play')!.click());
    expect(open).toHaveBeenNthCalledWith(1, APP_STORE_URL, '_blank', 'noopener,noreferrer');
    expect(open).toHaveBeenNthCalledWith(2, PLAY_STORE_URL, '_blank', 'noopener,noreferrer');
  });
});

describe('간단 정보(시안 03)', () => {
  const props = { draft: emptyTempInfo(), errors: {}, submitError: null, submitting: false, onChange: vi.fn(), onSubmit: vi.fn(), onBack: vi.fn(), onRecordingConsentChange: vi.fn() };
  it('이름·성별·생년월만 받고 이메일 입력은 없다. 녹음 동의 전에는 입장 불가', async () => {
    await render(createElement(TempInfoView, { ...props, recordingConsent: false }));
    expect(container.querySelector('#tm-name')).not.toBeNull();
    expect(container.querySelector('#tm-birth')).not.toBeNull();
    expect(container.querySelector('input[type="email"]')).toBeNull();
    expect(byText('동의하고 입장')!.disabled).toBe(true);
    expect(container.textContent).toContain('개인 기록은 30일간 보관해요.');
    expect(container.textContent).toContain('연구 활용에 동의하면 측정 자료는 30일 후에도 개인 식별 정보와 분리해 보관해요.');
  });
  it('입장 버튼과 녹음 안내를 입력 폼 다음 본문에 순서대로 표시한다', async () => {
    await render(createElement(TempInfoView, { ...props, recordingConsent: false }));
    const form = container.querySelector('[aria-label="정보 입력"]')!;
    const cta = byText('동의하고 입장')!;
    const notice = container.querySelector('[aria-label="녹음·녹화 동의"]')!;
    expect(form.compareDocumentPosition(cta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cta.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('1990년부터 탐색하며 월만 선택해도 생년월을 확정하지 않는다', async () => {
    const change = vi.fn();
    await render(createElement(TempInfoView, { ...props, recordingConsent: false, onChange: change }));
    const year = container.querySelector<HTMLElement>('[aria-label="출생 연도"]')!;
    expect(container.ownerDocument.getElementById(year.getAttribute('aria-activedescendant')!)?.textContent).toBe('1990년');
    await act(async () => Array.from(container.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === '3월')!.click());
    expect(change).toHaveBeenLastCalledWith({ birth: '' });
    await act(async () => year.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(change).toHaveBeenLastCalledWith({ birth: '1990-03' });
  });
  it('동의하면 입장 버튼이 켜진다', async () => {
    await render(createElement(TempInfoView, { ...props, recordingConsent: true }));
    expect(byText('동의하고 입장')!.disabled).toBe(false);
    await act(async () => byText('동의하고 입장')!.click());
    expect(props.onSubmit).toHaveBeenCalled();
  });
});

describe('종료 화면(시안 06~11)', () => {
  it('3선택: 이메일 / 가입 / 나중에', async () => {
    const fn = { email: vi.fn(), signup: vi.fn(), later: vi.fn() };
    await render(createElement(TempChoiceView, { className: '마음에 머무는 시간', onEmail: fn.email, onSignup: fn.signup, onLater: fn.later }));
    await act(async () => byText('이메일로 이번 리포트만 받기')!.click());
    await act(async () => byText('회원가입하고 리포트 계속 관리하기')!.click());
    await act(async () => byText('나중에')!.click());
    expect([fn.email, fn.signup, fn.later].every((f) => f.mock.calls.length === 1)).toBe(true);
  });
  it('이메일 안내 문구와 발송 완료 화면', async () => {
    await render(createElement(TempEmailView, { email: 'a@b.co', error: null, working: false, onChange: vi.fn(), onSubmit: vi.fn(), onBack: vi.fn() }));
    expect(container.textContent).toContain('입력만으로 회원가입되지는 않아요');
    await render(createElement(TempSentView, { email: 'a@b.co', status: 'sent', message: null, onSignup: vi.fn(), onDone: vi.fn() }));
    expect(container.textContent).toContain('리포트를 보냈어요');
    expect(container.textContent).toContain('30일 안에 가입하면');
  });
  it.each([
    ['generating', '리포트를 준비하고 있어요'],
    ['queued', '이메일 발송을 기다리고 있어요'],
    ['pending_review', '리포트 검토를 기다리고 있어요'],
  ] as const)('%s 상태에 맞는 제목과 서버 안내를 표시한다', async (status, title) => {
    await render(createElement(TempSentView, { email: 'a@b.co', status, message: '상태 안내', onSignup: vi.fn(), onDone: vi.fn() }));
    expect(container.textContent).toContain(title);
    expect(container.textContent).toContain('상태 안내');
    expect(container.textContent).not.toContain('리포트를 보냈어요');
    expect(container.textContent).not.toContain('스팸메일함');
  });
  it('합치기 확인은 로그인 후 확인 버튼을 눌러야 합친다', async () => {
    const onMerge = vi.fn();
    await render(createElement(TempConfirmView, { accountName: '김바람', email: 'a@b.co', className: '마음에 머무는 시간', error: null, working: false, onMerge, onLater: vi.fn() }));
    expect(onMerge).not.toHaveBeenCalled();
    await act(async () => byText('이번 기록 합치기')!.click());
    expect(onMerge).toHaveBeenCalledOnce();
  });
});

describe('코치 라이브 임시 칩', () => {
  const row = { participant_id: 'p1', display_name: '김바람', is_guest: false, band_connected: false } as SessionLiveMetric;
  it('is_temp_member 이면 isTemp, 아니면 없음', () => {
    expect(toHostParticipant({ ...row, is_temp_member: true }, { nowMs: 0 }).isTemp).toBe(true);
    expect(toHostParticipant(row, { nowMs: 0 }).isTemp).toBeUndefined();
  });
});
