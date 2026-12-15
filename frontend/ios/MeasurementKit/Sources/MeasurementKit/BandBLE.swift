import Foundation
import CoreBluetooth
import os

public enum BandUUIDs {
    // frontend/src/lib/eeg/bluetoothService.ts · 공식 SDK device.py 와 동일
    public static let eegService = CBUUID(string: "df7b5d95-3afe-00a1-084c-b50895ef4f95")
    public static let eegChar = CBUUID(string: "00ab4d15-66b4-0d8a-824f-8d6f8966c6e5")
    public static let ppgService = CBUUID(string: "1cc50ec0-6967-9d84-a243-c2267f924d1f")
    public static let ppgChar = CBUUID(string: "6c739642-23ba-818b-2045-bfe8970263f6")
    public static let accService = CBUUID(string: "75c276c3-8f97-20bc-a143-b354244886d4")
    public static let accChar = CBUUID(string: "d3d46a35-4394-e9aa-5a43-e7921120aaed")
    public static let batteryService = CBUUID(string: "180F")
    public static let batteryChar = CBUUID(string: "2A19")
    public static let services = [eegService, ppgService, accService, batteryService]
    public static let notifyChars = [eegChar, ppgChar, accChar]
    public static func sensor(for c: CBUUID) -> BandSensor? { c == eegChar ? .eeg : c == ppgChar ? .ppg : c == accChar ? .acc : nil }
}

public enum MonotonicClock {
    /// 절전 구간을 포함하는 단조 시계(µs). 벽시계와 분리한다.
    public static func nowUs() -> UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1000 }
    public static func wallMs() -> UInt64 { UInt64(Date().timeIntervalSince1970 * 1000) }
}

public struct RestoredPeripheral: Equatable {
    public let id: UUID, connected: Bool
    public let discoveredCharacteristics: [CBUUID], notifying: [CBUUID]
    public init(id: UUID, connected: Bool, discoveredCharacteristics: [CBUUID], notifying: [CBUUID]) {
        self.id = id; self.connected = connected; self.discoveredCharacteristics = discoveredCharacteristics; self.notifying = notifying
    }
}

/// willRestoreState 에서 무엇을 할지 결정하는 순수 함수. 기대한(저장해 둔) 밴드가 아니면 건드리지 않는다.
public struct RestorationPlan: Equatable {
    public enum Action: Equatable { case none, adopt(UUID), reconnect(UUID) }
    public let action: Action
    public let needNotify: [CBUUID]
    public static func make(restored: [RestoredPeripheral], expectedPeripheral: UUID?) -> RestorationPlan {
        guard let want = expectedPeripheral, let p = restored.first(where: { $0.id == want }) else { return RestorationPlan(action: .none, needNotify: []) }
        if !p.connected { return RestorationPlan(action: .reconnect(want), needNotify: []) }
        return RestorationPlan(action: .adopt(want), needNotify: BandUUIDs.notifyChars.filter { !p.notifying.contains($0) })
    }
}

/// SDD-331 재연결 정책(순수 — 시계는 호출부가 넘긴다). JS reconnect-policy.ts · Android BandReconnectPolicy 와 같은 값.
/// 밴드 펌웨어는 끊긴 뒤 0~2분 안에 sleep 하므로 끊긴 직후 120초는 2~3초 고정 간격으로 붙이고(시도당 10초 제한),
/// 이후 느린 백오프(1·2·4·8·15·30초)로 낮춘다. 직접 연결이 연속 실패하면 스캔으로 같은 밴드를 다시 찾는다.
public struct ReconnectBackoff {
    public static let fastWindow: TimeInterval = 120
    public static let fastInterval: TimeInterval = 2.5
    public static let fastJitter: TimeInterval = 0.5
    public static let attemptTimeout: TimeInterval = 10
    public static let scanAfterFailures = 2
    static let slowSteps: [TimeInterval] = [1, 2, 4, 8, 15, 30]

    private var gapStart: TimeInterval?
    private var slowAttempt = 0
    public private(set) var directFailures = 0
    private let random: () -> Double
    public init(random: @escaping () -> Double = { Double.random(in: 0..<1) }) { self.random = random }

    public var windowOpen: Bool { gapStart != nil }
    /// 끊김 시작(또는 '다시 연결'/'깨웠어요') — 빠른 창을 다시 연다.
    public mutating func startWindow(now: TimeInterval) { gapStart = now; slowAttempt = 0; directFailures = 0 }
    public mutating func noteFailure() { directFailures += 1 }
    public func isFast(now: TimeInterval) -> Bool { gapStart.map { now - $0 < Self.fastWindow } ?? true }
    public func shouldScan(now: TimeInterval) -> Bool { !isFast(now: now) && directFailures >= Self.scanAfterFailures }
    public mutating func next(now: TimeInterval) -> TimeInterval {
        if isFast(now: now) { return Self.fastInterval + (random() * 2 - 1) * Self.fastJitter }
        let base = Self.slowSteps[min(slowAttempt, Self.slowSteps.count - 1)]
        slowAttempt += 1
        return base * (1 + (random() * 2 - 1) * 0.2)
    }
    /// 연결 성공 — 전부 초기화.
    public mutating func reset() { gapStart = nil; slowAttempt = 0; directFailures = 0 }
}

/// 연결할 기기 선택(순수). 저장 ID → 이미 연결된 같은 ID. 없으면 nil = 같은 ID 만 스캔.
/// SDD-347 N3: 기기 ID 가 없으면 아무 밴드도 고르지 않는다(이전: 이미 연결된 첫 밴드 자동 연결 → 단체 수업에서 남의 밴드를 가져갈 수 있었다).
public enum PeripheralPick {
    public static func choose(expected: UUID?, known: UUID?, connected: [UUID]) -> UUID? {
        guard let e = expected else { return nil }
        if let k = known { return k }
        return connected.contains(e) ? e : nil
    }
}

/// SDD-347 N2: 구독 완료 판정(순수). 세 notify 특성이 모두 발견되고 모두 notify 가 켜졌을 때만 '구독 성공'.
/// (이전: 특성이 발견만 되면 곧바로 subscribed 로 선언 → didUpdateNotificationStateFor 오류가 묻혀 EEG 0)
public enum NotifyProgress {
    public enum Status: Equatable { case waitingDiscovery, waitingNotify(missing: [CBUUID]), ready }
    public static func evaluate(discovered: [CBUUID], notifying: [CBUUID]) -> Status {
        guard BandUUIDs.notifyChars.allSatisfy({ discovered.contains($0) }) else { return .waitingDiscovery }
        let missing = BandUUIDs.notifyChars.filter { !notifying.contains($0) }
        return missing.isEmpty ? .ready : .waitingNotify(missing: missing)
    }
}

/// SDD-347 N4: 네이티브 BLE 단계 이름(웹 native-stage 보고와 같은 단어). 스냅샷 collection.ble_stages 로 노출한다.
public enum BleStage {
    public static let scan = "native_scan", connected = "native_connected", discovered = "native_discovered"
    public static let notifyOK = "native_notify_ok", notifyFailed = "native_notify_failed", notifyTimeout = "native_notify_timeout"
    public static let discoverFailed = "native_discover_failed", discoverTimeout = "native_discover_timeout", firstPacket = "native_first_packet"
    public static let idMissing = "native_device_id_missing"
}

/// 단계 기록(순수). 같은 단계는 한 번만, 최대 개수 제한. 새 수집 시작 때 reset.
public struct BleStageLog: Equatable {
    public private(set) var stages: [String] = []
    public static let limit = 16
    public init() {}
    @discardableResult public mutating func note(_ s: String) -> Bool {
        guard !stages.contains(s), stages.count < Self.limit else { return false }
        stages.append(s); return true
    }
    public mutating func reset() { stages = [] }
}

/// SDD-293: 대기실에서 보류(hold)로 쥔 링크를 측정 시작 때 어떻게 다룰지(순수).
/// 재연결(끊고 다시 붙임)이 지연의 원인이었다 — 보류 링크가 준비됐고 같은 기기면 재연결 없이 구독만 한다.
public enum HoldReuse {
    public enum Decision: Equatable { case fresh, joinPending, reuse }
    public static func decide(holding: Bool, holdReady: Bool, peripheralConnected: Bool, expected: UUID?, held: UUID?) -> Decision {
        guard holding else { return .fresh }
        if let e = expected, let h = held, e != h { return .fresh }
        if holdReady && peripheralConnected { return .reuse }
        return .joinPending
    }
}

/// ID 없는 스캔이 길어질 때 이미 연결된 밴드를 주기적으로 다시 확인하는 타이머. start 는 이전 예약을 대체하고 cancel 은 멱등이다.
public final class ScanRecheck {
    public static let interval: TimeInterval = 5
    private let scheduler: Scheduler
    private var timer: Cancellable?
    public init(scheduler: Scheduler) { self.scheduler = scheduler }
    public var isArmed: Bool { timer != nil }
    public func start(_ tick: @escaping () -> Void) {
        timer?.cancel()
        timer = scheduler.schedule(after: Self.interval) { [weak self] in self?.timer = nil; tick() }
    }
    public func cancel() { timer?.cancel(); timer = nil }
}

/// 종료 시 연결을 끊을 기기 집합(순수). 보유한 peripheral 이 없거나 복원/인계로 반영되지 않았어도 이미 연결된 밴드를 놓치지 않는다. 중복 제거, 순서 유지.
public enum BandReleasePlan {
    public static func targets(current: UUID?, connected: [UUID]) -> [UUID] {
        var out: [UUID] = []
        for id in ([current].compactMap { $0 } + connected) where !out.contains(id) { out.append(id) }
        return out
    }
}

/// SDD-301: BandLink(CBCentralManager)는 앱 전체에서 하나만 만든다. manager 가 이미 있으면 다시 만들지 않는다.
public enum ManagerBootstrapPolicy {
    public static func shouldCreate(nativeEnabled: Bool, hasManager: Bool) -> Bool { nativeEnabled && !hasManager }
}

public enum BandLinkState: String { case idle, scanning, connecting, discovering, subscribed, reconnecting, blocked }

public protocol BandLinkDelegate: AnyObject {
    var bandRecoveryScope: String? { get }
    var bandRecoverySession: String? { get }
    func bandLink(didUpdate health: SensorHealth, scope: String)
    func bandLinkHasValidSample(_ sensor: BandSensor) -> Bool
    func bandLink(didReceive sensor: BandSensor, data: Data, monotonicUs: UInt64)
    func bandLink(didChange state: BandLinkState, reason: String?)
    func bandLink(didReadBattery pct: Int)
    func bandLink(didSelect peripheral: UUID)
    /// SDD-347 N4: BLE 단계 도달(BleStage 이름)
    func bandLink(didReach stage: String)
}
public extension BandLinkDelegate {
    var bandRecoveryScope: String? { nil }
    var bandRecoverySession: String? { nil }
    func bandLink(didUpdate health: SensorHealth, scope: String) {}
    func bandLinkHasValidSample(_ sensor: BandSensor) -> Bool { false }
    func bandLink(didReach stage: String) {}
}

/// 재연결 때 같은 CBPeripheral을 재사용해도 이전 delegate로 전달된 이벤트를 격리한다.
private final class PeripheralCallbacks: NSObject, CBPeripheralDelegate {
    weak var link: BandLink?
    init(_ link: BandLink) { self.link = link }

    func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        link?.peripheral(p, didDiscoverServices: error)
    }
    func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        link?.peripheral(p, didDiscoverCharacteristicsFor: service, error: error)
    }
    func peripheral(_ p: CBPeripheral, didUpdateNotificationStateFor c: CBCharacteristic, error: Error?) {
        link?.peripheral(p, didUpdateNotificationStateFor: c, error: error)
    }
    func peripheral(_ p: CBPeripheral, didUpdateValueFor c: CBCharacteristic, error: Error?) {
        link?.peripheral(p, didUpdateValueFor: c, error: error)
    }
}

/// CoreBluetooth 전용 serial queue + restoration identifier. 모든 delegate 콜백은 `queue` 위에서 호출된다.
/// BLE notify 콜백은 시각 기록 후 곧바로 delegate 로 넘기고, journal/DSP 는 delegate(Manager)가 같은 queue 에서 짧게 처리한다.
public final class BandLink: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private static let log = Logger(subsystem: "com.looxidlabs.mindbreeze2", category: "BandLink")
    public static let restoreIdentifier = "com.looxidlabs.mindbreeze2.band.central"
    public let queue: DispatchQueue
    public weak var delegate: BandLinkDelegate?
    public private(set) var state: BandLinkState = .idle
    public private(set) var restoredByOS = false

    private var central: CBCentralManager!
    private var callbacks: PeripheralCallbacks?
    private var peripheral: CBPeripheral?
    private var expected: UUID?
    private var acceptsRestoration = true
    private var wantConnected = false
    private var backoff = ReconnectBackoff()
    private var scheduler: Scheduler
    private var retry: Cancellable?
    private var retryAttemptTimeout: Cancellable?
    // SDD-347 N2: 연결 뒤 서비스 발견·notify 구독이 멈추지 않게 하는 제한(JS 와 같은 값: GATT 작업 5초, 발견은 여유 10초)
    public static let discoverTimeout: TimeInterval = 10
    public static let notifyTimeout: TimeInterval = 5
    private var recovery = SensorRecovery()
    private var recoveryTimer: Cancellable?
    private var recoveryScope: String?
    private struct Incident: Equatable {
        let session: String
        let participant: String
        let band: UUID
    }
    private var incident: Incident?
    private var callbackEpoch = UUID()
    private var initialNotify: CBCharacteristic?
    private var stageTimeout: Cancellable?
    private lazy var scanRecheck = ScanRecheck(scheduler: scheduler)
    // SDD-293: 보류 모드 — 연결·서비스/특성 발견까지만 하고 notify 구독은 하지 않는다(connect 가 오면 재연결 없이 구독).
    private var holding = false
    public private(set) var holdReady = false
    public var onHoldReady: (() -> Void)?

    /// 앱 시작(didFinishLaunching)에서 WebView 보다 먼저 만든다. 만들기만 해도 OS 복원 콜백이 오게 된다.
    public init(queue: DispatchQueue, expectedPeripheral: UUID?, delegate: BandLinkDelegate? = nil) {
        self.queue = queue; self.expected = expectedPeripheral; self.delegate = delegate
        self.scheduler = DispatchScheduler(queue: queue)
        super.init()
        central = CBCentralManager(delegate: self, queue: queue, options: [CBCentralManagerOptionRestoreIdentifierKey: Self.restoreIdentifier, CBCentralManagerOptionShowPowerAlertKey: false])
        Self.log.info("BandBLE 생성 id=\(UInt(bitPattern: ObjectIdentifier(self).hashValue) % 100000, privacy: .public) restoreId=\(Self.restoreIdentifier, privacy: .public)")
    }

    private func set(_ s: BandLinkState, _ reason: String? = nil) {
        if s != .subscribed {
            callbackEpoch = UUID()
            initialNotify = nil
            recovery.stop()
            recoveryTimer?.cancel()
            recoveryTimer = nil
        }
        if s != .subscribed && s != .discovering {
            callbacks?.link = nil
            callbacks = nil
        }
        state = s
        delegate?.bandLink(didChange: s, reason: reason)
    }

    private func installCallbacks(_ p: CBPeripheral) {
        callbacks?.link = nil
        let fresh = PeripheralCallbacks(self)
        callbacks = fresh
        p.delegate = fresh
    }

    private func current(_ p: CBPeripheral) -> Bool {
        wantConnected && peripheral === p && expected == p.identifier
    }

    private func watch(_ p: CBPeripheral, generation: UInt64) {
        let epoch = callbackEpoch
        recoveryTimer = scheduler.schedule(after: 1) { [weak self, weak p] in
            guard let self, let p, self.current(p), !self.holding, self.state == .subscribed,
                  self.callbackEpoch == epoch, self.recovery.generation == generation else { return }
            guard let scope = self.delegate?.bandRecoveryScope else {
                self.watch(p, generation: generation)
                return
            }
            if scope != self.recoveryScope {
                self.adoptScope(scope)
                self.watch(p, generation: self.recovery.start(at: self.nowSec()))
                return
            }
            let now = self.nowSec()
            let due = self.recovery.due(at: now, generation: generation)
            for sensor in due where self.delegate?.bandRecoveryScope == scope {
                guard let c = self.discoveredChars(p).first(where: { BandUUIDs.sensor(for: $0.uuid) == sensor }) else { continue }
                p.setNotifyValue(true, for: c)
            }
            self.publishHealth(scope)
            if self.recovery.shouldReconnect(at: now), self.delegate?.bandRecoveryScope == scope {
                self.central.cancelPeripheralConnection(p)
                self.scheduleRetry("sensor_offline")
                return
            }
            self.watch(p, generation: generation)
        }
    }

    private func publishHealth(_ scope: String) {
        if let health = recovery.health {
            delegate?.bandLink(didUpdate: health, scope: scope)
        }
    }

    private func adoptScope(_ scope: String) {
        let fields = scope.split(separator: "/")
        guard fields.count == 4, let band = expected else { return }
        let next = Incident(session: String(fields[0]), participant: String(fields[1]), band: band)
        recovery = SensorRecovery(reconnects: incident == next ? recovery.reconnects : 0)
        incident = next
        recoveryScope = scope
    }

    private var resumingIncident: Bool {
        guard let incident else { return false }
        return recovery.reconnects > 0 && incident.band == expected && incident.session == delegate?.bandRecoverySession
    }

    /// 보류 연결: JS 가 쥔 링크를 먼저 집어 연결·발견까지 마친다. 이후 JS 가 자기 연결을 놓아도 시스템 링크는 유지된다.
    public func hold(expectedPeripheral: UUID?) {
        queue.async { [self] in
            acceptsRestoration = false
            if holding && holdReady { onHoldReady?(); return }
            expected = expectedPeripheral ?? expected; wantConnected = true; holding = true; holdReady = false; backoff.reset()
            attempt()
        }
    }

    public func connect(expectedPeripheral: UUID?) {
        queue.async { [self] in
            acceptsRestoration = false
            if wantConnected, !holding, expectedPeripheral == expected,
               ([.subscribed, .discovering, .connecting, .scanning, .reconnecting].contains(state)
                || (state == .blocked && recoveryScope != nil)) { return }
            if let p = peripheral {
                switch HoldReuse.decide(holding: holding, holdReady: holdReady, peripheralConnected: p.state == .connected, expected: expectedPeripheral, held: p.identifier) {
                case .reuse:
                    holding = false; holdReady = false; wantConnected = true; backoff.reset()
                    subscribe(p); return                    // 재연결 0회: 이미 연결·발견된 링크에 구독만
                case .joinPending:
                    holding = false; wantConnected = true; return   // 진행 중인 보류 연결이 끝나면 곧바로 구독한다
                case .fresh: break
                }
            }
            holding = false; holdReady = false
            expected = expectedPeripheral; wantConnected = true; backoff.reset()
            if resumingIncident { retryCurrentOwner() } else { attempt() }
        }
    }
    public func disconnect() {
        queue.async { [self] in
            holding = false; holdReady = false
            acceptsRestoration = false
            wantConnected = false; retryAttemptTimeout?.cancel(); retryAttemptTimeout = nil; retry?.cancel(); retry = nil; scanRecheck.cancel(); stageTimeout?.cancel(); stageTimeout = nil
            if central.isScanning { central.stopScan() }
            // peripheral 이 nil 이거나 인계/복원으로 반영되지 않았어도 연결된 밴드를 찾아 끊는다(SDD-298).
            let connected = central.state == .poweredOn
                ? central.retrieveConnectedPeripherals(withServices: [BandUUIDs.eegService]).filter { $0.identifier == expected }
                : []
            let ids = BandReleasePlan.targets(current: peripheral?.identifier, connected: connected.map { $0.identifier })
            var cancelled = 0
            for id in ids {
                if let p = (peripheral?.identifier == id ? peripheral : nil) ?? connected.first(where: { $0.identifier == id }) {
                    central.cancelPeripheralConnection(p); cancelled += 1
                }
            }
            Self.log.info("밴드 해제 요청 targets=\(ids.count, privacy: .public) cancelled=\(cancelled, privacy: .public) hadPeripheral=\(self.peripheral != nil, privacy: .public)")
            peripheral = nil
            recoveryScope = nil
            set(.idle)
        }
    }

    private func attempt() {
        guard wantConnected, central.state == .poweredOn else { return }
        // SDD-347 N3: 기기 ID 가 없으면 스캔도 연결도 하지 않는다(아무 밴드나 잡지 않음). 웹이 ID 를 확정해 다시 시작해야 한다.
        guard expected != nil else {
            wantConnected = false; holding = false
            delegate?.bandLink(didReach: BleStage.idMissing)
            set(.blocked, "device_id_missing")
            return
        }
        // 저장된 ID 가 없어도(JS 연결 해제 직후 캐시가 비는 경우) 이미 연결돼 있는 밴드를 먼저 집는다.
        // 연결된 기기는 광고하지 않아 스캔으로는 영영 안 보인다 — 스캔만 하면 '연결하는 중' 에서 멈춘다.
        // SDD-331: 느린 단계에서 저장 ID 직접 연결이 연속 실패하면 저장 ID 를 건너뛰고 서비스 UUID 스캔으로 같은 밴드를 다시 찾는다.
        let scanFallback = backoff.shouldScan(now: nowSec())
        let known = scanFallback ? nil : expected.flatMap { central.retrievePeripherals(withIdentifiers: [$0]).first }
        let connected = central.retrieveConnectedPeripherals(withServices: [BandUUIDs.eegService])
        if let pick = PeripheralPick.choose(expected: expected, known: known?.identifier, connected: connected.map { $0.identifier }),
           let p = known ?? connected.first(where: { $0.identifier == pick }) {
            scanRecheck.cancel()
            if central.isScanning { central.stopScan() }
            peripheral = p
            set(.connecting)
            central.connect(p, options: nil)       // 타임아웃 없는 pending connect — 빠른 창 동안은 아래 10초 제한으로 끊고 다시 시도한다
            armAttemptTimeout(p)
        } else {
            set(.scanning); delegate?.bandLink(didReach: BleStage.scan)
            central.scanForPeripherals(withServices: [BandUUIDs.eegService], options: nil)
            if let scope = recoveryScope {
                let generation = recovery.generation
                retryAttemptTimeout?.cancel()
                retryAttemptTimeout = scheduler.schedule(after: ReconnectBackoff.attemptTimeout) { [weak self] in
                    guard let self, self.wantConnected, self.state == .scanning,
                          self.recovery.generation == generation, self.delegate?.bandRecoveryScope == scope else { return }
                    self.central.stopScan()
                    self.scheduleRetry("scan_timeout")
                }
                return
            }
            // 연결된 밴드는 광고하지 않아 스캔에 안 보인다 — 스캔이 계속되는 동안 5초마다 연결 목록을 다시 확인한다
            scanRecheck.start { [weak self] in
                guard let self, self.wantConnected, self.state == .scanning else { return }
                self.attempt()
            }
        }
    }

    private func scheduleRetry(_ reason: String) {
        guard wantConnected else { return }
        guard central.state == .poweredOn else { return }
        scanRecheck.cancel(); stageTimeout?.cancel(); stageTimeout = nil
        holdReady = false
        set(.reconnecting, reason)
        retry?.cancel()
        let now = nowSec()
        if !backoff.windowOpen { backoff.startWindow(now: now) }
        backoff.noteFailure()
        retryAttemptTimeout?.cancel(); retryAttemptTimeout = nil
        let generation = recovery.generation
        let scope = delegate?.bandRecoveryScope
        let epoch = callbackEpoch
        retry = scheduler.schedule(after: backoff.next(now: now)) { [weak self] in
            guard let self, self.recovery.generation == generation, self.state == .reconnecting,
                  self.callbackEpoch == epoch, self.delegate?.bandRecoveryScope == scope else { return }
            self.retryCurrentOwner()
        }
    }

    private func retryCurrentOwner() {
        guard wantConnected, central.state == .poweredOn else { return }
        if let scope = delegate?.bandRecoveryScope, !holding {
            if recoveryScope != scope {
                adoptScope(scope)
            }
            let allowed = recovery.reserveReconnect()
            publishHealth(scope)
            guard allowed else { set(.blocked, "sensor_inspection"); return }
        } else if recoveryScope != nil && !holding {
            return
        } else if resumingIncident && !holding {
            guard recovery.reserveReconnect() else { set(.blocked, "sensor_inspection"); return }
        }
        attempt()
    }

    private func nowSec() -> TimeInterval { scheduler.nowSeconds }

    /// SDD-331: '다시 연결'/'깨웠어요' — 빠른 재시도 창을 다시 열고 지금 바로 새로 연결한다(수집 중 재연결 버튼용).
    public func restartFastWindow() {
        queue.async { [self] in
            guard wantConnected, !resumingIncident, state != .subscribed, state != .discovering,
                  state != .connecting, state != .scanning, recoveryScope == nil,
                  delegate?.bandRecoveryScope == nil else { return }
            retry?.cancel(); retry = nil
            retryAttemptTimeout?.cancel(); retryAttemptTimeout = nil
            if let p = peripheral { central.cancelPeripheralConnection(p) }
            backoff.startWindow(now: nowSec())
            attempt()
        }
    }

    /// SDD-331: 시도당 10초 제한(빠른 창). 넘으면 멈춘 연결을 취소하고 다음 재시도를 예약한다. 직접 연결이 연속 실패한 느린 단계는 스캔으로 전환한다.
    private func armAttemptTimeout(_ p: CBPeripheral) {
        retryAttemptTimeout?.cancel()
        guard backoff.isFast(now: nowSec()) else { retryAttemptTimeout = nil; return }
        let generation = recovery.generation
        retryAttemptTimeout = scheduler.schedule(after: ReconnectBackoff.attemptTimeout) { [weak self] in
            guard let self, self.current(p), self.recovery.generation == generation, self.state == .connecting else { return }
            self.central.cancelPeripheralConnection(p)
            self.scheduleRetry("attempt_timeout")
        }
    }

    // MARK: CBCentralManagerDelegate

    public func centralManagerDidUpdateState(_ c: CBCentralManager) {
        Self.log.info("central state=\(c.state.rawValue, privacy: .public) id=\(UInt(bitPattern: ObjectIdentifier(self).hashValue) % 100000, privacy: .public)")
        switch c.state {
        case .poweredOn:
            if wantConnected, [.idle, .blocked, .reconnecting].contains(state) {
                retry?.cancel()
                retryCurrentOwner()
            }
        case .unauthorized, .unsupported: set(.blocked, "bluetooth_\(c.state == .unauthorized ? "unauthorized" : "unsupported")")
        case .resetting: if wantConnected { set(.reconnecting, "bluetooth_resetting") }
        case .poweredOff: if wantConnected { set(.reconnecting, "bluetooth_off") }
        default: break
        }
    }

    public func centralManager(_ c: CBCentralManager, willRestoreState dict: [String: Any]) {
        guard acceptsRestoration else { return }
        acceptsRestoration = false
        restoredByOS = true
        let ps = (dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral]) ?? []
        let snapshot = ps.map { p in
            RestoredPeripheral(id: p.identifier, connected: p.state == .connected,
                               discoveredCharacteristics: (p.services ?? []).flatMap { $0.characteristics ?? [] }.map { $0.uuid },
                               notifying: (p.services ?? []).flatMap { $0.characteristics ?? [] }.filter { $0.isNotifying }.map { $0.uuid })
        }
        let plan = RestorationPlan.make(restored: snapshot, expectedPeripheral: expected)
        guard let p = ps.first(where: { $0.identifier == expected }) else { return }
        wantConnected = true
        peripheral = p
        switch plan.action {
        case .adopt:
            installCallbacks(p)
            set(.discovering)
            let cached = discoveredChars(p).map { $0.uuid }
            if BandUUIDs.notifyChars.allSatisfy(cached.contains) {
                subscribe(p)
            } else {
                p.discoverServices(BandUUIDs.services)
                armStageTimeout(p, after: Self.discoverTimeout, stage: BleStage.discoverTimeout, reason: "discover_timeout")
            }
        case .reconnect: set(.connecting); c.connect(p, options: nil)
        case .none: break
        }
    }

    public func centralManager(_ c: CBCentralManager, didDiscover p: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        guard wantConnected, state == .scanning, let id = expected, p.identifier == id else { return }   // SDD-347 N3: ID 없는 발견은 무시
        scanRecheck.cancel(); c.stopScan(); peripheral = p; set(.connecting); c.connect(p, options: nil)
        armAttemptTimeout(p)
    }
    public func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) {
        guard current(p), state == .connecting else { return }
        retryAttemptTimeout?.cancel(); retryAttemptTimeout = nil
        installCallbacks(p)
        backoff.reset(); expected = p.identifier; delegate?.bandLink(didSelect: p.identifier)
        delegate?.bandLink(didReach: BleStage.connected)
        set(.discovering); p.discoverServices(BandUUIDs.services)
        armStageTimeout(p, after: Self.discoverTimeout, stage: BleStage.discoverTimeout, reason: "discover_timeout")
    }
    public func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) { if current(p), state == .connecting { scheduleRetry("connect_failed") } }
    public func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
        if current(p), p.state == .disconnected, [.connecting, .subscribed, .discovering].contains(state) {
            scheduleRetry("ble_disconnect")
        }
    }

    // MARK: CBPeripheralDelegate

    public func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        guard current(p), state == .discovering else { return }
        guard error == nil else { failStage(p, stage: BleStage.discoverFailed, reason: "discover_failed"); return }
        for s in p.services ?? [] { p.discoverCharacteristics(nil, for: s) }
    }
    public func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
        guard current(p), p.services?.contains(where: { $0 === s }) == true else { return }
        if state == .subscribed, s.uuid == BandUUIDs.batteryService, error == nil,
           let battery = s.characteristics?.first(where: { $0.uuid == BandUUIDs.batteryChar }) {
            p.readValue(for: battery)
        }
        guard state == .discovering else { return }
        // SDD-347 N2: 이전엔 오류면 return 만 해서 재시도 없이 멈췄다 → 연결을 끊고 재시도 경로로 보낸다.
        guard error == nil else { failStage(p, stage: BleStage.discoverFailed, reason: "discover_failed"); return }
        subscribe(p)
    }
    private func discoveredChars(_ p: CBPeripheral) -> [CBCharacteristic] { (p.services ?? []).flatMap { $0.characteristics ?? [] } }

    /// 단계 실패: 제한 타이머를 끄고, 멈춘 연결을 취소한 뒤 재시도를 예약한다(다음 시도는 새로 연결·발견·구독).
    private func failStage(_ p: CBPeripheral, stage: String, reason: String) {
        stageTimeout?.cancel(); stageTimeout = nil
        delegate?.bandLink(didReach: stage)
        guard wantConnected else { return }
        central.cancelPeripheralConnection(p)
        scheduleRetry(reason)
    }
    /// 연결 뒤 단계(발견·구독)가 제한 시간 안에 끝나지 않으면 실패로 본다. 같은 단계 안에서만 유효(상태가 바뀌었으면 무시).
    private func armStageTimeout(_ p: CBPeripheral, after: TimeInterval, stage: String, reason: String) {
        stageTimeout?.cancel()
        let generation = recovery.generation
        let expectedState = state
        stageTimeout = scheduler.schedule(after: after) { [weak self] in
            guard let self, self.current(p), self.recovery.generation == generation, self.state == expectedState, self.state != .subscribed else { return }
            self.failStage(p, stage: stage, reason: reason)
        }
    }
    private func subscribe(_ p: CBPeripheral) {
        let chars = discoveredChars(p)
        if holding {
            // 보류: 특성 발견이 끝났을 때만 준비 완료로 알린다(구독·배터리 읽기는 connect 때)
            if BandUUIDs.notifyChars.allSatisfy({ u in chars.contains { $0.uuid == u } }), !holdReady {
                holdReady = true; stageTimeout?.cancel(); stageTimeout = nil
                delegate?.bandLink(didReach: BleStage.discovered); onHoldReady?()
            }
            return
        }
        for c in chars where c.uuid == BandUUIDs.batteryChar { p.readValue(for: c) }
        // SDD-347 N2: 발견만으로 '구독됨' 이라고 선언하지 않는다. 세 notify 가 실제로 켜질 때까지 기다리고 제한 시간을 둔다.
        if case .waitingDiscovery = NotifyProgress.evaluate(discovered: chars.map { $0.uuid }, notifying: chars.filter { $0.isNotifying }.map { $0.uuid }) { return }
        delegate?.bandLink(didReach: BleStage.discovered)
        guard initialNotify == nil else { return }
        stageTimeout?.cancel(); stageTimeout = nil
        completeSubscribeIfReady(p)
    }
    private func completeSubscribeIfReady(_ p: CBPeripheral) {
        guard initialNotify == nil else { return }
        let chars = discoveredChars(p)
        switch NotifyProgress.evaluate(discovered: chars.map { $0.uuid }, notifying: chars.filter { $0.isNotifying }.map { $0.uuid }) {
        case .ready:
            stageTimeout?.cancel(); stageTimeout = nil
            if state != .subscribed {
                delegate?.bandLink(didReach: BleStage.notifyOK)
                set(.subscribed)
                let generation = recovery.start(at: nowSec())
                watch(p, generation: generation)
            }
        case .waitingNotify(let missing):
            if let characteristic = chars.first(where: { missing.contains($0.uuid) }) {
                initialNotify = characteristic
                p.setNotifyValue(true, for: characteristic)
            }
            if stageTimeout == nil { armStageTimeout(p, after: Self.notifyTimeout, stage: BleStage.notifyTimeout, reason: "notify_timeout") }
        case .waitingDiscovery: break
        }
    }
    /// SDD-347 N2: notify 구독 결과. 오류면 즉시 실패 처리(이전엔 미구현이라 조용히 묻혔다).
    public func peripheral(_ p: CBPeripheral, didUpdateNotificationStateFor c: CBCharacteristic, error: Error?) {
        guard current(p), !holding, let sensor = BandUUIDs.sensor(for: c.uuid),
              discoveredChars(p).contains(where: { $0 === c }) else { return }
        if state == .subscribed {
            recovery.writeCompleted(sensor)
            return
        }
        guard state == .discovering, initialNotify === c else { return }
        initialNotify = nil
        if error != nil { failStage(p, stage: BleStage.notifyFailed, reason: "notify_failed"); return }
        completeSubscribeIfReady(p)
    }
    public func peripheral(_ p: CBPeripheral, didUpdateValueFor c: CBCharacteristic, error: Error?) {
        let t = MonotonicClock.nowUs()                       // 가장 먼저 도착 시각 기록
        guard current(p), !holding, state == .discovering || state == .subscribed,
              error == nil, let d = c.value, !d.isEmpty,
              discoveredChars(p).contains(where: { $0 === c }) else { return }
        if c.uuid == BandUUIDs.batteryChar, let b = d.first { delegate?.bandLink(didReadBattery: Int(b)); return }
        if let s = BandUUIDs.sensor(for: c.uuid) {
            let arrival = nowSec()
            delegate?.bandLink(didReceive: s, data: d, monotonicUs: t)
            recovery.receive(s, at: arrival, generation: recovery.generation,
                             valid: delegate?.bandLinkHasValidSample(s) == true)
        }
    }
}
