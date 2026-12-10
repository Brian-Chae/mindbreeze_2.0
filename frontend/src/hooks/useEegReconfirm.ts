// SDD-346 — 뇌파 동의 재확인 상태. 한 입장(훅이 마운트된 동안) 당 한 번만 연다. "동의하지 않고 계속"이면 다시 묻지 않는다.
import { useCallback, useEffect, useRef, useState } from 'react';
import { shouldReconfirmEeg } from '../lib/class/flow/eeg-reconfirm';

interface UseEegReconfirmArgs {
  linkbandMode: string | undefined;
  eegChoice: boolean | null | undefined;
  /** 밴드가 연결되어 있거나 연결된 채 클래스에 들어가려는가(대기·진행 화면에서만 true) */
  bandPresent: boolean;
  /** 동의 저장. 실패하면 던진다 — 동의한 것으로 보지 않는다 */
  save: () => Promise<void>;
}

export interface UseEegReconfirmResult {
  open: boolean;
  saving: boolean;
  error: string | null;
  agree: () => void;
  decline: () => void;
}

export function useEegReconfirm({ linkbandMode, eegChoice, bandPresent, save }: UseEegReconfirmArgs): UseEegReconfirmResult {
  const askedRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!shouldReconfirmEeg({ linkbandMode, eegChoice, bandPresent, asked: askedRef.current })) return;
    askedRef.current = true;
    setOpen(true);
  }, [linkbandMode, eegChoice, bandPresent]);

  const agree = useCallback((): void => {
    setSaving(true);
    setError(null);
    save().then(
      () => { setSaving(false); setOpen(false); },
      () => { setSaving(false); setError('동의를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.'); },
    );
  }, [save]);
  const decline = useCallback((): void => { setOpen(false); setError(null); }, []);

  return { open, saving, error, agree, decline };
}
