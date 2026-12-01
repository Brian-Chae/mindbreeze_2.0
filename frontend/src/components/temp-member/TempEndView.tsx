// SDD-337 — 임시 회원 종료 후 화면 묶음(시안 06~11). 상태는 TempEndContainer 가 쥐고 이 파일은 그리기만 한다.
import { BookOpen, CheckCircle, CircleAlert, Mail } from 'lucide-react';
import type { ReactNode } from 'react';
import { ConsentCheckList, type Consents } from '../auth/ConsentCheckList';
import AppleLoginButton from '../auth/AppleLoginButton';
import GoogleLoginButton from '../auth/GoogleLoginButton';
import type { SocialCredential } from '../../stores/social-signup-store';
import { OtpInput } from '../auth/OtpInput';
import { FlowButton, FlowCard, FlowChip, FlowH1, FlowH2, FlowNote, FlowSub } from '../class/flow/shared/flow-primitives';
import { MemberFlowFrame } from '../class/flow/member/MemberFlowFrame';
import type { TempReportStatus } from '../../lib/temp-member/api';
import './temp-member.css';

export type TempEndStage = 'choice' | 'email' | 'sent' | 'signup' | 'exists' | 'login' | 'confirm' | 'done';

function Alert({ text }: { text: string | null }) {
  return text ? <div className="fm-err" role="alert"><CircleAlert size={16} aria-hidden="true" />{text}</div> : null;
}

interface FrameProps { title: string; onBack?: () => void; foot?: ReactNode; children: ReactNode }
function Frame({ title, onBack, foot, children }: FrameProps) {
  return <MemberFlowFrame title={title} onBack={onBack} colClassName="fm-narrow tm-end" foot={foot}>{children}</MemberFlowFrame>;
}

/** 06 종료 선택 */
export function TempChoiceView({ className, onEmail, onSignup, onLater }: { className: string; onEmail: () => void; onSignup: () => void; onLater: () => void }) {
  return (
    <Frame title="클래스 완료" foot={<>
      <FlowButton kind="primary" onClick={onSignup}>회원가입하고 리포트 계속 관리하기</FlowButton>
      <FlowButton kind="soft" onClick={onEmail}>이메일로 이번 리포트만 받기</FlowButton>
      <FlowButton kind="ghost" onClick={onLater}>나중에</FlowButton>
    </>}>
      <div className="fm-head" data-testid="temp-entry-end-choice">
        <FlowH1>오늘의 시간을 기록으로 남겨요</FlowH1>
        <FlowSub>{className}</FlowSub>
      </div>
      <FlowCard strong>
        <div className="fm-who__id">
          <i aria-hidden="true"><BookOpen size={22} /></i>
          <div><FlowH2>리포트 계속 관리하기</FlowH2><p className="fm-ft">수업마다 리포트를 보관하고 회차별 변화를 비교해요.</p></div>
        </div>
      </FlowCard>
      <FlowCard strong>
        <div className="fm-who__id">
          <i aria-hidden="true"><Mail size={22} /></i>
          <div><FlowH2>이번 리포트만 받기</FlowH2><p className="fm-ft">가입 없이 이번 수업의 리포트를 이메일로 받아요.</p></div>
        </div>
      </FlowCard>
    </Frame>
  );
}

/** 07 이메일 입력 */
export function TempEmailView(p: { otpSent?: boolean; otp?: string; onOtp?: (v: string) => void; onReset?: () => void; email: string; error: string | null; working: boolean; onChange: (v: string) => void; onSubmit: () => void; onBack: () => void }) {
  return (
    <Frame title="이메일로 받기" onBack={p.onBack} foot={<><Alert text={p.error} /><FlowButton kind="primary" disabled={p.working || p.email.trim() === '' || (p.otpSent && p.otp?.length !== 6)} onClick={p.onSubmit}>{p.working ? '요청 중…' : p.otpSent ? '인증하고 리포트 받기' : '인증번호 받기'}</FlowButton></>}>
      <FlowH1>어디로 보내 드릴까요?</FlowH1>
      <FlowSub>이번 클래스 리포트를 이메일로 보내 드려요.</FlowSub>
      <FlowCard strong>
        <div className="tm-stack">
          <div className="fm-field">
            <label className="fl-label" htmlFor="tm-report-email">리포트 받을 이메일</label>
            <input id="tm-report-email" readOnly={p.otpSent} className="fm-input" type="email" inputMode="email" autoComplete="email" placeholder="name@example.com" value={p.email} onChange={(e) => p.onChange(e.target.value)} />
          </div>
          {p.otpSent && p.onOtp && <div className="tm-stack">
            <span>이메일로 받은 6자리 인증번호</span>
            <OtpInput value={p.otp ?? ''} onChange={p.onOtp} disabled={p.working} />
            <button type="button" className="tm-link" onClick={p.onReset}>주소 변경 또는 인증번호 다시 받기</button>
          </div>}
        </div>
      </FlowCard>
      <FlowNote>이 이메일은 리포트 수신용이에요. 입력만으로 회원가입되지는 않아요. 주소가 맞는지 한 번 더 확인해 주세요.</FlowNote>
    </Frame>
  );
}

/** 08 발송 완료 */
const reportTitles: Record<TempReportStatus, string> = {
  generating: '리포트를 준비하고 있어요',
  queued: '이메일 발송을 기다리고 있어요',
  pending_review: '리포트 검토를 기다리고 있어요',
  sent: '리포트를 보냈어요',
};

export function TempSentView(p: { status: TempReportStatus; email: string; message: string | null; onSignup: () => void; onDone: () => void }) {
  return (
    <Frame title="리포트 발송" foot={<><FlowButton kind="primary" onClick={p.onSignup}>회원가입하고 기록 이어가기</FlowButton><FlowButton kind="ghost" onClick={p.onDone}>완료</FlowButton></>}>
      <FlowCard strong>
        <div className="fm-center" data-testid="temp-entry-sent">
        <span className="fm-ficon" data-tone="ok"><CheckCircle size={28} aria-hidden="true" /></span>
        <FlowH1>{reportTitles[p.status]}</FlowH1>
        <p>{p.email}</p>
        {p.message ? <span className="d">{p.message}</span> : null}
        </div>
      </FlowCard>
      <FlowCard strong size="sm">
        <FlowH2>오늘의 기록을 이어 가세요</FlowH2>
        <FlowSub>30일 안에 가입하면 기록이 이어져요. 가입 화면에 리포트를 받은 이메일이 미리 입력돼요.</FlowSub>
      </FlowCard>
      {p.status === 'sent' && <FlowNote>메일이 보이지 않으면 스팸메일함도 확인해 주세요.</FlowNote>}
    </Frame>
  );
}

/** 09 회원가입(승격): 이메일 인증(OTP) → 비밀번호 → 동의 */
export interface TempSignupViewProps {
  email: string; otpSent: boolean; otp: string; verified: boolean; password: string; passwordConfirm: string; consents: Consents;
  socialProvider?: SocialCredential['provider'];
  onSocial: (credential: SocialCredential) => Promise<void>; onSocialError: (message: string) => void;
  cooldown: number; error: string | null; working: boolean; canSubmit: boolean;
  onEmail: (v: string) => void; onRequestOtp: () => void; onOtp: (v: string) => void; onVerifyOtp: () => void; onChangeEmail: () => void;
  onPassword: (v: string) => void; onPasswordConfirm: (v: string) => void; onConsents: (v: Consents) => void; onSubmit: () => void; onBack: () => void;
}
export function TempSignupView(p: TempSignupViewProps) {
  return (
    <Frame title="회원가입" onBack={p.working ? undefined : p.onBack} foot={<><Alert text={p.error} />
      {p.verified || p.socialProvider
        ? <FlowButton kind="primary" disabled={p.working || !p.canSubmit} onClick={p.onSubmit}>{p.working ? '가입 중…' : '동의하고 가입하기'}</FlowButton>
        : p.otpSent
          ? <FlowButton kind="primary" disabled={p.working || p.otp.length !== 6} onClick={p.onVerifyOtp}>{p.working ? '확인 중…' : '인증 확인'}</FlowButton>
          : <FlowButton kind="primary" disabled={p.working || p.email.trim() === ''} onClick={p.onRequestOtp}>{p.working ? '보내는 중…' : '인증번호 받기'}</FlowButton>}</>}>
      <FlowH1>오늘부터 차곡차곡 모아 봐요</FlowH1>
      <FlowSub>{p.socialProvider ? `${p.socialProvider === 'google' ? 'Google' : 'Apple'} 계정으로 가입하려면 필수 약관에 동의해 주세요.` : '이번 클래스 기록도 함께 보관돼요.'}</FlowSub>
      {!p.otpSent && !p.socialProvider && <div className="tm-stack">
        <GoogleLoginButton onCredential={p.onSocial} disabled={p.working} />
        <AppleLoginButton onCredential={p.onSocial} disabled={p.working} onError={p.onSocialError} />
        <FlowNote>이미 가입한 계정으로 계속하면 이번 클래스 기록을 그 계정에 합쳐요.</FlowNote>
      </div>}
      <FlowCard strong>
        <div className="tm-stack">
          {!p.socialProvider && <>
            <div className="fm-field">
              <label className="fl-label" htmlFor="tm-su-email">이메일로 가입하기</label>
              <input id="tm-su-email" placeholder="name@example.com" className="fm-input" type="email" inputMode="email" autoComplete="email" value={p.email} readOnly={p.otpSent} onChange={(e) => p.onEmail(e.target.value)} />
            </div>
            {p.otpSent && !p.verified ? (
              <div className="tm-stack">
                <span className="fl-label">이메일로 받은 6자리 인증번호</span>
                <OtpInput value={p.otp} onChange={p.onOtp} disabled={p.working} />
                <button type="button" className="tm-link" disabled={p.working || p.cooldown > 0} onClick={p.onRequestOtp}>{p.cooldown > 0 ? `인증번호 다시 받기 (${p.cooldown}초)` : '인증번호 다시 받기'}</button>
                <button type="button" className="tm-link" disabled={p.working} onClick={p.onChangeEmail}>이메일 변경</button>
              </div>
            ) : null}
            {p.verified ? (
              <div className="tm-stack">
                <div className="fm-field">
                  <label className="fl-label" htmlFor="tm-su-pw">비밀번호</label>
                  <input id="tm-su-pw" className="fm-input" type="password" autoComplete="new-password" placeholder="영문+숫자+특수문자 8자 이상" value={p.password} onChange={(e) => p.onPassword(e.target.value)} />
                </div>
                <div className="fm-field">
                  <label className="fl-label" htmlFor="tm-su-pw2">비밀번호 확인</label>
                  <input id="tm-su-pw2" className="fm-input" type="password" autoComplete="new-password" value={p.passwordConfirm} onChange={(e) => p.onPasswordConfirm(e.target.value)} />
                </div>
              </div>
            ) : null}
          </>}
          {(p.verified || p.socialProvider) && <div className="tm-checks"><ConsentCheckList consents={p.consents} onChange={p.onConsents} /></div>}
        </div>
      </FlowCard>
    </Frame>
  );
}

/** 10 이미 가입된 이메일 */
export function TempExistsView(p: { email: string; onLogin: () => void; onOther: () => void }) {
  return (
    <Frame title="기존 계정" onBack={p.onOther} foot={<><FlowButton kind="primary" onClick={p.onLogin}>기존 계정으로 로그인</FlowButton><FlowButton kind="ghost" onClick={p.onOther}>다른 이메일로 가입</FlowButton></>}>
      <FlowChip tone="live">기존 회원</FlowChip>
      <FlowH1>이미 가입된 이메일이에요</FlowH1>
      <FlowSub>기존 계정에 이번 기록을 합칠 수 있어요.</FlowSub>
      <FlowCard strong size="sm"><FlowH2>{p.email}</FlowH2></FlowCard>
      <FlowNote>기존 계정에 로그인한 뒤 기록을 합쳐요. 확인 전에는 기록이 합쳐지지 않아요.</FlowNote>
    </Frame>
  );
}

/** 기존 계정 로그인(비밀번호) */
export function TempLoginView(p: { email: string; password: string; error: string | null; working: boolean; onPassword: (v: string) => void; onSubmit: () => void; onBack: () => void }) {
  return (
    <Frame title="기존 계정 로그인" onBack={p.onBack} foot={<><Alert text={p.error} /><FlowButton kind="primary" disabled={p.working || p.password === ''} onClick={p.onSubmit}>{p.working ? '로그인 중…' : '로그인'}</FlowButton></>}>
      <FlowH1>기존 계정에 로그인해 주세요</FlowH1>
      <FlowCard strong>
        <div className="tm-stack">
          <div className="fm-field">
            <label className="fl-label" htmlFor="tm-lg-email">이메일</label>
            <input id="tm-lg-email" className="fm-input" type="email" value={p.email} readOnly />
          </div>
          <div className="fm-field">
            <label className="fl-label" htmlFor="tm-lg-pw">비밀번호</label>
            <input id="tm-lg-pw" className="fm-input" type="password" autoComplete="current-password" value={p.password} onChange={(e) => p.onPassword(e.target.value)} />
          </div>
        </div>
      </FlowCard>
    </Frame>
  );
}

/** 11 합치기 확인 */
export function TempConfirmView(p: { accountName: string; email: string; className: string; error: string | null; working: boolean; onMerge: () => void; onLater: () => void }) {
  return (
    <Frame title="기록 합치기" foot={<><Alert text={p.error} /><FlowButton kind="primary" disabled={p.working} onClick={p.onMerge}>{p.working ? '합치는 중…' : '이번 기록 합치기'}</FlowButton><FlowButton kind="ghost" disabled={p.working} onClick={p.onLater}>나중에</FlowButton></>}>
      <FlowChip tone="ok">로그인 확인 완료</FlowChip>
      <FlowH1>이번 기록을 합칠까요?</FlowH1>
      <FlowSub>로그인한 계정에 이번 클래스 기록을 더해요.</FlowSub>
      <FlowCard strong size="sm">
        <FlowH2>{p.accountName} 님의 기존 계정</FlowH2>
        <FlowSub>{p.email}</FlowSub>
        <FlowSub>추가할 기록: {p.className} 리포트</FlowSub>
      </FlowCard>
      <FlowNote>합친 기록은 내 리포트에서 함께 확인할 수 있어요.</FlowNote>
    </Frame>
  );
}

/** 완료 안내(승격·합치기 후) */
export function TempDoneView(p: { title: string; body: string; onHome: () => void }) {
  return (
    <Frame title="완료" foot={<FlowButton kind="primary" onClick={p.onHome}>홈으로</FlowButton>}>
      <FlowCard strong><div className="fm-center">
        <span className="fm-ficon" data-tone="ok"><CheckCircle size={28} aria-hidden="true" /></span>
        <FlowH1>{p.title}</FlowH1>
        <span className="d">{p.body}</span>
      </div></FlowCard>
    </Frame>
  );
}
