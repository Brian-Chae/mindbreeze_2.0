// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ClientBottomTabBar from '../src/components/client/BottomTabBar';
import SidebarNav from '../src/components/layout/SidebarNav';
import { UiV2BottomNav } from '../src/components/ui-v2/ui-v2-bottom-nav';
import { UiV2MemberSidebar } from '../src/components/ui-v2/ui-v2-member-sidebar';
import { getMobileMenuTabs, getSwipeRootIndex, getSwipeTargetIndex } from '../src/lib/mobile-menu-swipe';
import { MemberStructureHomePage } from '../src/pages/client/member-structure-home-page';
import { UiV2HomePage } from '../src/pages/client/ui-v2/ui-v2-home-page';
import { useAuthStore } from '../src/stores/authStore';

const routing = vi.hoisted(() => ({ router: null as ReturnType<typeof createMemoryRouter> | null }));
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    createBrowserRouter: (routes: Parameters<typeof createMemoryRouter>[0]) => {
      routing.router = actual.createMemoryRouter(routes);
      return routing.router;
    },
  };
});
vi.mock('../src/pages/client/ai-meditation/ai-meditation-page', () => ({ default: () => <p>명상 화면</p> }));
vi.mock('../src/pages/client/ClientAppPage', () => ({ default: () => <p>회원 기본 경로</p> }));
vi.mock('../src/hooks/useNotificationSocket', () => ({ useNotificationSocket: () => undefined }));

const initialAuth = useAuthStore.getState();
const tabsSelector = 'nav[aria-label="하단 메뉴"] a';
const meditationSelector = '[data-testid="ai-meditation-card"], a[href="/app/ai"], a[href="/ai-meditation"]';
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubEnv('VITE_AI_MEDITATION_ENABLED', 'true');
  vi.stubEnv('VITE_COUNSELING_ENABLED', 'false');
  vi.stubEnv('VITE_AI_ENABLED', 'true');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const path = new URL(input, window.location.href).pathname.replace('/api/v1', '');
    const responses: Record<string, object> = {
      '/client/counselors': [],
      '/classes': { classes: [], total: 0 },
      '/reports': { reports: [], total: 0, unread: 0 },
      '/sessions': { sessions: [], total: 0 },
      '/chat/rooms': { rooms: [] },
      '/notifications': { notifications: [], total: 0, unread: 0 },
      '/ai-meditation/status': { consented: true, free_left: 3 },
    };
    return Response.json(responses[path] ?? { unread: 0 });
  }));
  useAuthStore.setState({
    isAuthenticated: true,
    isInitialized: true,
    user: {
      id: 'qa-member', email: 'member@example.test', role: 'client', name: '검증 회원',
      verified_tier: 'verified', onboarding_completed: true, auth_provider: 'google', counselors: [],
    },
  });
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  useAuthStore.setState(initialAuth);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(() => routing.router?.dispose());

async function renderMember(node: ReactNode) {
  await act(async () => root.render(<MemoryRouter initialEntries={['/app']}>{node}</MemoryRouter>));
}

describe('회원 AI 명상 진입점 비공개', () => {
  it.each([
    ['기존', MemberStructureHomePage],
    ['UI v2', UiV2HomePage],
  ] as const)('%s 홈에서 다음 일정은 보이고 AI 명상 배너는 없다', async (_label, Home) => {
    await renderMember(<Home />);
    expect(container.querySelector('[data-testid="class-hero"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ai-meditation-card"]')).toBeNull();
  });

  it.each([
    ['기존', <SidebarNav role="client" />],
    ['UI v2', <UiV2MemberSidebar notificationBadge={0} chatBadge={0} reportBadge={0} sessionBadge={0} />],
  ] as const)('%s 사이드바에서 대화는 보이고 AI 명상은 없다', async (_label, sidebar) => {
    await renderMember(sidebar);
    expect(container.querySelector('[data-sidebar-menu] a[href="/app/chat"]')).not.toBeNull();
    expect(container.querySelector(meditationSelector)).toBeNull();
  });

  it.each([
    ['기존', ClientBottomTabBar],
    ['UI v2', UiV2BottomNav],
  ] as const)('%s 하단에 스와이프와 동일한 다섯 탭을 렌더한다', async (_label, BottomNav) => {
    await renderMember(<BottomNav />);
    const tabs = getMobileMenuTabs('client', false);
    const links = [...container.querySelectorAll(tabsSelector)].map((link) => link.getAttribute('href'));
    expect(links).toHaveLength(5);
    expect(links).toEqual(['/app', '/app/classes', '/app/chat', '/app/reports', '/app/profile']);
    expect(links).toEqual(tabs.map((tab) => tab.to));
    expect(tabs[getSwipeTargetIndex(getSwipeRootIndex('/app/classes', tabs), -100, tabs.length)].to).toBe('/app/chat');
  });

  it.each(['/app/ai', '/app/ai/history?from=push', '/ai-meditation', '/app/ai-meditation/history'])('%s 직접 진입은 기존 주소를 회원 홈으로 교체한다', async (path) => {
    const { default: App } = await import('../src/App');
    const router = routing.router!;
    await router.navigate(path);
    await act(async () => root.render(<App />));
    expect(router.state.location.pathname).toBe('/app');
    expect(router.state.location.search).toBe('');
    expect(router.state.historyAction).toBe('REPLACE');
  });
});
