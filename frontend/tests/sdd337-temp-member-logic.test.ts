// SDD-337 — 임시 회원 입장 로직: 검증·오류 분류·기기 보관·API 계약(모킹).
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api/client';
import { classifyTempEnterError, isEmailExists, isUseAppError, validateTempInfo, emptyTempInfo, TEMP_ENTER_MESSAGES } from '../src/lib/temp-member/logic';
import { clearTempDevice, loadTempDevice, prepareTempDevice, saveTempDevice } from '../src/lib/temp-member/device';
import { retentionLabel } from '../src/lib/clients/member-type';

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/api/client', async (orig) => ({ ...(await orig<object>()), apiClient: { post, get } }));

const NOW = new Date('2026-11-30T00:00:00+09:00');

describe('validateTempInfo', () => {
  it('이름·성별·생년월 모두 필수', () => {
    expect(Object.keys(validateTempInfo(emptyTempInfo(), NOW)).sort()).toEqual(['birth', 'gender', 'name']);
  });
  it('연·월이 있으면 통과, 일자·미래월은 거부', () => {
    expect(validateTempInfo({ name: '김바람', gender: 'female', birth: '1990-05' }, NOW)).toEqual({});
    expect(validateTempInfo({ name: '김바람', gender: 'female', birth: '1990-05-16' }, NOW).birth).toBeDefined();
    expect(validateTempInfo({ name: '김바람', gender: 'female', birth: '2027-01' }, NOW).birth).toBeDefined();
  });
});

describe('classifyTempEnterError', () => {
  it('상태·코드별 분류', () => {
    expect(classifyTempEnterError(new ApiError(403, 'x', { detail: { code: 'UNDER_AGE' } }))).toBe('under_age');
    expect(classifyTempEnterError(new ApiError(404, 'x', { detail: '입장 코드를 확인해 주세요' }))).toBe('invalid_code');
    expect(classifyTempEnterError(new ApiError(404, 'x', { detail: 'Not Found' }))).toBe('unavailable');
    expect(classifyTempEnterError(new ApiError(409, 'x', null))).toBe('closed');
    expect(classifyTempEnterError(new ApiError(422, 'x', null))).toBe('invalid_input');
    expect(classifyTempEnterError(new ApiError(429, 'x', null))).toBe('throttled');
    expect(classifyTempEnterError(new Error('network'))).toBe('error');
    expect(TEMP_ENTER_MESSAGES.unavailable).toBe('지금은 사용할 수 없어요');
  });
  it('이메일 중복·앱 전용 안내 판별', () => {
    expect(isEmailExists(new ApiError(409, 'x', { detail: { code: 'EMAIL_EXISTS' } }))).toBe(true);
    expect(isEmailExists(new ApiError(400, 'x', null))).toBe(false);
    expect(isUseAppError(new ApiError(403, 'x', { detail: { code: 'USE_APP_TEMP_ENTRY' } }))).toBe(true);
  });
});

describe('기기 보관', () => {
  beforeEach(() => localStorage.clear());
  it('저장·복원·삭제', () => {
    expect(loadTempDevice()).toBeNull();
    saveTempDevice({ deviceToken: 'tok', name: '김바람', gender: 'female', birthYm: '1990-05' });
    expect(loadTempDevice()).toEqual({ deviceToken: 'tok', name: '김바람', gender: 'female', birthYm: '1990-05' });
    clearTempDevice();
    expect(loadTempDevice()).toBeNull();
  });
  it('첫 입장 전 기기 토큰을 보관해 응답 유실 후에도 같은 사람은 같은 토큰을 보낸다', () => {
    const info = { name: '테스트', gender: 'other', birthYm: '1990-05' } as const;
    const first = prepareTempDevice(info);
    expect(first.deviceToken).toMatch(/^[a-f0-9]{64}$/);
    expect(loadTempDevice()).toEqual(first);
    expect(prepareTempDevice(info)).toEqual(first);
    clearTempDevice();
    expect(prepareTempDevice(info).deviceToken).not.toBe(first.deviceToken);
  });
  it('손상된 값은 무시', () => {
    localStorage.setItem('mb_temp_device', '{"deviceToken":1}');
    expect(loadTempDevice()).toBeNull();
    localStorage.setItem('mb_temp_device', 'not-json');
    expect(loadTempDevice()).toBeNull();
  });
});

describe('API 계약', () => {
  beforeEach(() => { post.mockReset(); get.mockReset(); post.mockResolvedValue({}); get.mockResolvedValue({}); });
  it('enter 는 무인증, new_person 이면 device_token 없이', async () => {
    const api = await import('../src/lib/temp-member/api');
    await api.tempEnter({ code: '1234', name: 'a', gender: 'male', birth_ym: '1990-05', new_person: true });
    expect(post).toHaveBeenCalledWith('/temp-members/enter', expect.objectContaining({ new_person: true, birth_ym: '1990-05' }), { skipAuth: true });
    expect(post.mock.calls[0][1]).not.toHaveProperty('device_token');
  });
  it('report-email·promote 계약 필드', async () => {
    const api = await import('../src/lib/temp-member/api');
    await api.sendTempReportEmail('s1', 'a@b.co', 'verified-email');
    expect(post).toHaveBeenLastCalledWith('/temp-members/report-email', { session_id: 's1', email: 'a@b.co', email_verify_token: 'verified-email' });
    await api.promoteTempMember({ email: 'a@b.co', password: 'pw', email_verify_token: 't', consents: { tos: true, privacy: true, sensitive: true } });
    expect(post.mock.calls.at(-1)?.[0]).toBe('/temp-members/promote');
  });
  it('merge 는 기존 계정 토큰을 헤더로, 임시 토큰을 본문으로(양쪽 인증)', async () => {
    const api = await import('../src/lib/temp-member/api');
    await api.mergeTempMember('existing-jwt', 'temp-jwt', 's1');
    expect(post).toHaveBeenLastCalledWith('/temp-members/merge', { temp_access_token: 'temp-jwt', session_id: 's1' }, { skipAuth: true, headers: { Authorization: 'Bearer existing-jwt' } });
  });
});

describe('보관 기간 라벨', () => {
  it('임시는 남은 일수, 정식은 상시', () => {
    expect(retentionLabel('regular', null, NOW)).toBe('상시');
    expect(retentionLabel('temp', '2026-12-10T00:00:00+09:00', NOW)).toBe('10일 남음');
    expect(retentionLabel('temp', '2026-11-29T00:00:00+09:00', NOW)).toBe('곧 삭제');
    expect(retentionLabel('temp', null, NOW)).toBe('참여 후 30일');
  });
});
