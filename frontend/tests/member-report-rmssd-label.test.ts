import { describe, expect, it } from 'vitest';
import { RMSSD_DISPLAY_NAME, SDNN_DISPLAY_NAME, stripOfficialTerms } from './member-report-term-helper';
import { expectedBookPages, type MemberReport } from '../src/lib/member-report/types';
import { expectedBookPagesV2, type MemberReportV2 } from '../src/lib/member-report/types-v2';
import v1 from '../src/lib/member-report/__fixtures__/member-report-sample.json';
import v2 from '../src/lib/member-report/__fixtures__/v2/bodycare.json';

const load1 = (): MemberReport => structuredClone(v1) as unknown as MemberReport;
const load2 = (): MemberReportV2 => structuredClone(v2) as unknown as MemberReportV2;

describe('RMSSD 공식 표시명 — 한 곳 정의', () => {
  it('공식 표시명은 약어 검사 예외로 제거되고 SDNN·HRV 등은 포함하지 않는다', () => {
    expect(RMSSD_DISPLAY_NAME).toBe('심박 변이도(RMSSD)');
    expect(SDNN_DISPLAY_NAME).toBe('심박 변이도(SDNN)');
    expect(stripOfficialTerms(`${RMSSD_DISPLAY_NAME}는 줄었어요`)).not.toMatch(/RMSSD/);
    expect(stripOfficialTerms(`${SDNN_DISPLAY_NAME}는 늘었어요`)).not.toMatch(/SDNN/);
    expect(stripOfficialTerms('RMSSD 단독')).toMatch(/RMSSD/); // 공식 표시명 밖의 약어는 그대로 걸린다
    expect(stripOfficialTerms('SDNN 단독')).toMatch(/SDNN/);
    expect(RMSSD_DISPLAY_NAME).not.toMatch(/SDNN|HRV|LF\/HF/);
    expect(SDNN_DISPLAY_NAME).not.toMatch(/RMSSD|HRV|LF\/HF/);
  });

  it('v1 StableFive: 실제 계산 키별 제목 — rmssd=RMSSD, sdnn=SDNN, 두 약어가 함께 노출', () => {
    const scales = load1().stable5!.scales;
    const by = (k: string) => scales.find((s) => s.key === k)!.title;
    expect(by('rmssd')).toContain(RMSSD_DISPLAY_NAME);
    expect(by('sdnn')).toContain(SDNN_DISPLAY_NAME);
    expect(by('rmssd')).not.toContain('SDNN');
    expect(by('sdnn')).not.toContain('RMSSD');
    expect(load1().metrics.rmssd!.title).toBe(RMSSD_DISPLAY_NAME);
  });

  it('v2 편안한 5분: 항목은 RMSSD·SDNN 순으로 각자의 표시명과 원어 각주를 가진다', () => {
    const items = load2().quiet5!.items;
    const rm = items.find((i) => i.footnote?.includes('원어: RMSSD'))!;
    const sd = items.find((i) => i.footnote?.includes('원어: SDNN'))!;
    expect(rm.title).toBe(RMSSD_DISPLAY_NAME);
    expect(sd.title).toBe(SDNN_DISPLAY_NAME);
  });

  it('구 저장 문구는 그대로 렌더 경로에서 보존(서버 제목 우선, 치환 없음)', () => {
    const OLD = '이전에 저장한 제목(RMSSD)';
    const a = load1();
    a.metrics.rmssd!.title = OLD;
    expect(expectedBookPages(a).pages.find((x) => x.key === 'rmssd')?.title).toBe(OLD);
    const b = load2();
    b.metrics.rmssd!.title = OLD;
    expect(expectedBookPagesV2(b).pages.find((x) => x.key === 'rmssd')?.title).toBe(OLD);
    // 구 문구는 공식 표시명이 아니므로 약어 예외로 가려지지 않는다
    expect(stripOfficialTerms(OLD)).toMatch(/RMSSD/);
  });

  it('v1: 서버 제목이 없으면 공식 이름를 쓴다', () => {
    const r = load1();
    r.metrics.rmssd = { ...structuredClone(v1.metrics.rmssd), title: '' } as unknown as MemberReport['metrics']['rmssd'];
    const p = expectedBookPages(r).pages.find((x) => x.key === 'rmssd');
    expect(p?.title).toBe(RMSSD_DISPLAY_NAME);
  });

  it('v1: 서버 제목이 있으면 서버 제목이 우선', () => {
    const r = load1();
    r.metrics.rmssd!.title = '서버 제목';
    expect(expectedBookPages(r).pages.find((x) => x.key === 'rmssd')?.title).toBe('서버 제목');
  });

  it('v2: 서버 제목 우선 / 없으면 공식 이름', () => {
    const a = load2();
    a.metrics.rmssd!.title = '서버 제목';
    expect(expectedBookPagesV2(a).pages.find((x) => x.key === 'rmssd')?.title).toBe('서버 제목');
    const b = load2();
    b.metrics.rmssd!.title = '  ';
    expect(expectedBookPagesV2(b).pages.find((x) => x.key === 'rmssd')?.title).toBe(RMSSD_DISPLAY_NAME);
  });
});
