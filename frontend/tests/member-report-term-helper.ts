import sample from '../src/lib/member-report/__fixtures__/v2/bodycare.json';

// 저장 예시의 공식 표시명만 제외한다. 그 밖의 약어·금지어는 계속 검사한다.
export const RMSSD_DISPLAY_NAME = sample.metrics.rmssd.title;
export const stripOfficialTerms = (text: string): string => text.split(RMSSD_DISPLAY_NAME).join('');
