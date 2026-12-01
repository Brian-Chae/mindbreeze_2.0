// SDD-337 — 간단 정보(시안 03): 이름·성별·생년월(연·월)만 받는다. 이메일은 묻지 않는다(종료 후 선택).
import { CircleAlert } from 'lucide-react';
import { BirthYearMonthWheel } from '../forms/birth-year-month-wheel';
import { GENDER_OPTIONS } from '../../lib/class/flow/member-entry';
import type { TempInfoDraft, TempInfoErrors } from '../../lib/temp-member/logic';
import { FlowButton, FlowCard, FlowH1, FlowNote, FlowSub } from '../class/flow/shared/flow-primitives';
import { MemberFlowFrame } from '../class/flow/member/MemberFlowFrame';
import { RecordingConsentCheck } from '../class/flow/member/RecordingConsentCheck';
import './temp-member.css';

interface TempInfoViewProps {
  draft: TempInfoDraft;
  errors: TempInfoErrors;
  submitError: string | null;
  submitting: boolean;
  recordingConsent: boolean;
  onRecordingConsentChange: (checked: boolean) => void;
  onChange: (patch: Partial<TempInfoDraft>) => void;
  onSubmit: () => void;
  onBack: () => void;
}

function FieldError({ text }: { text: string | undefined }) {
  if (!text) return null;
  return <span className="fm-err" role="alert"><CircleAlert size={16} aria-hidden="true" />{text}</span>;
}

export function TempInfoView({ draft, errors, submitError, submitting, recordingConsent, onRecordingConsentChange, onChange, onSubmit, onBack }: TempInfoViewProps) {
  const disabled = submitting || !recordingConsent;
  return (
    <MemberFlowFrame
      title="간단 정보"
      onBack={onBack}
      colClassName="fm-narrow"
    >
      <FlowH1>어떻게 불러 드릴까요?</FlowH1>
      <FlowSub>클래스 참여에 필요한 정보만 입력해요.</FlowSub>
      <FlowCard size="sm">
        <section className="fm-form" aria-label="정보 입력">
          <div className="fm-field">
            <div className="fm-label-row"><label className="fl-label" htmlFor="tm-name">이름</label><FieldError text={errors.name} /></div>
            <input className="fm-input" id="tm-name" type="text" autoComplete="off" placeholder="이름을 입력해 주세요" value={draft.name}
              aria-invalid={errors.name ? true : undefined} onChange={(e) => onChange({ name: e.target.value })} />
            <p className="fm-ft">실명이 아니어도 됩니다(별명 가능)</p>
          </div>
          <div className="fm-field">
            <div className="fm-label-row"><span className="fl-label" id="tm-gender-label">성별</span><FieldError text={errors.gender} /></div>
            <div className="fm-seg" role="radiogroup" aria-labelledby="tm-gender-label">
              {GENDER_OPTIONS.map((option) => (
                <button key={option.value} type="button" role="radio" aria-checked={draft.gender === option.value} onClick={() => onChange({ gender: option.value })}>{option.label}</button>
              ))}
            </div>
          </div>
          <div className="fm-field">
            <div className="fm-label-row"><label className="fl-label" htmlFor="tm-birth">생년월</label><FieldError text={errors.birth} /></div>
            <BirthYearMonthWheel id="tm-birth" initialYear={1990} rowHeight={40} value={draft.birth} invalid={Boolean(errors.birth)} onChange={(birth) => onChange({ birth })} />
          </div>
        </section>
      </FlowCard>
      {submitError ? <div className="fm-err" role="alert"><CircleAlert size={16} aria-hidden="true" />{submitError}</div> : null}
      <FlowButton kind="primary" disabled={disabled} onClick={onSubmit}>{submitting ? '입장 중…' : '동의하고 입장'}</FlowButton>
      <FlowCard size="sm">
        <RecordingConsentCheck checked={recordingConsent} onChange={onRecordingConsentChange} />
      </FlowCard>
      <FlowNote>가입 없이 바로 참여해요. 개인 기록은 30일간 보관해요. 연구 활용에 동의하면 측정 자료는 30일 후에도 개인 식별 정보와 분리해 보관해요.</FlowNote>
    </MemberFlowFrame>
  );
}
