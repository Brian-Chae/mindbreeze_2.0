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
import { CrisisScreen } from '../src/pages/client/ai-meditation/screens-entry';
import { TransitionScreen } from '../src/pages/client/ai-meditation/screens-talk';
import { NarrationFailureScreen } from '../src/pages/client/ai-meditation/screens-meditation';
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
  it('플래그 켜짐: 모바일 하단 메뉴에 홈 · 내 클래스 · AI 명상 · 대화 · 리포트 · 설정 순서', () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
    expect(getMobileMenuTabs('client', false).map((t) => t.label)).toEqual(['홈', '내 클래스', 'AI 명상', '대화', '리포트', '설정']);
    expect(getMobileMenuTabs('client', false)[2]).toMatchObject({ to: '/app/ai', icon: 'sparkle' });
  });
  it('플래그 꺼짐: 하단 메뉴·왼쪽 메뉴에 AI 명상이 없다', () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'false');
    expect(getMobileMenuTabs('client', false)).toHaveLength(5);
    expect(buildMemberNavItems(badges, true).some((i) => i.to === '/app/ai')).toBe(false);
  });
  it('플래그 켜짐: 왼쪽 메뉴에 내 클래스 다음 AI 명상', () => {
    vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
    const labels = buildMemberNavItems(badges, true).map((i) => i.label);
    expect(labels.slice(0, 3)).toEqual(['홈', '내 클래스', 'AI 명상']);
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
  it('재생 중에는 패널에 자막, 안전 안내 문장은 있고 상담전화 버튼은 없다', () => {
    render(createElement(AimLayout, { stage: 'playing', side: { ...baseSide, stepIndex: 1, captions: { current: '숨을 천천히 내쉽니다.' } } }, null));
    expect(container.querySelector('[data-testid="aim-panel-captions"]')?.textContent).toContain('숨을 천천히 내쉽니다.');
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
    expect(nav?.textContent).toContain('AI 명상');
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
