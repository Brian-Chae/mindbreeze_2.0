import XCTest
@testable import MeasurementKit

final class SensorRecoveryTests: XCTestCase {
    let sensors: [BandSensor] = [.eeg, .ppg, .acc]

    func testNinetyMinutesWithEveryLossCombination() {
        for mask in 0..<8 {
            for hadPacket in [true, false] {
                var monitor = SensorRecovery()
                var generation = monitor.start(at: 0)
                var attempts: [BandSensor: Int] = [:]
                var reconnects: [Int] = []
                let loss = hadPacket ? 40 : 0
                for second in 1...5400 {
                    let now = Double(second)
                    for sensor in sensors where second <= loss || mask & (1 << Int(sensor.rawValue)) == 0 {
                        monitor.receive(sensor, at: now, generation: generation)
                    }
                    let due = monitor.due(at: now, generation: generation)
                    XCTAssertLessThanOrEqual(due.count, 1)
                    for sensor in due {
                        XCTAssertGreaterThanOrEqual(second, loss + 5)
                        attempts[sensor, default: 0] += 1
                        monitor.writeCompleted(sensor)
                    }
                    if monitor.shouldReconnect(at: now) {
                        XCTAssertTrue(monitor.reserveReconnect())
                        reconnects.append(second)
                        monitor.stop()
                        generation = monitor.start(at: now)
                    }
                }
                for sensor in sensors {
                    XCTAssertEqual(attempts[sensor, default: 0], mask & (1 << Int(sensor.rawValue)) == 0 ? 0 : 2)
                }
                XCTAssertEqual(reconnects.count, mask == 7 ? 2 : 0)
                if reconnects.count == 2 { XCTAssertGreaterThanOrEqual(reconnects[1] - reconnects[0], 15) }
                XCTAssertEqual(monitor.health?.reason, mask == 7 ? "offline" : mask == 0 ? nil : "partial")
            }
        }
    }

    func testStalledWriteAndStableValidRecovery() {
        var monitor = SensorRecovery()
        let gen = monitor.start(at: 0)
        var writes: [BandSensor] = []
        for second in 1...32 {
            let now = Double(second)
            for sensor in [BandSensor.eeg, .ppg] { monitor.receive(sensor, at: now, generation: gen) }
            if second >= 21 { monitor.receive(.acc, at: now, generation: gen, valid: second >= 22) }
            writes += monitor.due(at: now, generation: gen)
            XCTAssertFalse(monitor.shouldReconnect(at: now))
            if second == 20 || second == 31 { XCTAssertEqual(monitor.health?.reason, "partial") }
        }
        XCTAssertEqual(writes, [.acc])
        XCTAssertEqual(monitor.health?.reason, "recovered")
        XCTAssertEqual(monitor.health?.missing, [])
    }

    func testPhysicalDisconnectSharesBudgetAndOldGenerationIsIgnored() {
        var monitor = SensorRecovery()
        let old = monitor.start(at: 0)
        XCTAssertTrue(monitor.reserveReconnect())
        let gen = monitor.start(at: 10)
        for second in 11...25 {
            for sensor in sensors { monitor.receive(sensor, at: Double(second), generation: old) }
            XCTAssertTrue(monitor.due(at: Double(second), generation: old).isEmpty)
            _ = monitor.due(at: Double(second), generation: gen)
        }
        XCTAssertTrue(monitor.shouldReconnect(at: 25))
        XCTAssertTrue(monitor.reserveReconnect())
        XCTAssertFalse(monitor.reserveReconnect())
        XCTAssertEqual(monitor.health?.reason, "offline")
    }

    func testSuccessfulSecondConnectionAllowsFifteenSecondsBeforeInspection() {
        var monitor = SensorRecovery()
        _ = monitor.start(at: 0)
        XCTAssertTrue(monitor.reserveReconnect())
        XCTAssertTrue(monitor.reserveReconnect())
        let gen = monitor.start(at: 20)
        for second in 21..<35 {
            _ = monitor.due(at: Double(second), generation: gen)
            XCTAssertNil(monitor.health)
        }
        _ = monitor.due(at: 35, generation: gen)
        XCTAssertEqual(monitor.health?.reason, "offline")
        XCTAssertEqual(monitor.health?.attempts, 2)
    }

    func testPartialInspectionCanEscalateOnlyAfterRemainingSensorsStop() {
        var monitor = SensorRecovery()
        let gen = monitor.start(at: 0)
        for second in 1...41 {
            let now = Double(second)
            if second <= 25 {
                for sensor in [BandSensor.eeg, .ppg] { monitor.receive(sensor, at: now, generation: gen) }
            }
            for sensor in monitor.due(at: now, generation: gen) { monitor.writeCompleted(sensor) }
            XCTAssertEqual(monitor.shouldReconnect(at: now), second == 41)
        }
    }

    func testNewOwnerRetainsOnlyUnresolvedBudget() {
        var monitor = SensorRecovery(reconnects: 1)
        XCTAssertNil(monitor.health)
        XCTAssertTrue(monitor.reserveReconnect())
        XCTAssertFalse(monitor.reserveReconnect())
        let gen = monitor.start(at: 5)
        for second in 6...16 {
            for sensor in sensors { monitor.receive(sensor, at: Double(second), generation: gen) }
        }
        XCTAssertEqual(monitor.reconnects, 0)
        var healthyOwner = SensorRecovery(reconnects: 1)
        let fresh = healthyOwner.start(at: 0)
        for second in 1...11 {
            for sensor in sensors { healthyOwner.receive(sensor, at: Double(second), generation: fresh) }
            _ = healthyOwner.due(at: Double(second), generation: fresh)
        }
        XCTAssertNil(healthyOwner.health)
        XCTAssertEqual(healthyOwner.reconnects, 0)
    }

    func testSuspensionRebasesSilenceAndLifetimeBudgetSurvivesRecovery() {
        var monitor = SensorRecovery()
        let gen = monitor.start(at: 0)
        var writes: [Int] = []
        for second in 51...200 {
            let now = Double(second)
            for sensor in [BandSensor.eeg, .ppg] { monitor.receive(sensor, at: now, generation: gen) }
            if (second - 51) % 30 >= 16 { monitor.receive(.acc, at: now, generation: gen) }
            for sensor in monitor.due(at: now, generation: gen) {
                XCTAssertEqual(sensor, .acc)
                monitor.writeCompleted(sensor)
                writes.append(second)
            }
        }
        XCTAssertEqual(writes.first, 56)
        XCTAssertEqual(writes.count, 6)
    }
}
