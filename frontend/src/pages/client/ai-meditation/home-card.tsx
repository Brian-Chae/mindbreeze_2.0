// SDD-339 — 회원 홈 AI 명상 배너(두 홈 공통). 플래그가 꺼져 있으면 아무것도 그리지 않는다.
// 어두운 자연 배경 + 입자 광채. 모바일은 세로형 카드, 데스크톱은 가로 와이드 배너. 점수·진단 표현 없이 이야기와 시작만 말한다.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { isAiMeditationEnabled } from '../../../lib/ai-meditation/flag';
import { getAiMedStatus } from '../../../lib/api/ai-meditation';
import './ai-meditation-home-card.css';

export function AiMeditationHomeCard() {
  const enabled = isAiMeditationEnabled();
  const [freeLeft, setFreeLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    // 남은 횟수는 보조 정보다. 실패해도 배너와 시작 버튼은 그대로 보인다.
    Promise.resolve(getAiMedStatus())
      .then((info) => { if (alive && info && typeof info.free_left === 'number') setFreeLeft(info.free_left); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [enabled]);
  if (!enabled) return null;
  return (
    <Link to="/app/ai" className="aim-home-card" data-testid="ai-meditation-card" aria-label="AI 명상 시작">
      <span className="aim-home-card__glow" aria-hidden="true" />
      <span className="aim-home-card__text">
        <span className="aim-home-card__eyebrow">AI 명상 친구</span>
        <b className="aim-home-card__title">오늘 이야기로 만드는 나만의 명상</b>
        <span className="aim-home-card__desc">말이나 글로 오늘을 들려주면 5분 맞춤 명상을 만들어 드려요</span>
      </span>
      <span className="aim-home-card__side">
        {freeLeft !== null && <span className="aim-home-card__chip" data-testid="ai-meditation-card-free">무료 {freeLeft}회 남음</span>}
        <span className="aim-home-card__cta">AI 명상 시작</span>
      </span>
    </Link>
  );
}
