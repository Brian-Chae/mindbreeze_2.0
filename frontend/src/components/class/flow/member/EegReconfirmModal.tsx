// SDD-346 — 뇌파 동의 재확인 모달. 동의가 꺼진 채 밴드를 쓰려 할 때 한 번만 다시 묻는다(강요 없이 거절 가능).
// FIX: 클래스 화면(다크 보라 글래스·알약 버튼) 톤으로 통일 — 스타일은 native/mb-dialog.css.
import { Activity } from 'lucide-react';
import '../../../native/mb-dialog.css';
import { EEG_RECONFIRM_QUESTION } from '../../../../lib/class/flow/eeg-reconfirm';

interface EegReconfirmModalProps {
  open: boolean;
  saving: boolean;
  /** 저장하지 못했을 때의 안내 — 동의한 것으로 보지 않는다 */
  error: string | null;
  onAgree: () => void;
  onDecline: () => void;
}

export function EegReconfirmModal({ open, saving, error, onAgree, onDecline }: EegReconfirmModalProps) {
  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="eeg-reconfirm-title" data-testid="eeg-reconfirm-modal" className="mb-dialog-scrim" style={{ zIndex: 80 }}>
      <div className="mb-dialog">
        <span className="mb-dialog__icon"><Activity size={20} aria-hidden="true" /></span>
        <p id="eeg-reconfirm-title" className="mb-dialog__title">{EEG_RECONFIRM_QUESTION}</p>
        <p className="mb-dialog__text">동의하지 않아도 클래스에는 그대로 참여할 수 있어요. 설정 &gt; 개인정보에서 언제든 바꿀 수 있어요.</p>
        <div className="mb-dialog__actions">
          <button type="button" className="mb-dialog__btn mb-dialog__btn--primary" disabled={saving} onClick={onAgree}>동의하고 측정하기</button>
          <button type="button" className="mb-dialog__btn" disabled={saving} onClick={onDecline}>동의하지 않고 계속</button>
        </div>
        {error ? <p className="mb-dialog__err" role="alert">{error}</p> : null}
      </div>
    </div>
  );
}
