import { listCheckinClients } from '../../lib/api/agent-checkin';
import { loginPathForRole } from '../../lib/auth-routing';
import { NavLink, useNavigate } from 'react-router-dom';
import React, { useEffect } from 'react';
import { getUnreadCount } from '../../lib/api/agent-counselor';
import { useCounselorAgentStore } from '../../stores/agent-counselor-store';
import { useAuthStore } from '../../stores/authStore';
import { useNotificationStore } from '../../stores/notificationStore';
import { useReportStore } from '../../stores/reportStore';
import { term, type TermKey } from '../../lib/terms';
import { isAiEnabled, isCounselingEnabled } from '../../lib/feature-flags';
import { isAiMeditationEnabled } from '../../lib/ai-meditation/flag';

interface NavItem {
  to: string;
  key?: TermKey;
  label?: string;
  icon: string[];
  badge?: number;
  end?: boolean;
}

// 레이아웃 간 공유하는 아이콘 경로로, 컴포넌트 export와 함께 유지한다.
// eslint-disable-next-line react-refresh/only-export-components
export const ICONS = {
  home: ['M3 11l9-8 9 8v10a2 2 0 0 1-2 2h-4v-7h-6v7H5a2 2 0 0 1-2-2z'],
  calendar: [
    'M8 2v4',
    'M16 2v4',
    'M3 9h18',
    'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  ],
  users: [
    'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2',
    'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
    'M23 21v-2a4 4 0 0 0-3-3.87',
    'M16 3.13a4 4 0 0 1 0 7.75',
  ],
  message: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  // SDD-339: AI 명상(네 갈래 별 + 작은 별) 24px 선 아이콘
  sparkle: [
    'M11 3l1.9 5.6L18.5 10.5l-5.6 1.9L11 18l-1.9-5.6L3.5 10.5l5.6-1.9z',
    'M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z',
  ],
  report: [
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
    'M14 2v6h6',
    'M9 13h6',
    'M9 17h4',
  ],
  settings: [
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  ],
  bell: [
    'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9',
    'M13.73 21a2 2 0 0 1-3.46 0',
  ],
  menu: [
    'M5 12h.01',
    'M12 12h.01',
    'M19 12h.01',
  ],
  hamburger: [
    'M3 6h18',
    'M3 12h18',
    'M3 18h18',
  ],
  logout: [
    'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4',
    'M16 17l5-5-5-5',
    'M21 12H9',
  ],
  /** activity / 플라스크 — 플레이그라운드 */
  activity: [
    'M22 12h-4l-3 9L9 3l-3 9H2',
  ],
};

export function StrokeIcon({ d, size = 20 }: { d: string[]; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="block"
    >
      {d.map((p, i) => (
        <path key={i} d={p} />
      ))}
    </svg>
  );
}

/** 상담 영역 경로 여부 (/counseling, /app/counseling 및 하위) */
function isCounselingPath(to: string): boolean {
  return /^\/(app\/)?counseling(\/|$)/.test(to);
}

const NAV_ITEMS: NavItem[] = [
  { to: '/dashboard', key: 'home', icon: ICONS.home },
  { to: '/classes', key: 'meditation-class', icon: ICONS.calendar },
  { to: '/clients', key: 'client', icon: ICONS.users },
  { to: '/counseling', key: 'counseling', icon: ICONS.users },
  { to: '/chat', key: 'chat', icon: ICONS.message },
  { to: '/reports', key: 'report', icon: ICONS.report },
  { to: '/upload-status', label: '데이터 현황', icon: ICONS.activity },
  { to: '/playground', key: 'playground', icon: ICONS.activity },
  { to: '/notifications', key: 'notification', icon: ICONS.bell },
  { to: '/settings', key: 'setting', icon: ICONS.settings },
];

const ORG_ADMIN_NAV_ITEMS: NavItem[] = [
  { to: '/dashboard/org', key: 'org-dashboard', icon: ICONS.home },
  { to: '/classes', key: 'meditation-class', icon: ICONS.calendar },
  { to: '/clients', key: 'client', icon: ICONS.users },
  { to: '/counseling', key: 'counseling', icon: ICONS.users },
  { to: '/chat', key: 'chat', icon: ICONS.message },
  // SDD-082: 기관 관리자 전용 상담사 관리 페이지
  { to: '/counselors', key: 'members', icon: ICONS.users },
  { to: '/reports', key: 'report', icon: ICONS.report },
  { to: "/org/data-center", label: "데이터 센터", icon: ICONS.activity },
  { to: '/upload-status', label: '데이터 현황', icon: ICONS.activity },
  { to: '/notifications', key: 'notification', icon: ICONS.bell },
  { to: '/settings', key: 'setting', icon: ICONS.settings },
];

const CLIENT_NAV_ITEMS: NavItem[] = [
  { to: '/app', key: 'home', icon: ICONS.home, end: true },
  { to: '/app/classes', key: 'my-class', icon: ICONS.calendar },
  { to: '/app/ai', label: 'AI 명상', icon: ICONS.sparkle },
  { to: '/app/counseling', key: 'my-counseling', icon: ICONS.users },
  { to: '/app/chat', key: 'chat', icon: ICONS.message },
  { to: '/app/reports', key: 'report', icon: ICONS.report },
  { to: '/app/notifications', key: 'notification', icon: ICONS.bell },
  { to: '/app/profile', key: 'setting', icon: ICONS.settings },
];

const ADMIN_NAV_ITEMS: NavItem[] = [
  { to: '/chat', key: 'chat', icon: ICONS.message },
  { to: "/admin/data-center", label: "데이터 센터", icon: ICONS.activity },
  { to: '/admin/upload-status', label: '데이터 현황', icon: ICONS.activity },
  { to: '/notifications', key: 'notification', icon: ICONS.bell },
  { to: '/settings', key: 'setting', icon: ICONS.settings },
  { to: '/admin/orgs', key: 'admin-orgs', icon: ICONS.users },
  { to: '/admin/applications', key: 'admin-applications', icon: ICONS.report },
  { to: '/admin/users', key: 'admin-users', icon: ICONS.users },
  { to: '/admin/clients', key: 'admin-clients', icon: ICONS.users },
  { to: '/admin/chat-reports', label: '채팅 신고', icon: ICONS.message },
  { to: '/playground', key: 'playground', icon: ICONS.activity },
];

interface SidebarNavProps {
  onNavigate?: () => void;
  role?: 'counselor' | 'client';
  notificationBadge?: number;
  agentBadge?: number;
  chatBadge?: number;
  reportBadge?: number;
  sessionBadge?: number;
}

export default function SidebarNav({
  onNavigate,
  role = 'counselor',
  notificationBadge,
  agentBadge,
  chatBadge,
  reportBadge,
  sessionBadge,
}: SidebarNavProps) {
  const pendingReview = useReportStore((s) => s.pendingReview);
  const unreadReports = useReportStore((s) => s.unread);
  const user = useAuthStore((s) => s.user);
  const openRisk = useCounselorAgentStore((state) => state.openRisk);
  const counselorUnread = useCounselorAgentStore((state) => state.unread);
  useEffect(() => {
    if (user?.role !== 'counselor' || role === 'client') return;
    // SDD-220: AI 비공개면 루시 미읽음·체크인 위험 조회를 하지 않는다.
    if (!isAiEnabled()) return;
    let active = true;
    let fetching = false;
    useCounselorAgentStore.getState().setUnread(0);
    useCounselorAgentStore.getState().setOpenRisk(0);
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      const initial = useCounselorAgentStore.getState();
      try {
        const result = await getUnreadCount();
        // 조회 중 읽음 처리가 끝났다면 오래된 개수로 덮어쓰지 않는다.
        if (active && initial === useCounselorAgentStore.getState()) initial.setUnread(result.unread);
      } catch { /* 다음 조회 때 재시도한다. */ }
      finally { fetching = false; }
    };
    const refreshRisk = async () => {
      const revision = useCounselorAgentStore.getState().riskRevision;
      try {
        const result = await listCheckinClients();
        if (active && revision === useCounselorAgentStore.getState().riskRevision) {
          useCounselorAgentStore.getState().setOpenRisk(result.items.reduce((sum, item) => sum + item.open_risk_count, 0));
        }
      } catch { /* 다음 조회 때 재시도한다. */ }
    };
    void refreshRisk();
    const riskTimer = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshRisk(); }, 15000);
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 15000);
    return () => { active = false; window.clearInterval(timer); window.clearInterval(riskTimer); };
  }, [user?.id, user?.role, role]);
  const logout = useAuthStore((s) => s.logout);
  const wsConnected = useNotificationStore((s) => s.wsConnected);
  const navigate = useNavigate();
  const allNavItems =
    user?.role === 'client' || role === 'client'
      ? CLIENT_NAV_ITEMS
      : user?.role === 'platform_admin'
        ? ADMIN_NAV_ITEMS
        : user?.role === 'org_admin'
          ? ORG_ADMIN_NAV_ITEMS
          : NAV_ITEMS;
  // SDD-219: 상담 비공개 시 상담 항목(/counseling, /app/counseling)을 숨긴다.
  const counselingItems = isCounselingEnabled() ? allNavItems : allNavItems.filter((it) => !isCounselingPath(it.to));
  // SDD-339: AI 명상 플래그가 꺼져 있으면 메뉴에서 뺀다.
  const navItems = isAiMeditationEnabled() ? counselingItems : counselingItems.filter((it) => it.to !== '/app/ai');
  const roleLabel =
    user?.role === 'client' || role === 'client'
      ? '회원 전용'
      : user?.role === 'platform_admin'
        ? '플랫폼 관리자'
        : user?.role === 'org_admin'
          ? '기관 관리자'
          : '코치 전용';

  const handleLogout = async () => {
    await logout();
    navigate(loginPathForRole(user?.role));
  };

  const getBadge = (key: TermKey): React.ReactNode => {
    // 채팅/알림/리포트/클래스 항목에 각각 미읽음 개수를 노출한다 (9 초과 시 9+). 결합 기준은 라벨이 아니라 키다.
    let count: number;
    switch (key) {
      case 'chat':
        count = (chatBadge ?? 0) + (!isAiEnabled() ? 0 : user?.role === 'counselor' && role !== 'client' ? counselorUnread + openRisk : agentBadge ?? 0);
        break;
      case 'notification':
        count = Math.max(notificationBadge ?? 0, sessionBadge ?? 0);
        break;
      case 'report':
        count = reportBadge ?? (role === 'client' || user?.role === 'client' ? unreadReports : pendingReview);
        break;
      case 'class':
        count = 0;
        break;
      default:
        count = 0;
    }
    if (count > 0) {
      return (
        <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#EF4444] text-white font-bold text-[10px] inline-flex items-center justify-center font-mono">
          {count > 9 ? '9+' : count}
        </span>
      );
    }
    return null;
  };

  return (
    <div data-sidebar-root className="flex flex-col gap-7 px-5 py-8 h-full">
      {/* 브랜딩 블록 */}
      <div data-sidebar-brand className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2.5 px-2.5">
          <img
            src="/mb-design/assets/logo_symbol_dark.svg"
            width={28}
            height={13}
            alt=""
          />
          <span className="font-extrabold text-[18px] text-[#5F0080] tracking-tight">
            Mind&nbsp;Breeze
          </span>
        </div>
        <div className="pl-4 flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full shrink-0 ${role === 'client' ? 'bg-[#7C3AED]' : 'bg-[#5F0080]'}`} />
          <span className={`text-[15px] font-semibold tracking-tight ${role === 'client' ? 'text-[#7C3AED]' : 'text-[#5F0080]'}`}>
            {roleLabel}
          </span>
        </div>
      </div>

      <nav data-sidebar-menu className="flex flex-col gap-1">
        {navItems.map((it) => (
          <NavLink
            key={it.to}
            to={it.to}
            end={it.end}
            onClick={onNavigate}
            className={({ isActive }) =>
              `flex items-center gap-3 px-3.5 py-3 rounded-xl text-[15px] text-left transition-colors ${
                isActive
                  ? 'bg-white text-[#5F0080] font-bold shadow-sm'
                  : 'bg-transparent text-[#1F1F1F] font-medium hover:bg-white/60'
              }`
            }
          >
            <StrokeIcon d={it.icon} />
            <span className="flex-1">{it.label || (it.key ? term(it.key) : '')}</span>
            {it.badge != null ? (
              <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#5F0080] text-white font-bold text-[10px] inline-flex items-center justify-center font-mono">
                {it.badge}
              </span>
            ) : (
              it.key ? getBadge(it.key) : null
            )}
          </NavLink>
        ))}
      </nav>

      <div data-sidebar-profile className="mt-auto bg-white rounded-2xl p-4">
        <div className="text-[12px] text-[#6F6F6F] font-mono">{roleLabel}</div>
        <div className="font-bold text-[15px] text-[#1F1F1F] mt-1">
          {user?.name ?? '게스트'}
        </div>
        <div className="text-[12px] text-[#6F6F6F] mt-0.5">
          {user?.email ?? '계정 정보 없음'}
        </div>
      </div>

      <button
        type="button"
        onClick={() => void handleLogout()}
        className="flex items-center gap-3 px-3.5 py-3 mt-2 rounded-xl text-[15px] text-[#C0392B] font-medium hover:bg-red-50 transition-colors w-full text-left"
      >
        <StrokeIcon d={ICONS.logout} />
        로그아웃
      </button>

      {/* 서버 연결 상태 */}
      <div className="flex items-center gap-2 px-1 py-2">
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            wsConnected ? 'bg-[#10B981] animate-pulse' : 'bg-[#EF4444]'
          }`}
        />
        <span className="text-[12px] text-[#6F6F6F]">
          서버연결: {wsConnected ? '양호' : '끊김'}
        </span>
      </div>
    </div>
  );
}
