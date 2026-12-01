// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TempEndContainer } from '../src/components/temp-member/TempEndContainer';
import { apiClient, ApiError, tokenStorage } from '../src/lib/api/client';
import GoogleLoginButton from '../src/components/auth/GoogleLoginButton';
import AppleLoginButton from '../src/components/auth/AppleLoginButton';

const platform = vi.hoisted(() => ({ native: false }));
vi.mock('@react-oauth/google', () => ({
  useGoogleLogin: (options: { onSuccess: (response: { access_token: string }) => void }) =>
    () => options.onSuccess({ access_token: 'test-web' }),
}));
vi.mock('../src/lib/native/platform', async (original) => ({
  ...await original<object>(),
  isNativeApp: () => platform.native,
  getPlatform: () => platform.native ? 'ios' : 'web',
}));
vi.mock('../src/lib/native/google', () => ({ nativeGoogleIdToken: async () => 'test-native' }));
vi.mock('../src/lib/native/apple', () => ({
  isAppleLoginAvailable: () => platform.native,
  nativeAppleCredential: async (nonce: string) => ({ idToken: 'test-apple', nonce, authorizationCode: 'test-code' }),
}));

let host: HTMLElement;
let root: Root;
const button = (label: string) => Array.from(host.querySelectorAll('button')).find(el => el.textContent?.includes(label))!;
const click = (label: string) => act(async () => button(label).click());
const login = { user: { id: 'client', role: 'client' }, access_token: 'test-member' };
beforeEach(() => {
  platform.native = false;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  tokenStorage.set('test-temp');
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });
async function openSignup() {
  await act(async () => root.render(<TempEndContainer sessionId="session" className="테스트 클래스" onHome={vi.fn()} onCompleted={vi.fn()} />));
  await click('회원가입하고 리포트 계속 관리하기');
}
it('웹 Google 신규 가입은 임시 세션을 유지하고 422 후 필수 약관을 받아 승격한다', async () => {
  const post = vi.spyOn(apiClient, 'post')
    .mockRejectedValueOnce(new ApiError(422, '동의 필요', { detail: { code: 'CONSENT_REQUIRED' } }))
    .mockResolvedValueOnce(login);
  await openSignup();
  await click('Google로 시작하기');
  expect(tokenStorage.getAccess()).toBe('test-temp');
  expect(button('동의하고 가입하기').disabled).toBe(true);
  expect(host.querySelector('input[type="password"]')).toBeNull();
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click('동의하고 가입하기');
  expect(post).toHaveBeenNthCalledWith(1, '/temp-members/promote/google', expect.objectContaining({ access_token: 'test-web', consents: undefined }), expect.objectContaining({ headers: { Authorization: 'Bearer test-temp' } }));
  expect(post).toHaveBeenNthCalledWith(2, '/temp-members/promote/google', expect.objectContaining({ consents: { tos: true, privacy: true, sensitive: true, eeg: false, research: false } }), expect.anything());
  expect(tokenStorage.getAccess()).toBe('test-member');
  expect(host.textContent).toContain('기록을 보관했어요');
});
it.each(['google', 'apple'] as const)('iOS %s 기존 계정 승격은 네이티브 자격으로 합치고 로그인한다', async provider => {
  platform.native = true;
  const post = vi.spyOn(apiClient, 'post').mockImplementation(async path => path === '/auth/apple/challenge' ? { nonce: 'test-nonce' } : login);
  await openSignup();
  await click(provider === 'google' ? 'Google로 시작하기' : 'Apple로 계속하기');
  expect(post).toHaveBeenLastCalledWith(`/temp-members/promote/${provider}`,
    expect.objectContaining(provider === 'google' ? { id_token: 'test-native' } : { id_token: 'test-apple', nonce: 'test-nonce', authorization_code: 'test-code' }),
    expect.objectContaining({ skipAuth: true }));
  expect(host.textContent).toContain('홈으로');
});
it('일반 인증 버튼은 기존 소셜 로그인 함수를 호출한다', async () => {
  platform.native = true;
  const post = vi.spyOn(apiClient, 'post').mockImplementation(async path => path === '/auth/apple/challenge' ? { nonce: 'test-nonce' } : login);
  await act(async () => root.render(<><GoogleLoginButton /><AppleLoginButton /></>));
  await click('Google로 시작하기');
  await click('Apple로 계속하기');
  expect(post).toHaveBeenCalledWith('/auth/google', expect.objectContaining({ id_token: 'test-native', role: 'client' }), { skipAuth: true });
  expect(post).toHaveBeenCalledWith('/auth/apple', expect.objectContaining({ nonce: 'test-nonce', id_token: 'test-apple' }), { skipAuth: true });
});
