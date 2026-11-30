// SDD-337 — 임시 회원 입구 플래그: 함수·운영 define 고정·번들 검사기(플래그 on·입구 문자열)·이전 비회원 입구 공존.
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTempMemberEntryEnabled } from '../src/lib/feature-flags';
// @ts-expect-error Node 전용 릴리스 검사기에는 선언 파일이 없다.
import { checkReleaseBundle } from '../scripts/check-release-bundle.mjs';

afterEach(() => vi.unstubAllEnvs());

describe('isTempMemberEntryEnabled', () => {
  it("'true' 일 때만 켜지고 기본은 꺼짐", () => {
    vi.stubEnv('VITE_TEMP_MEMBER_ENTRY_ENABLED', 'true');
    expect(isTempMemberEntryEnabled()).toBe(true);
    for (const v of ['', 'false', '1', 'TRUE']) {
      vi.stubEnv('VITE_TEMP_MEMBER_ENTRY_ENABLED', v);
      expect(isTempMemberEntryEnabled()).toBe(false);
    }
  });
});

describe('운영 고정', () => {
  it("vite 운영 define 이 환경변수와 무관하게 'false' 로 고정한다", () => {
    const src = readFileSync(resolve(import.meta.dirname, '../vite.config.ts'), 'utf8');
    expect(src).toContain("'import.meta.env.VITE_TEMP_MEMBER_ENTRY_ENABLED': JSON.stringify('false')");
  });
  it('.env.example 은 기본 false', () => {
    expect(readFileSync(resolve(import.meta.dirname, '../.env.example'), 'utf8')).toContain('VITE_TEMP_MEMBER_ENTRY_ENABLED=false');
  });
});

describe('번들 검사기', () => {
  const base = 'var a={VITE_LIVE_PROTOCOL_V2:`true`,VITE_GUEST_ENTRY_ENABLED:`false`,VITE_TEMP_MEMBER_ENTRY_ENABLED:`false`}';
  async function run(content: string) {
    const dir = await mkdtemp(resolve(import.meta.dirname, 'temp-bundle-'));
    try {
      await writeFile(resolve(dir, 'index.js'), content);
      return await checkReleaseBundle(dir, { requireLiveProtocolV2: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  it('false·문자열 없음이면 통과', async () => {
    expect((await run(base)).bytes).toBeGreaterThan(0);
  });
  it('플래그 on 이면 실패', async () => {
    await expect(run(base.replace('ENTRY_ENABLED:`false`}', 'ENTRY_ENABLED:"true"}'))).rejects.toThrow('VITE_TEMP_MEMBER_ENTRY_ENABLED');
  });
  it('입구 전용 문자열(API 경로·테스트 id)이 남아 있으면 실패', async () => {
    await expect(run(`${base};fetch("/temp-members/enter")`)).rejects.toThrow('/temp-members/');
    await expect(run(`${base};x="temp-entry-login-button"`)).rejects.toThrow('temp-entry-');
    await expect(run(`${base};x="USE_APP_TEMP_ENTRY"`)).rejects.toThrow('USE_APP_TEMP_ENTRY');
  });
});

describe('이전 비회원 입구와 겹치지 않음', () => {
  it('로그인 화면은 임시 입구가 켜지면 이전 입구를 숨기고 /join/app 으로 보낸다', () => {
    const src = readFileSync(resolve(import.meta.dirname, '../src/pages/LoginPage.tsx'), 'utf8');
    expect(src).toContain('const guestEntry = isGuestEntryEnabled() && !tempEntry;');
    expect(src).toContain("tempEntry ? '/join/app' : '/join'");
  });
});
