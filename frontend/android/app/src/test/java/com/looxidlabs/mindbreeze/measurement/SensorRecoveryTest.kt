package com.looxidlabs.mindbreeze.measurement

import org.junit.Assert.*
import org.junit.Test

class SensorRecoveryTest {
    @Test fun stalledWriteCannotOverlapOrDisconnectAnActiveSensor() {
        val watch = SensorRecovery()
        watch.begin(1, 0)
        var pending = false
        for (second in 1..90) {
            val now = second * 1000L
            watch.receive(1, Sensor.EEG, now)
            watch.receive(1, Sensor.PPG, now)
            val action = watch.next(1, now, pending)
            if (second == 5) { assertEquals(Sensor.ACC, action); pending = true }
            else assertNull(action)
            assertFalse(watch.shouldReconnect(1, now, pending))
        }
        assertEquals(listOf(Sensor.ACC), watch.health?.missing)
        assertEquals(1, watch.health?.attempts)
    }

    @Test fun recentTransportPreventsDisconnectEvenWithoutValidSamples() {
        val watch = SensorRecovery()
        watch.begin(1, 0)
        for (second in 1..16) watch.next(1, second * 1000L)
        watch.receive(1, Sensor.PPG, 17000, valid = false)
        assertFalse(watch.shouldReconnect(1, 17000, false))
    }
    @Test fun physicalDisconnectAndTimeoutShareBudgetUntilStableData() {
        val watch = SensorRecovery()
        assertTrue(watch.reserveReconnect())
        watch.begin(2, 0)
        watch.receive(2, Sensor.EEG, 1000)
        watch.stop()
        assertTrue(watch.reserveReconnect())
        watch.stop()
        assertFalse(watch.reserveReconnect())
        assertEquals("offline", watch.health?.reason)
        assertEquals(2, watch.health?.attempts)
    }

    @Test fun allPartialAndHealthyCombinationsProtectActiveSensorsForNinetyMinutes() {
        for (mask in 1..7) for (initial in listOf(true, false)) {
            val watch = SensorRecovery()
            watch.begin(1, 0)
            val writes = IntArray(3)
            val active = Sensor.values().filter { mask and (1 shl it.ordinal) != 0 }
            for (second in 1..5400) {
                val now = second * 1000L
                for (sensor in Sensor.values()) {
                    if (sensor in active || (!initial && second <= 40)) watch.receive(1, sensor, now)
                }
                watch.next(1, now)?.let { writes[it.ordinal]++ }
                assertFalse(watch.shouldReconnect(1, now, false))
            }
            Sensor.values().forEach { assertEquals(if (it in active) 0 else 2, writes[it.ordinal]) }
        }
    }
    @Test fun ninetyMinutesOfSilenceAcrossSuccessfulConnectionsStopsAfterTwo() {
        val watch = SensorRecovery()
        var gen = 1L
        watch.begin(gen, 0)
        val retries = mutableListOf<Long>()
        for (second in 1..5400) {
            val now = second * 1000L
            watch.next(gen, now)
            if (watch.shouldReconnect(gen, now, false) && watch.reserveReconnect()) {
                retries.add(now)
                watch.begin(++gen, now)
            }
        }
        assertEquals(2, retries.size)
        assertTrue(retries.first() >= 15000 && retries.last() - retries.first() >= 15000)
        assertEquals("offline", watch.health?.reason)
    }
    @Test fun lateCheckRequiresFreshObservation() {
        val watch = SensorRecovery()
        watch.begin(1, 0)
        assertNull(watch.next(1, 16000))
    }
    @Test fun eachSilentSensorGetsOnlyTwoAttemptsEvenAfterReconnect() {
        for (missing in Sensor.values()) for (initial in listOf(true, false)) {
            val watch = SensorRecovery()
            watch.begin(1, 0)
            if (!initial) watch.receive(1, missing, 1000)
            var repairs = 0
            for (second in 1..5400) {
                val now = second * 1000L
                val gen = if (second < 8) 1L else 2L
                if (second == 8) watch.begin(gen, now)
                for (sensor in Sensor.values().filter { it != missing }) watch.receive(gen, sensor, now)
                watch.receive(0, missing, now)
                watch.next(gen, now)?.let { assertEquals(missing, it); repairs++ }
                assertFalse(watch.shouldReconnect(gen, now, false))
            }
            assertEquals(2, repairs)
            assertEquals(listOf(missing), watch.health?.missing)
            for (second in 5401..5411) {
                Sensor.values().forEach { watch.receive(2, it, second * 1000L) }
                watch.next(2, second * 1000L)
                assertEquals(if (second == 5411) "recovered" else "partial", watch.health?.reason)
            }
            watch.stop()
            assertNull(watch.next(2, 60000))
        }
    }

    @Test fun holdStopAndOldGenerationCannotStartRepair() {
        val watch = SensorRecovery()
        assertNull(watch.next(1, 60000))
        watch.begin(2, 10000)
        watch.receive(1, Sensor.EEG, 15000)
        assertNull(watch.next(1, 15000))
        for (second in 11..14) assertNull(watch.next(2, second * 1000L))
        assertNull(watch.next(2, 14999))
        assertEquals(Sensor.EEG, watch.next(2, 15000))
        watch.stop()
        watch.receive(2, Sensor.PPG, 20000)
        assertNull(watch.next(2, 30000))
    }

    @Test fun healthyStreamsStayUntouchedAndRecoveredStreamCanBeRepairedAgain() {
        val watch = SensorRecovery()
        watch.begin(1, 0)
        for (second in 1..40) {
            val now = second * 1000L
            Sensor.values().forEach { watch.receive(1, it, now) }
            assertNull(watch.next(1, now))
        }
        for (second in 41..60) {
            val now = second * 1000L
            watch.receive(1, Sensor.EEG, now)
            watch.receive(1, Sensor.PPG, now)
            if (now == 55000L) watch.receive(1, Sensor.ACC, now)
            assertEquals(if (second in listOf(45, 50, 60)) Sensor.ACC else null, watch.next(1, now))
        }
    }
}
