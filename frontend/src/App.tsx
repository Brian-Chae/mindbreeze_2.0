import OptionalProfilePage from './pages/settings/optional-profile-page';
import { MemberStructureHomePage, MemberClassesPage } from './route-pages';
import { lazy, Suspense, useEffect, type ComponentType, type ReactElement } from 'react';
import { CounselingGate } from './components/routing/counseling-gate';
import { isAiEnabled, isDesignRoutesEnabled } from './lib/feature-flags';
import { useStatusBar } from './lib/native/use-status-bar';
import { useBiosignalResumeSweeper } from './hooks/use-biosignal-resume-sweeper';
import { isNativeApp } from './lib/native/platform';
import { initNativeKeyboard } from './lib/native/keyboard';
// SDD-088: useBlocker(이탈 가드)는 데이터 라우터 전용 — createBrowserRouter 로 전환
import {
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Outlet,
  Route,
  RouterProvider,
  useLocation,
} from 'react-router-dom';
import LandingPage from './pages/LandingPage';

import { useAuthStore } from './stores/authStore';
import { resolvePostLoginPath } from './lib/auth-routing';
import { RoleGuard } from './components/auth/RoleGuard';
import { LegacySessionRedirect } from './components/routing/legacy-session-redirect';
import { LegacyOrgCounselorsRedirect } from './components/routing/legacy-org-counselors-redirect';

// 랜딩에서 사용하지 않는 화면과 분석 라이브러리는 해당 경로를 열 때 불러온다.
const LoginPage = lazy(() => import('./pages/LoginPage'));
const ClientLoginPage = lazy(() => import('./pages/ClientLoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const SignupConfirmPage = lazy(() => import('./pages/SignupConfirmPage'));
const RegisterClientPage = lazy(() => import('./pages/register/RegisterClientPage'));
const RegisterCounselorPage = lazy(() => import('./pages/register/RegisterCounselorPage'));
const RegisterOrganizationPage = lazy(() => import('./pages/register/RegisterOrganizationPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));
const SetPasswordPage = lazy(() => import('./pages/SetPasswordPage'));
// SDD-079: 기존 상담사 소속 추가 초대 수락
const MembershipInvitePage = lazy(() => import('./pages/MembershipInvitePage'));
const CounselorOnboardingPage = lazy(() => import('./pages/onboarding/CounselorOnboardingPage'));
const ClientOnboardingPage = lazy(() => import('./pages/onboarding/ClientOnboardingPage'));
const ClientEssentialsPage = lazy(() => import('./pages/onboarding/ClientEssentialsPage'));
const ClientProfilePage = lazy(() => import('./pages/clients/ClientProfilePage'));
const ClientInvitePage = lazy(() => import('./pages/clients/ClientInvitePage'));
const InviteLandingPage = lazy(() => import('./pages/clients/InviteLandingPage'));
const OrgSearchPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/org/ui-v2/ui-v2-org-search-page').then((module) => ({ default: module.UiV2OrgSearchPage }))
  : import('./pages/org/OrgSearchPage'));
const OrgManagementPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/org/ui-v2/ui-v2-org-management-page').then((module) => ({ default: module.UiV2OrgManagementPage }))
  : import('./pages/org/OrgManagementPage'));
// SDD-082: 기관 관리자 상담사 관리 페이지
// SDD-323: 새 디자인에서는 4탭 구성원 화면(/counselors). 플래그 꺼진 기존 화면은 그대로.
const OrgCounselorsPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/org/ui-v2/ui-v2-org-members-page').then((module) => ({ default: module.UiV2OrgMembersPage }))
  : import('./pages/org/OrgCounselorsPage'));
const MyRequestsPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/org/ui-v2/ui-v2-org-requests-page').then((module) => ({ default: module.UiV2OrgRequestsPage }))
  : import('./pages/org/MyRequestsPage'));
const CredentialDashboardPage = lazy(() => import('./pages/credentials/CredentialDashboardPage'));
const InstantClassPage = lazy(() => import('./pages/classes/instant-class-page').then((m) => ({ default: m.InstantClassPage })));
const ClassSchedulingWizard = lazy(() => import('./pages/classes/class-scheduling-wizard').then((m) => ({ default: m.ClassSchedulingWizard })));
const CreateWizardContainer = lazy(() => import('./components/class/flow/host/CreateWizardContainer').then((m) => ({ default: m.CreateWizardContainer })));
const SessionDetailPage = lazy(() => import('./pages/sessions/SessionDetailPage'));
const SessionLivePage = lazy(() => import('./pages/sessions/SessionLivePage'));
// SDD-088: 독립형 클래스 플레이어 (풀스크린, AppShell 밖)
const ClassPlayerPage = lazy(() => import('./pages/sessions/ClassPlayerPage'));
const SessionSummaryPage = lazy(() => import('./pages/sessions/session-summary-page'));
const ClassReportPage = lazy(() => import('./pages/sessions/class-report-page'));
const SessionRecordPage = lazy(() => import('./pages/records/SessionRecordPage'));
const DesignIndexPage = lazy(() => import('./pages/design/DesignIndexPage'));
const HomepagePage = lazy(() => import('./pages/design/HomepagePage'));
const OperatorAppPage = lazy(() => import('./pages/design/OperatorAppPage'));
const UserAppPage = lazy(() => import('./pages/design/UserAppPage'));
const ReportPage = lazy(() => import('./pages/design/ReportPage'));
const DocsPage = lazy(() => import('./pages/design/DocsPage'));
const ClassPlayerCasesPage = lazy(() => import('./pages/design/ClassPlayerCasesPage'));
const ClassFlowCasesPage = lazy(() => import('./pages/design/ClassFlowCasesPage'));
const ReportSamplePage = lazy(() => import('./pages/reports/ReportSamplePage'));
const ReportDetailPage = lazy(() => import('./pages/reports/ReportDetailPage'));
const ReportViewPage = lazy(() => import('./pages/reports/ReportViewPage'));
const DataCenterPage = lazy(() => import('./pages/data-center/data-center-page'));
const AdminReviewListPage = lazy(() => import('./pages/admin/AdminReviewListPage'));
const AdminReviewDetailPage = lazy(() => import('./pages/admin/AdminReviewDetailPage'));
const UserManagementPage = lazy(() => import('./pages/admin/UserManagementPage'));
const ClientManagementPage = lazy(() => import('./pages/admin/ClientManagementPage'));
const AdminOrgManagementPage = lazy(() => import('./pages/admin/OrgManagementPage'));
const SignupApplicationsPage = lazy(() => import('./pages/admin/SignupApplicationsPage'));
const ChatReportsPage = lazy(() => import('./pages/admin/ChatReportsPage'));
const PrivacyPolicyPage = lazy(() => import('./pages/PrivacyPolicyPage'));
// SDD-220: 약관·위기 도움·측정 안내·계정 삭제 요청(공개 경로)
const TermsPage = lazy(() => import('./pages/terms-page').then((m) => ({ default: m.TermsPage })));
const CrisisHelpPage = lazy(() => import('./pages/crisis-help-page').then((m) => ({ default: m.CrisisHelpPage })));
const MeasurementGuidePage = lazy(() => import('./pages/measurement-guide-page').then((m) => ({ default: m.MeasurementGuidePage })));
const AccountDeletionPage = lazy(() => import('./pages/account-deletion-page'));
const SupportPage = lazy(() => import('./pages/support-page'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const NotificationCenterPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/notifications/ui-v2/ui-v2-notification-center-page').then((module) => ({ default: module.UiV2NotificationCenterPage }))
  : import('./pages/notifications/NotificationCenterPage'));
const ProfessionalProfilePage = lazy(() => import('./pages/settings/professional-profile-page'));
const UploadOverviewPage = lazy(() => import('./pages/upload-status/overview-page'));
const AdminUploadStatusDetailPage = lazy(() => import('./pages/admin/upload-status-detail-page'));
const MyUploadStatusPage = lazy(() => import('./pages/client/my-upload-status-page'));
const ClassUploadStatusPage = lazy(() => import('./pages/classes/class-upload-status-page'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
// SDD-320 후속: 코치 채팅·설정 D안. UI_V2 는 빌드 시 상수 — 운영 빌드에서는 분기와 청크가 제거된다.
const CoachUiV2SettingsPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/coach/ui-v2/ui-v2-coach-settings-page').then((module) => ({ default: module.UiV2CoachSettingsPage }))
  : Promise.resolve({ default: () => <></> }));
const CoachUiV2HomePage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/coach/ui-v2/ui-v2-coach-home-page').then((module) => ({ default: module.UiV2CoachHomePage }))
  : Promise.resolve({ default: () => <></> }));
const CoachUiV2ClassesPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/coach/ui-v2/ui-v2-coach-classes-page').then((module) => ({ default: module.UiV2CoachClassesPage }))
  : Promise.resolve({ default: () => <></> }));
const CoachUiV2ClientsPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/coach/ui-v2/ui-v2-coach-clients-page').then((module) => ({ default: module.UiV2CoachClientsPage }))
  : Promise.resolve({ default: () => <></> }));
const CoachUiV2ReportDetailPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/coach/ui-v2/ui-v2-coach-report-detail-page').then((module) => ({ default: module.UiV2CoachReportDetailPage }))
  : Promise.resolve({ default: () => <></> }));
const LegacyClassesPage = lazy(() => import('./pages/classes/host-classes-page').then((module) => ({ default: module.HostClassesPage })));
const LegacyClientsPage = lazy(() => import('./pages/clients/ClientListPage'));
const LegacyReportsPage = lazy(() => import('./pages/reports/ReportListPage'));
const CoachUiV2ReportsPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/coach/ui-v2/ui-v2-coach-reports-entry').then((module) => ({ default: module.UiV2CoachReportsEntry }))
  : Promise.resolve({ default: () => <></> }));
const LegacyDashboardPage = lazy(() => import('./pages/DashboardPage'));
const CoachUiV2ChatPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/coach/ui-v2/ui-v2-coach-chat-page').then((module) => ({ default: module.UiV2CoachChatPage }))
  : Promise.resolve({ default: () => <></> }));
const ClientAppPage = lazy(() => import('./pages/client/ClientAppPage'));
const HostClassDetailPage = lazy(() => import('./pages/classes/host-class-detail-page').then((module) => ({ default: module.HostClassDetailPage })));
const GuestClassMembershipPage = lazy(() => import('./pages/client/guest-class-membership-page').then(module => ({ default: module.GuestClassMembershipPage })));
// SDD-318: UI_V2 는 빌드 시 상수 — 운영 빌드에서는 D안 분기가 제거된다.
const MemberClassDetailPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/client/ui-v2/ui-v2-class-detail-page').then((module) => ({ default: module.UiV2ClassDetailPage }))
  : import('./pages/client/member-class-detail-page').then((module) => ({ default: module.MemberClassDetailPage })));
const UiV2OptionalProfilePage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/client/ui-v2/ui-v2-optional-profile-page').then((module) => ({ default: module.UiV2OptionalProfilePage }))
  : Promise.resolve({ default: () => <></> }));
const CounselingListPage = lazy(() => import('./pages/counseling/counseling-list-page').then((module) => ({ default: module.CounselingListPage })));
const CounselingDetailPage = lazy(() => import('./pages/counseling/counseling-detail-page').then((module) => ({ default: module.CounselingDetailPage })));
const CodeEntryPage = lazy(() => import('./pages/class/CodeEntryPage'));
// SDD-337: 임시 회원 입구 — 빌드 상수가 꺼진 운영 번들에서는 import 와 라우트가 통째로 제거된다.
const TempEntryPage = import.meta.env.VITE_TEMP_MEMBER_ENTRY_ENABLED === 'true' ? lazy(() => import('./pages/temp-member/TempEntryPage')) : null;
const ClassEntryPage = lazy(() => import('./pages/class/EntryPage'));
// SDD-338: AI 대화형 맞춤 명상 시험판 — 빌드 상수가 꺼진 번들에서는 import 와 라우트가 통째로 제거된다.
const AiMeditationPage = import.meta.env.VITE_AI_MEDITATION_ENABLED === 'true' ? lazy(() => import('./pages/client/ai-meditation/ai-meditation-page')) : null;
const OrgPublicPage = lazy(() => import('./pages/OrgPublicPage'));
const OrgDashboardPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/org/ui-v2/ui-v2-org-dashboard-page').then((module) => ({ default: module.UiV2OrgDashboardPage }))
  : import('./pages/OrgDashboardPage'));
// SDD-320 G: 코치 플레이그라운드 D안. UI_V2 는 빌드 시 상수 — 운영 빌드에서는 분기와 청크가 제거된다.
const PlaygroundPage = lazy(() => import.meta.env.VITE_UI_V2 === 'true'
  ? import('./pages/playground/ui-v2/ui-v2-playground-entry').then((module) => ({ default: module.UiV2PlaygroundEntry }))
  : import('./pages/playground/PlaygroundPage'));

function buildLoginRedirect(pathname: string, search: string): string {
  const next = `${pathname}${search}`;
  return `/login?role=platform_admin&next=${encodeURIComponent(next)}`;
}

/** SDD-320 후속: 플래그 on + 코치(counselor)일 때만 D안 화면. 그 밖의 역할·운영 빌드는 기존 화면. */
function CoachAwareSettings() {
  const role = useAuthStore((s) => s.user?.role);
  if (import.meta.env.VITE_UI_V2 === 'true' && (role === 'counselor' || role === 'org_admin')) return <Suspense fallback={null}><CoachUiV2SettingsPage /></Suspense>;
  return <SettingsPage />;
}
function CoachAwareDashboard() {
  const role = useAuthStore((s) => s.user?.role);
  const useV2 = import.meta.env.VITE_UI_V2 === 'true' && role === 'counselor';
  return useV2 ? <Suspense fallback={null}><CoachUiV2HomePage /></Suspense> : <LegacyDashboardPage />;
}
function CoachAwareList({ V2, Legacy, orgLegacy = false }: { V2: ComponentType; Legacy: ComponentType; orgLegacy?: boolean }) {
  const role = useAuthStore((s) => s.user?.role);
  // SDD-321 기관 정합: 기관관리자도 코치와 같은 목록·상세 화면 부품을 쓴다.
  const useV2 = import.meta.env.VITE_UI_V2 === 'true' && (role === 'counselor' || (role === 'org_admin' && !orgLegacy));
  return useV2 ? <Suspense fallback={null}><V2 /></Suspense> : <Suspense fallback={null}><Legacy /></Suspense>;
}
function CoachAwareChat({ Legacy }: { Legacy: () => ReactElement }) {
  const role = useAuthStore((s) => s.user?.role);
  if (import.meta.env.VITE_UI_V2 === 'true' && (role === 'counselor' || role === 'org_admin')) return <Suspense fallback={null}><CoachUiV2ChatPage /></Suspense>;
  return <Legacy />;
}

/** 로그인 후 역할에 따라 라우팅 */
function RoleRouter() {
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isInitialized = useAuthStore((s) => s.isInitialized);

  if (!isInitialized) return null;

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" replace />;
  }

  return <Navigate to={resolvePostLoginPath(user)} replace />;
}

/** 루트 진입: 네이티브 앱은 랜딩 없이 로그인(또는 로그인 상태면 역할별 홈)으로 바로 이동 */
/** 구 AI 대화 경로(/agent, 푸시 딥링크) → 채팅 목록의 루시(AI) 채널 */
function LegacyAgentRedirect() {
  const location = useLocation();
  // SDD-220: AI 비공개면 루시 채널 대신 채팅 목록으로 보낸다.
  if (!isAiEnabled()) return <Navigate to="/chat" replace />;
  return <Navigate to={`/chat/lucy${location.search}`} replace />;
}

function EntryRoute() {
  if (isNativeApp()) return <RoleRouter />;
  return <LandingPage />;
}

function PlatformAdminRoute({ children }: { children: ReactElement }) {
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isInitialized = useAuthStore((s) => s.isInitialized);

  if (!isInitialized) return null;

  if (!isAuthenticated || !user) {
    return <Navigate to={buildLoginRedirect(location.pathname, location.search)} replace />;
  }

  if (user.role !== 'platform_admin') {
    return <Navigate to="/role-redirect" replace />;
  }

  return children;
}

/** 데이터 라우터 루트 — 부가 화면의 Suspense 셸. 주요 목록은 라우터가 청크를 먼저 준비한다. */
function RootLayout() {
  useStatusBar();
  useBiosignalResumeSweeper(); // SDD-260 W2: 미완료 feature 이어올림(시작·online·복귀·60초)
  useEffect(() => { void initNativeKeyboard(); }, []);
  // SDD-320: 코치 화면 D안 스코프 — 운영 빌드(define 'false')에서는 이 분기와 import 가 제거된다.
  useEffect(() => {
    if (import.meta.env.VITE_UI_V2 !== 'true') return;
    let detach: (() => void) | undefined;
    let cancelled = false;
    void import('./components/ui-v2/ui-v2-coach-scope').then((m) => { if (!cancelled) detach = m.attachCoachScope(router); });
    return () => { cancelled = true; detach?.(); };
  }, []);

  return (
    <Suspense fallback={<div role="status" className="flex min-h-screen items-center justify-center bg-[#FAF8FB] text-sm text-[#5F0080]">화면을 불러오는 중이에요.</div>}>
      <Outlet />
    </Suspense>
  );
}

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<RootLayout />}>
        <Route path="/" element={<EntryRoute />} />
        <Route path="/join" element={<CodeEntryPage />} />
        {TempEntryPage && <Route path="/join/app" element={<TempEntryPage />} />}
        <Route path="/class/:sessionId/enter" element={<ClassEntryPage />} />
        <Route path="/o/:org_code" element={<OrgPublicPage />} />
        <Route path="/privacy" element={<PrivacyPolicyPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/crisis-help" element={<CrisisHelpPage />} />
        <Route path="/measurement-guide" element={<MeasurementGuidePage />} />
        <Route path="/account-deletion" element={<AccountDeletionPage />} />
        <Route path="/support" element={<SupportPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/login/client" element={<ClientLoginPage />} />
        <Route path="/signup/confirm" element={<SignupConfirmPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/register/client" element={<RegisterClientPage />} />
        <Route path="/register/counselor" element={<RegisterCounselorPage />} />
        <Route path="/register/organization" element={<RegisterOrganizationPage />} />
        <Route path="/register/*" element={<Navigate to="/register" replace />} />
        <Route path="/role-redirect" element={<RoleRouter />} />
        {/* 상담사 미연결 회원도 새 읽기 화면에 진입하도록 기존 연결 분기보다 먼저 등록한다. */}
        <Route path="/app" element={<RoleGuard role="client"><MemberStructureHomePage /></RoleGuard>} />
        <Route path="/class-members/:classId" element={<GuestClassMembershipPage />} />
        <Route path="/app/classes" element={<RoleGuard role="client"><MemberClassesPage /></RoleGuard>} />
        <Route path="/app/classes/:classId" element={<RoleGuard role="client"><MemberClassDetailPage /></RoleGuard>} />
        <Route path="/app/counseling" element={<CounselingGate area="member"><RoleGuard role="client"><CounselingListPage role="member" /></RoleGuard></CounselingGate>} />
        <Route path="/app/counseling/:relationshipId" element={<CounselingGate area="member"><RoleGuard role="client"><CounselingDetailPage role="member" /></RoleGuard></CounselingGate>} />
        <Route path="/app/sessions" element={<RoleGuard role="client"><Navigate to="/app/classes" replace /></RoleGuard>} />
        {AiMeditationPage && <Route path="/app/ai" element={<RoleGuard role="client"><AiMeditationPage /></RoleGuard>} />}
        <Route path="/app/profile/upload-status" element={<RoleGuard role="client"><MyUploadStatusPage /></RoleGuard>} />
        <Route path="/app/*" element={<RoleGuard role="client"><ClientAppPage /></RoleGuard>} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/set-password" element={<SetPasswordPage />} />
        <Route path="/membership-invite" element={<MembershipInvitePage />} />
        <Route path="/agent" element={<RoleGuard role="counselor"><LegacyAgentRedirect /></RoleGuard>} />
        <Route path="/dashboard" element={<RoleGuard role="counselor"><Suspense fallback={null}><CoachAwareDashboard /></Suspense></RoleGuard>} />
        <Route path="/dashboard/org" element={<RoleGuard role="org_admin"><OrgDashboardPage /></RoleGuard>} />
        <Route path="/onboarding/counselor" element={<RoleGuard role="counselor" onMismatch="notice"><CounselorOnboardingPage /></RoleGuard>} />
        <Route path="/onboarding/client" element={<RoleGuard role="client" onMismatch="notice"><ClientOnboardingPage /></RoleGuard>} />
        <Route path="/onboarding/client/essentials" element={<RoleGuard role="client" onMismatch="notice"><ClientEssentialsPage /></RoleGuard>} />
        <Route path="/clients" element={<RoleGuard role={['counselor', 'org_admin']}><CoachAwareList V2={CoachUiV2ClientsPage} Legacy={LegacyClientsPage} orgLegacy /></RoleGuard>} />
        <Route path="/clients/invite" element={<RoleGuard role={['counselor', 'org_admin']}><ClientInvitePage /></RoleGuard>} />
        <Route path="/clients/:id" element={<RoleGuard role={['counselor', 'org_admin']}><ClientProfilePage /></RoleGuard>} />
        <Route path="/invite/:token" element={<InviteLandingPage />} />
        <Route path="/report-view" element={<ReportViewPage />} />
        <Route path="/org/search" element={<OrgSearchPage />} />
        {/* SDD-073: /org/register 자가 등록 경로 제거 — 기관 가입 상담 신청으로 대체 */}
        <Route path="/org/register" element={<Navigate to="/register/organization" replace />} />
        <Route path="/org/requests" element={<RoleGuard><MyRequestsPage /></RoleGuard>} />
        {/* SDD-082: static 세그먼트가 :org_id 보다 우선 매칭됨 */}
        <Route path="/counselors" element={<RoleGuard role="org_admin"><OrgCounselorsPage /></RoleGuard>} />
        {/* SDD-323: 구 경로는 새 경로로 이동(쿼리 유지) */}
        <Route path="/org/counselors" element={<RoleGuard role="org_admin"><LegacyOrgCounselorsRedirect /></RoleGuard>} />
        <Route path="/org/data-center" element={<RoleGuard role="org_admin"><DataCenterPage /></RoleGuard>} />
        <Route path="/admin/data-center" element={<PlatformAdminRoute><DataCenterPage /></PlatformAdminRoute>} />
        <Route path="/org/:org_id" element={<OrgManagementPage />} />
        <Route path="/credentials" element={<RoleGuard role={['counselor', 'org_admin']}><CredentialDashboardPage /></RoleGuard>} />
        <Route path="/sessions" element={<RoleGuard role={['counselor', 'org_admin']}><Navigate to="/classes" replace /></RoleGuard>} />
        <Route path="/sessions/new" element={<RoleGuard role={['counselor', 'org_admin']}><Navigate to="/classes/new" replace /></RoleGuard>} />
        <Route path="/sessions/:id" element={<RoleGuard role={['counselor', 'org_admin']}><LegacySessionRedirect /></RoleGuard>} />
        <Route path="/classes" element={<RoleGuard role={['counselor', 'org_admin']}><CoachAwareList V2={CoachUiV2ClassesPage} Legacy={LegacyClassesPage} /></RoleGuard>} />
        <Route path="/classes/now" element={<RoleGuard role={['counselor', 'org_admin']}><InstantClassPage /></RoleGuard>} />
        <Route path="/classes/new" element={<RoleGuard role={['counselor', 'org_admin']}><ClassSchedulingWizard /></RoleGuard>} />
        <Route path="/classes/:classId" element={<RoleGuard role={['counselor', 'org_admin']}><HostClassDetailPage /></RoleGuard>} />
        <Route path="/classes/:classId/sessions" element={<RoleGuard role={['counselor', 'org_admin']}><HostClassDetailPage /></RoleGuard>} />
        <Route path="/classes/:classId/members" element={<RoleGuard role={['counselor', 'org_admin']}><HostClassDetailPage /></RoleGuard>} />
        <Route path="/classes/:classId/settings" element={<RoleGuard role={['counselor', 'org_admin']}><HostClassDetailPage /></RoleGuard>} />
        <Route path="/classes/:classId/schedule" element={<RoleGuard role={['counselor', 'org_admin']}><HostClassDetailPage /></RoleGuard>} />
        {/* 기존 상세가 읽는 내부 파라미터 이름 id를 유지한다(값은 회차 식별자다). */}
        <Route path="/classes/:classId/sessions/:id" element={<RoleGuard role={['counselor', 'org_admin']}><SessionDetailPage /></RoleGuard>} />
        <Route path="/counseling" element={<CounselingGate area="host"><RoleGuard role={['counselor', 'org_admin']}><CounselingListPage role="host" /></RoleGuard></CounselingGate>} />
        <Route path="/counseling/new" element={<CounselingGate area="host"><RoleGuard role={['counselor', 'org_admin']}><CreateWizardContainer /></RoleGuard></CounselingGate>} />
        <Route path="/counseling/:relationshipId" element={<CounselingGate area="host"><RoleGuard role={['counselor', 'org_admin']}><CounselingDetailPage role="host" /></RoleGuard></CounselingGate>} />
        <Route path="/counseling/:relationshipId/sessions/:id" element={<CounselingGate area="host"><RoleGuard role={['counselor', 'org_admin']}><SessionDetailPage /></RoleGuard></CounselingGate>} />
        {/* SDD-088: /live 는 하위 호환 리다이렉트, 실제 화면은 /player */}
        <Route path="/sessions/:id/live" element={<SessionLivePage />} />
        <Route path="/sessions/:id/player" element={<ClassPlayerPage />} />
        <Route path="/sessions/:id/summary" element={<RoleGuard role={['counselor', 'org_admin']}><SessionSummaryPage /></RoleGuard>} />
        <Route path="/sessions/:id/class-report" element={<RoleGuard role={['counselor', 'org_admin']}><ClassReportPage /></RoleGuard>} />
        <Route path="/sessions/:id/record" element={<SessionRecordPage />} />
        <Route path="/chat" lazy={async () => {
          const module = await import('./pages/chat/ChatPage');
          return { element: <RoleGuard><CoachAwareChat Legacy={module.default} /></RoleGuard> };
        }} />
        <Route path="/chat/:roomId" lazy={async () => {
          const module = await import('./pages/chat/ChatPage');
          return { element: <RoleGuard><CoachAwareChat Legacy={module.default} /></RoleGuard> };
        }} />
        {/* SDD-220: 디자인 시안 경로는 운영 빌드에서 등록하지 않는다(심사 노출 방지). */}
        {isDesignRoutesEnabled() && (
          <>
            <Route path="/design" element={<DesignIndexPage />} />
            <Route path="/design/homepage" element={<HomepagePage />} />
            <Route path="/design/app" element={<OperatorAppPage />} />
            <Route path="/design/user-app" element={<UserAppPage />} />
            <Route path="/design/report" element={<ReportPage />} />
            <Route path="/design/docs" element={<DocsPage />} />
            <Route path="/design/class-player" element={<ClassPlayerCasesPage />} />
            <Route path="/design/class-flow" element={<ClassFlowCasesPage />} />
          </>
        )}
        <Route path="/admin" element={<PlatformAdminRoute><Navigate to="/admin/orgs" replace /></PlatformAdminRoute>} />
        {/* 11/9 대표 지시: 리포트 목록은 운영 웹 레이아웃(클래스 › 회차 › 회원 계층 + 오른쪽 검토 창)을 그대로 쓴다. 셸·사이드바는 새 디자인 유지. */}
        <Route path="/reports" element={<RoleGuard role={['counselor', 'org_admin']}><CoachAwareList V2={CoachUiV2ReportsPage} Legacy={LegacyReportsPage} /></RoleGuard>} />
        <Route path="/reports/sample" element={<ReportSamplePage />} />
        <Route path="/reports/:id" element={<RoleGuard role={['counselor', 'org_admin']}><CoachAwareList V2={CoachUiV2ReportDetailPage} Legacy={ReportDetailPage} /></RoleGuard>} />
        <Route
          path="/admin/reviews"
          element={(
            <PlatformAdminRoute>
              <AdminReviewListPage />
            </PlatformAdminRoute>
          )}
        />
        <Route
          path="/admin/reviews/:targetType/:id"
          element={(
            <PlatformAdminRoute>
              <AdminReviewDetailPage />
            </PlatformAdminRoute>
          )}
        />
        <Route
          path="/admin/users"
          element={(
            <PlatformAdminRoute>
              <UserManagementPage />
            </PlatformAdminRoute>
          )}
        />
        <Route
          path="/admin/chat-reports"
          element={(
            <PlatformAdminRoute>
              <ChatReportsPage />
            </PlatformAdminRoute>
          )}
        />
        <Route
          path="/admin/clients"
          element={(
            <PlatformAdminRoute>
              <ClientManagementPage />
            </PlatformAdminRoute>
          )}
        />
        <Route
          path="/admin/orgs"
          element={(
            <PlatformAdminRoute>
              <AdminOrgManagementPage />
            </PlatformAdminRoute>
          )}
        />
        <Route
          path="/admin/applications"
          element={(
            <PlatformAdminRoute>
              <SignupApplicationsPage />
            </PlatformAdminRoute>
          )}
        />
        <Route path="/notifications" element={<RoleGuard><NotificationCenterPage /></RoleGuard>} />
        <Route path="/settings/optional-profile" element={<RoleGuard role="client">{import.meta.env.VITE_UI_V2 === 'true' ? <Suspense fallback={null}><UiV2OptionalProfilePage /></Suspense> : <OptionalProfilePage />}</RoleGuard>} />
        <Route path="/settings" element={<RoleGuard><CoachAwareSettings /></RoleGuard>} />
        {/* SDD-261: 데이터 저장·업로드 현황(서버 수신 기준). 권한은 서버가 최종 판정한다. */}
        {/* SDD-263: 데이터 현황 전체 회차 목록(정식 메뉴). SDD-261 의 설정 하위 picker 화면은 목록으로 대체한다. */}
        <Route path="/upload-status" element={<RoleGuard role={['counselor', 'org_admin']}><UploadOverviewPage /></RoleGuard>} />
        <Route path="/settings/upload-status" element={<Navigate to="/upload-status" replace />} />
        <Route path="/admin/upload-status" element={<PlatformAdminRoute><UploadOverviewPage platform /></PlatformAdminRoute>} />
        <Route path="/admin/upload-status/:classId/:sessionId" element={<PlatformAdminRoute><AdminUploadStatusDetailPage /></PlatformAdminRoute>} />
        <Route path="/classes/:classId/sessions/:sessionId/upload-status" element={<RoleGuard role={['counselor', 'org_admin']}><ClassUploadStatusPage /></RoleGuard>} />
        <Route path="/profile/professional" element={<RoleGuard role={['counselor', 'org_admin']}><ProfessionalProfilePage /></RoleGuard>} />
        <Route path="/playground" element={<RoleGuard><PlaygroundPage /></RoleGuard>} />
        {/* 정의되지 않은 경로는 전역 404 화면으로 처리한다 */}
        <Route path="*" element={<NotFoundPage />} />
    </Route>,
  ),
);

function App() {
  return <RouterProvider router={router} />;
}

export default App;
