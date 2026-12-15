package com.looxidlabs.mindbreeze.measurement

/** 단조 시각 기준. 자동 재연결은 수신 유예만 갱신하고 시도 횟수는 보존한다. */
internal data class SensorHealth(val seq: Long, val missing: List<Sensor>, val reason: String, val attempts: Int)

internal class SensorRecovery {
    private var generation: Long? = null
    private val eligibleAt = LongArray(Sensor.values().size)
    private val attempts = IntArray(Sensor.values().size)
    private val lifetime = IntArray(attempts.size)
    private val arrival = LongArray(attempts.size)
    private val stableSince = LongArray(attempts.size) { -1 }
    private val lastBucket = LongArray(attempts.size) { -2 }
    private var lastCheck = 0L
    private var lastRequest: Long? = null
    private var reconnects = 0
    private var reconnectObservation = false
    private val missing = mutableSetOf<Sensor>()
    @Volatile var health: SensorHealth? = null
        private set

    private fun publish(count: Int) {
        val list = missing.sortedBy { it.ordinal }
        val reason = when (list.size) { 0 -> "recovered"; attempts.size -> "offline"; else -> "partial" }
        val old = health
        if (old?.missing == list && old.attempts == count) return
        health = SensorHealth((old?.seq ?: 0) + 1, list, reason, count)
    }

    @Synchronized fun reserveReconnect(): Boolean {
        if (reconnects == 2) { missing.addAll(Sensor.values()); publish(2); return false }
        reconnects++
        return true
    }

    @Synchronized fun begin(gen: Long, now: Long) {
        generation = gen
        lastCheck = now
        arrival.fill(now)
        stableSince.fill(-1)
        lastBucket.fill(-2)
        reconnectObservation = reconnects > 0
        lastRequest = null
        eligibleAt.fill(now + LinkWatchdog.SILENCE_MS)
    }

    @Synchronized fun receive(gen: Long, sensor: Sensor, now: Long, valid: Boolean = true) {
        if (generation != gen) return
        val i = sensor.ordinal
        if (now < arrival[i]) return
        arrival[i] = now
        eligibleAt[i] = now + LinkWatchdog.SILENCE_MS
        if (!valid) return
        attempts[i] = 0
        val bucket = now / 1000
        if (bucket > lastBucket[i] + 1) stableSince[i] = now
        lastBucket[i] = bucket
        if (now - stableSince[i] >= 10000 && missing.remove(sensor)) {
            publish(if (missing.isEmpty()) 0 else health?.attempts ?: 0)
        }
        if (reconnects > 0 && stableSince.indices.all {
                stableSince[it] >= 0 && now - stableSince[it] >= 10000 && bucket - lastBucket[it] <= 1
            }) {
            reconnects = 0
            reconnectObservation = false
        }
    }

    @Synchronized fun next(gen: Long, now: Long, pending: Boolean = false): Sensor? {
        if (generation != gen) return null
        val delayed = now - lastCheck > 2500
        lastCheck = now
        if (delayed) {
            arrival.fill(now)
            eligibleAt.fill(now + 5000)
            return null
        }
        val quiet = Sensor.values().filter { now - arrival[it.ordinal] >= 5000 }
        if (quiet.size < attempts.size) {
            for (s in quiet) {
                val i = s.ordinal
                if (((attempts[i] >= 2 || lifetime[i] >= 6) && now >= eligibleAt[i]) ||
                    (pending && now - arrival[i] >= 15000 && now - (lastRequest ?: now) >= 15000)) {
                    if (missing.add(s)) publish(attempts[i])
                }
            }
        }
        if (pending) return null
        val sensor = quiet.filter { it !in missing && attempts[it.ordinal] < 2 && lifetime[it.ordinal] < 6 && now >= eligibleAt[it.ordinal] }
            .minByOrNull { eligibleAt[it.ordinal] } ?: return null
        attempts[sensor.ordinal]++
        lifetime[sensor.ordinal]++
        lastRequest = now
        eligibleAt[sensor.ordinal] = now + LinkWatchdog.SILENCE_MS
        return sensor
    }

    @Synchronized fun shouldReconnect(gen: Long, now: Long, pending: Boolean): Boolean {
        if (generation != gen || arrival.any { now - it < 15000 }) return false
        if (!reconnectObservation && (lastRequest == null || now - lastRequest!! < 5000 ||
            (!pending && Sensor.values().any { it !in missing && attempts[it.ordinal] < 2 && lifetime[it.ordinal] < 6 }))) return false
        if (reconnects == 2) { missing.addAll(Sensor.values()); publish(2); return false }
        return true
    }

    @Synchronized fun stop() { generation = null }

    @Synchronized fun isQuiet(gen: Long, sensor: Sensor, now: Long) =
        generation == gen && now - arrival[sensor.ordinal] >= 5000
}
