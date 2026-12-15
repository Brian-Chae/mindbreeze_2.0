import Foundation

public struct SensorHealth: Equatable {
    public let seq: Int
    public let missing: [String]
    public let reason: String
    public let attempts: Int

    public var wire: [String: Any] {
        ["seq": seq, "missing": missing, "reason": reason, "attempts": attempts]
    }
}

struct SensorRecovery {
    private struct Stream {
        var activity: TimeInterval = 0
        var requested: TimeInterval?
        var consecutive = 0
        var lifetime = 0
        var stableSince: TimeInterval?
        var lastValid: TimeInterval?

        mutating func observe(at now: TimeInterval) {
            activity = now
            stableSince = nil
            lastValid = nil
        }

        mutating func receiveValid(at now: TimeInterval) -> Bool {
            if lastValid.map({ floor(now) - floor($0) > 1 }) ?? true { stableSince = now }
            lastValid = now
            return now - (stableSince ?? now) >= 10
        }
    }

    private static let sensors: [BandSensor] = [.eeg, .ppg, .acc]
    private var streams: [BandSensor: Stream] = [:]
    private var pending: BandSensor?
    private var tick: TimeInterval?
    private var lastRequest: TimeInterval?
    private(set) var reconnects: Int
    private var missing = Set<BandSensor>()
    private var inspection = Set<BandSensor>()
    private(set) var generation: UInt64 = 0
    private(set) var health: SensorHealth?

    init(reconnects: Int = 0) {
        self.reconnects = reconnects
    }

    mutating func start(at now: TimeInterval) -> UInt64 {
        stop()
        for sensor in Self.sensors { streams[sensor, default: Stream()].observe(at: now) }
        tick = now
        return generation
    }

    mutating func stop() {
        generation &+= 1
        tick = nil
        pending = nil
        lastRequest = nil
    }

    mutating func receive(_ sensor: BandSensor, at now: TimeInterval, generation: UInt64, valid: Bool = true) {
        guard generation == self.generation, tick != nil, var stream = streams[sensor] else { return }
        stream.activity = now
        let stable = valid && stream.receiveValid(at: now)
        if stable {
            stream.consecutive = 0
        }
        streams[sensor] = stream
        guard stable else { return }
        inspection.remove(sensor)
        if reconnects > 0 && Self.sensors.allSatisfy({ sensor in
            guard let other = streams[sensor], let start = other.stableSince, let last = other.lastValid else { return false }
            return last - start >= 10 && floor(now) - floor(last) <= 1
        }) { reconnects = 0 }
        if missing.remove(sensor) != nil { publish() }
    }

    mutating func writeCompleted(_ sensor: BandSensor) {
        if pending == sensor { pending = nil }
    }

    mutating func due(at now: TimeInterval, generation: UInt64) -> [BandSensor] {
        guard generation == self.generation, let previousTick = tick else { return [] }
        tick = now
        if now - previousTick > 2.5 {
            for sensor in Self.sensors { streams[sensor]?.observe(at: now) }
            return []
        }
        let silent = Self.sensors.filter { now - streams[$0]!.activity >= 5 }
        if reconnects == 2 && Self.sensors.allSatisfy({ now - streams[$0]!.activity >= 15 }) {
            inspectOffline()
            return []
        }
        if silent.count < Self.sensors.count {
            for sensor in silent {
                let stream = streams[sensor]!
                let exhausted = stream.consecutive >= 2 || stream.lifetime >= 6
                let settled = now - (stream.requested ?? stream.activity) >= 5
                let stalled = pending != nil && now - (lastRequest ?? now) >= 15
                if (exhausted && settled) || stalled {
                    inspection.insert(sensor)
                    missing.insert(sensor)
                }
            }
            if !inspection.isEmpty && missing.count < Self.sensors.count { publish() }
        }
        guard pending == nil else { return [] }
        for sensor in silent {
            var stream = streams[sensor]!
            guard !inspection.contains(sensor), stream.consecutive < 2, stream.lifetime < 6,
                  now - (stream.requested ?? stream.activity) >= 5 else { continue }
            stream.consecutive += 1
            stream.lifetime += 1
            stream.requested = now
            streams[sensor] = stream
            pending = sensor
            lastRequest = now
            return [sensor]
        }
        return []
    }

    func shouldReconnect(at now: TimeInterval) -> Bool {
        guard tick != nil, reconnects < 2, Self.sensors.allSatisfy({ now - streams[$0]!.activity >= 15 }) else { return false }
        if reconnects > 0 { return true }
        guard let request = lastRequest, now - request >= 5 else { return false }
        return pending != nil || Self.sensors.allSatisfy { inspection.contains($0) || streams[$0]!.consecutive >= 2 || streams[$0]!.lifetime >= 6 }
    }

    mutating func reserveReconnect() -> Bool {
        guard reconnects < 2 else {
            inspectOffline()
            return false
        }
        reconnects += 1
        for sensor in Self.sensors {
            streams[sensor]?.lastValid = nil
            streams[sensor]?.stableSince = nil
        }
        return true
    }

    private mutating func inspectOffline() {
        inspection = Set(Self.sensors)
        missing = inspection
        publish()
    }

    private mutating func publish() {
        let names = Self.sensors.filter(missing.contains).map { String(describing: $0) }
        let reason = names.isEmpty ? "recovered" : names.count == Self.sensors.count ? "offline" : "partial"
        let attempts = names.isEmpty ? 0 : reconnects > 0 ? reconnects : missing.compactMap { streams[$0]?.consecutive }.max() ?? 0
        guard health?.missing != names || health?.reason != reason || health?.attempts != attempts else { return }
        health = SensorHealth(seq: (health?.seq ?? 0) + 1, missing: names, reason: reason, attempts: attempts)
    }
}
