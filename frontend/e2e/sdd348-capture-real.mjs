// SDD-348 B안 실화면 캡처·측정. 서버 없이 빌드 산출물(VITE_UI_V2=true)을 Chrome 에 제공하고 모든 API 는 합성 데이터다(리포트 본문은 저장소 픽스처).
// 사용: node frontend/e2e/sdd348-capture-real.mjs <dist 경로> <출력 디렉터리>
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
fs.mkdirSync(out, { recursive: true });
const HOST = 'https://sdd348.test';
const fxRoot = path.resolve('src/lib/member-report/__fixtures__');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const book = { v2: readJson(path.join(fxRoot, 'v2/mindcare.json')), v11: readJson(path.join(fxRoot, 'member-report-sample.json')) };
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.html': 'text/html', '.json': 'application/json' };
const iso = (d, h, m) => new Date(2026, 11, d, h, m).toISOString();

const coach = { id: 'u-c', email: 'coach@example.test', name: '합성 코치', role: 'counselor', verified_tier: 'verified', onboarding_completed: true, auth_provider: 'email' };
const client = { id: 'u-1', email: 'client@example.test', name: '합성 회원', role: 'client', verified_tier: 'verified', onboarding_completed: true, auth_provider: 'google', counselors: [{ id: 'h-1', name: '합성 코치', profile_image: null }] };
const mkReport = (kind, status) => ({
  id: 'rep1', session_id: 's-rep1', user_id: 'u-1', participant_id: 'p-1', type: 'client', pdf_url: null,
  sent_at: status === 'completed' ? iso(10, 21, 0) : null, is_read: false, created_at: iso(10, 21, 0), session_title: '저녁 호흡 명상 · 합성',
  counselor_name: '합성 코치', participant_name: '합성 회원', session_type: 'meditation', scheduled_at: iso(10, 19, 30),
  status, report_email: 'client@example.test',
  content: { member_report: book[kind], counselor_comment: '호흡을 바꾸려 애쓰기보다 내쉬는 길이를 가볍게 알아차려 보세요.' },
  ...(status === 'completed' ? {} : { capabilities: { can_view: true, can_approve: true, can_edit_comment: true, can_retry_delivery: false } }),
});

const cases = [
  { id: 'coach-approved-v2', role: 'coach', kind: 'v2', status: 'completed', widths: [1440, 1194, 768, 390], url: '/reports/rep1' },
  { id: 'coach-approved-v11', role: 'coach', kind: 'v11', status: 'completed', widths: [1194, 390], url: '/reports/rep1' },
  { id: 'coach-pending-v2', role: 'coach', kind: 'v2', status: 'pending_review', widths: [1440, 1194, 768, 390], url: '/reports/rep1' },
  { id: 'member-v2', role: 'member', kind: 'v2', status: 'completed', widths: [1440, 1194, 768, 390], url: '/app/reports?report=rep1' },
  { id: 'token-v2', role: 'member', kind: 'v2', status: 'completed', widths: [1194, 390], url: '/report-view?token=synthetic' },
  { id: 'member-v11', role: 'member', kind: 'v11', status: 'completed', widths: [1194, 390], url: '/app/reports?report=rep1' },
];

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = []; const errors = []; const interactions = [];

async function open(c, width) {
  const user = c.role === 'coach' ? coach : client;
  const context = await browser.newContext({ viewport: { width, height: width >= 1024 ? 900 : width === 768 ? 1024 : 844 }, serviceWorkers: 'block', deviceScaleFactor: 1 });
  await context.routeWebSocket('**/*', (s) => s.close());
  await context.addInitScript((u) => localStorage.setItem('mb_user', JSON.stringify(u)), user);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${c.id}/${width}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && process.env.DEBUG348) console.error(`[console] ${m.text().slice(0, 1500)}`); });
  const report = mkReport(c.kind, c.status);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': HOST, 'access-control-allow-credentials': 'true' }, body: JSON.stringify(body) });
    if (url.hostname !== 'sdd348.test') return route.abort('blockedbyclient');
    if (route.request().method() === 'OPTIONS') return json({});
    if (p.startsWith('/api/')) {
      if (p.endsWith('/auth/refresh')) return json({ access_token: 'synthetic', token_type: 'bearer' });
      if (p.endsWith('/auth/users/me')) return json(user);
      if (/\/reports\/counts/.test(p)) return json({ unread: 0, pending_review: 0 });
      if (/\/reports\/rep1$/.test(p) || /\/reports\/view$/.test(p)) return json(report);
      if (/\/reports\/?$/.test(p)) return json({ reports: [report], total: 1 });
      if (/\/notifications\/unread-count/.test(p)) return json({ unread: 0 });
      if (/\/notifications/.test(p)) return json({ notifications: [], total: 0, unread: 0 });
      if (/\/chat\/rooms/.test(p)) return json({ rooms: [], total: 0 });
      if (/\/client\/counselors/.test(p)) return json(client.counselors);
      if (/\/classes\/?$/.test(p)) return json({ classes: [], total: 0 });
      if (/\/counseling/.test(p)) return json({ relationships: [], total: 0 });
      if (/\/sessions\/?$/.test(p)) return json({ sessions: [], total: 0 });
      return json({ items: [], total: 0 }, 200);
    }
    const asset = path.join(dist, p);
    const file = path.extname(p) && fs.existsSync(asset) ? asset : path.join(dist, 'index.html');
    return route.fulfill({ contentType: mime[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.goto(HOST + c.url, { waitUntil: 'load' });
  await page.waitForSelector('.mr2-root, .mr-root', { timeout: 20000 }).catch(() => errors.push(`${c.id}/${width}: 책 본문 없음`));
  await page.waitForTimeout(900);
  return { context, page };
}

const measure = (page) => page.evaluate(() => {
  const w = (sel) => { const el = document.querySelector(sel); return el && el.getClientRects().length ? +el.getBoundingClientRect().width.toFixed(1) : null; };
  const doc = document.documentElement;
  const scrollers = ['.mobile-menu-swipe-page', 'dialog[open] .u2-sheet-scroll', '.report-sample-scroll'].map((s) => document.querySelector(s)).filter(Boolean);
  const over = Math.max(doc.scrollWidth - doc.clientWidth, ...scrollers.map((e) => e.scrollWidth - e.clientWidth), 0);
  const main = document.querySelector('.mr2-main, .mr-main');
  const toc = document.querySelector('.mr2-toc, .mr-toc');
  const tocRect = toc?.getBoundingClientRect(); const mainRect = main?.getBoundingClientRect();
  const sections = [...document.querySelectorAll('.mr2-main > section, .mr-main > section')];
  const clipped = sections.filter((s) => s.scrollWidth > s.clientWidth + 1).length;
  const overlapTocMain = !!(tocRect && mainRect && tocRect.right > mainRect.left + 1 && tocRect.left < mainRect.right - 1 && tocRect.bottom > mainRect.top + 1 && tocRect.top < mainRect.bottom - 1);
  const text = document.body.innerText;
  return {
    overflowX: over, mainWidth: w('.mr2-main, .mr-main'), tocWidth: w('.mr2-toc, .mr-toc'), tocBesideMain: !!(tocRect && mainRect && tocRect.right <= mainRect.left + 1),
    sidebarVisible: !!document.querySelector('[data-shell-variant] > aside.md\\:flex') && getComputedStyle(document.querySelector('[data-shell-variant] > aside.md\\:flex')).display !== 'none',
    clippedSections: clipped, overlapTocMain, sections: sections.length, forbidden: (text.match(/종합점수|좋음|나쁨/g) || []).length,
  };
});

for (const c of cases.filter((x) => !process.env.ONLY348 || x.id === process.env.ONLY348)) {
  for (const width of c.widths) {
    const { context, page } = await open(c, width);
    const m = await measure(page);
    await page.screenshot({ path: path.join(out, `${c.id}-${width}.png`) });
    results.push({ case: c.id, width, ...m });
    // 코치 상호작용(1194, 390)
    if (c.role === 'coach' && (width === 1194 || width === 390)) {
      const log = (name, ok, extra = '') => interactions.push({ case: c.id, width, name, ok, extra });
      const toggle = page.locator('.u2f-work-toggle');
      const editor = page.locator('.u2f-editor');
      const editorVisible = () => editor.evaluate((e) => getComputedStyle(e).display !== 'none');
      if (c.status === 'completed') {
        log('C1 승인 완료 첫 화면: 작업 영역 숨김', !(await editorVisible()), await toggle.textContent());
        await toggle.click(); await page.waitForTimeout(250);
        const dlg = await editor.getAttribute('role');
        const focusIn = await page.evaluate(() => !!document.activeElement?.closest('.u2f-editor'));
        log('C2 서랍 열림(role=dialog, 포커스 안)', (await editorVisible()) && dlg === 'dialog' && focusIn);
        await page.screenshot({ path: path.join(out, `${c.id}-${width}-drawer.png`) });
        await page.keyboard.press('Escape'); await page.waitForTimeout(200);
        const back = await page.evaluate(() => document.activeElement?.classList.contains('u2f-work-toggle'));
        log('C2 Esc 닫힘 + 포커스 버튼 복귀', !(await editorVisible()) && back);
        await toggle.click(); await page.waitForTimeout(200);
        await page.locator('.u2f-scrim').click({ position: { x: 5, y: 5 } }); await page.waitForTimeout(200);
        log('C2 바깥 클릭 닫힘', !(await editorVisible()));
      } else {
        log('C3 승인 대기 첫 화면: 작업 영역 열림', await editorVisible(), await toggle.textContent());
        const ta = page.locator('.u2f-editor textarea').first();
        const hasTa = await ta.count();
        if (hasTa) {
          await ta.fill('입력 유지 확인용 초안');
          await toggle.click(); await page.waitForTimeout(150); // 접기
          const hidden = !(await editorVisible());
          await toggle.click(); await page.waitForTimeout(250); // 서랍
          const kept = await page.locator('.u2f-editor textarea').first().inputValue();
          log('C4 접기→열기 후 코멘트 입력 유지', hidden && kept === '입력 유지 확인용 초안', kept);
          await page.screenshot({ path: path.join(out, `${c.id}-${width}-drawer.png`) });
        } else log('C4 코멘트 입력칸 없음', false);
      }
      if (width === 1194) {
        await page.keyboard.press('Escape'); await page.waitForTimeout(150);
        const menu = page.getByRole('button', { name: /메뉴 열기/ });
        const has = await menu.count();
        if (has) { await menu.first().click(); await page.waitForTimeout(500); }
        const drawerOpen = has ? await page.evaluate(() => { const a = document.querySelector('[data-shell-variant] > aside.md\\:hidden'); if (!a) return false; const r = a.getBoundingClientRect(); return r.right > 0 && r.width > 100; }) : false;
        log('C7 ≥1024 햄버거로 메뉴 서랍', has > 0 && drawerOpen);
        if (has) await page.screenshot({ path: path.join(out, `${c.id}-${width}-menu.png`) });
      }
    }
    await context.close();
  }
}
await browser.close();
fs.writeFileSync(path.join(out, 'measurements-real.json'), JSON.stringify({ results, interactions, errors }, null, 2));
console.log(JSON.stringify({ results, interactions, errors }, null, 1));
