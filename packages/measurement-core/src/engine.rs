//! 코어 엔진: 패킷 → 파서 → 센서 시계 → 웹 타임라인 → 링 버퍼 → DSP → MetricFrame.
//!
//! cadence 두 가지(같은 DSP):
//! - `SampleClock`(기본): 샘플 개수 기준(EEG 250, PPG 50, ACC 30 샘플마다). 패킷 batch 크기와 무관하게 출력 동일.
//! - `LegacyPacket`: 현 웹 StreamProcessor 의 패킷/도착시각 throttle 을 그대로 재현 — 계약 oracle 패리티 전용.

use crate::clock::{Admission, ClockConfig, SensorClock, Verdict};
use crate::dsp::biquad::FilterImpl;
use crate::dsp::acc::{self, AccPoint, AccResult};
use crate::dsp::eeg::{self, Bands, EegPoint, EegResult};
use crate::guard::{self, GuardReason, GuardStats};
use crate::dsp::hrv::{HrvSnapshot, HrvState};
use crate::dsp::ppg::{self, PpgPoint, PpgResult};
use crate::dsp::score::{self, ModelParams, RawInput, ScoreSet};
use crate::parser::{fnv1a64, parse_packet, ParseError, Parsed, Sensor};
use crate::timeline::WebTimeline;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;

pub const ABI_VERSION: u32 = 1;
const EEG_RING: usize = 1250;
const PPG_RING: usize = 500;
const ACC_RING: usize = 150;
const FRAME_INTERVAL_US: u64 = 1_000_000;
const STALE_US: u64 = 3_000_000;
/// 헤더 tick(1/32768s) 양자화로 batch 마다 분석 종료 시각이 수십 µs 달라진다.
/// 프레임 격자 비교는 PPG 반 샘플(10ms)의 허용폭을 두어 경계 뒤집힘을 막는다.
const GRID_TOL_US: u64 = 10_000;

// ---------------------------------------------------------------- 설정

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelMode {
    LegacyCohort,
    ActiveSigmoid,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RatesHz {
    pub eeg: u32,
    pub ppg: u32,
    pub acc: u32,
}

/// 계약 `core-abi.schema.json#CoreConfig` 와 1:1 (unknown 필드 거절).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CoreConfig {
    pub abi_version: u32,
    pub device_profile_version: String,
    pub algorithm_version: String,
    pub model_version: String,
    pub model_hash: String,
    pub model_mode: ModelMode,
    pub rates_hz: RatesHz,
    pub anchor: String,
    pub acc_interval_profile: String,
}

impl Default for CoreConfig {
    fn default() -> Self {
        CoreConfig {
            abi_version: ABI_VERSION,
            device_profile_version: "linkband2-v1".into(),
            algorithm_version: "web-ts-1".into(),
            model_version: "b0-cohort-2".into(),
            model_hash: "a".repeat(64),
            model_mode: ModelMode::LegacyCohort,
            rates_hz: RatesHz { eeg: 250, ppg: 50, acc: 30 },
            anchor: "last_sample_web_v1".into(),
            acc_interval_profile: "rounded_33333us_v1".into(),
        }
    }
}

impl CoreConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.abi_version != ABI_VERSION {
            return Err(format!("abi_version {} 미지원", self.abi_version));
        }
        if self.rates_hz != (RatesHz { eeg: 250, ppg: 50, acc: 30 }) {
            return Err("v1 코어는 rates 250/50/30 만 지원(ACC 25Hz profile 은 별도 version)".into());
        }
        if self.anchor != "last_sample_web_v1" {
            return Err("anchor 는 last_sample_web_v1 만 지원(first_sample_sdk 는 profile 변경 후)".into());
        }
        if self.acc_interval_profile != "rounded_33333us_v1" {
            return Err("acc_interval_profile 은 rounded_33333us_v1 만 지원".into());
        }
        if self.model_hash.len() != 64 || !self.model_hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
            return Err("model_hash 는 소문자 sha256 hex 64자".into());
        }
        for v in [&self.device_profile_version, &self.algorithm_version, &self.model_version] {
            if v.is_empty() || v.len() > 64 {
                return Err("version label 길이 1..64".into());
            }
        }
        Ok(())
    }
    fn fingerprint(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(serde_json::to_vec(self).unwrap());
        h.finalize().into()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Cadence {
    SampleClock,
    LegacyPacket,
}

/// 계약 밖 Rust 튜닝(ABI JSON 으로는 노출하지 않음).
#[derive(Clone, Copy, Debug)]
pub struct Tuning {
    pub cadence: Cadence,
    pub emit_spectrum: bool,
    pub filter: FilterImpl,
}
impl Default for Tuning {
    fn default() -> Self {
        Tuning { cadence: Cadence::SampleClock, emit_spectrum: false, filter: FilterImpl::Biquad }
    }
}

// ---------------------------------------------------------------- 오류·출력

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum ErrorCode {
    Ok = 0,
    InvalidHandle = 1,
    BufferTooSmall = 2,
    InvalidConfig = 3,
    CheckpointCorrupt = 4,
    PanicContained = 5,
    Oom = 6,
    InvalidArgument = 7,
}

impl ErrorCode {
    pub fn name(self) -> &'static str {
        match self {
            ErrorCode::Ok => "ok",
            ErrorCode::InvalidHandle => "invalid_handle",
            ErrorCode::BufferTooSmall => "buffer_too_small",
            ErrorCode::InvalidConfig => "invalid_config",
            ErrorCode::CheckpointCorrupt => "checkpoint_corrupt",
            ErrorCode::PanicContained => "panic_contained",
            ErrorCode::Oom => "oom",
            // 계약 CoreError.code enum 에 없는 값은 invalid_config 로 투영(메시지에 상세)
            ErrorCode::InvalidArgument => "invalid_config",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct CoreError {
    pub code: String,
    pub message: String,
}
impl CoreError {
    pub fn ok() -> Self {
        CoreError { code: "ok".into(), message: String::new() }
    }
    pub fn new(code: ErrorCode, msg: &str) -> Self {
        CoreError { code: code.name().into(), message: msg.chars().take(200).collect() }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct PacketResult {
    pub sensor: Sensor,
    pub status: &'static str,
    pub segment: u32,
    pub extended_ticks: Option<String>,
    pub samples: u32,
    pub raw_preserved: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct MetricValue {
    pub value: Option<f64>,
    pub unit: &'static str,
    pub validity: &'static str,
    pub reason: Option<String>,
    pub last_valid_sequence: Option<String>,
    pub last_valid_observed_at_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct MetricSet {
    pub focus_raw: MetricValue,
    pub focus_display: MetricValue,
    pub relaxation_raw: MetricValue,
    pub relaxation_display: MetricValue,
    pub emotion_raw: MetricValue,
    pub emotion_display: MetricValue,
    pub bpm: MetricValue,
    pub respiration: MetricValue,
    pub sdnn: MetricValue,
    /// 총 신경활동 raw(서버가 활성 모델로 두뇌 휴식 점수를 재계산하는 입력). 구 클라이언트는 미전송.
    pub tna_raw: MetricValue,
    // ── 실시간 v2 feature 확장(선택 필드, 구 앱 메시지에는 없음) — v1 feature 정의·단위와 동일 ──
    pub delta_power: MetricValue,
    pub theta_power: MetricValue,
    pub alpha_power: MetricValue,
    pub beta_power: MetricValue,
    pub gamma_power: MetricValue,
    pub total_power: MetricValue,
    pub stress_index: MetricValue,
    pub cognitive_load: MetricValue,
    pub faa: MetricValue,
    pub hemispheric_balance: MetricValue,
    pub rmssd: MetricValue,
    pub lf_power: MetricValue,
    pub hf_power: MetricValue,
    pub lf_hf_ratio: MetricValue,
    pub motion: MetricValue,
}

#[derive(Clone, Debug, Serialize)]
pub struct Contact {
    pub fp1: &'static str,
    pub fp2: &'static str,
}

#[derive(Clone, Debug, Serialize)]
pub struct MetricFrame {
    pub sequence: String,
    pub window_start_us: String,
    pub window_end_us: String,
    pub observed_at_ms: u64,
    pub sqi: Option<f64>,
    pub contact: Contact,
    pub metrics: MetricSet,
    pub feature_hash: String,
}

#[derive(Clone, Debug)]
pub struct EegEmission {
    pub now_ms: f64,
    pub end_sample_index: u64,
    pub window_end_ts: f64,
    pub result: EegResult,
    pub scores_cohort: ScoreSet,
    pub scores_model: Option<ScoreSet>,
    /// 가드 무효 윈도 사유(None=유효). 웹 TS 처리기는 무효 윈도를 emission 으로 내지 않으므로
    /// 패리티 비교(golden_oracle)는 GUARD_ENFORCE=true 일 때만 guard 가 있는 emission 을 제외한다.
    pub guard: Option<GuardReason>,
}
#[derive(Clone, Debug)]
pub struct PpgEmission {
    pub now_ms: f64,
    pub end_sample_index: u64,
    pub window_end_ts: f64,
    pub result: PpgResult,
    pub hrv: HrvSnapshot,
    pub resp_null_reason: Option<String>,
    pub rr_buffer_len: usize,
}
#[derive(Clone, Debug)]
pub struct AccEmission {
    pub now_ms: f64,
    pub end_sample_index: u64,
    pub result: AccResult,
}
#[derive(Clone, Debug)]
pub enum Emission {
    Eeg(EegEmission),
    Ppg(PpgEmission),
    Acc(AccEmission),
}

/// 계약 CoreOutput = {packet, frames, error}. `emissions`/`clock` 는 진단·패리티용(직렬화 제외).
#[derive(Debug, Serialize)]
pub struct PushOutput {
    pub packet: PacketResult,
    pub frames: Vec<MetricFrame>,
    pub error: CoreError,
    #[serde(skip)]
    pub emissions: Vec<Emission>,
    #[serde(skip)]
    pub admission: Option<Admission>,
    #[serde(skip)]
    pub sample_times: Vec<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FinalManifest {
    pub final_sequences: FinalSeq,
    pub segments: u32,
    pub raw_sha256: String,
    pub feature_sha256: String,
}
#[derive(Clone, Debug, Serialize)]
pub struct FinalSeq {
    pub eeg: String,
    pub ppg: String,
    pub acc: String,
    pub metric: String,
}

#[derive(Clone, Copy, Debug)]
pub struct WallAnchor {
    pub wall_ms: u64,
    pub monotonic_us: u64,
}

// ---------------------------------------------------------------- 상태

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum ContactState {
    Contact,
    Leadoff,
    Unknown,
}
impl ContactState {
    fn name(self) -> &'static str {
        match self {
            ContactState::Contact => "contact",
            ContactState::Leadoff => "leadoff",
            ContactState::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct LatestEeg {
    end_us: u64,
    contact: [ContactState; 2],
    observed_ms: u64,
    sqi01: f64,
    focus: f64,
    relaxation: f64,
    emotion: f64,
    tna: f64,
    // 확장 feature 원천 — 구 체크포인트(필드 없음) 복원 호환을 위해 default
    #[serde(default)]
    bands: Bands,
    #[serde(default)]
    stress: f64,
    #[serde(default)]
    cognitive_load: f64,
    #[serde(default)]
    hemispheric_balance: f64,
    #[serde(default)]
    faa: Option<f64>,
    cohort: ScoreSet,
    model: Option<ScoreSet>,
    /// 윈도 유효성 가드에 걸리면 사유. Some 이면 EEG 지표는 모두 invalid(null).
    guard: Option<GuardReason>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct LatestPpg {
    end_us: u64,
    observed_ms: u64,
    hrv: HrvSnapshot,
    resp_reason: Option<String>,
    /// SDD-316: 미착용 구간의 PPG 지표는 모두 invalid(null)+`not_worn`. 구 체크포인트는 false.
    #[serde(default)]
    not_worn: bool,
    /// 착용 판정은 통과했으나 맥박 품질 게이트(교류 SD·유효 RR)에서 탈락 — PPG 파생 지표만 invalid(null)+`no_pulse`.
    #[serde(default)]
    no_pulse: bool,
}

/// SDD-316 착용 판정 — PPG IR 직류 레벨 히스테리시스(밴드 프로토콜에 PPG 전용 접촉 신호가 없다).
/// 실측(dev 83a39b18·1df2153e, 50Hz): 미착용 IR 2,641~41,248 / 착용 IR ≥ 1,134,896 / 중간(전환 과도기) 소수.
/// 진입 100k = 미착용 최대의 2.4배 여유, 복귀 500k = 착용 최소의 절반 미만이면서 과도기 잡음 복귀 오판 방지.
pub(crate) const WEAR_OFF_IR: f64 = 100_000.0;
pub(crate) const WEAR_ON_IR: f64 = 500_000.0;
/// 연속 150샘플 = 3초(50Hz). 샘플 단위 판정이라 패킷 크기·cadence 와 무관하다.
pub(crate) const WEAR_HOLD_SAMPLES: u32 = 150;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct WearState {
    worn: bool,
    low_run: u32,
    high_run: u32,
}
impl Default for WearState {
    fn default() -> Self {
        WearState { worn: true, low_run: 0, high_run: 0 }
    }
}
impl WearState {
    /// 샘플 1개 반영. 상태가 바뀌면 Some(새 worn).
    fn update(&mut self, ir: f64) -> Option<bool> {
        if ir < WEAR_OFF_IR {
            self.low_run = self.low_run.saturating_add(1);
            self.high_run = 0;
        } else if ir >= WEAR_ON_IR {
            self.high_run = self.high_run.saturating_add(1);
            self.low_run = 0;
        } else {
            // 중간 구간: 직전 상태 유지, 연속 카운터는 끊는다.
            self.low_run = 0;
            self.high_run = 0;
        }
        if self.worn && self.low_run >= WEAR_HOLD_SAMPLES {
            self.worn = false;
            self.low_run = 0;
            return Some(false);
        }
        if !self.worn && self.high_run >= WEAR_HOLD_SAMPLES {
            self.worn = true;
            self.high_run = 0;
            return Some(true);
        }
        None
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct CoreState {
    clocks: [SensorClock; 3],
    timelines: [WebTimeline; 3],
    eeg: VecDeque<EegPoint>,
    ppg: VecDeque<PpgPoint>,
    acc: VecDeque<AccPoint>,
    totals: [u64; 3],
    last_eeg_analysis_ms: Option<i64>,
    hrv: HrvState,
    contact: [ContactState; 2],
    /// 분석 이력(최근 8개). 프레임은 격자 시각 T 이하의 최신 분석값으로 만든다 → batch 크기와 무관.
    eeg_hist: VecDeque<LatestEeg>,
    ppg_hist: VecDeque<LatestPpg>,
    /// 센서별 처리된 마지막 샘플 시각(µs). 프레임 격자 진행의 워터마크.
    wm_us: [Option<u64>; 2],
    next_frame_us: Option<u64>,
    seq: u64,
    last_valid: [Option<(u64, u64)>; 25],
    last_push_mono_us: Option<u64>,
    last_data_end_us: u64,
    gap_open: bool,
    model: Option<ModelParams>,
    raw_chain: [u8; 32],
    feature_chain: [u8; 32],
    segments_seen: u32,
    guard_stats: GuardStats,
    #[serde(default)]
    wear: WearState,
}

#[derive(Serialize, Deserialize)]
struct Snapshot {
    fingerprint: [u8; 32],
    state: CoreState,
}

pub struct Core {
    cfg: CoreConfig,
    tuning: Tuning,
    s: CoreState,
    acc_hist: VecDeque<(u64, Option<f64>)>,
}

fn chain(prev: &[u8; 32], parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(prev);
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

pub fn hex(b: &[u8]) -> String {
    const D: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(b.len() * 2);
    for &x in b {
        s.push(D[(x >> 4) as usize] as char);
        s.push(D[(x & 15) as usize] as char);
    }
    s
}

fn idx(s: Sensor) -> usize {
    s.index()
}

impl Core {
    pub fn new(cfg: CoreConfig) -> Result<Core, String> {
        Core::with_tuning(cfg, Tuning::default())
    }

    pub fn with_tuning(cfg: CoreConfig, tuning: Tuning) -> Result<Core, String> {
        cfg.validate()?;
        let cc = ClockConfig::default();
        let quant = tuning.cadence == Cadence::SampleClock;
        let s = CoreState {
            clocks: [SensorClock::new(Sensor::Eeg, cc), SensorClock::new(Sensor::Ppg, cc), SensorClock::new(Sensor::Acc, cc)],
            timelines: [WebTimeline::new(Sensor::Eeg, quant), WebTimeline::new(Sensor::Ppg, quant), WebTimeline::new(Sensor::Acc, quant)],
            eeg: VecDeque::new(),
            ppg: VecDeque::new(),
            acc: VecDeque::new(),
            totals: [0; 3],
            last_eeg_analysis_ms: None,
            hrv: HrvState::default(),
            contact: [ContactState::Unknown; 2],
            eeg_hist: VecDeque::new(),
            ppg_hist: VecDeque::new(),
            wm_us: [None, None],
            next_frame_us: None,
            seq: 0,
            last_valid: [None; 25],
            last_push_mono_us: None,
            last_data_end_us: 0,
            gap_open: false,
            model: None,
            raw_chain: [0; 32],
            feature_chain: [0; 32],
            segments_seen: 1,
            guard_stats: GuardStats::default(),
            wear: WearState::default(),
        };
        Ok(Core { cfg, tuning, s, acc_hist: VecDeque::new() })
    }

    /// 윈도 유효성 가드 진단 카운터(총 윈도 수·사유별 무효 수).
    pub fn guard_stats(&self) -> &GuardStats {
        &self.s.guard_stats
    }

    pub fn config(&self) -> &CoreConfig {
        &self.cfg
    }

    /// 활성 sigmoid 모델 파라미터 주입(수업 시작에 pin, 도중 교체 금지는 호출자 책임).
    pub fn set_model(&mut self, params: ModelParams) {
        self.s.model = Some(params);
    }

    // ---- checkpoint / restore ----

    pub fn checkpoint(&self) -> Vec<u8> {
        let snap = Snapshot { fingerprint: self.cfg.fingerprint(), state: self.s.clone() };
        let body = postcard::to_allocvec(&(snap, &self.acc_hist)).expect("checkpoint 직렬화");
        let mut out = Vec::with_capacity(body.len() + 40);
        out.extend_from_slice(b"MBC1");
        out.extend_from_slice(&body);
        let d: [u8; 32] = Sha256::digest(&out).into();
        out.extend_from_slice(&d);
        out
    }

    pub fn restore(cfg: CoreConfig, bytes: &[u8]) -> Result<Core, String> {
        Core::restore_with_tuning(cfg, Tuning::default(), bytes)
    }

    pub fn restore_with_tuning(cfg: CoreConfig, tuning: Tuning, bytes: &[u8]) -> Result<Core, String> {
        cfg.validate()?;
        if bytes.len() < 4 + 32 || &bytes[..4] != b"MBC1" {
            return Err("checkpoint 형식 오류".into());
        }
        let (body, tail) = bytes.split_at(bytes.len() - 32);
        let d: [u8; 32] = Sha256::digest(body).into();
        if d[..] != tail[..] {
            return Err("checkpoint 무결성 해시 불일치".into());
        }
        let (snap, extra): (Snapshot, _) = postcard::take_from_bytes(&body[4..]).map_err(|e| format!("checkpoint 역직렬화 실패: {e}"))?;
        if snap.fingerprint != cfg.fingerprint() {
            return Err("checkpoint 가 다른 config(알고리즘/모델/profile 버전)로 만들어짐".into());
        }
        // 기존 MBC1에는 이력이 없다. 링에서 마지막 분석 경계를 복원한다.
        let acc_hist = if extra.is_empty() {
            let offset = if tuning.cadence == Cadence::SampleClock { (snap.state.totals[2] % 30) as usize } else { 0 };
            let sample = snap.state.acc.iter().rev().nth(offset).filter(|_| tuning.cadence != Cadence::LegacyPacket || snap.state.acc.len() >= 30);
            sample.zip(snap.state.hrv.motion()).map(|(p, m)| (ts_us(p.ts), Some(m))).into_iter().collect()
        } else {
            postcard::from_bytes(extra).map_err(|e| format!("checkpoint ACC 이력 오류: {e}"))?
        };
        Ok(Core { cfg, tuning, s: snap.state, acc_hist })
    }

    // ---- 패킷 투입 ----

    pub fn push_packet(&mut self, sensor: Sensor, bytes: &[u8], arrival_monotonic_us: u64, anchor: WallAnchor) -> PushOutput {
        self.s.raw_chain = chain(&self.s.raw_chain, &[&[sensor.code()], &(bytes.len() as u32).to_le_bytes(), bytes]);
        self.s.gap_open = false;
        self.s.last_push_mono_us = Some(arrival_monotonic_us);

        let wall_us: i128 = anchor.wall_ms as i128 * 1000 + (arrival_monotonic_us as i128 - anchor.monotonic_us as i128);
        let now_ms = wall_us.div_euclid(1000) as f64; // Date.now()
        let i = idx(sensor);

        let invalid = |this: &Core, status: &'static str| PushOutput {
            packet: PacketResult { sensor, status, segment: this.s.clocks[i].segment(), extended_ticks: None, samples: 0, raw_preserved: true },
            frames: vec![],
            error: CoreError::ok(),
            emissions: vec![],
            admission: None,
            sample_times: vec![],
        };

        let parsed = match parse_packet(sensor, bytes) {
            Ok(p) => p,
            Err(ParseError::HeaderShort { .. }) => return invalid(self, "invalid_header_short"),
            Err(ParseError::TooShort { .. }) => return invalid(self, "invalid_too_short"),
            Err(ParseError::TrailingBytes { .. }) => return invalid(self, "invalid_remainder"),
        };
        let n = parsed.n_samples();
        let adm = self.s.clocks[i].admit(parsed.header_raw(), fnv1a64(bytes), n, wall_us.clamp(i64::MIN as i128, i64::MAX as i128) as i64);
        let status = match adm.verdict {
            Verdict::Accept => "accepted",
            Verdict::Duplicate => "duplicate",
            Verdict::Conflict => "conflict",
            Verdict::OutOfOrder => "out_of_order",
        };
        let mut out = PushOutput {
            packet: PacketResult {
                sensor,
                status,
                segment: adm.segment,
                extended_ticks: Some(adm.ext_tick.max(0).to_string()),
                samples: if adm.verdict == Verdict::Accept { n as u32 } else { 0 },
                raw_preserved: true,
            },
            frames: vec![],
            error: CoreError::ok(),
            emissions: vec![],
            admission: Some(adm),
            sample_times: vec![],
        };
        if adm.verdict != Verdict::Accept {
            return out;
        }

        if adm.flags.segment_reset {
            // 새 segment: 불연속 구간이므로 이 센서의 링과 타임라인을 새로 시작한다.
            self.s.timelines[i] = WebTimeline::new(sensor, self.tuning.cadence == Cadence::SampleClock);
            match sensor {
                Sensor::Eeg => self.s.eeg.clear(),
                Sensor::Ppg => self.s.ppg.clear(),
                Sensor::Acc => self.s.acc.clear(),
            }
            self.s.segments_seen = self.s.segments_seen.max(adm.segment + 1);
        }
        let acc_gap = sensor == Sensor::Acc && u64::from(adm.gap_samples) * 1_000_000 >= STALE_US * u64::from(sensor.rate_hz());
        if acc_gap {
            self.s.timelines[i].interrupt_acc();
        }
        let times = self.s.timelines[i].sample_times(adm.ext_tick, n, now_ms);
        out.sample_times = times.clone();
        // 규칙 4: 장치 tick 기준 누락이 GAP_SAMPLES_LIMIT 초과면 링을 비우고 재충전한다(재충전 중 EEG 무효).
        if sensor == Sensor::Eeg && adm.gap_samples > guard::GAP_SAMPLES_LIMIT && !adm.flags.segment_reset {
            self.s.eeg.clear();
            self.push_guard_marker(GuardReason::Gap, times[0]);
        }
        let arrival_ms = (arrival_monotonic_us / 1000) as i64;
        let legacy = self.tuning.cadence == Cadence::LegacyPacket;

        match parsed {
            Parsed::Eeg(p) => {
                for (k, s) in p.samples.iter().enumerate() {
                    self.s.eeg.push_back(EegPoint { ts: times[k], fp1: s.ch1_uv, fp2: s.ch2_uv, lo1: s.leadoff_ch1, lo2: s.leadoff_ch2 });
                    if self.s.eeg.len() > EEG_RING {
                        self.s.eeg.pop_front();
                    }
                    self.s.totals[0] += 1;
                    self.s.wm_us[0] = Some(ts_us(times[k]));
                    self.s.contact = [if s.leadoff_ch1 { ContactState::Leadoff } else { ContactState::Contact }, if s.leadoff_ch2 { ContactState::Leadoff } else { ContactState::Contact }];
                    if !legacy && self.s.totals[0] % 250 == 0 && self.s.eeg.len() >= 500 {
                        let t = times[k];
                        self.run_eeg(t, t.floor(), &mut out);
                    }
                }
                if legacy && self.s.eeg.len() >= 500 && self.s.last_eeg_analysis_ms.map_or(true, |l| arrival_ms - l >= 1000) {
                    self.s.last_eeg_analysis_ms = Some(arrival_ms);
                    self.run_eeg(*times.last().unwrap(), now_ms, &mut out);
                }
            }
            Parsed::Ppg(p) => {
                for (k, s) in p.samples.iter().enumerate() {
                    // SDD-316: 착용 상태 전환 시 PPG 링과 HRV 상태를 비운다(진입=공기값 제거, 복귀=전환 과도기 제거).
                    if self.s.wear.update(s.ir as f64).is_some() {
                        self.s.ppg.clear();
                        self.s.hrv.reset_for_not_worn();
                    }
                    if self.s.wear.worn {
                        self.s.ppg.push_back(PpgPoint { ts: times[k], red: s.red as f64, ir: s.ir as f64 });
                        if self.s.ppg.len() > PPG_RING {
                            self.s.ppg.pop_front();
                        }
                    }
                    self.s.totals[1] += 1;
                    self.s.wm_us[1] = Some(ts_us(times[k]));
                    if !legacy && self.s.totals[1] % 50 == 0 {
                        let t = times[k];
                        self.run_ppg(t, t.floor(), &mut out);
                    }
                }
                if legacy && (self.s.ppg.len() >= 50 || !self.s.wear.worn) {
                    self.run_ppg(*times.last().unwrap(), now_ms, &mut out);
                }
            }
            Parsed::Acc(p) => {
                let start_us = ts_us(times[0]);
                let interrupted = self.s.acc.back().is_some_and(|p| start_us.saturating_sub(ts_us(p.ts)) > STALE_US);
                if interrupted || acc_gap || adm.flags.segment_reset {
                    self.s.acc.clear();
                    self.s.hrv.set_motion(None);
                    self.record_motion(start_us, None);
                }
                for (k, s) in p.samples.iter().enumerate() {
                    self.s.acc.push_back(AccPoint { ts: times[k], x: s.x, y: s.y, z: s.z });
                    if self.s.acc.len() > ACC_RING {
                        self.s.acc.pop_front();
                    }
                    self.s.totals[2] += 1;
                    if !legacy && self.s.totals[2] % 30 == 0 && self.s.acc.len() >= 30 {
                        self.run_acc(times[k].floor(), &mut out);
                    }
                }
                if legacy && self.s.acc.len() >= 30 {
                    self.run_acc(now_ms, &mut out);
                }
            }
        }
        self.drain_frames(&mut out);
        out
    }

    fn run_eeg(&mut self, last_ts: f64, now_ms: f64, out: &mut PushOutput) {
        let win: Vec<EegPoint> = self.s.eeg.iter().copied().collect();
        // 규칙 1~3: 포화·계단·lead-off 윈도. 분석·emission(진단/패리티)은 그대로 두고,
        // 프레임 지표만 invalid(null)로 내보내도록 사유를 기록한다.
        let mut guard = guard::check_window(&win);
        let Some(res) = eeg::analyze(&win, self.tuning.emit_spectrum, self.tuning.filter) else { return };
        let ix = res.indices;
        // 규칙 5(안전망): 규칙을 통과했어도 TNA 가 비정상적으로 크면 무효.
        if guard.is_none() && !(ix.total_neural_activity <= guard::OUTLIER_TNA_LIMIT) {
            guard = Some(GuardReason::Outlier);
        }
        self.s.guard_stats.windows_total += 1;
        if let Some(r) = guard {
            self.s.guard_stats.invalid_by_reason[r.index()] += 1;
        }
        let input = RawInput {
            focus: ix.focus_index,
            relaxation: ix.relaxation_index,
            stress: ix.stress_index,
            tna: ix.total_neural_activity,
            cognitive_load: ix.cognitive_load,
            emotional_stability: ix.emotional_stability,
            hemispheric_balance: ix.hemispheric_balance,
            faa: ix.faa,
        };
        let cohort = score::score(&input, None);
        let model = self.s.model.as_ref().map(|m| score::score(&input, Some(m)));
        let end_us = ts_us(last_ts);
        self.s.eeg_hist.push_back(LatestEeg {
            end_us,
            contact: self.s.contact,
            observed_ms: last_ts.max(0.0).floor() as u64,
            sqi01: (res.sqi_overall_pct / 100.0).clamp(0.0, 1.0),
            focus: ix.focus_index,
            relaxation: ix.relaxation_index,
            emotion: ix.emotional_stability,
            tna: ix.total_neural_activity,
            bands: res.bands,
            stress: ix.stress_index,
            cognitive_load: ix.cognitive_load,
            hemispheric_balance: ix.hemispheric_balance,
            faa: ix.faa,
            cohort,
            model,
            guard,
        });
        if self.s.eeg_hist.len() > 8 {
            self.s.eeg_hist.pop_front();
        }
        self.anchor_grid(end_us);
        out.emissions.push(Emission::Eeg(EegEmission { now_ms, end_sample_index: self.s.totals[0], window_end_ts: last_ts, result: res, scores_cohort: cohort, scores_model: model, guard }));
    }

    /// 무효 윈도 마커: 지표 없이 사유만 담아 프레임에서 invalid(null)로 방출되게 한다.
    fn push_guard_marker(&mut self, reason: GuardReason, last_ts: f64) {
        let end_us = ts_us(last_ts);
        if reason != GuardReason::Gap {
            self.s.guard_stats.windows_total += 1;
        }
        self.s.guard_stats.invalid_by_reason[reason.index()] += 1;
        self.s.eeg_hist.push_back(LatestEeg {
            end_us,
            contact: self.s.contact,
            observed_ms: last_ts.max(0.0).floor() as u64,
            sqi01: 0.0,
            focus: 0.0,
            relaxation: 0.0,
            emotion: 0.0,
            tna: 0.0,
            bands: Bands::default(),
            stress: 0.0,
            cognitive_load: 0.0,
            hemispheric_balance: 0.0,
            faa: None,
            cohort: ScoreSet::default(),
            model: None,
            guard: Some(reason),
        });
        if self.s.eeg_hist.len() > 8 {
            self.s.eeg_hist.pop_front();
        }
        self.anchor_grid(end_us);
    }

    fn run_ppg(&mut self, last_ts: f64, now_ms: f64, out: &mut PushOutput) {
        if !self.s.wear.worn {
            // 미착용: 분석하지 않고 not_worn 이력만 남긴다(emission 없음 — 웹 TS 처리기도 낼 값이 없다).
            let end_us = ts_us(last_ts);
            self.s.ppg_hist.push_back(LatestPpg { end_us, observed_ms: last_ts.max(0.0).floor() as u64, hrv: self.hrv_at(last_ts), resp_reason: Some("not_worn".into()), not_worn: true, no_pulse: false });
            if self.s.ppg_hist.len() > 8 {
                self.s.ppg_hist.pop_front();
            }
            self.anchor_grid(end_us);
            return;
        }
        let win: Vec<PpgPoint> = self.s.ppg.iter().copied().collect();
        let res = ppg::analyze(&win, self.tuning.filter);
        self.s.hrv.process_ppg(res.heart_rate_raw, &res.rr, &res.rr_end_ts, now_ms);
        let hrv = self.hrv_at(last_ts);
        let reason = self.s.hrv.resp_null_reason().map(|s| s.to_string());
        let end_us = ts_us(last_ts);
        // 맥박 품질 게이트: 링이 가득 찬 뒤에만 판단. 탈락 시 지표만 null — 창·emission·프레임 송신은 그대로.
        let no_pulse = win.len() >= PPG_RING && !ppg::pulse_gate_pass(ppg::ac_sd(&win, self.tuning.filter), &res.rr);
        self.s.ppg_hist.push_back(LatestPpg { end_us, observed_ms: last_ts.max(0.0).floor() as u64, hrv: hrv.clone(), resp_reason: reason.clone(), not_worn: false, no_pulse });
        if self.s.ppg_hist.len() > 8 {
            self.s.ppg_hist.pop_front();
        }
        self.anchor_grid(end_us);
        out.emissions.push(Emission::Ppg(PpgEmission {
            now_ms,
            end_sample_index: self.s.totals[1],
            window_end_ts: last_ts,
            result: res,
            hrv,
            resp_null_reason: reason,
            rr_buffer_len: self.s.hrv.rr_buffer_len(),
        }));
    }

    fn hrv_at(&self, last_ts: f64) -> HrvSnapshot {
        let mut hrv = self.s.hrv.snapshot();
        hrv.motion = self.motion_at(ts_us(last_ts)).ok();
        hrv
    }

    fn run_acc(&mut self, now_ms: f64, out: &mut PushOutput) {
        let win: Vec<AccPoint> = self.s.acc.iter().copied().collect();
        let Some(res) = acc::analyze(&win) else { return };
        self.s.hrv.set_motion(res.motion);
        self.record_motion(ts_us(win.last().unwrap().ts), res.motion);
        out.emissions.push(Emission::Acc(AccEmission { now_ms, end_sample_index: self.s.totals[2], result: res }));
    }

    fn record_motion(&mut self, end_us: u64, motion: Option<f64>) {
        self.acc_hist.push_back((end_us, motion));
        // LegacyPacket은 샘플마다 분석할 수 있다. 최근 8초 분량을 보관한다.
        if self.acc_hist.len() > 8 * 30 {
            self.acc_hist.pop_front();
        }
    }

    fn motion_at(&self, end_us: u64) -> Result<f64, (&'static str, &'static str)> {
        match self.acc_hist.iter().rev().find(|(t, _)| *t <= end_us) {
            Some((t, Some(value))) if end_us - t <= STALE_US => Ok(*value),
            Some(_) => Err(("gap", "no_recent_acc")),
            None => Err(("warming_up", "no_acc_data")),
        }
    }

    /// 시간 경과만으로 만드는 프레임: 3초 이상 새 패킷이 없으면 gap 프레임 1회.
    pub fn advance(&mut self, monotonic_us: u64) -> Vec<MetricFrame> {
        let Some(last) = self.s.last_push_mono_us else { return vec![] };
        if self.s.gap_open || monotonic_us < last || monotonic_us - last < STALE_US {
            return vec![];
        }
        self.s.gap_open = true;
        let end_us = self.s.last_data_end_us + (monotonic_us - last);
        let mut out = PushOutput {
            packet: PacketResult { sensor: Sensor::Eeg, status: "accepted", segment: 0, extended_ticks: None, samples: 0, raw_preserved: true },
            frames: vec![],
            error: CoreError::ok(),
            emissions: vec![],
            admission: None,
            sample_times: vec![],
        };
        self.emit_frame(end_us, &mut out);
        // 공백 뒤 첫 분석에서 격자를 다시 잡는다(시간 역행 방지).
        self.s.next_frame_us = None;
        out.frames
    }

    /// 첫 분석 시각을 1초 격자의 원점으로 삼는다.
    fn anchor_grid(&mut self, end_us: u64) {
        if end_us > self.s.last_data_end_us {
            self.s.last_data_end_us = end_us;
        }
        if self.s.next_frame_us.is_none() {
            self.s.next_frame_us = Some(end_us);
        }
    }

    /// 격자 시각 T 의 프레임은 (처리된 센서 전부가 T 이상 진행)했을 때 만든다.
    /// 내용은 T 이하의 최신 분석값만 사용하므로 패킷 크기·도착 순서와 무관하다.
    fn drain_frames(&mut self, out: &mut PushOutput) {
        let Some(mut t) = self.s.next_frame_us else { return };
        let wm = self.s.wm_us.iter().flatten().copied().min();
        let Some(wm) = wm else { return };
        let mut n = 0;
        while t + GRID_TOL_US <= wm && n < 60 {
            self.emit_frame(t, out);
            t += FRAME_INTERVAL_US;
            n += 1;
        }
        self.s.next_frame_us = Some(t);
    }

    fn emit_frame(&mut self, end_us: u64, out: &mut PushOutput) {
        self.s.seq += 1;
        let seq = self.s.seq;
        let observed_ms = end_us / 1000;
        let eeg_at = self.s.eeg_hist.iter().rev().find(|e| e.end_us <= end_us + GRID_TOL_US).cloned();
        let ppg_at = self.s.ppg_hist.iter().rev().find(|p| p.end_us <= end_us + GRID_TOL_US).cloned();
        let contact_now = eeg_at.as_ref().map(|e| e.contact).unwrap_or([ContactState::Unknown; 2]);
        let mode = self.cfg.model_mode;
        let both_off = contact_now[0] == ContactState::Leadoff && contact_now[1] == ContactState::Leadoff;

        let eeg_state: Result<&LatestEeg, (&'static str, &'static str)> = match &eeg_at {
            None => Err(("warming_up", "insufficient_window")),
            Some(e) if end_us.saturating_sub(e.end_us) > STALE_US => Err(("gap", "no_recent_eeg")),
            // 계약 §2 순서(saturated→step→leadoff): 윈도 가드 사유가 현재 접촉 상태(both_off)보다 우선한다.
            // 갭 마커는 지표값이 없어(분석 없음) 항상 invalid. 그 외 사유는 GUARD_ENFORCE 일 때만 null, 아니면 값을 내고 reason 만 남긴다.
            Some(e) if e.guard == Some(GuardReason::Gap) || (guard::GUARD_ENFORCE && e.guard.is_some()) => Err(("invalid", e.guard.unwrap().code())),
            Some(_) if both_off => Err(("invalid", "leadoff")),
            Some(e) => Ok(e),
        };
        let ppg_fresh = ppg_at.as_ref().filter(|p| end_us.saturating_sub(p.end_us) <= STALE_US);

        let mut lv = self.s.last_valid;
        let mut mk = |slot: usize, unit: &'static str, v: Result<f64, (&'static str, &'static str)>| -> MetricValue {
            match v {
                Ok(x) if x.is_finite() => {
                    lv[slot] = Some((seq, observed_ms));
                    MetricValue { value: Some(x), unit, validity: "valid", reason: None, last_valid_sequence: Some(seq.to_string()), last_valid_observed_at_ms: Some(observed_ms) }
                }
                Ok(_) => MetricValue {
                    value: None,
                    unit,
                    validity: "invalid",
                    reason: Some("non_finite".into()),
                    last_valid_sequence: lv[slot].map(|l| l.0.to_string()),
                    last_valid_observed_at_ms: lv[slot].map(|l| l.1),
                },
                Err((validity, reason)) => MetricValue {
                    value: None,
                    unit,
                    validity,
                    reason: Some(reason.into()),
                    last_valid_sequence: lv[slot].map(|l| l.0.to_string()),
                    last_valid_observed_at_ms: lv[slot].map(|l| l.1),
                },
            }
        };

        let disp = |e: &LatestEeg, pick: fn(&ScoreSet) -> f64| -> Result<f64, (&'static str, &'static str)> {
            match mode {
                ModelMode::LegacyCohort => Ok(pick(&e.cohort)),
                ModelMode::ActiveSigmoid => match &e.model {
                    Some(m) => Ok(pick(m)),
                    None => Err(("invalid", "model_unavailable")),
                },
            }
        };
        let raw = |f: fn(&LatestEeg) -> f64| eeg_state.map(f);
        let displ = |pick: fn(&ScoreSet) -> f64| eeg_state.and_then(|e| disp(e, pick));

        let focus_raw = mk(0, "index_raw", raw(|e| e.focus));
        let focus_display = mk(1, "score_0_100", displ(|s| s.focus));
        let relaxation_raw = mk(2, "index_raw", raw(|e| e.relaxation));
        // 이완도 표시 = 하루명상 '두뇌 휴식'(TNA 반전). 모델 없으면 코호트 폴백 없이 pending.
        let relaxation_display = mk(
            3,
            "score_0_100",
            eeg_state.and_then(|e| match (mode, &e.model) {
                (ModelMode::ActiveSigmoid, Some(m)) => m.brain_rest.ok_or(("invalid", "model_unavailable")),
                _ => Err(("invalid", "model_unavailable")),
            }),
        );
        let emotion_raw = mk(4, "index_raw", raw(|e| e.emotion));
        let emotion_display = mk(5, "score_0_100", displ(|s| s.emotional_stability));

        let tna_raw = mk(9, "index_raw", raw(|e| e.tna));

        // 확장 EEG feature(v1 정의 그대로). 밴드파워·total_power 는 채널 가중 병합값, total_power = 5밴드 합.
        let band_pick = |f: fn(&Bands) -> f64| eeg_state.map(|e| f(&e.bands));
        let delta_power = mk(10, "power_raw", band_pick(|b| b.delta));
        let theta_power = mk(11, "power_raw", band_pick(|b| b.theta));
        let alpha_power = mk(12, "power_raw", band_pick(|b| b.alpha));
        let beta_power = mk(13, "power_raw", band_pick(|b| b.beta));
        let gamma_power = mk(14, "power_raw", band_pick(|b| b.gamma));
        let total_power = mk(15, "power_raw", band_pick(|b| b.delta + b.theta + b.alpha + b.beta + b.gamma));
        let stress_index = mk(16, "index_raw", raw(|e| e.stress));
        let cognitive_load = mk(17, "index_raw", raw(|e| e.cognitive_load));
        // FAA: 양 채널 접촉·알파 양수일 때만 산출(v1 동일). 아니면 null+사유.
        let faa = mk(18, "index_raw", eeg_state.and_then(|e| e.faa.ok_or(("invalid", "faa_unavailable"))));
        let hemispheric_balance = mk(19, "index_raw", raw(|e| e.hemispheric_balance));

        let ppg_gate = |p: Option<&LatestPpg>, have_any: bool| -> Result<(), (&'static str, &'static str)> {
            match p {
                Some(l) if l.not_worn => Err(("invalid", "not_worn")),
                Some(l) if l.no_pulse => Err(("invalid", "no_pulse")),
                Some(_) => Ok(()),
                None if have_any => Err(("gap", "no_recent_ppg")),
                None => Err(("warming_up", "no_ppg_data")),
            }
        };
        let have_ppg = ppg_at.is_some();
        let gate = ppg_gate(ppg_fresh, have_ppg);
        let bpm = mk(6, "beats_per_min", gate.and_then(|_| ppg_fresh.unwrap().hrv.heart_rate.ok_or(("warming_up", "no_heartbeat_yet"))));
        let sdnn = mk(8, "ms", gate.and_then(|_| ppg_fresh.unwrap().hrv.sdnn.ok_or(("warming_up", "insufficient_rr_window"))));
        let rmssd = mk(20, "ms", gate.and_then(|_| ppg_fresh.unwrap().hrv.rmssd.ok_or(("warming_up", "insufficient_rr_window"))));
        let lf_power = mk(21, "power_raw", gate.and_then(|_| ppg_fresh.unwrap().hrv.lf_power.ok_or(("warming_up", "insufficient_rr_window"))));
        let hf_power = mk(22, "power_raw", gate.and_then(|_| ppg_fresh.unwrap().hrv.hf_power.ok_or(("warming_up", "insufficient_rr_window"))));
        let lf_hf_ratio = mk(23, "index_raw", gate.and_then(|_| ppg_fresh.unwrap().hrv.lf_hf_ratio.ok_or(("warming_up", "insufficient_rr_window"))));
        // motion: ACC 강도/100(0~1) 최신값(PPG 와 무관). 아직 ACC 없음 → warming_up.
        let motion = mk(24, "ratio_0_1", self.motion_at(end_us));
        let resp = mk(
            7,
            "breaths_per_min",
            gate.and_then(|_| {
                let p = ppg_fresh.unwrap();
                match p.hrv.respiratory_rate {
                    Some(v) => Ok(v),
                    None => Err(match p.resp_reason.as_deref() {
                        Some("out_of_physiological_range") => ("invalid", "out_of_physiological_range"),
                        Some("no_dominant_frequency") => ("invalid", "no_dominant_frequency"),
                        Some("calculation_failed") => ("invalid", "calculation_failed"),
                        Some("insufficient_resampled_points") => ("warming_up", "insufficient_resampled_points"),
                        Some("insufficient_rr_buffer") => ("warming_up", "insufficient_rr_buffer"),
                        Some("no_ppg_data") | None => ("warming_up", "no_ppg_data"),
                        Some(_) => ("warming_up", "insufficient_window"),
                    }),
                }
            }),
        );
        self.s.last_valid = lv;

        let mut metrics = MetricSet { focus_raw, focus_display, relaxation_raw, relaxation_display, emotion_raw, emotion_display, bpm, respiration: resp, sdnn, tna_raw,
            delta_power, theta_power, alpha_power, beta_power, gamma_power, total_power, stress_index, cognitive_load, faa, hemispheric_balance,
            rmssd, lf_power, hf_power, lf_hf_ratio, motion };
        // 기록만 모드: 값은 정상 산출값 그대로 두고, 가드 사유를 유효한 EEG 지표의 reason 에 남겨 배포 후 분석에 쓴다.
        if !guard::GUARD_ENFORCE {
            if let Some(code) = eeg_state.ok().and_then(|e| e.guard).map(|g| g.code()) {
                for m in [&mut metrics.focus_raw, &mut metrics.focus_display, &mut metrics.relaxation_raw, &mut metrics.relaxation_display, &mut metrics.emotion_raw, &mut metrics.emotion_display, &mut metrics.tna_raw,
                    &mut metrics.delta_power, &mut metrics.theta_power, &mut metrics.alpha_power, &mut metrics.beta_power, &mut metrics.gamma_power, &mut metrics.total_power,
                    &mut metrics.stress_index, &mut metrics.cognitive_load, &mut metrics.faa, &mut metrics.hemispheric_balance] {
                    if m.validity == "valid" {
                        m.reason = Some(code.into());
                    }
                }
            }
        }
        let contact = Contact { fp1: contact_now[0].name(), fp2: contact_now[1].name() };
        let sqi = match &eeg_at {
            Some(e) if end_us.saturating_sub(e.end_us) <= STALE_US => Some(e.sqi01),
            _ => None,
        };
        let start_us = end_us.saturating_sub(FRAME_INTERVAL_US);
        let fh = {
            let body = serde_json::to_vec(&(seq, start_us, end_us, sqi, &contact, &metrics)).expect("frame 직렬화");
            let d: [u8; 32] = Sha256::digest(&body).into();
            d
        };
        self.s.feature_chain = chain(&self.s.feature_chain, &[&fh]);
        out.frames.push(MetricFrame {
            sequence: seq.to_string(),
            window_start_us: start_us.to_string(),
            window_end_us: end_us.to_string(),
            observed_at_ms: observed_ms,
            sqi,
            contact,
            metrics,
            feature_hash: hex(&fh),
        });
    }

    pub fn close(&mut self) -> FinalManifest {
        FinalManifest {
            final_sequences: FinalSeq {
                eeg: self.s.totals[0].to_string(),
                ppg: self.s.totals[1].to_string(),
                acc: self.s.totals[2].to_string(),
                metric: self.s.seq.to_string(),
            },
            segments: self.s.segments_seen.max(1),
            raw_sha256: hex(&self.s.raw_chain),
            feature_sha256: hex(&self.s.feature_chain),
        }
    }
}

fn ts_us(ts_ms: f64) -> u64 {
    if ts_ms.is_finite() && ts_ms > 0.0 {
        (ts_ms * 1000.0).floor() as u64
    } else {
        0
    }
}

#[cfg(test)]
mod acc_checkpoint_tests {
    use super::*;

    #[test]
    fn legacy_checkpoint_requires_a_complete_legacy_packet_window() {
        let cfg = CoreConfig::default();
        let tuning = Tuning { cadence: Cadence::LegacyPacket, ..Tuning::default() };
        let mut core = Core::with_tuning(cfg.clone(), tuning).unwrap();
        core.s.hrv.set_motion(Some(0.75));
        for i in 1..=30 {
            core.s.acc.push_back(AccPoint { ts: i as f64 * 33.333, x: 0.0, y: 0.0, z: 1.0 });
            let snap = Snapshot { fingerprint: cfg.fingerprint(), state: core.s.clone() };
            let mut bytes = b"MBC1".to_vec();
            bytes.extend(postcard::to_allocvec(&snap).unwrap());
            bytes.extend(Sha256::digest(&bytes));
            let restored = Core::restore_with_tuning(cfg.clone(), tuning, &bytes).unwrap();
            let expected = if i == 30 { Some(0.75) } else { None };
            assert_eq!(restored.motion_at(1_000_000).ok(), expected);
        }
    }
}
