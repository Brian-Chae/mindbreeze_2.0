// SDD-347 — 클래스 입장 직전 밴드 점검. 연결이 확인되지 않았으면 수업 화면(측정 시작)으로 넘기지 않고
// 기존 연결 화면(BandStepContainer: 자동 연결·재시도·실패 안내)을 먼저 보인다. 밴드 없이 참여는 명시적 선택으로만.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { bluetoothService } from '../../../../lib/eeg/bluetoothService';
import { isNativeMeasurementAvailable } from '../../../../lib/native-measurement';
import { useBandHold } from '../../../../lib/native-measurement/band-hold';
import { readBandSkip, writeBandSkip } from '../../../../lib/class/flow/band-skip';
import { needsBandGate } from '../../../../lib/class/flow/live-band-gate';
import type { BandOutcome } from '../../../../lib/class/flow/member-prep';
import { reportNativeStage } from '../../../../lib/native-measurement/stage-report';
import { BandStepContainer } from './BandStepContainer';
import type { MemberFlowSteps } from './MemberFlowFrame';

interface LiveBandGateProps {
  sessionId: string;
  participantId: string | null;
  accountId: string | null;
  linkbandMode: string | undefined;
  eegConsent: boolean;
  place: 'online' | 'offline';
  onOutcome: (outcome: BandOutcome) => void;
  onExit: () => void;
  children: ReactNode;
}

const SINGLE_STEP: MemberFlowSteps = { total: 1, current: 0 };

export function LiveBandGate({ sessionId, participantId, accountId, linkbandMode, eegConsent, place, onOutcome, onExit, children }: LiveBandGateProps) {
  const hold = useBandHold();
  const [passed, setPassed] = useState(false);
  const [skipped, setSkipped] = useState(() => readBandSkip(sessionId));
  const jsConnected = bluetoothService.isConnected();
  const gate = needsBandGate({ native: isNativeMeasurementAvailable(), linkbandMode, eegConsent, bandSkipped: skipped, jsConnected, held: hold.held, passed });
  const reportedRef = useRef(false);
  useEffect(() => {
    if (gate && !reportedRef.current) { reportedRef.current = true; reportNativeStage(sessionId, participantId, accountId, 'gate_shown', 'app'); }
  }, [gate, sessionId, participantId, accountId]);
  if (!gate) return <>{children}</>;
  return (
    <BandStepContainer
      bandMode={linkbandMode === 'req' ? 'req' : 'opt'} place={place} steps={SINGLE_STEP} startedRemaining={null} autoAdvanceMs={1500}
      onDone={(outcome) => {
        writeBandSkip(sessionId, outcome === 'skipped');
        reportNativeStage(sessionId, participantId, accountId, outcome === 'skipped' ? 'gate_skipped' : 'gate_connected', 'app');
        if (outcome === 'skipped') setSkipped(true); else setPassed(true);
        onOutcome(outcome);
      }}
      onStartedEnterNow={() => undefined} onStartedContinue={() => undefined}
      onBack={onExit} onExit={onExit}
    />
  );
}
