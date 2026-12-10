// SDD-337 — 웹(비네이티브)에서 코드로 바로 입장을 누르면 보이는 「앱에서 참여해 주세요」 안내(시안 12·13).
// 스토어 링크는 업데이트 설정의 상수를 재사용하고, QR 은 다운로드 안내 사이트(UPDATE_SITE_URL)로 연결되는 정적 이미지다.
import { Apple, Play } from 'lucide-react';
import { APP_STORE_URL, PLAY_STORE_URL, UPDATE_SITE_URL } from '../../lib/update/update-config';
import { FlowButton, FlowChip, FlowH1, FlowNote, FlowSub } from '../class/flow/shared/flow-primitives';
import { MemberFlowFrame } from '../class/flow/member/MemberFlowFrame';
import qrUrl from './app-download-qr.svg';
import './temp-member.css';

interface AppGuideViewProps { onBack?: () => void }

const open = (url: string): void => { window.open(url, '_blank', 'noopener,noreferrer'); };

export function AppGuideView({ onBack }: AppGuideViewProps) {
  return (
    <MemberFlowFrame title="앱에서 참여" onBack={onBack} colClassName="fm-narrow tm-guide">
      <div className="tm-guide-grid" data-testid="temp-entry-app-guide">
        <div className="tm-stack">
          <FlowChip tone="live">앱으로 참여</FlowChip>
          <FlowH1>앱에서 참여해 주세요</FlowH1>
          <FlowSub>코드로 바로 입장은 MIND BREEZE 앱에서 이용할 수 있어요.</FlowSub>
        </div>
        <div className="tm-stack">
          <div className="tm-qr">
            <img src={qrUrl} alt={`앱 다운로드 QR 코드 (${UPDATE_SITE_URL})`} />
            <small>휴대폰 카메라로 QR 을 비춰 주세요</small>
          </div>
          <div className="tm-stores">
            <FlowButton kind="primary" onClick={() => open(APP_STORE_URL)}><Apple size={20} aria-hidden="true" />App Store</FlowButton>
            <FlowButton kind="soft" onClick={() => open(PLAY_STORE_URL)}><Play size={20} aria-hidden="true" />Google Play</FlowButton>
          </div>
          <FlowNote>앱을 설치한 뒤 로그인 화면에서 ‘코드로 바로 입장’을 눌러 주세요.</FlowNote>
        </div>
      </div>
    </MemberFlowFrame>
  );
}
