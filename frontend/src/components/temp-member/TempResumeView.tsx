// SDD-337 — 이 기기로 이전에 참여한 적이 있으면 입력 없이 이어서 입장(재입장은 같은 임시 계정). '다른 사람으로 참여'는 새 계정.
import { CircleAlert } from 'lucide-react';
import { FlowButton, FlowCard, FlowH1, FlowNote, FlowSub } from '../class/flow/shared/flow-primitives';
import { MemberFlowFrame } from '../class/flow/member/MemberFlowFrame';
import { RecordingConsentCheck } from '../class/flow/member/RecordingConsentCheck';
import './temp-member.css';

interface TempResumeViewProps {
  name: string;
  submitError: string | null;
  submitting: boolean;
  recordingConsent: boolean;
  onRecordingConsentChange: (checked: boolean) => void;
  onResume: () => void;
  onOtherPerson: () => void;
  onBack: () => void;
}

export function TempResumeView({ name, submitError, submitting, recordingConsent, onRecordingConsentChange, onResume, onOtherPerson, onBack }: TempResumeViewProps) {
  return (
    <MemberFlowFrame
      title="이어서 입장"
      onBack={onBack}
      colClassName="fm-narrow"
      foot={
        <>
          {submitError ? <div className="fm-err" role="alert"><CircleAlert size={16} aria-hidden="true" />{submitError}</div> : null}
          <FlowButton kind="primary" disabled={submitting || !recordingConsent} onClick={onResume}>{submitting ? '입장 중…' : `${name} 님으로 이어서 입장`}</FlowButton>
          <FlowButton kind="ghost" disabled={submitting} onClick={onOtherPerson}>다른 사람으로 참여</FlowButton>
        </>
      }
    >
      <FlowH1>다시 오셨네요, {name} 님</FlowH1>
      <FlowSub>이 기기로 참여한 기록을 이어서 사용해요.</FlowSub>
      <FlowCard size="sm"><RecordingConsentCheck checked={recordingConsent} onChange={onRecordingConsentChange} /></FlowCard>
      <FlowNote>공용 기기라면 ‘다른 사람으로 참여’를 눌러 주세요.</FlowNote>
    </MemberFlowFrame>
  );
}
