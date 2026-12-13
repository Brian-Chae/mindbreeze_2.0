// SDD-348 B안 — 리포트 보기 넓은 레이아웃: 기본 상태 판정 + CSS·소스 계약(실화면 폭은 e2e/sdd348-capture-real.mjs 로 측정)
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { defaultCoachWorkMode } from '../src/pages/coach/ui-v2/ui-v2-coach-report-detail-page';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('코치의 기록 기본 상태', () => {
  it('승인 대기는 처음부터 열림(inline)', () => expect(defaultCoachWorkMode('pending_review')).toBe('inline'));
  it('승인 완료·그 밖의 상태는 숨김(closed)', () => {
    for (const s of ['completed', 'approved', 'sent', 'failed', '']) expect(defaultCoachWorkMode(s)).toBe('closed');
  });
});

describe('책 본문 목차 — ≥1024 옆 200px, 그 아래는 링크 줄', () => {
  for (const [file, p] of [['v2', 'mr2'], ['v11', 'mr']] as const) {
    const css = strip(read(file === 'v2' ? 'src/components/member-report-v2/member-report-v2.css' : 'src/components/member-report/member-report.css'));
    const m701 = css.match(/@media \(min-width:701px\)\{[\s\S]*?\n\}/)?.[0] ?? '';
    const m1024 = css.match(/@media \(min-width:1024px\)\{[\s\S]*?\n\}/)?.[0] ?? '';
    it(`${file}: 목차 옆 배치는 1024 블록에서만`, () => {
      expect(m1024).toContain(`.${p}-layout{display:grid;grid-template-columns:200px minmax(0,1fr)`);
      expect(m701).not.toContain('grid-template-columns:220px');
      expect(m701).not.toContain(`.${p}-toc{display:block;position:sticky`);
    });
    it(`${file}: 기본(좁은 폭)은 링크 줄`, () => {
      expect(css).toMatch(new RegExp(`\\.${p}-toc\\{display:block;margin:0 12px 12px`));
      expect(css).toMatch(new RegExp(`\\.${p}-toc ol\\{[^}]*display:flex;flex-wrap:wrap`));
      expect(css).toMatch(new RegExp(`\\.${p}-toc a\\{display:inline-flex;align-items:center;min-height:44px`));
    });
  }
});

describe('코치 상세 — 드로어 셸·작업 영역 3상태', () => {
  const css = strip(read('src/styles/ui-v2-coach-pc.css'));
  const page = read('src/pages/coach/ui-v2/ui-v2-coach-report-detail-page.tsx');
  it('이 화면에서만 html.u2-nav-drawer 로 ≥1024 사이드바를 숨기고 상단 바를 켠다(AppShell 무수정)', () => {
    expect(css).toContain('html.u2-coach.u2-nav-drawer [data-shell-variant] > aside.md\\:flex { display: none !important; }');
    expect(css).toContain('html.u2-coach.u2-nav-drawer [data-shell-variant] > header.md\\:hidden { display: flex !important; }');
    expect(page).toContain("const NAV_DRAWER_CLASS = 'u2-nav-drawer'");
    expect(page).toContain('root.classList.remove(NAV_DRAWER_CLASS)');
    expect(read('src/components/layout/AppShell.tsx')).not.toContain('navMode');
  });
  it('작업 영역은 항상 마운트 — 숨김은 CSS 로만(입력 유실 방지)', () => {
    expect(page).toMatch(/<aside[\s\S]*?data-work=\{work\}/);
    expect(page).not.toMatch(/\{work !== 'closed' && <aside/);
    expect(css).toContain('.ui-v2 .u2f-editor[data-work="closed"] { display: none; }');
    expect(css).toContain('.ui-v2 .u2f-editor[data-work="drawer"] { position: fixed;');
  });
  it('서랍: Esc 닫기·포커스 복귀·Tab 가둠·바깥 클릭', () => {
    expect(page).toContain("event.key === 'Escape'");
    expect(page).toContain('triggerRef.current?.focus()');
    expect(page).toContain("event.key !== 'Tab'");
    expect(page).toContain('className="u2f-scrim"');
  });
  it('읽기 열이 900px 이하이면 목차를 링크 줄로 되돌린다(컨테이너 쿼리)', () => {
    expect(css).toContain('container: u2fbook / inline-size');
    expect(css).toContain('@container u2fbook (max-width: 900px)');
  });
  it('래퍼 1200px·좌우 여백 0 (≥1024)', () => expect(css).toContain('.ui-v2.u2f.u2f-report { max-width: 1200px; margin-inline: auto; padding-inline: 0; }'));
});

describe('회원 시트·레거시 열람 폭', () => {
  it('회원 시트: 책 본문일 때만 1200px, 구형 서사 레일 규칙은 그대로', () => {
    const css = read('src/styles/ui-v2.css');
    expect(css).toContain('.ui-v2 .u2-sheet-scroll:has(.mr2-root),.ui-v2 .u2-sheet-scroll:has(.mr-root){max-width:1200px;');
    expect(css).toContain('.ui-v2 .u2-sheet-scroll{flex:1;min-height:0;overflow-y:auto;padding:0 20px calc(40px + env(safe-area-inset-bottom,0px));max-width:640px');
    expect(read('src/styles/ui-v2-report-v3.css')).toContain('.ui-v2 .u2-sheet-scroll:has(.u2r3--rail){max-width:1220px');
  });
  it('레거시 상세·토큰 열람: 책 본문일 때만 1200px, 아니면 기존 max-w-4xl', () => {
    for (const f of ['src/components/reports/ClientReportViewer.tsx', 'src/pages/reports/ReportViewPage.tsx']) {
      const src = read(f);
      expect(src).toContain('extractMemberReport(');
      expect(src).toContain("'max-w-[1200px]'");
      expect(src).toContain("'max-w-4xl'");
    }
  });
});

describe('금지 표현·데이터 계약 무변경', () => {
  it('점수·등급·종합점수 표현을 추가하지 않았다', () => {
    for (const f of ['src/pages/coach/ui-v2/ui-v2-coach-report-detail-page.tsx', 'src/styles/ui-v2-coach-pc.css']) {
      expect(read(f)).not.toMatch(/종합점수|좋음|나쁨|보증|100\s*%/);
    }
  });
  it('API·데이터 모듈은 읽기만(쓰기 호출 추가 없음)', () => {
    const page = read('src/pages/coach/ui-v2/ui-v2-coach-report-detail-page.tsx');
    expect(page.match(/from '..\/..\/..\/lib\/api\/member-report'/g)?.length).toBe(1);
    expect(page).toContain("import { extractMemberReport } from '../../../lib/api/member-report';");
  });
});
