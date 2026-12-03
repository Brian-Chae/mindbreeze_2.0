// SDD-338 F6 — 회원 홈 진입 카드. 플래그가 꺼져 있으면 아무것도 그리지 않는다.
import { Link } from 'react-router-dom';
import { isAiMeditationEnabled } from '../../../lib/ai-meditation/flag';
import './ai-meditation-home-card.css';

export function AiMeditationHomeCard() {
  if (!isAiMeditationEnabled()) return null;
  return (
    <Link to="/app/ai" className="aim-home-card" data-testid="ai-meditation-card">
      <span className="aim-home-card__eyebrow">AI 명상 친구</span>
      <b className="aim-home-card__title">오늘 하루, AI와 이야기해 볼까요?</b>
      <span className="aim-home-card__desc">몇 마디 나누면 지금 마음에 맞는 명상을 만들어 드려요.</span>
    </Link>
  );
}
