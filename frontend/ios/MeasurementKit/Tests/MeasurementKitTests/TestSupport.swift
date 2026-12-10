import Foundation
@testable import MeasurementKit

/// 수동 시계 — 타이머/백오프를 시간 경과 없이 구동한다.
final class ManualScheduler: Scheduler {
    private(set) var now: TimeInterval = 0
    var nowSeconds: TimeInterval { now }
    private var items: [(id: Int, at: TimeInterval, block: () -> Void)] = []
    private var next = 0
    func schedule(after: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        next += 1; let id = next
        items.append((id, now + after, block))
        return CancelToken { [weak self] in self?.items.removeAll { $0.id == id } }
    }
    func advance(_ dt: TimeInterval) {
        let target = now + dt
        while let i = items.indices.filter({ items[$0].at <= target }).min(by: { items[$0].at < items[$1].at }) {
            let it = items.remove(at: i); now = max(now, it.at); it.block()
        }
        now = target
    }
    var pendingCount: Int { items.count }
}

final class FakeTransport: WebSocketTransport {
    var onOpen: (() -> Void)?; var onText: ((String) -> Void)?; var onClose: ((String?) -> Void)?
    private(set) var sent: [String] = []; private(set) var connectedURL: URL?; private(set) var closed = false
    func connect(url: URL) { connectedURL = url }
    func send(_ text: String) { sent.append(text) }
    func close() { closed = true }
    // 서버 쪽 시뮬레이션
    func serverOpen(sid: String = "s1", pingInterval: Int = 25000, pingTimeout: Int = 20000) {
        onOpen?()
        onText?("0{\"sid\":\"\(sid)\",\"upgrades\":[],\"pingInterval\":\(pingInterval),\"pingTimeout\":\(pingTimeout),\"maxPayload\":1000000}")
    }
    func serverSend(_ t: String) { onText?(t) }
    func serverDrop(_ reason: String? = "transport close") { onClose?(reason) }
}

func projectRoot(file: String = #filePath) -> URL {
    var u = URL(fileURLWithPath: file)
    while u.path != "/" { u.deleteLastPathComponent(); if FileManager.default.fileExists(atPath: u.appendingPathComponent("contracts/biosignal-golden").path) { return u } }
    fatalError("repo root not found")
}

extension MeasurementManager {
    /// SDD-347 N1: 시작은 기기 ID 가 있어야 하고 capture.start 는 구독 성공 뒤에 나간다. 기존 시나리오 테스트용 헬퍼 —
    /// ID 가 없으면 고정 ID 를 쓰고, 시작 직후 밴드 구독 성공을 알려 capture.start 가 나가게 한다.
    @discardableResult
    func startSubscribed(sessionId: String, credentialHandle: String, configHash: String, requestId: String, peripheralId: String? = nil,
                         modelParams: String? = nil, modelVersion: String? = nil, useDefaultId: Bool = true) throws -> [String: Any] {
        let r = try startMeasurement(sessionId: sessionId, credentialHandle: credentialHandle, configHash: configHash, requestId: requestId,
                                     peripheralId: peripheralId ?? (useDefaultId ? "11111111-1111-4111-8111-111111111111" : nil), modelParams: modelParams, modelVersion: modelVersion)
        bandLink(didChange: .subscribed, reason: nil)
        return r
    }
}
