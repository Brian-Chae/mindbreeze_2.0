// SDD-337 — 임시 회원(코드로 바로 입장) API. 계약: specs/sdd-337-guest-temp-member/api-contract.md
// 서버 스위치가 꺼져 있으면 /temp-members/* 는 404 다. 이 파일은 입구 플래그가 켜진 빌드에서만 번들에 들어간다.
import { apiClient, tokenStorage } from '../api/client';
import type { ConsentPayload, LoginResponse, User } from '../api/auth';
import type { SocialCredential } from '../../stores/social-signup-store';
import type { EnterResult, EntryGender } from '../api/class-flow';

export interface TempEnterPayload {
  code: string;
  name: string;
  gender: EntryGender;
  /** YYYY-MM — 일자는 수집하지 않는다(서버가 해당 월 1일로 저장) */
  birth_ym: string;
  device_token?: string;
  recording_consent?: boolean;
  recording_notice_version?: string;
  eeg_collection_consent?: boolean;
  eeg_notice_version?: string;
  /** 공용 기기 '다른 사람으로 참여' — true 면 서버가 device_token 을 무시한다 */
  new_person?: boolean;
}

export interface TempEnterResponse {
  access_token: string;
  token_type: string;
  refresh_token?: string | null;
  user: User & { is_temp_member: true };
  device_token: string;
  temp_expires_at: string | null;
  enter: EnterResult;
}

export interface TempMemberMe {
  is_temp_member: boolean;
  temp_expires_at: string | null;
  days_left: number | null;
  report_email_masked: string | null;
  promoted: boolean;
}

export type TempReportStatus = 'generating' | 'queued' | 'sent' | 'pending_review';

export interface TempReportEmailResponse { status: TempReportStatus; message: string }

export interface TempPromotePayload {
  email: string;
  password: string;
  email_verify_token: string;
  consents: ConsentPayload;
  birth_date?: string;
}

export interface TempMergeResult { merged_sessions: number; deduped: number }

/** 입장(무인증). 같은 device_token 이면 같은 계정(200), 새 계정이면 201. */
export const tempEnter = (payload: TempEnterPayload): Promise<TempEnterResponse> =>
  apiClient.post<TempEnterResponse>('/temp-members/enter', payload, { skipAuth: true });

export const getTempMemberMe = (): Promise<TempMemberMe> => apiClient.get<TempMemberMe>('/temp-members/me');

export const sendTempReportEmail = (sessionId: string, email: string, emailVerifyToken: string): Promise<TempReportEmailResponse> =>
  apiClient.post<TempReportEmailResponse>('/temp-members/report-email', { session_id: sessionId, email, email_verify_token: emailVerifyToken });

export const promoteTempMember = (payload: TempPromotePayload): Promise<LoginResponse> =>
  apiClient.post<LoginResponse>('/temp-members/promote', payload);

/**
 * 기존 계정 JWT(Authorization)로 호출하고, 임시 계정의 access JWT 를 본문에 싣는다. 멱등.
 * 현재 메모리 토큰은 임시 계정 것이므로 skipAuth 로 막고 기존 계정 토큰을 헤더에 직접 싣는다.
 */
export const mergeTempMember = (existingAccessToken: string, tempAccessToken: string, sessionId?: string): Promise<TempMergeResult> =>
  apiClient.post<TempMergeResult>(
    '/temp-members/merge',
    { temp_access_token: tempAccessToken, ...(sessionId ? { session_id: sessionId } : {}) },
    { skipAuth: true, headers: { Authorization: `Bearer ${existingAccessToken}` } },
  );


/** 공급자 인증 오류(401)는 임시 세션의 만료가 아니므로 전역 refresh·로그인 이동을 건너뛴다. */
export function promoteTempSocial(credential: SocialCredential, consents?: ConsentPayload): Promise<LoginResponse> {
  const token = tokenStorage.getAccess();
  const options = { skipAuth: true, headers: token ? { Authorization: `Bearer ${token}` } : undefined };
  const payload = credential.provider === 'google'
    ? { [credential.tokenKind]: credential.token }
    : { id_token: credential.idToken, nonce: credential.nonce, authorization_code: credential.authorizationCode, name: credential.name };
  return apiClient.post<LoginResponse>(`/temp-members/promote/${credential.provider}`, { ...payload, role: 'client', consents, remember_me: true }, options);
}
