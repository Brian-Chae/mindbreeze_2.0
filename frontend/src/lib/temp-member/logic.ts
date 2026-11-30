// SDD-337 — 임시 회원 입장 순수 로직(검증·오류 분류). 화면과 분리해 단위 시험한다.
import { ApiError } from '../api/client';
import { apiErrorCode } from '../api/auth';
import type { EntryGender } from '../api/class-flow';
import { birthToIso } from '../class/flow/member-entry';

export interface TempInfoDraft { name: string; gender: EntryGender | null; birth: string }
export interface TempInfoErrors { name?: string; gender?: string; birth?: string }

export const emptyTempInfo = (): TempInfoDraft => ({ name: '', gender: null, birth: '' });

/** 이름·성별·생년월(연·월) 필수. 일자는 받지 않는다. */
export function validateTempInfo(draft: TempInfoDraft, now: Date = new Date()): TempInfoErrors {
  const errors: TempInfoErrors = {};
  const name = draft.name.trim();
  if (name.length === 0 || name.length > 100) errors.name = '이름을 입력해 주세요';
  if (draft.gender === null) errors.gender = '성별을 선택해 주세요';
  if (birthToIso(draft.birth, now) === null) errors.birth = '생년월을 선택해 주세요';
  return errors;
}

export type TempEnterFailure = 'under_age' | 'invalid_code' | 'closed' | 'unavailable' | 'invalid_input' | 'throttled' | 'error';

/** 입장 실패 → 안내 종류. 서버 스위치 off(404 + 일반 Not Found)는 코드 무효와 같은 404 라 호출부가 단계로 구분한다. */
export function classifyTempEnterError(error: unknown): TempEnterFailure {
  if (!(error instanceof ApiError)) return 'error';
  if (error.status === 403 && apiErrorCode(error) === 'UNDER_AGE') return 'under_age';
  // 서버 스위치가 꺼져 있으면 라우트 자체가 없어 일반 'Not Found' 로 온다(코드 무효는 별도 문구).
  if (error.status === 404) return (error.data as { detail?: unknown } | null)?.detail === 'Not Found' ? 'unavailable' : 'invalid_code';
  if (error.status === 409) return 'closed';
  if (error.status === 422) return 'invalid_input';
  if (error.status === 429) return 'throttled';
  return 'error';
}

export const TEMP_ENTER_MESSAGES: Record<TempEnterFailure, string> = {
  under_age: '만 14세 이상만 참여할 수 있어요',
  invalid_code: '코드를 확인해 주세요. 4자리를 다시 입력해 주세요',
  closed: '이미 닫힌 클래스예요. 코치에게 확인해 주세요',
  unavailable: '지금은 사용할 수 없어요',
  invalid_input: '입력한 정보를 다시 확인해 주세요',
  throttled: '잠시 후 다시 시도해 주세요',
  error: '잠시 문제가 생겼어요. 다시 시도해 주세요',
};

/** 승격·메일 요청 등에서 서버가 이미 가입된 이메일로 거절했는지 */
export function isEmailExists(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409
    && (apiErrorCode(error) === 'EMAIL_EXISTS' || apiErrorCode(error) === null);
}

/** 앱(네이티브)이 아니면 비회원 신규 입장이 막혀 앱 안내로 보낸다 — 서버 403 USE_APP_TEMP_ENTRY */
export function isUseAppError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && apiErrorCode(error) === 'USE_APP_TEMP_ENTRY';
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
