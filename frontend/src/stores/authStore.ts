// 인증 전역 상태 (Zustand)
// access token은 메모리에만 보관, refresh token은 httpOnly cookie로 관리

import { clearListCache } from '../lib/class-structure/list-cache';
import { create } from 'zustand';
import {
  ApiError,
  tokenStorage,
  refreshAccessTokenResult,
  type RefreshFailureReason,
  clearNativeRefresh,
  BASE_URL,
} from '../lib/api/client';
import { isNativeAuthReady, nativeSignOut } from '../lib/native-auth';
// API7-07: 로그아웃 시 실시간 네임스페이스(/chat·/record·/session-live) 연결을 정리한다.
import {
  disconnectChatSocket,
  disconnectRecordSocket,
  disconnectSessionLiveSocket,
} from '../lib/socket';
import {
  getUserMe,
  login as apiLogin,
  registerClient as apiRegisterClient,
  logout as apiLogout,
  refreshToken as apiRefresh,
  loginGoogle as apiLoginGoogle,
  loginApple as apiLoginApple,
  type AppleLoginPayload,
  type ConsentPayload,
  type User,
  type UserRole,
  type ClientRegisterPayload,
  type LoginResponse,
} from '../lib/api/auth';

const USER_KEY = 'mb_user';
let authEpoch = 0;

/**
 * API7-01: 세션 복구 실패 안내. network/server 는 세션 만료가 아니므로
 * 사용자에게 안내하고 재시도할 수 있게 한다(invalid 는 즉시 로그아웃이라 노출하지 않는다).
 */
export interface SessionRecoveryNotice {
  reason: RefreshFailureReason;
  message: string;
}

const recoveryNotice = (reason: RefreshFailureReason): SessionRecoveryNotice => ({
  reason,
  message:
    reason === 'server'
      ? '서버가 일시적으로 응답하지 않아 로그인 상태를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.'
      : '네트워크 연결이 불안정해 로그인 상태를 확인하지 못했습니다. 연결을 확인한 후 다시 시도해 주세요.',
});

interface AuthState {
  user: User | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  isInitialized: boolean;
  /** 세션 복구(초기 refresh) 실패 안내. 정상/세션 만료 시 null. */
  sessionError: SessionRecoveryNotice | null;

  initialize: () => void;
  /** 세션 복구 재시도 — initialize() 를 다시 실행한다. */
  retryInitialize: () => void;
  login: (email: string, password: string, role?: UserRole, rememberMe?: boolean) => Promise<User>;
  loginGoogle: (idToken: string, inviteToken?: string, role?: string, rememberMe?: boolean, consents?: ConsentPayload, tokenKind?: 'access_token' | 'id_token', birthDate?: string, gender?: 'male' | 'female' | 'other', name?: string, counselorCode?: string) => Promise<User>;
  loginApple: (payload: Omit<AppleLoginPayload, 'remember_me'>, rememberMe?: boolean) => Promise<User>;
  devLogin: (userId: string) => Promise<User>;
  registerClient: (data: ClientRegisterPayload, rememberMe?: boolean) => Promise<User>;
  /** SDD-337: 이미 받은 로그인 응답(임시 회원 입장·승격·합치기 후 기존 계정)을 로그인 상태로 채택한다. */
  adoptLogin: (res: LoginResponse) => User;
  refreshAuth: () => Promise<boolean>;
  logout: () => Promise<void>;
  setUser: (user: User) => void;
}

const persistUser = (user: User | null): void => {
  if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
  else localStorage.removeItem(USER_KEY);
};

const loadUser = (): User | null => {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
};

const applyLogin = (res: LoginResponse, requestedRole?: string): User => {
  if (!res.user?.role) throw new ApiError(502, '로그인 응답을 확인할 수 없습니다.', null);
  if (requestedRole && res.user.role !== requestedRole) {
    throw new ApiError(403, '선택한 로그인 유형과 계정 유형이 다릅니다. 올바른 탭에서 다시 로그인해 주세요.', null);
  }
  authEpoch += 1;
  tokenStorage.set(res.access_token); // refresh는 httpOnly cookie로 백엔드가 설정
  persistUser(res.user);
  return res.user;
};

/** API7-07: 남아 있는 모든 실시간 네임스페이스 소켓을 닫는다(로그아웃·세션 만료 공용). */
function disconnectAllSockets(): void {
  disconnectChatSocket();
  disconnectRecordSocket();
  disconnectSessionLiveSocket();
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  accessToken: null,
  isAuthenticated: false,
  isInitialized: false,
  sessionError: null,

  initialize: (): void => {
    const epoch = ++authEpoch;
    const user = loadUser();
    // SDD-139: localStorage(mb_user) 존재만으로 인증을 확정하지 않는다.
    // 서버 refresh 검증 성공 전까지 isInitialized=false 로 두어 UI 게이트가
    // 통과하지 못하게 하고, 검증 완료 후에만 isAuthenticated 를 확정한다.
    set({
      user,
      accessToken: null,
      isAuthenticated: false,
      isInitialized: false,
      sessionError: null,
    });
    if (!user) {
      set({ isInitialized: true });
      return;
    }
    // access token 복구 — refresh(httpOnly cookie)로 메모리 재적재.
    // API7-01: 실패 원인을 구분한다. 네트워크/서버 문제로 null 이 왔다고
    // 세션을 폐기(persistUser(null))하면, 일시적 장애에 사용자가 강제 로그아웃된다.
    void refreshAccessTokenResult().then(async (result) => {
      if (epoch !== authEpoch) return;
      if (result.ok) {
        try {
          const freshUser = await getUserMe();
          if (epoch !== authEpoch) return;
          persistUser(freshUser);
          set({ user: freshUser, accessToken: result.token, isAuthenticated: true, isInitialized: true, sessionError: null });
        } catch {
          if (epoch !== authEpoch) return;
          set({ accessToken: result.token, isAuthenticated: true, isInitialized: true, sessionError: recoveryNotice('network') });
        }
        return;
      }
      if (result.reason === 'invalid') {
        // refresh 토큰이 실제로 만료/폐기된 경우(4xx)에만 세션을 폐기한다.
        tokenStorage.clear();
        persistUser(null);
        set({
          user: null,
          accessToken: null,
          isAuthenticated: false,
          isInitialized: true,
          sessionError: null,
        });
        return;
      }
      // network/server: 세션 만료가 아니므로 사용자 정보를 유지한 채 안내 + 재시도를 노출한다.
      // 메모리 access token 은 없지만, 연결이 복구되면 다음 API 401 이 refresh 로 자가 복구된다.
      set({
        accessToken: null,
        isAuthenticated: true,
        isInitialized: true,
        sessionError: recoveryNotice(result.reason),
      });
    });
  },

  retryInitialize: (): void => {
    get().initialize();
  },

  login: async (email, password, role, rememberMe = true): Promise<User> => {
    const res = await apiLogin(email, password, role, rememberMe);
    const user = applyLogin(res, role);
    set({ user, accessToken: res.access_token, isAuthenticated: true, isInitialized: true, sessionError: null });
    return user;
  },

  loginGoogle: async (idToken, inviteToken, role, rememberMe = true, consents, tokenKind = 'access_token', birthDate, gender, name, counselorCode): Promise<User> => {
    const res = await apiLoginGoogle(
      { [tokenKind]: idToken, invite_token: inviteToken, role, consents, birth_date: birthDate, gender, name, counselor_code: counselorCode },
      rememberMe,
    );
    const user = applyLogin(res, role);
    set({ user, accessToken: res.access_token, isAuthenticated: true, isInitialized: true, sessionError: null });
    return user;
  },

  loginApple: async (payload, rememberMe = true): Promise<User> => {
    const res = await apiLoginApple(payload, rememberMe);
    const user = applyLogin(res, payload.role);
    set({ user, accessToken: res.access_token, isAuthenticated: true, isInitialized: true, sessionError: null });
    return user;
  },

  // SEC-05: dev 인증 모듈은 프로덕션 번들에서 제외한다.
  // import.meta.env.DEV 게이트 + 동적 import로 dev 빌드에서만 로드된다.
  devLogin: async (userId): Promise<User> => {
    if (!import.meta.env.DEV) {
      throw new ApiError(404, 'dev 로그인은 개발 환경에서만 사용할 수 있습니다.', null);
    }
    const { loginDevUser } = await import('../lib/api/devAuth');
    const res = await loginDevUser(userId);
    const user = applyLogin(res);
    set({ user, accessToken: res.access_token, isAuthenticated: true, isInitialized: true, sessionError: null });
    return user;
  },

  registerClient: async (data, rememberMe = true): Promise<User> => {
    const res = await apiRegisterClient(data, rememberMe);
    const user = applyLogin(res);
    set({ user, accessToken: res.access_token, isAuthenticated: true, isInitialized: true, sessionError: null });
    return user;
  },

  adoptLogin: (res): User => {
    const user = applyLogin(res);
    set({ user, accessToken: res.access_token, isAuthenticated: true, isInitialized: true, sessionError: null });
    return user;
  },

  refreshAuth: async (): Promise<boolean> => {
    try {
      if (isNativeAuthReady()) {
        // SDD-305: 앱은 native 인증 조정자를 거친다(쿠키/복사본 refresh 로 독립 회전하지 않는다).
        const r = await refreshAccessTokenResult();
        if (!r.ok) return false;
        set({ accessToken: r.token, sessionError: null });
        return true;
      }
      const res = await apiRefresh();
      tokenStorage.set(res.access_token);
      set({ accessToken: res.access_token, sessionError: null });
      return true;
    } catch {
      return false;
    }
  },

  logout: async (): Promise<void> => {
    authEpoch += 1;
    try {
      const { revokePushRegistration } = await import('../lib/native/push');
      await revokePushRegistration();
    } catch {
      // 오프라인 해지 실패가 로컬 로그아웃을 막지 않는다.
    }
    try {
      // SDD-192: 웹 푸시 구독은 인증 토큰 폐기 전에 서버·브라우저 양쪽에서 해지한다.
      const { disableWebPush } = await import('../lib/web-push');
      await disableWebPush();
    } catch {
      // 웹 푸시 해지 실패가 로컬 로그아웃을 막지 않는다.
    }
    try {
      // 소셜(Google·Apple) 세션도 함께 정리해야 다음 로그인에서 다른 계정을 고를 수 있다.
      const { clearSocialSessions } = await import('../lib/native/social-session');
      await clearSocialSessions();
    } catch {
      // 소셜 세션 정리 실패가 로컬 로그아웃을 막지 않는다.
    }
    try {
      await apiLogout();
    } catch {
      // 서버 에러는 무시하고 로컬 상태만 정리
    }
    // SDD-305: native 조정자의 refresh 폐기(서버 best-effort) + 진행 중 갱신 응답 무효화 + 저장소 비움
    await nativeSignOut(BASE_URL);
    tokenStorage.clear();
    clearNativeRefresh();
    persistUser(null);
    clearListCache();
    set({ user: null, accessToken: null, isAuthenticated: false, sessionError: null });
    // API7-07: 로그아웃 후에도 이전 사용자 토큰으로 연결된 채 남던 실시간 소켓을 닫는다.
    disconnectAllSockets();

    // STORE-07 / API7-11: 로그아웃 시 사용자 종속 스토어(알림·채팅·세션)를 초기화하여
    // 이전 사용자의 알림/메시지/선택 세션 데이터가 다음 로그인 사용자에게 노출되지 않게 한다.
    // authStore ↔ notificationStore/chatStore/sessionStore 순환 import 를 피하려고
    // 정적 import 대신 동적 import 로 지연 로드한다.
    try {
      const [{ useNotificationStore }, { useChatStore }, { useSessionStore }] = await Promise.all([
        import('./notificationStore'),
        import('./chatStore'),
        import('./sessionStore'),
      ]);
      useNotificationStore.getState().reset();
      useChatStore.getState().reset();
      useSessionStore.getState().reset();
    } catch (error) {
      console.warn('로그아웃 중 클라이언트 스토어 초기화 실패:', error);
    }
  },

  setUser: (user): void => {
    persistUser(user);
    set({ user });
  },
}));

// ── API7-03/05/06: 토큰 단일 소스 동기화 · 세션 만료 · 다중 탭 ────────────────
//
// tokenStorage(모듈 메모리)를 access token 의 단일 소스로 두고, 변경을 authStore 로
// 미러링한다. 401 자동 갱신이 tokenStorage 만 갱신해 authStore.accessToken(소켓 인증에
// 사용)이 만료 토큰으로 남던 문제(API7-03)를 해소한다.
tokenStorage.subscribe((token) => {
  if (useAuthStore.getState().accessToken !== token) {
    useAuthStore.setState({ accessToken: token });
  }
});

/** 세션 만료(API7-05) — client.ts 의 terminateSession 이 발행한다. */
function handleSessionExpired(): void {
  authEpoch += 1;
  void nativeSignOut();
  tokenStorage.clear();
  disconnectAllSockets();
  useAuthStore.setState({ user: null, isAuthenticated: false, isInitialized: true, sessionError: null });
}

/** 다른 탭의 로그아웃/로그인(API7-06) — storage 이벤트는 다른 탭에서만 발생한다. */
function handleAuthStorageEvent(event: StorageEvent): void {
  if (event.key !== USER_KEY) return;
  if (event.newValue === null) {
    // 다른 탭에서 로그아웃 → 이 탭도 즉시 정리한다.
    handleSessionExpired();
    return;
  }
  if (event.newValue === event.oldValue) return;
  // 다른 탭에서 사용자 전환/로그인 → 사용자 정보를 갱신하고, 메모리 토큰은 비워
  // 다음 요청에서 새 사용자로 refresh 되게 한다(이전 사용자 토큰 오사용 방지).
  try {
    const nextUser = JSON.parse(event.newValue) as User;
    authEpoch += 1;
    tokenStorage.clear();
    useAuthStore.setState({ user: nextUser, isAuthenticated: true, isInitialized: true, sessionError: null });
  } catch {
    // 손상된 저장값은 무시한다.
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('mb:session-expired', handleSessionExpired);
  window.addEventListener('storage', handleAuthStorageEvent);
}
