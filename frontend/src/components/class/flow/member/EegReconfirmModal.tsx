// SDD-346 — 뇌파 동의 재확인 모달. 동의가 꺼진 채 밴드를 쓰려 할 때 한 번만 다시 묻는다(강요 없이 거절 가능).
import { Activity } from 'lucide-react';
import { FlowButton } from '../shared/flow-primitives';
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
    <div
      role="dialog" aria-modal="true" aria-labelledby="eeg-reconfirm-title" data-testid="eeg-reconfirm-modal"
      style={{ position: 'fixed', inset: 0, zIndex: 80, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.55)', padding: 16 }}
    >
      <div style={{ background: '#fff', color: '#111', borderRadius: 16, padding: 20, maxWidth: 360, width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Activity size={22} aria-hidden="true" />
        <p id="eeg-reconfirm-title" style={{ margin: 0, fontWeight: 600, lineHeight: 1.5 }}>{EEG_RECONFIRM_QUESTION}</p>
        <p style={{ margin: 0, fontSize: 13, color: '#555' }}>동의하지 않아도 클래스에는 그대로 참여할 수 있어요. 설정 &gt; 개인정보에서 언제든 바꿀 수 있어요.</p>
        <FlowButton kind="primary" disabled={saving} onClick={onAgree}>동의하고 측정하기</FlowButton>
        <FlowButton kind="ghost" disabled={saving} onClick={onDecline}>동의하지 않고 계속</FlowButton>
        {error ? <p className="fm-err" role="alert">{error}</p> : null}
      </div>
    </div>
  );
}
