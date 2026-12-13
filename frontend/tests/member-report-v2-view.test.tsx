// @vitest-environment jsdom
// SDD-328 F3 — v2 화면 렌더(골든 픽스처 2종) + v1/v2 디스패치 + 큰 글씨 전문용어·금지어 0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import MemberReportViewV2 from '../src/components/member-report-v2/MemberReportViewV2';
import { TimeChartV2 } from '../src/components/member-report-v2/charts-v2';
import MemberReportBookView from '../src/components/reports/MemberReportBookView';
import { extractMemberReport, isMemberReportV2 } from '../src/lib/api/member-report';
import type { MemberReportV2 } from '../src/lib/member-report/types-v2';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fx = (n: string): MemberReportV2 =>
  JSON.parse(readFileSync(resolve(__dirname, `../src/lib/member-report/__fixtures__/v2/${n}.json`), 'utf8')) as MemberReportV2;
const v1 = (): unknown =>
  JSON.parse(readFileSync(resolve(__dirname, '../src/lib/member-report/__fixtures__/member-report-sample.json'), 'utf8'));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

it('RMSSD 세부 시간은 분 눈금과 안착 배경을 유지하고 결측에서 선과 띠를 끊는다', () => {
  const series = fx('bodycare').metrics.rmssd!.body!.series;
  const length = series.minutes.length * 6;
  const values = Array.from({ length }, (_, i) => i >= 12 && i !== 15 && i !== length - 2 ? Math.sin(i / 10) : null);
  const group = {
    mean: values, sd: values.map((v) => v === null ? null : 0.1),
    n: values.map((v, i) => i === 15 ? 9 : v === null ? 0 : 10),
  };
  const render = () => act(() => root.render(<TimeChartV2 series={series} title="심박 변이도" settleMinutes={2} />));
  const path = (selector: string) => container.querySelector(selector)!.getAttribute('d')!;
  const xTicks = () => Array.from(container.querySelectorAll('svg text'))
    .filter((t) => t.textContent?.endsWith('분')).map((t) => t.outerHTML);
  render();
  const coarse = path('.mr2-line');
  const ticks = xTicks();
  const shade = container.querySelector('.mr2-settle')!.outerHTML;
  series.series_fine = { step_seconds: 10, values, axis_min: -2, axis_max: 2, group_band: group };
  const serialized = JSON.stringify(series);
  render();
  expect(JSON.stringify(series)).toBe(serialized);
  expect(container.querySelector('.mr2-chart-fine')).not.toBeNull();
  expect(path('.mr2-line')).not.toBe(coarse);
  for (const selector of ['.mr2-line', '.mr2-gmean', '.mr2-band']) {
    expect(path(selector).match(/M/g)).toHaveLength(3);
    expect(path(selector)).not.toContain('NaN');
  }
  expect(container.querySelectorAll('.mr2-point')).toHaveLength(1);
  expect(xTicks()).toEqual(ticks);
  expect(container.querySelector('.mr2-settle')!.outerHTML).toBe(shade);
  delete series.series_fine;
  render();
  expect(path('.mr2-line')).toBe(coarse);
  expect(container.querySelector('.mr2-chart-fine')).toBeNull();
});

import { stripOfficialTerms } from './member-report-term-helper';
const TERMS = ['RMSSD', 'SDNN', 'HRV', 'LF/HF', 'PRV', '심박수'];
const FORBIDDEN = ['점수', '등급', '스트레스', '우울', '진단합니다', '위험', '불규칙'];

describe.each(['bodycare', 'mindcare'])('MemberReportViewV2 %s', (name) => {
  it('핵심 섹션·그래프를 오류 없이 렌더', () => {
    const r = fx(name);
    act(() => root.render(<MemberReportViewV2 report={r} />));
    const q = (s: string) => container.querySelector(s);
    expect(q('[data-testid="member-report-v2"]')).not.toBeNull();
    for (const id of ['mr2-summary', 'mr2-opinion', 'mr2-body', 'mr2-mind', 'mr2-next', 'mr2-method', 'mr2-journey', 'mr2-quiet5']) {
      expect(container.querySelector(`#${id}`), id).not.toBeNull();
    }
    expect(container.querySelectorAll('.mr2-pair').length).toBe(r.hero.pairs.length);
    const okCount = Object.values(r.metrics).filter((s) => s.state === 'ok').length;
    expect(container.querySelectorAll('article[data-metric]').length).toBe(okCount);
    // V-B5 안착 회색·평균 점선·±SD 띠
    expect(container.querySelectorAll('.mr2-settle').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.mr2-gmean').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.mr2-band').length).toBeGreaterThan(0);
    // 회원 처음 시작·SVG NaN 없음
    for (const p of container.querySelectorAll('svg path')) expect(p.getAttribute('d') ?? '').not.toContain('NaN');
    expect(container.textContent).toContain('문의: 담당 클래스 코치');
  });

  it('LF/HF 쪽은 그룹 분포·세로 숫자 없음', () => {
    act(() => root.render(<MemberReportViewV2 report={fx(name)} />));
    const lf = container.querySelector('article[data-metric="lf_hf"]')!;
    expect(lf.querySelector('.mr2-dist')).toBeNull();
    expect(lf.querySelector('.mr2-band')).toBeNull();
    expect(lf.querySelectorAll('svg .mr2-axis').length).toBeGreaterThan(0); // 가로(분) 눈금만
    expect(Array.from(lf.querySelectorAll('svg .mr2-axis')).every((t) => (t.textContent ?? '').endsWith('분'))).toBe(true);
  });

  it('큰 글씨 전문용어 0·금지어 0 (각주·legend 제외)', () => {
    act(() => root.render(<MemberReportViewV2 report={fx(name)} />));
    const clone = container.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.mr2-footnote,.mr2-legend,.mr2-note,svg').forEach((n) => n.remove());
    const text = stripOfficialTerms(clone.textContent ?? '');
    for (const t of TERMS) expect(text, t).not.toContain(t);
    for (const w of FORBIDDEN) expect(stripOfficialTerms(container.textContent ?? ''), w).not.toContain(w);
    expect(text).not.toMatch(/\d+(\.\d+)?\s*ms/);
  });

  it('편안한 5분 문구는 단정형이 아님', () => {
    act(() => root.render(<MemberReportViewV2 report={fx(name)} />));
    const t = container.querySelector('[data-testid="mr2-quiet5"]')!.textContent ?? '';
    expect(/찾았어요|후보|느낌과 함께/.test(t)).toBe(true);
  });
});

describe('버전 디스패치(V-B2/V-B3)', () => {
  it('v2 는 v2 화면, v1 은 기존 화면', () => {
    expect(isMemberReportV2(extractMemberReport({ member_report: fx('bodycare') })!)).toBe(true);
    const a = extractMemberReport({ member_report: v1() })!;
    expect(isMemberReportV2(a)).toBe(false);
    act(() => root.render(<MemberReportBookView report={fx('bodycare')} reportId={null} />));
    expect(container.querySelector('[data-testid="member-report-v2"]')).not.toBeNull();
    act(() => root.render(<MemberReportBookView report={a} reportId={null} />));
    expect(container.querySelector('[data-testid="member-report-v2"]')).toBeNull();
    expect(container.querySelector('.mr-root')).not.toBeNull();
  });
  it('알 수 없는 버전·없음 → null(예외 없음)', () => {
    expect(extractMemberReport({ member_report: { schema_version: 'member_report.v9' } })).toBeNull();
    expect(extractMemberReport({})).toBeNull();
    expect(extractMemberReport(null)).toBeNull();
  });
});

describe('결측·짧은 측정', () => {
  it('미착용: 몸·마음 장 없음, 예외 없음', () => {
    const r = fx('bodycare');
    const nw: MemberReportV2 = { ...r, meta: { ...r.meta, band_status: 'not_worn' }, journey: null, quiet5: null, hero: { ...r.hero, pairs: [], quiet_highlight: null }, metrics: {} };
    act(() => root.render(<MemberReportViewV2 report={nw} />));
    expect(container.querySelector('#mr2-body')).toBeNull();
    expect(container.querySelector('#mr2-mind')).toBeNull();
    expect(container.querySelector('#mr2-method')).not.toBeNull();
  });
  it('미측정 + 그룹 기록: 그룹 기록 섹션·그래프, 그래프 없으면 서사만', () => {
    const r = fx('bodycare');
    const base: MemberReportV2 = { ...r, meta: { ...r.meta, band_status: 'not_worn' }, journey: null, quiet5: null, hero: { ...r.hero, pairs: [], quiet_highlight: null }, metrics: {} };
    const story = {
      label: '그룹 기록', title: '그룹 기록으로 돌아보는 수업', paragraphs: ['이 쪽은 그룹의 기록이에요.'], n_people: 12,
      charts: [{ key: 'heart_rate' as const, title: '그룹 가운데 값', unit_label: '회/분', minutes: [0, 1, 2], values: [70, null, 68], axis_min: 60, axis_max: 75 }],
      chart_hidden_reason: null, chart_note: '그룹 가운데 값만 보여 줘요.',
    };
    act(() => root.render(<MemberReportViewV2 report={{ ...base, group_story: story }} />));
    expect(container.querySelector('#mr2-group-story')).not.toBeNull();
    expect(container.querySelectorAll('#mr2-group-story svg').length).toBe(1);
    act(() => root.render(<MemberReportViewV2 report={{ ...base, group_story: { ...story, charts: [], n_people: null, chart_hidden_reason: 'min_n', chart_note: null } }} />));
    expect(container.querySelectorAll('#mr2-group-story svg').length).toBe(0);
    expect(container.querySelector('#mr2-group-story')?.textContent).toContain('그룹의 기록');
  });
  it('1/f 결측(mindcare)은 쪽 생략', () => {
    act(() => root.render(<MemberReportViewV2 report={fx('mindcare')} />));
    expect(container.querySelector('article[data-metric="aperiodic"]')).toBeNull();
  });
});
