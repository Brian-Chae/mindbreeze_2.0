// VITE_UI_V2=true npm run build 후 실행. 외부 통신 없이 배포 번들과 합성 응답으로 화면을 검증한다.
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const dist = new URL('../dist/', import.meta.url);
const shots = fileURLToPath(new URL('../../specs/sdd-349-report-guide-sample/captures/', import.meta.url));
await mkdir(shots, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const role of ['client', 'counselor']) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const user = { id: 'sample-user', name: '예시 사용자', role, counselors: [{ id: 'sample-coach', name: '예시 코치', profile_image: null }], verified_tier: 'verified' };
    await ctx.addInitScript(u => localStorage.setItem('mb_user', JSON.stringify(u)), user);
    const page = await ctx.newPage();
    const errors = [], reports = [];
    page.on('pageerror', e => errors.push(e.message));
    await ctx.routeWebSocket('**/*', socket => socket.close());
    await ctx.route('**/*', async route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (p.startsWith('/api/v1/')) {
        if (p.includes('/reports')) reports.push(p);
        const data = p.endsWith('/refresh') ? { access_token: 'local-example' } : p.endsWith('/users/me') ? user : p.endsWith('/hierarchy') ? { summary: {}, groups: [], total_sessions: 0 } : p.endsWith('/reports/example') ? { id: 'example', type: 'client', session_id: 'example-session', status: 'sent', sent_at: '2026-11-20', session_title: '예시 명상 수업', content: { summary: '함께한 시간을 돌아봤어요.' } } : p.endsWith('/reports') ? { reports: [], total: 0 } : p.endsWith('/client/counselors') ? user.counselors : p.endsWith('/rooms') ? { rooms: [], total: 0 } : {};
        return route.fulfill({ json: data });
      }
      if (u.hostname !== 'sample.local') return route.abort();
      const asset = new URL(route.request().isNavigationRequest() ? 'index.html' : p.slice(1), dist);
      if (!asset.href.startsWith(dist.href)) return route.abort();
      try { await route.fulfill({ path: fileURLToPath(asset) }); } catch { await route.abort(); }
    });
    await page.goto('http://sample.local' + (role === 'client' ? '/app/reports' : '/reports'));
    const open = page.getByRole('button', { name: '샘플 리포트 보기', exact: true });
    try { await open.waitFor({ timeout: 10000 }); } catch (e) { console.error(page.url(), (await page.locator('body').innerText()).slice(0,500), errors); throw e; }
    for (const width of [390, 768, 1194, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const summary = page.getByText('지표 해석 안내', { exact: true });
      await summary.click();
      for (const key of ['RMSSD', 'SDNN']) assert(await page.getByText(`심박 변이도(${key})`, { exact: true }).isVisible());
      await page.screenshot({ path: `${shots}/${role}-guide-${width}.png` });
      await summary.click();
      const count = reports.length;
      await open.click();
      await page.locator('dialog [data-testid="member-report-v2"]').waitFor();
      assert(await page.locator('dialog').getByText('샘플', { exact: true }).isVisible());
      for (const key of ['RMSSD', 'SDNN']) assert((await page.locator('dialog').innerText()).includes(`심박 변이도(${key})`));
      const overflow = await page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('.report-sample-scroll')].map(el => el.scrollWidth - el.clientWidth)));
      assert.equal(overflow, 0);
      await page.screenshot({ path: `${shots}/${role}-sample-${width}.png` });
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('dialog[open]').count(), 0);
      assert(await open.evaluate(el => el === document.activeElement));
      assert.equal(reports.length, count);
      console.log(role, width, '열기·닫기·포커스 복원·가로 넘침 없음');
    }
    await page.goto('http://sample.local' + (role === 'client' ? '/app/reports?report=example' : '/reports/example'));
    const detail = role === 'client' ? page.locator('dialog') : page.locator('body');
    await detail.getByText('지표 해석 안내', { exact: true }).click();
    for (const width of [390, 768, 1194, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await detail.getByText('1분 동안 뛴 횟수', { exact: true }).waitFor();
      await page.screenshot({ path: `${shots}/${role}-detail-${width}.png` });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
} finally { await browser.close(); }
