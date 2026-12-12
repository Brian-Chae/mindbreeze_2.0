// @vitest-environment jsdom
// SDD-339 W-UI — 정식 메뉴·레이아웃·화면 조각 검증.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/pages/client/ai-meditation/wave-canvas', () => ({ WaveCanvas: () => null }));
vi.mock('../src/lib/api/ai-meditation', async (original) => ({ ...(await original<object>()), getAiMedStatus: vi.fn().mockResolvedValue({ consented: true, free_total: 3, free_used: 1, free_left: 2 }) }));

import { getMobileMenuTabs } from '../src/lib/mobile-menu-swipe';
import { buildMemberNavItems } from '../src/components/ui-v2/ui-v2-member-sidebar';
import { AimLayout, AIM_STEPS, type AimStage } from '../src/pages/client/ai-meditation/aim-layout';
import { ConsentSheet, CrisisScreen, DoneScreen, StartScreen } from '../src/pages/client/ai-meditation/screens-entry';
import { TransitionScreen, VoiceScreen } from '../src/pages/client/ai-meditation/screens-talk';
import { NarrationFailureScreen, PlayerScreen, PrepScreen } from '../src/pages/client/ai-meditation/screens-meditation';
import { AiMeditationHomeCard } from '../src/pages/client/ai-meditation/home-card';

let container: HTMLDivElement; let root: Root;
const badges = { notificationBadge: 0, chatBadge: 0, reportBadge: 0, sessionBadge: 0 };
const baseSide = { tags: ['피곤한 하루', '목과 어깨 긴장'], title: '어깨 힘 빼기', minutes: 5 as const, freeLeft: 2 };

function render(node: React.ReactElement): void {
  act(() => { root.render(createElement(MemoryRouter, { initialEntries: ['/app/ai'] }, node)); });
}

beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container); (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllEnvs(); });

describe('SDD-339 정식 메뉴', () => {
  it('플래그 켜짐: 모바일 하단 메뉴에 홈 · 내 클래스 · 대화 · 리포트 · 설정 순서', () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
    expect(getMobileMenuTabs('client', false).map((t) => t.label)).toEqual(['홈', '내 클래스', '대화', '리포트', '설정']);
    expect(getMobileMenuTabs('client', false)[2]).toMatchObject({ to: '/app/chat', icon: 'message' });
  });
  it('플래그 꺼짐: 하단 메뉴·왼쪽 메뉴에 AI 명상이 없다', () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'false');
    expect(getMobileMenuTabs('client', false)).toHaveLength(5);
    expect(buildMemberNavItems(badges, true).some((i) => i.to === '/app/ai')).toBe(false);
  });
  it('플래그 켜짐: 왼쪽 메뉴에 내 상담·대화는 보이고 AI 명상은 없다', () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
    const labels = buildMemberNavItems(badges, true).map((i) => i.label);
    expect(labels).toEqual(['홈', '내 클래스', '내 상담', '대화', '리포트', '설정']);
  });
});

describe('SDD-339 AimLayout', () => {
  const stages: AimStage[] = ['start', 'consent', 'voice', 'text', 'transition', 'preparing', 'playing', 'failed', 'done', 'crisis', 'limit', 'error'];
  it.each(stages)('%s 단계: 무대와 오늘의 명상 패널을 그린다', (stage) => {
    render(createElement(AimLayout, { stage, side: baseSide }, createElement('p', null, '본문')));
    expect(container.querySelector('[data-testid="aim-stage"]')?.textContent).toContain('본문');
    expect(container.querySelector('[data-testid="aim-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-stage]')?.getAttribute('data-stage')).toBe(stage);
  });
  it('명상 구성 6단계를 모두 보이고 stepIndex 를 강조한다', () => {
    render(createElement(AimLayout, { stage: 'playing', side: { ...baseSide, stepIndex: 2 } }, null));
    const items = [...container.querySelectorAll('.aim-steps li')];
    expect(items.map((li) => li.textContent?.replace(/^(✓|\d)/, ''))).toEqual([...AIM_STEPS]);
    expect(items.map((li) => li.getAttribute('data-state'))).toEqual(['done', 'done', 'active', 'todo', 'todo', 'todo']);
  });
  it('재생 중에도 패널에는 낭독 자막을 중복 표시하지 않고, 안전 안내 문장은 있고 상담전화 버튼은 없다', () => {
    render(createElement(AimLayout, { stage: 'playing', side: { ...baseSide, stepIndex: 1, captions: { current: '숨을 천천히 내쉽니다.' } } }, null));
    expect(container.querySelector('[data-testid="aim-panel-captions"]')).toBeNull();
    expect(container.querySelector('[data-testid="aim-panel"]')?.textContent).not.toContain('숨을 천천히 내쉽니다.');
    expect(container.querySelector('[data-testid="aim-panel"]')?.textContent).toContain('내 목소리 원본은 저장하지 않아요');
    expect(container.textContent).not.toContain('상담전화 안내');
  });
  it('몰입 단계(voice·text·transition·playing)에서는 하단 메뉴를 숨기고 시작 단계에서는 보인다', () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
    render(createElement(AimLayout, { stage: 'voice', side: baseSide }, null));
    expect(container.querySelector('nav[aria-label="하단 메뉴"]')).toBeNull();
    render(createElement(AimLayout, { stage: 'start', side: baseSide }, null));
    const nav = container.querySelector('nav[aria-label="하단 메뉴"]');
    expect(nav).not.toBeNull();
    expect(nav?.querySelectorAll('a')).toHaveLength(5);
    expect(nav?.querySelector('a[href="/app/chat"]')?.textContent).toContain('대화');
  });
  it('남은 무료 횟수를 상단에 보인다', () => {
    render(createElement(AimLayout, { stage: 'start', side: baseSide }, null));
    expect(container.querySelector('[data-testid="aim-free"]')?.textContent).toContain('2회');
  });
});

describe('SDD-339 화면 조각', () => {
  it('위기 화면은 109 전화를 유지한다', () => {
    render(createElement(CrisisScreen, { onHome: () => undefined }));
    expect(container.querySelector('a[href="tel:109"]')?.textContent).toContain('109');
  });
  it('명상 전환 화면: 사용자 발화와 고정 문구, blocked 에서만 수동 시작', () => {
    const onManualStart = vi.fn();
    render(createElement(TransitionScreen, { userLine: '좋아.', aiLine: '좋아요, 지금 이야기로 명상을 만들어 볼게요', status: 'creating', onManualStart }));
    expect(container.textContent).toContain('좋아요, 지금 이야기로 명상을 만들어 볼게요');
    expect(container.querySelector('button')).toBeNull();
    render(createElement(TransitionScreen, { userLine: '좋아.', aiLine: 'x', status: 'blocked', onManualStart }));
    act(() => { container.querySelector<HTMLButtonElement>('button.aim-cta')?.click(); });
    expect(onManualStart).toHaveBeenCalledOnce();
  });
  it('낭독 실패 화면: 멈춘 문장·다시 시도·홈으로, 재시도 중에는 비활성', () => {
    const onRetry = vi.fn(); const onHome = vi.fn();
    render(createElement(NarrationFailureScreen, { sentence: '숨을 천천히 내쉽니다.', retrying: false, onRetry, onHome }));
    expect(container.textContent).toContain('숨을 천천히 내쉽니다.');
    const [retry, home] = [...container.querySelectorAll('button')];
    act(() => { retry.click(); home.click(); });
    expect(onRetry).toHaveBeenCalledOnce(); expect(onHome).toHaveBeenCalledOnce();
    render(createElement(NarrationFailureScreen, { sentence: 's', retrying: true, onRetry, onHome }));
    expect(container.querySelector<HTMLButtonElement>('button.aim-cta')?.disabled).toBe(true);
  });
  it('홈 배너: 플래그 꺼짐이면 렌더 안 함, 켜짐이면 제목·시작 버튼·남은 횟수 칩', async () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'false');
    render(createElement(AiMeditationHomeCard));
    expect(container.querySelector('[data-testid="ai-meditation-card"]')).toBeNull();
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
    render(createElement(AiMeditationHomeCard));
    await act(async () => { await Promise.resolve(); });
    const card = container.querySelector('[data-testid="ai-meditation-card"]');
    expect(card?.getAttribute('href')).toBe('/app/ai');
    expect(card?.textContent).toContain('오늘 이야기로 만드는 나만의 명상');
    expect(card?.textContent).toContain('AI 명상 시작');
    expect(card?.textContent).toContain('무료 2회 남음');
  });
});

describe('SDD-339 루프2 UI', () => {
  const session = {
    id: 's1', status: 'ready', plan: { title: '어깨 힘 빼기', minutes: 5 }, summary: { tags: ['피곤한 하루'] },
    segments_total: 3, segments_ready: 1, segments: [{ text: '앞 문장' }, { text: '지금 문장' }, { text: '다음 문장입니다' }],
  } as never;
  const playerState = { phase: 'playing', index: 1, elapsed: 30, total: 300 } as never;

  it('L1-07 준비 화면: busy(길이 변경 중)이면 시작 버튼 비활성, 두 버튼은 한 줄 컨테이너', () => {
    const base = { session, canStart: true, notice: null, onStart: () => undefined, onChangeMinutes: () => undefined, onClose: () => undefined };
    render(createElement(PrepScreen, { ...base, busy: false }));
    expect(container.querySelector<HTMLButtonElement>('button.aim-cta')?.disabled).toBe(false);
    expect(container.querySelector('.aim-prep-bot--row')).not.toBeNull();
    render(createElement(PrepScreen, { ...base, busy: true }));
    expect(container.querySelector<HTMLButtonElement>('button.aim-cta')?.disabled).toBe(true);
  });
  it('시안 playing: 글자 버튼(이전 문장·일시정지·다음 문장) + 마치기, 자막은 무대에 한 번', () => {
    const onSkip = vi.fn(); const onToggle = vi.fn(); const onClose = vi.fn();
    render(createElement(PlayerScreen, { session, state: playerState, getLevel: () => 0, onToggle, onSkip, onClose }));
    const names = [...container.querySelectorAll('.aim-ctrl2 button')].map((b) => b.textContent);
    expect(names).toEqual(['이전 문장', '일시정지', '다음 문장']);
    act(() => { [...container.querySelectorAll<HTMLButtonElement>('.aim-ctrl2 button')].forEach((b) => b.click()); });
    expect(onSkip).toHaveBeenNthCalledWith(1, -1); expect(onSkip).toHaveBeenNthCalledWith(2, 1); expect(onToggle).toHaveBeenCalledOnce();
    act(() => { [...container.querySelectorAll<HTMLButtonElement>('.aim-bar button')].find((b) => b.textContent === '마치기')?.click(); });
    expect(onClose).toHaveBeenCalledOnce();
    expect(container.querySelector('.aim-c')?.textContent).toBe('지금 문장');
    expect(container.querySelector('.aim-lyr')?.nextElementSibling?.className).toBe('aim-prog');
  });
  it('L1-20 마이크 라벨: AI가 말할 때 \'AI가 말하는 중\', 내 차례 \'말해 주세요\'', () => {
    const voice = (speaker: 'speak' | 'listen') => ({ status: 'live', speaker, muted: false, seconds: 3, caption: {}, suggest: false, getLevel: () => 0, toggleMute: () => undefined }) as never;
    render(createElement(VoiceScreen, { voice: voice('speak'), onText: () => undefined, onFinish: () => undefined, onClose: () => undefined, busy: false }));
    expect(container.querySelector('.aim-rb--big em')?.textContent).toBe('AI가 말하는 중');
    render(createElement(VoiceScreen, { voice: voice('listen'), onText: () => undefined, onFinish: () => undefined, onClose: () => undefined, busy: false }));
    expect(container.querySelector('.aim-rb--big em')?.textContent).toBe('말해 주세요');
  });
  it('L1-19 전환 화면: onClose 가 있으면 닫기 버튼', () => {
    const onClose = vi.fn();
    render(createElement(TransitionScreen, { userLine: '좋아.', aiLine: 'x', status: 'saving', onClose }));
    act(() => { container.querySelector<HTMLButtonElement>('button[aria-label="닫기"]')?.click(); });
    expect(onClose).toHaveBeenCalledOnce();
    render(createElement(TransitionScreen, { userLine: '좋아.', aiLine: 'x', status: 'saving' }));
    expect(container.querySelector('button')).toBeNull();
  });
  it('L1-17 동의 시트: 첫 버튼 포커스, Tab 순환, 배경 inert, 닫으면 복원·Esc 취소', () => {
    const onCancel = vi.fn();
    render(createElement('div', null,
      createElement('button', { id: 'outside' }, '바깥'),
      createElement(ConsentSheet, { busy: false, error: null, onAgree: () => undefined, onCancel })));
    const sheetButtons = [...container.querySelectorAll<HTMLElement>('.aim-sheet button, .aim-sheet a[href]')];
    expect(document.activeElement).toBe(sheetButtons[0]);
    expect(container.querySelector('#outside')?.hasAttribute('inert')).toBe(true);
    sheetButtons[sheetButtons.length - 1].focus();
    const bg = container.querySelector('.aim-sheet-bg') as HTMLElement;
    act(() => { bg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(sheetButtons[0]);
    sheetButtons[0].focus();
    act(() => { bg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(sheetButtons[sheetButtons.length - 1]);
    act(() => { bg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(onCancel).toHaveBeenCalledOnce();
    render(createElement('div', null, createElement('button', { id: 'outside' }, '바깥')));
    expect(container.querySelector('#outside')?.hasAttribute('inert')).toBe(false);
  });
  it('start 두 버튼은 가로 정렬용 컨테이너(aim-bot--row)', () => {
    render(createElement(StartScreen, { name: '하늘', freeLabel: '무료 3회', notice: null, busy: false, onVoice: () => undefined, onText: () => undefined, onClose: () => undefined }));
    expect(container.querySelector('.aim-bot--row')?.querySelectorAll('button').length).toBe(2);
  });
  it('L1-22 홈 배너 링크에 aria-label 을 덮어쓰지 않는다', async () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
    render(createElement(AiMeditationHomeCard));
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid="ai-meditation-card"]')?.hasAttribute('aria-label')).toBe(false);
  });
  it('L2-14 소감 저장 실패: 안내는 조작부 안·홈으로 바로 위, 두 번째 버튼은 저장하지 않고 홈으로', () => {
    const onHome = vi.fn(); const onLeave = vi.fn();
    render(createElement(DoneScreen, { session: null, freeLeft: 2, busy: false, onHome, saveError: '소감을 저장하지 못했어요', onLeaveWithoutSave: onLeave }));
    const bot = container.querySelector('.aim-bot') as HTMLElement;
    const fail = bot.querySelector('.aim-savefail');
    expect(fail?.textContent).toContain('저장하지 못했어요');
    const btns = [...bot.querySelectorAll('button')];
    expect(btns.map((b) => b.textContent)).toEqual(['홈으로', '저장하지 않고 홈으로']);
    expect(fail?.nextElementSibling).toBe(btns[0]);
    act(() => { btns[1].click(); });
    expect(onLeave).toHaveBeenCalledOnce();
    expect(onHome).not.toHaveBeenCalled();
    render(createElement(DoneScreen, { session: null, freeLeft: 2, busy: false, onHome }));
    expect(container.querySelector('.aim-savefail')).toBeNull();
    expect(container.querySelectorAll('.aim-bot button').length).toBe(1);
  });
  it('L2-15 동의 시트를 닫으면 [data-start-voice] 로 포커스 복귀', async () => {
    vi.useFakeTimers();
    render(createElement(StartScreen, { name: '하늘', freeLabel: '무료 3회', notice: null, busy: false, onVoice: () => undefined, onText: () => undefined, onClose: () => undefined }));
    render(createElement('div', null,
      createElement(StartScreen, { name: '하늘', freeLabel: '무료 3회', notice: null, busy: true, onVoice: () => undefined, onText: () => undefined, onClose: () => undefined }),
      createElement(ConsentSheet, { busy: false, error: null, onAgree: () => undefined, onCancel: () => undefined })));
    render(createElement(StartScreen, { name: '하늘', freeLabel: '무료 3회', notice: null, busy: false, onVoice: () => undefined, onText: () => undefined, onClose: () => undefined }));
    act(() => { vi.runAllTimers(); });
    vi.useRealTimers();
    expect(document.activeElement).toBe(container.querySelector('[data-start-voice]'));
  });
  it('L2-07 동의 시트에 DB-IP 출처 한 줄(링크)', () => {
    render(createElement(ConsentSheet, { busy: false, error: null, onAgree: () => undefined, onCancel: () => undefined }));
    const credit = container.querySelector('.aim-credit');
    expect(credit?.textContent).toContain('지역 추정: IP Geolocation by DB-IP (db-ip.com)');
    expect(credit?.querySelector('a')?.getAttribute('href')).toBe('https://db-ip.com');
  });
  it('L2-13·16 v3 CSS: 조작부는 sticky 가 아니라 무대 안에 떠 있는 도크, 가림막(::before) 없음', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/pages/client/ai-meditation/ai-meditation.css', 'utf8');
    expect(css).not.toMatch(/\.aim-bot::before/);
    expect(css).not.toMatch(/position:sticky/);
    const dock = css.match(/\.aim-dock,\.aim-bot,\.aim-prep-bot,\.aim-prog,\.aim-inp\{([^}]*)\}/);
    expect(dock?.[1]).toMatch(/width:var\(--aim-dw\)/);
    expect(dock?.[1]).toMatch(/border-radius:24px/);
    // 도크는 무대 바닥 여백(--aim-pad) 위에서 본문 아래에 붙는다
    expect(css).toMatch(/\.aim-lower\{position:absolute;[^}]*bottom:var\(--aim-pad\)/);
  });
  it('v3 CSS: 물결 중심 42%·40.5%, 도크 폭 580, 도크 아래 여백 ≥24, 패널은 ≥1024 에서 유지·태블릿 세로 이하에서 숨김', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/pages/client/ai-meditation/ai-meditation.css', 'utf8');
    expect(css).toMatch(/--aim-center:42%/);
    expect(css).toMatch(/max-height:850px\)\{\s*\.aim-stage\{--aim-gh:220px;--aim-center:40\.5%/);
    expect(css).toMatch(/--aim-dw:min\(calc\(100% - 64px\),580px\)/);
    expect(css).toMatch(/--aim-pad:32px/);
    expect(css).toMatch(/--aim-pad:calc\(24px \+ env\(safe-area-inset-bottom\)\)/);
    expect(css).toMatch(/@media \(max-width:1023px\)\{\s*\.aim-panel\{display:none\}/);
    expect(css).toMatch(/grid-template-columns:minmax\(0,1fr\) 260px/);
    expect(css).toMatch(/grid-template-columns:minmax\(0,1fr\) 246px/);
  });
  it('v3 명상 구성 시트: 상단 버튼으로 열고 Esc 로 닫으며, 무료 횟수와 6단계를 보인다', () => {
    render(createElement(AimLayout, { stage: 'playing', side: { ...baseSide, stepIndex: 1 } }, null));
    const open = container.querySelector<HTMLButtonElement>('.aim-cfg-btn');
    expect(open?.textContent).toBe('명상 구성');
    expect(container.querySelector('[data-testid="aim-config-sheet"]')).toBeNull();
    act(() => { open?.click(); });
    const sheet = container.querySelector('[data-testid="aim-config-sheet"]');
    expect(sheet?.getAttribute('role')).toBe('dialog');
    expect(sheet?.querySelectorAll('.aim-steps li').length).toBe(6);
    expect(sheet?.textContent).toContain('무료 명상 2회 남음');
    act(() => { sheet?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(container.querySelector('[data-testid="aim-config-sheet"]')).toBeNull();
  });
  it('v3 마침 화면: 태그는 상단 태그 줄, 홈으로 도크는 그대로(리포트 목적지가 없어 버튼을 새로 만들지 않는다)', () => {
    render(createElement(DoneScreen, { session: { plan: { title: '어깨 힘 빼기', minutes: 5 }, summary: { tags: ['피곤한 하루'] } } as never, freeLeft: 2, busy: false, onHome: () => undefined }));
    expect(container.querySelector('.aim-tagrow')?.textContent).toContain('피곤한 하루');
    expect([...container.querySelectorAll('.aim-bot button')].map((b) => b.textContent)).toEqual(['홈으로']);
  });
});

