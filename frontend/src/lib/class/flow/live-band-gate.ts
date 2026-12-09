// SDD-347 — 클래스 입장 직전 밴드 점검 판정(순수). 연결 확인 전에는 측정이 시작되지 않게 입장을 막고 연결 화면을 보인다.
// LINK BAND 는 선택: 밴드 없이 입장 선택(bandSkipped)·밴드 미사용 수업·EEG 비동의·웹은 점검하지 않는다.
export interface BandGateInput {
  /** Capacitor 앱(iOS/Android) */
  native: boolean;
  linkbandMode: string | undefined;
  eegConsent: boolean;
  bandSkipped: boolean;
  /** JS BLE 가 지금 연결돼 있음 */
  jsConnected: boolean;
  /** 대기실에서 네이티브가 밴드를 보류로 쥐고 있음 */
  held: boolean;
  /** 이 입장에서 이미 점검을 통과했다(이후 끊김은 플레이어 화면이 처리) */
  passed: boolean;
}

export function needsBandGate(i: BandGateInput): boolean {
  if (!i.native || i.linkbandMode === 'none' || !i.eegConsent || i.bandSkipped || i.passed) return false;
  return !(i.jsConnected || i.held);
}
