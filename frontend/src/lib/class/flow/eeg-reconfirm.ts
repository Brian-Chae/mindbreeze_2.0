// SDD-346 — 뇌파 동의 재확인 판정(순수). 동의가 꺼진 채 밴드를 쓰려 할 때만, 한 입장에 한 번 다시 묻는다.
// null/undefined(미확인)는 준비 마법사의 기존 질문 경로가 맡으므로 여기서는 묻지 않는다.
export interface EegReconfirmInput {
  /** 회차의 밴드 사용 방식('none' 이면 밴드가 없는 회차) */
  linkbandMode: string | undefined;
  /** 현재 뇌파 수집 동의(true 동의 / false 거부 / null·undefined 미확인) */
  eegChoice: boolean | null | undefined;
  /** 밴드가 연결되어 있거나 연결된 채로 입장하려는가 */
  bandPresent: boolean;
  /** 이번 입장에서 이미 물었는가(거절 후 재질문 금지) */
  asked: boolean;
}

export function shouldReconfirmEeg({ linkbandMode, eegChoice, bandPresent, asked }: EegReconfirmInput): boolean {
  if (asked || !bandPresent) return false;
  if (linkbandMode === undefined || linkbandMode === 'none') return false;
  return eegChoice === false;
}

export const EEG_RECONFIRM_QUESTION = '동의하지 않으면 뇌파가 측정되지 않아요. 측정을 위해 동의하시겠습니까?';
