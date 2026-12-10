import XCTest
import CoreBluetooth
@testable import MeasurementKit

/// SDD-347 N1~N5 — 순수 로직(구독 판정·단계 기록·ID 판정·복구 handle). 실기기 BLE 는 TestFlight 에서 확인한다.
final class SDD347NativeTests: XCTestCase {
    // N2-a 구독 판정
    func testNotifyProgressNeedsAllThreeDiscoveredThenAllNotifying() {
        XCTAssertEqual(NotifyProgress.evaluate(discovered: [], notifying: []), .waitingDiscovery)
        XCTAssertEqual(NotifyProgress.evaluate(discovered: [BandUUIDs.eegChar, BandUUIDs.ppgChar], notifying: [BandUUIDs.eegChar, BandUUIDs.ppgChar]), .waitingDiscovery)
        XCTAssertEqual(NotifyProgress.evaluate(discovered: BandUUIDs.notifyChars, notifying: [BandUUIDs.eegChar]), .waitingNotify(missing: [BandUUIDs.ppgChar, BandUUIDs.accChar]))
        XCTAssertEqual(NotifyProgress.evaluate(discovered: BandUUIDs.notifyChars, notifying: BandUUIDs.notifyChars), .ready)
        XCTAssertEqual(NotifyProgress.evaluate(discovered: BandUUIDs.notifyChars + [BandUUIDs.batteryChar], notifying: BandUUIDs.notifyChars), .ready, "배터리 특성은 구독 대상 아님")
    }
    // N2-b 제한 시간 상수(JS 와 같은 GATT 5초, 발견은 여유 10초)
    func testStageTimeoutsAreBounded() {
        XCTAssertEqual(BandLink.notifyTimeout, 5); XCTAssertEqual(BandLink.discoverTimeout, 10)
    }
    // N3 ID 없는 선택
    func testNoDeviceIdNeverPicksAnyBand() {
        let a = UUID(), b = UUID()
        XCTAssertNil(PeripheralPick.choose(expected: nil, known: nil, connected: [a, b]))
        XCTAssertNil(PeripheralPick.choose(expected: nil, known: a, connected: [a]), "expected 없이 known 만 있어도 선택하지 않는다")
        XCTAssertEqual(PeripheralPick.choose(expected: b, known: nil, connected: [a, b]), b)
        XCTAssertNil(PeripheralPick.choose(expected: b, known: nil, connected: [a]))
    }
    // N1 ID 판정(순수)
    func testHasDeviceId() {
        XCTAssertFalse(MeasurementManager.hasDeviceId(argument: nil, retained: nil))
        XCTAssertFalse(MeasurementManager.hasDeviceId(argument: "not-a-uuid", retained: nil))
        XCTAssertTrue(MeasurementManager.hasDeviceId(argument: UUID().uuidString, retained: nil))
        XCTAssertTrue(MeasurementManager.hasDeviceId(argument: nil, retained: UUID()))
        XCTAssertTrue(MeasurementManager.hasDeviceId(argument: "not-a-uuid", retained: UUID()))
    }
    // N4 단계 기록
    func testBleStageLogDedupesOrdersAndLimits() {
        var log = BleStageLog()
        XCTAssertTrue(log.note(BleStage.scan)); XCTAssertFalse(log.note(BleStage.scan))
        XCTAssertTrue(log.note(BleStage.connected)); XCTAssertTrue(log.note(BleStage.discovered)); XCTAssertTrue(log.note(BleStage.notifyOK)); XCTAssertTrue(log.note(BleStage.firstPacket))
        XCTAssertEqual(log.stages, ["native_scan", "native_connected", "native_discovered", "native_notify_ok", "native_first_packet"])
        for i in 0..<40 { _ = log.note("x\(i)") }
        XCTAssertEqual(log.stages.count, BleStageLog.limit)
        log.reset(); XCTAssertEqual(log.stages, [])
    }
}
