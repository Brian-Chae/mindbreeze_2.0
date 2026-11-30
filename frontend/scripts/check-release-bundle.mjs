import { readdir, readFile, stat } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function checkReleaseBundle(root, { requireLiveProtocolV2 = false } = {}) {
  const problems = [];
  let bytes = 0;
  let liveV2Flag = false;
  let guestEntryFlag = false;
  let tempEntryFlag = false;
  const tempEntryMarkers = new Set();
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = resolve(dir, entry.name);
      const name = relative(root, file).replaceAll('\\', '/');
      if (entry.isDirectory()) { await walk(file); continue; }
      bytes += (await stat(file)).size;
      if (/\.(js|json|html|css)$/.test(name)) {
        const content = await readFile(file, 'utf8');
        if (/VITE_LIVE_PROTOCOL_V2:[`"']true[`"']/.test(content)) liveV2Flag = true;
        if (/VITE_GUEST_ENTRY_ENABLED:[`"']true[`"']/.test(content)) guestEntryFlag = true;
        // SDD-337: 임시 회원 입구 — 플래그 on 이거나 입구 전용 문자열(API 경로·테스트 id)이 번들에 남으면 실패
        if (/VITE_TEMP_MEMBER_ENTRY_ENABLED:[`"']true[`"']/.test(content)) tempEntryFlag = true;
        for (const marker of ['/temp-members/', 'temp-entry-', 'USE_APP_TEMP_ENTRY']) if (content.includes(marker)) tempEntryMarkers.add(`${marker} (${name})`);
        if (/dev-api\.|mindbreeze-dev|(?:localhost|127\.0\.0\.1):8000/.test(content)) problems.push(`${name}: 개발 서버 주소`);
      }
      if (name === 'chat-test.html' || /(^|\/)mb-design\/.*\.html$/.test(name) || /assets\/(DesignIndexPage|HomepagePage|OperatorAppPage|UserAppPage|ReportPage|DocsPage|ClassPlayerCasesPage|ClassFlowCasesPage)-/.test(name)) {
        problems.push(`${name}: 디자인·시험 산출물`);
      }
    }
  }
  await walk(root);
  if (requireLiveProtocolV2 && !liveV2Flag) problems.push('번들에 VITE_LIVE_PROTOCOL_V2=true 가 없음 (앱·웹이 v1 클라이언트로 빌드됨)');
  if (guestEntryFlag) problems.push('번들에 VITE_GUEST_ENTRY_ENABLED=true 가 있음 (운영 번들은 비회원 코드 입장 버튼이 숨겨져야 함)');
  if (tempEntryFlag) problems.push('번들에 VITE_TEMP_MEMBER_ENTRY_ENABLED=true 가 있음 (운영 번들은 임시 회원 코드 입장 입구가 숨겨져야 함)');
  for (const marker of tempEntryMarkers) problems.push(`임시 회원 입구 문자열이 운영 번들에 남아 있음: ${marker}`);
  if (problems.length) throw new Error(problems.join('\n'));
  return { bytes };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await checkReleaseBundle(resolve(process.argv[2] || 'dist'), { requireLiveProtocolV2: true });
  console.log(`운영 번들 검사 통과: ${result.bytes} bytes`);
}
