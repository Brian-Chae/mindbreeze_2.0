import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const directory = new URL('./', import.meta.url);
const profile = await mkdtemp(fileURLToPath(new URL('.chrome-', directory)));
const chrome = spawn(process.env.CHROME_PATH ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless', '--remote-debugging-pipe', '--disable-background-networking',
  '--no-first-run', '--disable-extensions', '--hide-scrollbars',
  '--user-data-dir=' + profile, 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const exited = new Promise((resolve) => chrome.once('close', resolve));
const pending = new Map();
let sequence = 0;
let buffer = '';
chrome.stdio[4].setEncoding('utf8');
chrome.stdio[4].on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  }
});
async function protocol(method, params = {}, sessionId) {
  const id = ++sequence;
  const response = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(method + ' 응답 시간 초과'));
    }, 10000);
    pending.set(id, (message) => { clearTimeout(timeout); resolve(message); });
    chrome.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
  });
  if (response.error) throw new Error(JSON.stringify(response.error));
  return response.result;
}

try {
  const {targetInfos} = await protocol('Target.getTargets');
  const {sessionId} = await protocol('Target.attachToTarget', {targetId: targetInfos.find((target) => target.type === 'page').targetId, flatten: true});
  const send = (method, params) => protocol(method, params, sessionId);
  const evaluate = async (expression) => {
    const response = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception.description);
    return response.result.value;
  };
  async function open(role, variant) {
    const url = new URL('index.html', directory);
    url.search = new URLSearchParams({role, variant});
    await send('Page.navigate', {url: url.href});
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await evaluate(`location.href === ${JSON.stringify(url.href)} && document.readyState === 'complete'`)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('목업 로드 시간 초과');
  }
  const captures = {};
  const baseline = {};
  for (const [width, height] of [[1440, 1000], [1194, 834], [768, 1024], [390, 844]]) {
    await send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
    for (const role of ['coach', 'member']) {
      for (const variant of ['current', 'a', 'b']) {
        await open(role, variant);
        const key = `${role}-${variant}-${width}`;
        captures[key] = await evaluate(`(() => {
          const width = (selector) => document.querySelector(selector).getBoundingClientRect().width;
          if (document.documentElement.scrollWidth > innerWidth) throw new Error('가로 스크롤');
          for (const id of ['summary','trend','comment']) {
            if (!document.getElementById(id).getBoundingClientRect().height) throw new Error(id + ' 누락');
          }
          return {body: width('.reading'), graph: width('.plot')};
        })()`);
        const {cssContentSize} = await send('Page.getLayoutMetrics');
        const {data} = await send('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true,
          clip: {x: 0, y: 0, width, height: Math.max(height, Math.ceil(cssContentSize.height)), scale: 1},
        });
        await writeFile(new URL(`captures/${key}.png`, directory), Buffer.from(data, 'base64'));
      }
    }
    await open('coach', 'a');
    await evaluate(`(() => {
      const button = document.querySelector('#work-button');
      button.focus(); button.click();
      if (!document.querySelector('#work-dialog').open) throw new Error('코치 기록 열기 실패');
      document.querySelector('#work-dialog').close();
      document.querySelector('[data-switch-role=member]').click();
      document.querySelector('[data-switch-variant=b]').click();
      if (!button.hidden || document.querySelector('.stage').dataset.variant !== 'b') throw new Error('보기 전환 실패');
      const links = [...document.querySelectorAll('a[href="#comment"]')];
      links.find((link) => link.getBoundingClientRect().width).click();
      if (location.hash !== '#comment') throw new Error('목차 이동 실패');
    })()`);
    if (width >= 1024) baseline[width] = await evaluate(`(${measureBaseline})()`);
  }
  await writeFile(new URL('measurements.json', directory), JSON.stringify({baseline, captures}, null, 2) + '\n');
  console.log('PNG 24개, 통합 동작 검사 4회, 원본 CSS 폭 측정 2회 통과');
} finally {
  await protocol('Browser.close').catch(() => chrome.kill());
  await exited;
  await rm(profile, {recursive: true, force: true});
}

async function measureBaseline() {
  document.documentElement.className = 'u2-coach';
  document.querySelector('style').textContent = `
    *,::before,::after{box-sizing:border-box}body{margin:0}
    .shell{display:grid;grid-template-columns:240px minmax(0,1fr)}
    .mobile-menu-swipe-page{padding-inline:40px}
    .legacy-outer,.token-outer{max-width:896px;margin:auto;padding-inline:16px}
    .token-outer{padding-inline:20px}
  `;
  const styles = ['ui-v2', 'ui-v2-brand', 'ui-v2-report-v3', 'ui-v2-coach-pc', 'ui-v2-pc', 'ui-v2-elevation']
    .map((name) => 'styles/' + name + '.css')
    .concat(['components/member-report-v2/member-report-v2.css', 'components/member-report/member-report.css',
      'components/reports/narrative-sections.css', 'components/reports/member-report-frame.css']);
  await Promise.all(styles.map((file) => new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '../../frontend/src/' + file;
    link.onload = resolve;
    link.onerror = () => reject(new Error(file));
    document.head.append(link);
  })));
  const book = (prefix = 'mr2', id = 'book') => `<div class="${prefix}-root"><div class="${prefix}-layout" id="${id}-layout"><aside class="${prefix}-toc" id="${id}-toc">목차</aside><div class="${prefix}-main" id="${id}-body"><section class="${prefix}-section" id="${id}-section">요약</section></div></div></div>`;
  const old = '<div class="u2r3 u2-rp"><div class="u2r3-main" id="old-body"><section class="u2r3-section" id="old-section">요약</section></div></div>';
  const rail = old.replace('u2r3 u2-rp', 'u2r3 u2-rp u2r3--rail').replace('<div class="u2r3-main"', '<aside class="u2r3-rail" id="old-toc">목차</aside><div class="u2r3-main"');
  function box(id) {
    const element = document.getElementById(id);
    const style = getComputedStyle(element);
    const size = element.getBoundingClientRect().width;
    const px = (field) => parseFloat(style[field]) || 0;
    const round = (value) => Math.round(value * 100) / 100;
    return {box: round(size), content: round(size - px('paddingLeft') - px('paddingRight') - px('borderLeftWidth') - px('borderRightWidth')),
      padding: [px('paddingLeft'), px('paddingRight')], maxWidth: style.maxWidth};
  }
  function measure(markup, ids) {
    document.body.innerHTML = markup;
    return Object.fromEntries(ids.map((id) => [id, box(id)]));
  }
  const coach = (body) => `<div class="shell" data-shell-variant="default"><aside id="side"></aside><section><div class="mobile-menu-swipe-page" id="outer"><div class="ui-v2 u2f u2f-report" id="wrap"><div class="u2f-split" id="split"><article class="u2-card u2f-sheet" id="card">${body}</article><aside class="u2f-editor" id="editor">코치의 기록</aside></div></div></div></section></div>`;
  const member = (body) => `<div class="ui-v2"><div class="u2-sheet-scroll" id="scroll"><div class="u2-sheet" id="sheet">${body}</div></div></div>`;
  const bookIds = ['book-layout', 'book-toc', 'book-body', 'book-section'];
  const coachIds = ['side', 'outer', 'wrap', 'split', 'card', 'editor'];
  return {
    coachBookV2: measure(coach(book()), [...coachIds, ...bookIds]),
    coachBookV11: measure(coach(book('mr')), [...coachIds, ...bookIds]),
    coachOld: measure(coach(old), [...coachIds, 'old-body', 'old-section']),
    memberBookV2: measure(member(book()), ['scroll', 'sheet', ...bookIds]),
    memberBookV11: measure(member(book('mr')), ['scroll', 'sheet', ...bookIds]),
    memberOld: measure(member(rail), ['scroll', 'sheet', 'old-toc', 'old-body', 'old-section']),
    legacyBookV2: measure('<div class="legacy-outer" id="legacy">' + book() + '</div>', ['legacy', ...bookIds]),
    legacyFrame: measure('<div class="legacy-outer" id="legacy"><div class="member-report-frame" id="frame"><div class="narrative-report"><div class="layout"><div class="report-main"><section id="section">요약</section></div></div></div></div></div>', ['legacy', 'frame', 'section']),
    tokenBookV2: measure('<div class="token-outer" id="token">' + book() + '</div>', ['token', ...bookIds]),
  };
}
