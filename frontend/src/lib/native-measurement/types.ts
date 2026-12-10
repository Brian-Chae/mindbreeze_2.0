// SDD-246 T06 — measurement-bridge 타입(contracts/measurement-bridge/schema/bridge.schema.json 의 TS 거울).
import type { CommandAck, Cursor, LiveCommand, LiveEvent, MetricValue, EntityFreshness, Contact } from '../session-live/live-types';

export type ManagerState = 'IDLE' | 'ARMING' | 'CAPTURING' | 'RECONNECTING' | 'SEALING' | 'DRAINING' | 'CLOSED' | 'BLOCKED';
export type BlockedReason =
  | 'bluetooth_permission' | 'bluetooth_off' | 'storage_full' | 'consent_missing' | 'capture_lease_denied'
  | 'auth_expired' | 'account_mismatch' | 'owner_fenced' | 'unsupported_background';
export type BackgroundSupport = 'supported' | 'unsupported' | 'needs_permission' | 'needs_user_setting';

export interface Capabilities {
  bridge_version: 1;
  /** SDD-305: 1 이상이면 native 인증 조정자(ensureAccess/handoffCredentials/signOutNative) 지원. 없으면 구 APK. */
  authCoordinator?: number;
  platform: 'ios' | 'android' | 'web';
  os_version: string;
  native_runtime_version: string | null;
  core_version: string | null;
  live_protocol_versions: number[];
  device_profiles: string[];
  background: { capture: BackgroundSupport; live_socket: BackgroundSupport; archive_upload: BackgroundSupport };
  permissions: {
    bluetooth: 'granted' | 'denied' | 'not_determined';
    notifications: 'granted' | 'denied' | 'not_determined';
    microphone: 'granted' | 'denied' | 'not_determined' | 'not_required';
  };
}

export interface QueueCounts {
  live_pending: number;
  live_acked: number;
  archive_pending: number;
  archive_verified: number;
  pending_authorization: number;
  pending_time_review: number;
  oldest_pending_age_ms: number | null;
  disk_used_bytes: number;
  disk_limit_bytes: number;
}

export interface Gap {
  gap_id: string;
  kind: 'ble_disconnect' | 'app_killed' | 'os_suspended' | 'storage_full' | 'clock_reset' | 'unknown';
  start_sample_sequence: string;
  end_sample_sequence: string | null;
  bounded: boolean;
}

export interface MetricsSnapshot {
  sequence: string;
  observed_at_ms: number | null;
  freshness: EntityFreshness;
  sqi: number | null;
  contact: Contact;
  metrics: Record<string, MetricValue>;
}

export interface MeasurementSnapshot {
  bridge_version: 1;
  managerGeneration: string;
  seq: string;
  sessionId: string;
  state: ManagerState;
  blocked_reason: BlockedReason | null;
  streamId: string | null;
  ownerGeneration: string | null;
  versions: { native_runtime: string; core: string; algorithm: string; model: string; device_profile: string };
  metrics: MetricsSnapshot | null;
  collection: {
    band_state: 'not_worn' | 'connecting' | 'connected' | 'reconnecting' | 'lost' | 'unknown';
    /** SDD-347 N4: 네이티브 BLE 단계 도달 기록(scan/connected/discovered/notify_ok/first_packet/실패 사유). 구버전 앱엔 없다. */
    ble_stages?: string[];
    last_committed_sample_sequence: string | null;
    counters: {
      packets: { eeg: string; ppg: string; acc: string };
      samples: { eeg: string; ppg: string; acc: string };
      native_metric_windows: string;
      native_heartbeat: string;
      js_heartbeat_independent: boolean;
    };
  };
  live: { socket: 'disconnected' | 'connecting' | 'ready' | 'degraded'; last_ack_sequence: string | null; snapshot_through: Cursor[] };
  archive: { queue: QueueCounts; last_verified_at_ms: number | null };
  gaps: Gap[];
}

export interface StartMeasurementRequest {
  sessionId: string;
  credentialHandle: string;
  configHash: string;
  requestId: string;
  /** iOS: BLE peripheral UUID(T12 요청 — iOS 플러그인이 아직 읽지 않으면 무시된다) */
  peripheralId?: string;
  /** 시작 시점 활성 표준 모델(JSON 문자열)·버전. 없으면 코호트. */
  modelParams?: string;
  modelVersion?: string;
}
export interface StartMeasurementResult { managerId: string; streamId: string; ownerGeneration: string }
export interface StopMeasurementRequest { reason: string; requestId: string }
export interface DispatchLiveCommandResult { command_id: string; accepted_for_send: boolean; queued_at_native_ms: number }

interface EventBase { bridge_version: 1; managerGeneration: string; seq: string; emitted_at_native_ms: number }
export type BridgeEvent =
  | (EventBase & { event: 'measurementUpdated'; payload: MeasurementSnapshot })
  | (EventBase & { event: 'liveStateUpdated'; payload: { sessionId: string; event: LiveEvent } })
  | (EventBase & { event: 'commandAck'; payload: { sessionId: string; ack: CommandAck } })
  | (EventBase & { event: 'archiveStatus'; payload: { sessionId: string; queue: QueueCounts; blocked_reason: BlockedReason | null; stage: 'presign' | 'put' | 'verify' | null; code: string | null } });

export interface ListenerHandle { remove(): Promise<void> }

/** iOS: 웹→native 1회 인계. 값은 Keychain 으로만 가고 결과로는 credentialHandle 만 돌아온다(bridge.schema RegisterCredential*) */
export interface RegisterCredentialRequest { accountId: string; accessToken: string; refreshToken: string; apiBase: string }
export interface RegisterCredentialResult { credentialHandle: string }
/** Android: 웹→native 1회 인계(Keystore). 결과는 handoff 여부만 */
export interface HandoffCredentialsRequest { accessToken: string; refreshToken: string }
export interface HandoffCredentialsResult { handoff: boolean }
/**
 * Android 플러그인(T08b) 의 실제 startMeasurement 입력. 계약 StartMeasurementRequest(credentialHandle/configHash)와 다르다 —
 * 토큰은 handoffCredentials 로 이미 넘어가 있어 핸들이 없다(T01/T08 정합 요청 대상).
 */
export interface AndroidStartMeasurementRequest {
  sessionId: string;
  apiBase: string;
  socketBase: string;
  requestId: string;
  instanceId: string;
  address?: string;
  /** 시작 시점 활성 표준 모델(JSON 문자열)·버전. 없으면 코호트. */
  modelParams?: string;
  modelVersion?: string;
}

/** 기기 시트용 최근 원시 샘플(다운샘플된 숫자 배열만 — 토큰·원문 바이트 없음) */
export interface RawPreview { eegFp1: number[]; eegFp2: number[]; ppgRed: number[]; ppgIr: number[] }

/** Capacitor 플러그인 `NativeMeasurement` (iOS/Android 네이티브가 구현) */
export interface NativeMeasurementPlugin {
  getCapabilities(): Promise<Capabilities>;
  startMeasurement(req: StartMeasurementRequest | AndroidStartMeasurementRequest): Promise<StartMeasurementResult>;
  setNativeOwnership?(req: { enabled: boolean }): Promise<{ enabled: boolean }>;
  setJSBandOwnership?(req: { owning: boolean }): Promise<{ accepted: boolean }>;
  /** iOS: 네이티브가 소유한 밴드 링크를 재연결한다(수집 중이 아니면 not_active 거절) */
  reconnectBand?(): Promise<{ accepted: boolean }>;
  /** SDD-293: 밴드 단계 완료 직후 네이티브가 밴드를 보류(연결·서비스 발견까지, 구독·스트림 없음)로 인계받는다. 미구현 앱은 UNIMPLEMENTED. */
  adoptBand?(req: { address?: string; peripheralId?: string }): Promise<{ accepted: boolean; band_state?: string }>;
  /** SDD-293: 보류 중인 밴드를 해제한다(수집 중이면 무시 — 정지는 stopMeasurement). */
  releaseBand?(): Promise<{ accepted: boolean }>;
  registerCredential?(req: RegisterCredentialRequest): Promise<RegisterCredentialResult>;
  handoffCredentials?(req: HandoffCredentialsRequest): Promise<HandoffCredentialsResult>;
  getMeasurementSnapshot(req: { sessionId: string }): Promise<MeasurementSnapshot>;
  /** 최근 N초 원시 샘플 미리보기(Android·iOS) */
  getRawPreview?(req: { seconds: number; points: number }): Promise<RawPreview>;
  dispatchLiveCommand(cmd: LiveCommand): Promise<DispatchLiveCommandResult>;
  stopMeasurement(req: StopMeasurementRequest): Promise<{ accepted: boolean }>;
  addListener(event: BridgeEvent['event'], fn: (e: BridgeEvent) => void): Promise<ListenerHandle>;
}
