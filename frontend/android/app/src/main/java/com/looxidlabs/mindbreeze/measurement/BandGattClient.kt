package com.looxidlabs.mindbreeze.measurement

import android.annotation.SuppressLint
import android.bluetooth.*
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.util.UUID

/**
 * LINK BAND 직접 연결. callback 은 연결 세대(gen)로 fencing 되어, 재연결 후 도착한 구 콜백은 무시된다.
 * descriptor write 는 하나씩 직렬화한다.
 */
@SuppressLint("MissingPermission")
class BandGattClient(
    private val ctx: Context,
    engine: MeasurementEngine?,
    val address: String,
    onState: (MeasurementState) -> Unit,
) {
    // SDD-293: engine 이 null 이면 보류(hold) 모드 — 연결·MTU·서비스 발견까지만 하고 구독(CCCD)은 하지 않는다.
    // attach(engine) 이 오면 같은 링크에서 재연결 없이 구독을 시작한다.
    @Volatile private var eng: MeasurementEngine? = engine
    @Volatile private var onState: (MeasurementState) -> Unit = onState
    private val linkFence = InstanceFence()
    @Volatile private var engGen = 0L
    /** 보류 모드에서 서비스 발견까지 끝나 구독만 남은 상태 */
    @Volatile var holdReady = false
        private set
    @Volatile var onHoldReady: (() -> Unit)? = null
    private val TAG = "MBMeas"
    private val handler = Handler(Looper.getMainLooper())
    private var gatt: BluetoothGatt? = null
    private var gen = 0L
    @Volatile private var linkGen = 0L
    // SDD-331: 끊긴 직후 120초 빠른 재시도(2~3초·시도당 10초) → 느린 백오프 + 스캔 복귀
    private val policy = BandReconnectPolicy()
    private var cancelScan: (() -> Unit)? = null
    @Volatile private var stopped = false
    private val pending = ArrayList<BluetoothGattCharacteristic>()
    private var sequencer: SubscribeSequencer? = null
    private val recovery = SensorRecovery()
    internal fun sensorHealth() = if (stopped || eng == null) null else recovery.health
    private var repairPending: UUID? = null
    private var queuedReconnect: Runnable? = null
    private var watchdog = newWatchdog(0L)

    private fun newWatchdog(generation: Long) = LinkWatchdog(
        post = { delay, fn -> val r = Runnable { fn() }; handler.postDelayed(r, delay); { handler.removeCallbacks(r) } },
        now = { android.os.SystemClock.elapsedRealtime() },
        onTimeout = { reason ->
            if (!stopped && linkFence.isCurrent(generation)) onLinkTimeout(generation, reason)
        },
    )

    private val targets = listOf(
        Triple(Sensor.EEG, UUID.fromString(BandUuids.EEG_SERVICE), UUID.fromString(BandUuids.EEG_CHAR)),
        Triple(Sensor.PPG, UUID.fromString(BandUuids.PPG_SERVICE), UUID.fromString(BandUuids.PPG_CHAR)),
        Triple(Sensor.ACC, UUID.fromString(BandUuids.ACC_SERVICE), UUID.fromString(BandUuids.ACC_CHAR)),
    )

    fun start() { stopped = false; handler.post { if (gen == 0L) connect() } }

    /** SDD-331: '다시 연결'/'깨웠어요' — 빠른 재시도 창을 다시 열고 지금 바로 새로 연결한다(보류 중·정지 상태는 무시). */
    fun reconnectNow(result: (Boolean) -> Unit = {}) {
        handler.post {
            // 예약된 한 번만 앞당긴다. 구독 중인 링크와 소진된 예산을 건드리지 않는다.
            val retry = queuedReconnect
            if (stopped || eng == null || gatt != null || retry == null) {
                result(false)
                return@post
            }
            handler.removeCallbacks(retry)
            retry.run()
            result(true)
        }
    }

    /** SDD-293: 보류 링크에 측정 엔진을 붙인다. 이미 서비스 발견이 끝났으면 재연결 없이 곧바로 구독한다. */
    fun attach(engine: MeasurementEngine, state: (MeasurementState) -> Unit) {
        handler.post {
            if (stopped) return@post
            onState = state
            eng = engine
            engGen = engine.fence.acquire()
            val g = gatt
            if (holdReady && g != null) { holdReady = false; watchdog.armStage("subscribe", LinkWatchdog.SUBSCRIBE_TIMEOUT_MS); subscribeAll(g, linkGen) }
        }
    }

    fun stop() {
        stopped = true
        if (Looper.myLooper() == handler.looper) closeStopped() else handler.post { closeStopped() }
    }

    private fun closeStopped() {
        queuedReconnect = null
        cancelScan?.invoke()
        recovery.stop()
        sequencer?.stop(); sequencer = null
        watchdog.stop()
        handler.removeCallbacksAndMessages(null)
        eng?.fence?.release(engGen)
        linkFence.release(gen)
        holdReady = false; onHoldReady = null
        gatt?.let { it.disconnect(); it.close() }
        gatt = null
    }

    private fun connect() {
        if (stopped) return
        if (awaitBluetooth { connect() }) return
        sequencer?.stop(); sequencer = null
        watchdog.stop()
        gatt?.close()
        holdReady = false
        gen = linkFence.acquire()
        linkGen = gen
        eng?.let { engGen = it.fence.acquire() }
        val myGen = gen
        repairPending = null
        recovery.stop()
        watchdog = newWatchdog(myGen)
        watchdog.armStage("connect", policy.connectTimeoutMs(android.os.SystemClock.elapsedRealtime()))
        val adapter = (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter
        val dev = adapter.getRemoteDevice(address)
        gatt = dev.connectGatt(ctx, false, callback(myGen), BluetoothDevice.TRANSPORT_LE)
    }

    /** 워치독 타임아웃: 현재 세대일 때만 링크를 닫고 기존 재연결 경로(백오프·gen fence)를 탄다. */
    private fun onLinkTimeout(timeoutGen: Long, reason: String) {
        if (stopped || !linkFence.release(timeoutGen)) return
        recovery.stop()
        Log.w(TAG, "link watchdog: $reason — reconnect")
        watchdog.stop()
        sequencer?.stop(); sequencer = null
        gatt?.let { it.disconnect(); it.close() }
        gatt = null
        scheduleReconnect()
    }

    private fun scheduleReconnect() {
        if (stopped) return
        onState(MeasurementState.RECONNECTING)
        if (awaitBluetooth { scheduleReconnect() }) return
        if (eng != null && !recovery.reserveReconnect()) return
        eng?.counters?.reconnected()
        val now = android.os.SystemClock.elapsedRealtime()
        if (!policy.windowOpen) policy.startWindow(now) // 첫 끊김 — 창 시작
        policy.noteFailure()
        val delay = policy.nextDelayMs(now)
        val retry = Runnable {
            queuedReconnect = null
            if (!stopped) {
                if (policy.shouldScan(android.os.SystemClock.elapsedRealtime())) scanThenConnect() else connect()
            }
        }
        queuedReconnect = retry
        handler.postDelayed(retry, delay)
    }

    /** 전원·권한 복귀 대기는 밴드 장애 시도에 포함하지 않는다. */
    private fun awaitBluetooth(resume: () -> Unit): Boolean {
        val adapter = (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter
        val available = try { adapter?.isEnabled == true } catch (_: SecurityException) { false }
        if (!available) handler.postDelayed({ if (!stopped) resume() }, 5000)
        return !available
    }

    /** SDD-331: 직접 연결이 연속 실패하면 서비스 UUID 로 스캔해 같은 밴드(같은 주소)가 광고하는지 본다. 보이든 말든 6초 뒤 연결을 시도한다. */
    private fun scanThenConnect() {
        val scanner = (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter?.bluetoothLeScanner
        if (cancelScan != null) return
        if (scanner == null) { connect(); return }
        var finished = false
        val finish: () -> Unit = {
            if (!finished) { cancelScan?.invoke(); if (!stopped) connect() }
        }
        val cb = object : android.bluetooth.le.ScanCallback() {
            override fun onScanResult(callbackType: Int, result: android.bluetooth.le.ScanResult) {
                if (result.device.address.equals(address, ignoreCase = true)) {
                    Log.i(TAG, "scan: band re-discovered $address")
                    handler.post(finish)
                }
            }
            override fun onScanFailed(errorCode: Int) { handler.post(finish) }
        }
        val filter = android.bluetooth.le.ScanFilter.Builder().setServiceUuid(android.os.ParcelUuid(UUID.fromString(BandUuids.EEG_SERVICE))).build()
        val settings = android.bluetooth.le.ScanSettings.Builder().setScanMode(android.bluetooth.le.ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        cancelScan = {
            finished = true
            cancelScan = null
            try { scanner.stopScan(cb) } catch (_: Exception) {}
        }
        try { scanner.startScan(listOf(filter), settings, cb) } catch (e: Exception) { cancelScan?.invoke(); connect(); return }
        handler.postDelayed(finish, 6_000L)
    }

    private fun callback(myGen: Long) = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            handler.post {
                if (!linkFence.isCurrent(myGen) || stopped) { g.close(); return@post }
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                    watchdog.armStage("mtu", LinkWatchdog.MTU_TIMEOUT_MS)
                    // requestMtu 가 거절(false)되면 onMtuChanged 가 오지 않는다 → 서비스 발견으로 바로 진행한다.
                    if (!g.requestMtu(247)) { Log.w(TAG, "requestMtu rejected — discoverServices"); startDiscovery(g, myGen) }
                } else {
                    linkFence.release(myGen)
                    recovery.stop()
                    sequencer?.stop()
                    watchdog.stop()
                    g.close()
                    if (gatt === g) gatt = null
                    scheduleReconnect()
                }
            }
        }

        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) {
            handler.post {
                if (stopped || !linkFence.isCurrent(myGen)) return@post
                Log.i(TAG, "mtu changed mtu=$mtu status=$status")  // status 실패여도 기본 MTU 로 진행한다
                startDiscovery(g, myGen)
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            handler.post {
                if (stopped || !linkFence.isCurrent(myGen)) return@post
                watchdog.stageDone()
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    Log.w(TAG, "services discovery failed status=$status")
                    onLinkTimeout(myGen, "discover_status:$status")
                    return@post
                }
                pending.clear()
                for ((_, s, c) in targets) {
                    g.getService(s)?.getCharacteristic(c)?.let { pending.add(it) }
                }
                Log.i(TAG, "services discovered: ${pending.size}/${targets.size} characteristics")
                if (pending.size < targets.size) { onLinkTimeout(myGen, "missing_characteristics"); return@post }
                if (eng == null) {
                    // SDD-293: 보류 — 서비스 발견까지 마쳤다. 구독은 attach 때. 워치독은 끈다(수신이 없어도 정상).
                    watchdog.stageDone(); holdReady = true; policy.reset()
                    Log.i(TAG, "hold ready (구독 대기)")
                    onHoldReady?.invoke()
                    return@post
                }
                watchdog.armStage("subscribe", LinkWatchdog.SUBSCRIBE_TIMEOUT_MS)
                subscribeAll(g, myGen)
            }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, d: BluetoothGattDescriptor, status: Int) {
            handler.post {
                if (stopped || !linkFence.isCurrent(myGen)) return@post
                Log.i(TAG, "cccd written ${d.characteristic.uuid} status=$status")
                if (repairPending == d.characteristic.uuid) {
                    repairPending = null
                    return@post
                }
                sequencer?.onWritten(status == BluetoothGatt.GATT_SUCCESS)
            }
        }

        @Deprecated("API 33 미만 호환")
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic) {
            @Suppress("DEPRECATION") dispatch(myGen, c, c.value ?: return)
        }

        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray) {
            dispatch(myGen, c, value)
        }
    }

    /**
     * EEG→PPG→ACC CCCD 를 하나씩 쓴다. 이전 구현은 writeDescriptor 반환값(false=GATT 바쁨)을 무시해 EEG 만 붙고 큐가 멈췄다.
     * 거절은 재시도, 무응답은 워치독으로 끊어 재연결 경로(gen fencing)를 탄다.
     */
    private fun subscribeAll(g: BluetoothGatt, myGen: Long) {
        sequencer?.stop()
        val chars = ArrayList(pending)
        sequencer = SubscribeSequencer(
            count = chars.size,
            write = { i -> writeCccd(g, chars[i]) },
            post = { delay, fn -> val r = Runnable { if (linkFence.isCurrent(myGen)) fn() }; handler.postDelayed(r, delay); { handler.removeCallbacks(r) } },
            onDone = {
                policy.reset()
                watchdog.stageDone()
                recovery.begin(myGen, android.os.SystemClock.elapsedRealtime())
                scheduleSensorCheck(g, myGen)
                onState(MeasurementState.CAPTURING)
            },
            onFail = { reason -> Log.w(TAG, "subscribe failed: $reason"); if (linkFence.isCurrent(myGen)) g.disconnect() },
        ).also { it.start() }
    }

    private fun scheduleSensorCheck(g: BluetoothGatt, generation: Long) {
        handler.postDelayed({
            if (stopped || !linkFence.isCurrent(generation)) return@postDelayed
            val now = android.os.SystemClock.elapsedRealtime()
            // 절전에서 깨어난 직후에는 대기 중인 알림을 먼저 처리한다.
            recovery.next(generation, now, repairPending != null)?.let { sensor ->
                val uuid = targets.first { it.first == sensor }.third
                val characteristic = pending.first { it.uuid == uuid }
                if (!stopped && recovery.isQuiet(generation, sensor, now) && writeCccd(g, characteristic)) {
                    repairPending = uuid
                }
            }
            val reconnect = synchronized(recovery) {
                if (!stopped && recovery.shouldReconnect(generation, now, repairPending != null)) {
                    recovery.stop()
                    true
                } else false
            }
            if (reconnect) {
                onLinkTimeout(generation, "sensor_offline")
                return@postDelayed
            }
            scheduleSensorCheck(g, generation)
        }, LinkWatchdog.CHECK_INTERVAL_MS)
    }

    /** onMtuChanged / requestMtu 거절 / 둘 다 안 오는 경우(워치독)에서 서비스 발견을 정확히 한 번 시작한다. */
    private fun startDiscovery(g: BluetoothGatt, myGen: Long) {
        watchdog.armStage("discover", LinkWatchdog.DISCOVER_TIMEOUT_MS)
        if (!g.discoverServices()) { Log.w(TAG, "discoverServices rejected"); onLinkTimeout(myGen, "discover_rejected") }
    }

    private fun writeCccd(g: BluetoothGatt, c: BluetoothGattCharacteristic): Boolean {
        if (!g.setCharacteristicNotification(c, true)) return false
        val cccd = c.getDescriptor(UUID.fromString(BandUuids.CCCD)) ?: return false
        val ok = if (Build.VERSION.SDK_INT >= 33) g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == BluetoothStatusCodes.SUCCESS
        else { @Suppress("DEPRECATION") cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE; @Suppress("DEPRECATION") g.writeDescriptor(cccd) }
        Log.i(TAG, "cccd write ${c.uuid} accepted=$ok")
        return ok
    }

    private fun dispatch(myGen: Long, c: BluetoothGattCharacteristic, bytes: ByteArray) {
        val sensor = when (c.uuid.toString()) {
            BandUuids.EEG_CHAR -> Sensor.EEG
            BandUuids.PPG_CHAR -> Sensor.PPG
            BandUuids.ACC_CHAR -> Sensor.ACC
            else -> return
        }
        // 엔진의 journal·파싱은 BLE 콜백 스레드에 유지한다.
        val engine = eng ?: return
        val engineGeneration = engGen
        if (stopped || !linkFence.isCurrent(myGen)) return
        val receivedAt = android.os.SystemClock.elapsedRealtime()
        if (bytes.isNotEmpty()) recovery.receive(myGen, sensor, receivedAt, bytes.size >= 4 + sensor.sampleBytes)
        engine.onNotification(engineGeneration, sensor, bytes.copyOf())
        MeasurementManager.ensureWake(ctx)
    }
}
