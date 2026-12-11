// [FIX] 리포트 시트 pull-to-dismiss — 390px/hasTouch Playwright 검증. 외부 네트워크·실계정 미사용(합성 API).
// 실행: cd frontend && node e2e/report-sheet-pull/run.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const captures = resolve(frontend, '../specs/fix-report-sheet-pull-dismiss/captures');
await mkdir(captures, { recursive: true });
const PORT = 5451;
const server = await createServer({ root: frontend, configFile: resolve(frontend, 'vite.config.ts'), logLevel: 'warn',
  server: { port: PORT, host: '127.0.0.1', strictPort: true, proxy: {}, hmr: false },
  define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api/v1') } });
await server.listen();
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const report = { id: 'synthetic-1', session_id: 's1', user_id: 'u1', type: 'client', content: {}, pdf_url: null, sent_at: '2026-12-01T00:00:00Z', is_read: true, created_at: '2026-12-01T00:00:00Z', session_title: '합성 명상', counselor_name: '합성 코치', session_type: 'meditation', scheduled_at: '2026-12-01T00:00:00Z', status: 'sent', generation_status: 'ready' };
const errors = [];
async function open(viewport, hasTouch) {
  const context = await browser.newContext({ viewport, hasTouch, isMobile: hasTouch, deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('mb_user', JSON.stringify({ id: 'qa', role: 'client' })));
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1') return route.abort('blockedbyclient');
    if (url.pathname === '/api/v1/auth/refresh') return route.fulfill({ json: { access_token: 'synthetic', token_type: 'bearer' } });
    if (url.pathname === '/api/v1/reports/synthetic-1') return route.fulfill({ json: report });
    if (url.pathname.startsWith('/api/v1/')) return route.fulfill({ json: [] });
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/e2e/report-sheet-pull/harness.html`);
  await page.focus('#opener'); await page.keyboard.press('Enter'); // 열기 버튼 포커스 후 연다(닫힘 시 포커스 복원 확인용)
  await page.waitForSelector('.u2-sheet-scroll');
  await page.waitForFunction(() => !document.querySelector('.u2-sheet-scroll [role=status]'));
  // 스크롤 가능하도록 합성 본문 보강(본문이 짧을 때만)
  await page.evaluate(() => { const s = document.querySelector('.u2-sheet-scroll'); if (s.scrollHeight <= s.clientHeight + 600) { const pad = document.createElement('div'); pad.style.height = '2400px'; pad.textContent = '합성 본문'; s.appendChild(pad); } });
  await page.waitForTimeout(400); // 열림 애니메이션 종료
  return { context, page };
}
// CDP 터치 이벤트로 실제 touchstart/move/end 를 발생시킨다.
async function drag(page, { x = 195, y0, dy, steps = 8, dtMs = 16, hold = false }) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await send('touchStart', y0);
  for (let i = 1; i <= steps; i += 1) { await page.waitForTimeout(dtMs); await send('touchMove', y0 + (dy * i) / steps); }
  return { cdp, send, release: async (y) => { await send('touchEnd', y); } };
}
const tf = (page) => page.evaluate(() => document.querySelector('dialog')?.style.transform ?? 'GONE');
const results = [];
const pass = (name) => { results.push(name); console.log(`통과: ${name}`); };

// V6 + V9: 맨 위에서 끌어내려 닫힘(중간 프레임 캡처)
{
  const { context, page } = await open({ width: 390, height: 844 }, true);
  assert.equal(await page.evaluate(() => document.querySelector('.u2-sheet-scroll').scrollTop), 0);
  const d = await drag(page, { y0: 300, dy: 330, steps: 10 });
  const t = await tf(page);
  assert.match(t, /translateY\(3\d\dpx\)/, `끄는 중 시트 이동: ${t}`);
  await d.release(630);
  await page.waitForFunction(() => window.__closed === 1, null, { timeout: 2000 });
  assert.equal(await page.locator('dialog').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'opener', '포커스 복원');
  pass('V6/V9 맨 위에서 끌어내리면 시트가 따라 내려가고 닫힘(포커스 복원 포함)');
  await context.close();
}
// V9 캡처: 스크린샷은 CDP 터치를 취소시키므로, 손을 뗀 상태를 만들지 않는 합성 TouchEvent로 중간 프레임을 고정해 찍는다.
{
  const { context, page } = await open({ width: 390, height: 844 }, true);
  const touch = (type, y) => page.evaluate(([t, yy]) => { const target = document.querySelector('.u2-sheet-scroll'); const tc = new Touch({ identifier: 1, target, clientX: 195, clientY: yy }); target.dispatchEvent(new TouchEvent(t, { bubbles: true, cancelable: true, touches: t === 'touchend' ? [] : [tc], changedTouches: [tc] })); }, [type, y]);
  await touch('touchstart', 300);
  await page.waitForTimeout(60); await touch('touchmove', 380); await page.waitForTimeout(60); await touch('touchmove', 470);
  assert.match(await tf(page), /translateY\(170px\)/);
  await page.screenshot({ path: `${captures}/01-dragging-mid.png` });
  await page.waitForTimeout(300); await touch('touchmove', 560); // 22% 이상(260px)
  await page.screenshot({ path: `${captures}/02-dragging-past-threshold.png` });
  await page.waitForTimeout(300); await touch('touchend', 560);
  await page.waitForTimeout(110);
  await page.screenshot({ path: `${captures}/03-dismiss-animating.png` });
  await page.waitForFunction(() => window.__closed === 1, null, { timeout: 2000 });
  pass('V9 중간 프레임 캡처(끄는 중·임계 초과·닫히는 중)');
  await context.close();
}
// V7: 스크롤 중간에서는 닫히지 않음
{
  const { context, page } = await open({ width: 390, height: 844 }, true);
  await page.evaluate(() => { document.querySelector('.u2-sheet-scroll').scrollTop = 300; });
  await page.waitForTimeout(400); // 모멘텀 가드 경과
  const d = await drag(page, { y0: 300, dy: 330, steps: 10 });
  const t = await tf(page);
  assert.equal(t, '', `중간 스크롤에서는 이동 없음: ${t}`);
  await d.release(630); await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__closed), 0);
  assert.equal(await page.locator('dialog').count(), 1);
  await page.screenshot({ path: `${captures}/04-mid-scroll-no-dismiss.png` });
  pass('V7 scrollTop>0 에서 끌어내려도 이동·닫힘 없음');
  await context.close();
}
// V8: 미달이면 복귀
{
  const { context, page } = await open({ width: 390, height: 844 }, true);
  const d = await drag(page, { y0: 300, dy: 90, steps: 6, dtMs: 60 });
  assert.match(await tf(page), /translateY\(90px\)/);
  await page.waitForTimeout(250); // 멈춘 뒤 손을 뗀다(플릭 아님)
  await d.release(390); await page.waitForTimeout(80);
  await page.screenshot({ path: `${captures}/05-restoring.png` });
  await page.waitForTimeout(400);
  assert.equal(await tf(page), '');
  assert.equal(await page.evaluate(() => window.__closed), 0);
  assert.equal(await page.locator('dialog').count(), 1);
  pass('V8 미달 거리는 원위치 복귀, 닫히지 않음');
  await context.close();
}
// 빠른 플릭 닫힘 — CDP 터치는 이벤트 간격이 ~150ms 라 속도를 만들 수 없어, 페이지 안에서 합성 TouchEvent(8ms 간격)로 발생시킨다.
{
  const { context, page } = await open({ width: 390, height: 844 }, true);
  await page.evaluate(async () => {
    const target = document.querySelector('.u2-sheet-scroll');
    const fire = (type, y) => { const t = new Touch({ identifier: 1, target, clientX: 195, clientY: y }); target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); };
    fire('touchstart', 300);
    for (let i = 1; i <= 4; i += 1) { await new Promise((r) => setTimeout(r, 4)); fire('touchmove', 300 + i * 25); }
    fire('touchend', 400);
  });
  await page.waitForFunction(() => window.__closed === 1, null, { timeout: 2000 });
  pass('빠른 플릭(100px, 수십 ms)은 22% 미만이어도 닫힘');
  await context.close();
}
// V10: 닫기 버튼
{
  const { context, page } = await open({ width: 390, height: 844 }, true);
  await page.click('button[aria-label="리포트 닫기"]');
  await page.waitForFunction(() => window.__closed === 1);
  pass('V10 닫기 버튼 유지');
  await context.close();
}
// V12: 데스크톱 폭에서는 같은 제스처로 닫히지 않음
{
  const { context, page } = await open({ width: 1280, height: 800 }, true);
  const d = await drag(page, { x: 640, y0: 300, dy: 400, steps: 10 });
  assert.equal(await tf(page), '');
  await d.release(700); await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__closed), 0);
  pass('V12 데스크톱 폭(1280)에서는 제스처 무시');
  await context.close();
}
assert.deepEqual(errors, [], `페이지 오류: ${errors.join(' | ')}`);
console.log(`\n전체 통과 ${results.length}건`);
await browser.close(); await server.close();
