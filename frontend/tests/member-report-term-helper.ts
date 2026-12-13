import { hrvLabel } from '../src/lib/member-report/hrv-label';

// 저장 예시의 공식 표시명만 제외한다. 그 밖의 약어·금지어는 계속 검사한다.
export const RMSSD_DISPLAY_NAME = hrvLabel('rmssd');
export const SDNN_DISPLAY_NAME = hrvLabel('sdnn');
export const OFFICIAL_TERMS: readonly string[] = [RMSSD_DISPLAY_NAME, SDNN_DISPLAY_NAME];
export const stripOfficialTerms = (text: string): string =>
  OFFICIAL_TERMS.reduce((acc, term) => acc.split(term).join(''), text);
