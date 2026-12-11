import { describe, expect, it } from 'vitest';
import { RMSSD_DISPLAY_NAME, stripOfficialTerms } from './member-report-term-helper';
import { expectedBookPages, type MemberReport } from '../src/lib/member-report/types';
import { expectedBookPagesV2, type MemberReportV2 } from '../src/lib/member-report/types-v2';
import v1 from '../src/lib/member-report/__fixtures__/member-report-sample.json';
import v2 from '../src/lib/member-report/__fixtures__/v2/bodycare.json';

const load1 = (): MemberReport => structuredClone(v1) as unknown as MemberReport;
const load2 = (): MemberReportV2 => structuredClone(v2) as unknown as MemberReportV2;

describe('RMSSD 공식 표시명 — 한 곳 정의', () => {
  it('공식 표시명은 약어 검사 예외로 제거되고 SDNN·HRV 등은 포함하지 않는다', () => {
    expect(RMSSD_DISPLAY_NAME).toBe('심장의 불규칙성(RMSSD)');
    expect(stripOfficialTerms(`${RMSSD_DISPLAY_NAME}는 줄었어요`)).not.toMatch(/RMSSD/);
    expect(stripOfficialTerms('RMSSD 단독')).toMatch(/RMSSD/); // 공식 표시명 밖의 약어는 그대로 걸린다
    expect(RMSSD_DISPLAY_NAME).not.toMatch(/SDNN|HRV|LF\/HF/);
  });

  it('v1: 서버 제목이 없으면 약어를 쓴다', () => {
    const r = load1();
    r.metrics.rmssd = { ...structuredClone(v1.metrics.rmssd), title: '' } as unknown as MemberReport['metrics']['rmssd'];
    const p = expectedBookPages(r).pages.find((x) => x.key === 'rmssd');
    expect(p?.title).toBe('RMSSD');
  });

  it('v1: 서버 제목이 있으면 서버 제목이 우선', () => {
    const r = load1();
    r.metrics.rmssd!.title = '서버 제목';
    expect(expectedBookPages(r).pages.find((x) => x.key === 'rmssd')?.title).toBe('서버 제목');
  });

  it('v2: 서버 제목 우선 / 없으면 약어', () => {
    const a = load2();
    a.metrics.rmssd!.title = '서버 제목';
    expect(expectedBookPagesV2(a).pages.find((x) => x.key === 'rmssd')?.title).toBe('서버 제목');
    const b = load2();
    b.metrics.rmssd!.title = '  ';
    expect(expectedBookPagesV2(b).pages.find((x) => x.key === 'rmssd')?.title).toBe('RMSSD');
  });
});
