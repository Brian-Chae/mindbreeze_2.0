// SDD-339 루프 3 — FE·BE 동의/제안 판정 차등 테스트. BE(ai_meditation_service.py)가 원본이고 같은 JSON 을 BE 도 읽는다.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasRefusalMarker, isConsentUtterance, isMeditationOffer } from '../src/lib/ai-meditation/flow';

interface CaseTable {
  consent_cases: { text: string; expect: 'consent' | 'not' }[];
  offer_cases: { text: string; expect: boolean }[];
}
const load = (name: string): CaseTable =>
  JSON.parse(readFileSync(resolve(process.cwd(), '../specs/sdd-339-ai-meditation-v2', name), 'utf8')) as CaseTable;
const base = load('consent-cases.json');
const extra = load('consent-cases-extra.json');
const consent = [...base.consent_cases, ...extra.consent_cases];
const offers = [...base.offer_cases, ...extra.offer_cases];

describe('FE·BE 판정 차이 0', () => {
  it('표 규모: 동의 60건 이상(확장표 단독)', () => {
    expect(extra.consent_cases.length).toBeGreaterThanOrEqual(60);
  });
  it.each(consent)('동의 "$text" → $expect', ({ text, expect: want }) => {
    expect(isConsentUtterance(text)).toBe(want === 'consent');
  });
  it.each(offers)('제안 "$text" → $expect', ({ text, expect: want }) => {
    expect(isMeditationOffer(text)).toBe(want);
  });
  it('차이 건수 0', () => {
    const diffs = consent.filter((c) => isConsentUtterance(c.text) !== (c.expect === 'consent'))
      .concat([]).length + offers.filter((c) => isMeditationOffer(c.text) !== c.expect).length;
    expect(diffs).toBe(0);
  });
  it('되묻기·대조는 차단 표지', () => {
    expect(hasRefusalMarker('네?')).toBe(true);
    expect(hasRefusalMarker('네 근데 좀 이따가요')).toBe(true);
    expect(hasRefusalMarker('그래 한번 해보자')).toBe(false);
  });
});
