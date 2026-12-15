package com.looxidlabs.mindbreeze.measurement

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.looxidlabs.mindbreeze.auth.AccessResult
import com.looxidlabs.mindbreeze.auth.NativeAuthCoordinator
import com.looxidlabs.mindbreeze.measurement.bridge.BridgeModel
import com.looxidlabs.mindbreeze.measurement.runtime.BatteryPolicy
import com.looxidlabs.mindbreeze.measurement.runtime.KeystoreFactory
import com.looxidlabs.mindbreeze.measurement.runtime.RuntimeConfig
import com.looxidlabs.mindbreeze.measurement.runtime.SyncCounts
import com.looxidlabs.mindbreeze.measurement.runtime.SyncEmitter
import com.looxidlabs.mindbreeze.measurement.runtime.SyncEventGate
import com.looxidlabs.mindbreeze.measurement.runtime.SyncStatusBoard
import com.looxidlabs.mindbreeze.measurement.bridge.BridgeSequencer
import org.json.JSONObject
import java.util.UUID

/**
 * WebView 는 조회·시작·중지·명령 전달만 한다. 수집·journal·프레임·소켓·업로드는 Service(NativeRuntime) 소유.
 * 이벤트는 foreground 일 때만 1초 배치로 emit 하며 raw 샘플·토큰·서명 URL 은 절대 싣지 않는다.
 * 기능 플래그(setNativeOwnership enabled) 기본 off — off 면 기존 spike/JS 경로 그대로.
 */
@CapacitorPlugin(name = "NativeMeasurement")
class MeasurementPlugin : Plugin() {
    private val ui = Handler(Looper.getMainLooper())
    @Volatile private var foreground = true
    private var emitting = false
    private var lastRequestId: String? = null
    private var lastStart: JSObject? = null

    private val emitTask = object : Runnable {
        override fun run() {
            emitBatch()
            if (emitting) ui.postDelayed(this, 1000)
        }
    }

    override fun handleOnStart() { foreground = true; startEmit(); resumeAll() }

    /** SDD-260 N3·N6: 앱 시작/포그라운드 복귀 때 측정 중이면 즉시 REST 1회, 끊긴 모든 세션 scope 는 지터를 두고 이어 올린다. */
    private fun resumeAll() {
        MeasurementManager.runtime?.resumeUploads()
        com.looxidlabs.mindbreeze.measurement.runtime.ArchiveWorker.scheduleWithJitter(context, 0, 20)
    }

    private var netCb: android.net.ConnectivityManager.NetworkCallback? = null
    override fun load() {
        val cm = context.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as? android.net.ConnectivityManager ?: return
        val cb = object : android.net.ConnectivityManager.NetworkCallback() { override fun onAvailable(network: android.net.Network) { resumeAll() } }
        try { cm.registerDefaultNetworkCallback(cb); netCb = cb } catch (_: Exception) { }
    }
    /** 사용자가 설정 화면에서 돌아오면 배터리 최적화 상태를 다시 읽어 바뀌었을 때만 알린다(읽기만, 변경하지 않음). */
    override fun handleOnResume() {
        val now = BatteryPolicy.read(context)
        val prev = lastBattery
        lastBattery = now.toString()
        if (prev != null && prev != lastBattery) notifyListeners("batteryOptimizationChanged", JSObject(lastBattery))
    }
    private var lastBattery: String? = null
    override fun handleOnStop() { foreground = false }
    override fun handleOnDestroy() {
        emitting = false; ui.removeCallbacks(emitTask)
        netCb?.let { try { (context.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager).unregisterNetworkCallback(it) } catch (_: Exception) { } }
    }

    /**
     * SDD-333: 블루투스 어댑터가 꺼져 있으면 snapshot 의 blocked_reason 을 'bluetooth_off' 로 알린다(회원 화면이 꺼짐 안내를 우선 보이도록).
     * 다른 이유가 이미 있으면 그대로 둔다. 어댑터를 읽지 못하면 원래 값.
     */
    private fun effectiveBlockedReason(current: String?): String? {
        if (current != null) return current
        return try {
            val adapter = (context.getSystemService(android.content.Context.BLUETOOTH_SERVICE) as? android.bluetooth.BluetoothManager)?.adapter
            if (adapter != null && !adapter.isEnabled) "bluetooth_off" else null
        } catch (_: SecurityException) { "bluetooth_permission_denied" }
          catch (_: Exception) { null }
    }

    private fun startEmit() { if (!emitting) { emitting = true; ui.postDelayed(emitTask, 1000) } }

    private fun json(o: JSONObject): JSObject = JSObject(o.toString())

    @PluginMethod
    fun getCapabilities(call: PluginCall) {
        call.resolve(JSObject().apply {
            put("bridge_version", 1); put("platform", "android"); put("os_version", Build.VERSION.RELEASE ?: "")
            put("native_runtime_version", "native-1.0.0"); put("core_version", if (MeasurementCore.available()) "core-1.0.0" else JSONObject.NULL)
            put("live_protocol_versions", org.json.JSONArray().put(2)); put("device_profiles", org.json.JSONArray().put("linkband2-v1"))
            put("background", JSObject().put("capture", "supported").put("live_socket", "supported").put("archive_upload", "supported"))
            put("permissions", JSObject().put("bluetooth", "granted").put("notifications", "granted").put("microphone", "not_required"))
            put("nativeMeasurement", true); put("spike", false)
            put("authCoordinator", 1) // SDD-305: ensureAccess/signOutNative 지원(구 앱엔 없음 → 웹이 기능 탐지로 분기)
            put("rustCore", MeasurementCore.available()); put("nativeEnabled", MeasurementManager.ownership.nativeEnabled)
            put("platform_detail", "android")
            put("foregroundServiceType", "connectedDevice"); put("microphoneRequired", false)
            put("batteryOptimization", BatteryPolicy.read(context).getString("batteryOptimization"))
        })
    }

    @PluginMethod
    fun setNativeOwnership(call: PluginCall) {
        MeasurementManager.ownership.nativeEnabled = call.getBoolean("enabled", false) == true
        call.resolve(JSObject().put("enabled", MeasurementManager.ownership.nativeEnabled))
    }

    /**
     * 인증 인계: 웹이 가진 access/refresh 를 native Keystore 저장소로 옮긴다. 이후 갱신은 native 단일 조정자가 소유하며 값은 어떤 이벤트로도 돌려보내지 않는다.
     * SDD-305: 저장된 쪽이 같은 계정이고 같거나 더 새로우면 무시한다(오래된 JS 복사본이 native 가 회전한 최신 refresh 를 덮어쓰지 못하게).
     * refresh 없이 access 만 와도 받는다(웹이 refresh 복사본을 더는 들고 있지 않을 때).
     */
    @PluginMethod
    fun handoffCredentials(call: PluginCall) {
        val at = call.getString("accessToken"); val rt = call.getString("refreshToken")
        if (at.isNullOrEmpty() && rt.isNullOrEmpty()) { call.reject("credential_missing"); return }
        val r = NativeAuthCoordinator.forStore(KeystoreFactory.tokenStore(context)).adoptIfNewer(at, rt)
        call.resolve(json(BridgeModel.handoffResult(saved = true)).put("adopted", r.adopted).put("generation", r.generation))
    }

    /**
     * SDD-305: WebView 의 모든 refresh 진입점이 거치는 단일 창구. 반환은 access 와 세대뿐 — refresh 토큰은 돌려주지 않는다.
     * status: ok | no_credentials | invalid | transient | account_mismatch.
     */
    @PluginMethod
    fun ensureAccess(call: PluginCall) {
        val apiBase = call.getString("apiBase")
        if (apiBase.isNullOrEmpty()) { call.reject("bad_config"); return }
        val force = call.getBoolean("forceRefresh", false) == true
        val observed = call.getDouble("observedGeneration")?.toLong()
        val account = call.getString("accountId")
        Thread {
            val r = NativeAuthCoordinator.forStore(KeystoreFactory.tokenStore(context)).ensureAccess(apiBase, AUTH_HTTP, account, force, observed)
            call.resolve(when (r) {
                is AccessResult.Ok -> JSObject().put("status", "ok").put("accessToken", r.token).put("generation", r.generation)
                AccessResult.NoCredentials -> JSObject().put("status", "no_credentials")
                AccessResult.Invalid -> JSObject().put("status", "invalid")
                AccessResult.Transient -> JSObject().put("status", "transient")
                AccessResult.AccountMismatch -> JSObject().put("status", "account_mismatch")
            })
        }.start()
    }

    /** SDD-305: 로그아웃·계정 전환. 진행 중이던 갱신 응답은 버려지고 저장소가 비워진다. 서버 폐기는 best-effort. */
    @PluginMethod
    fun signOutNative(call: PluginCall) {
        val apiBase = call.getString("apiBase")
        val coordinator = NativeAuthCoordinator.forStore(KeystoreFactory.tokenStore(context))
        if (apiBase.isNullOrEmpty()) coordinator.signOut() else coordinator.signOutAndRevoke(apiBase, AUTH_HTTP)
        call.resolve(JSObject().put("signedOut", true))
    }

    /**
     * SDD-293: 밴드 단계 완료 직후 보류 인계. 연결·서비스 발견까지 확인되면 accepted=true(구독·스트림 없음).
     * JS 는 이 응답 뒤에 자기 연결을 놓는다 — 같은 링크를 네이티브가 이미 쥐고 있어 끊김이 없다.
     */
    @PluginMethod
    fun adoptBand(call: PluginCall) {
        val address = call.getString("address")
        if (address.isNullOrEmpty()) { call.reject("address_required"); return }
        if (!MeasurementManager.ownership.nativeEnabled) { call.reject("native_ownership_disabled"); return }
        MeasurementManager.holdBand(context, address) { ok -> call.resolve(JSObject().put("accepted", ok).put("band_state", if (ok) "connected" else "connecting")) }
    }

    /**
     * SDD-331: 화면의 '다시 연결'/'깨웠어요'. 수집 중일 때만 — 밴드 링크의 빠른 재시도 창(120초·2~3초 간격)을 다시 열고 즉시 새로 연결한다.
     * iOS `reconnectBand` 와 같은 응답({accepted, band_state}). 수집 전·밴드 없음은 not_active.
     */
    @PluginMethod
    fun reconnectBand(call: PluginCall) {
        val band = MeasurementManager.activeBand
        if (MeasurementManager.engine == null || band == null) { call.reject("not_active", "not_active"); return }
        band.reconnectNow { accepted ->
            val state = if (MeasurementManager.state == MeasurementState.CAPTURING) "connected" else "reconnecting"
            call.resolve(JSObject().put("accepted", accepted).put("band_state", state))
        }
    }

    /** SDD-293: 보류 해제(클래스 시작 없이 대기실을 떠남). 수집 중이면 무시하고 정지는 stopMeasurement 가 한다. */
    @PluginMethod
    fun releaseBand(call: PluginCall) {
        val collecting = MeasurementManager.engine != null
        if (!collecting) MeasurementManager.releaseHeldBand()
        call.resolve(JSObject().put("accepted", !collecting))
    }

    @PluginMethod
    fun startMeasurement(call: PluginCall) {
        val synthetic = call.getBoolean("synthetic", false) == true
        val address = call.getString("address")
        val sessionId = call.getString("sessionId")
        if (sessionId != null) {
            // v2 native 파이프라인 — 기능 플래그 on 일 때만. 같은 requestId 재호출은 멱등(새 수집을 시작하지 않는다).
            if (!MeasurementManager.ownership.nativeEnabled) { call.reject("native_ownership_disabled"); return }
            val requestId = call.getString("requestId")
            val st = MeasurementManager.state
            if (requestId != null && requestId == lastRequestId && st != MeasurementState.CLOSED && st != MeasurementState.IDLE) {
                call.resolve(JSObject(((lastStart ?: JSObject()).toString())).put("idempotentReplay", true)); return
            }
            val apiBase = call.getString("apiBase"); val socketBase = call.getString("socketBase")
            if (apiBase.isNullOrEmpty() || socketBase.isNullOrEmpty()) { call.reject("bad_config"); return }
            if (address == null && !synthetic) { call.reject("address_required"); return }
            val cfg = RuntimeConfig(sessionId, apiBase, socketBase, address, call.getString("instanceId") ?: UUID.randomUUID().toString(), true,
                modelParams = call.getString("modelParams"), modelVersion = call.getString("modelVersion"))
            MeasurementService.startNative(context, cfg, synthetic)
            lastRequestId = requestId
            val res = JSObject().put("managerId", UUID.randomUUID().toString()).put("streamId", JSONObject.NULL).put("ownerGeneration", JSONObject.NULL)
                .put("managerGeneration", "1").put("state", "ARMING").put("idempotentReplay", false)
            lastStart = res; startEmit(); call.resolve(res); return
        }
        // 기존 spike 경로(sessionId 없음): 합성은 플래그 없이도 허용(기존 동작 유지)
        if (!synthetic && !MeasurementManager.ownership.nativeEnabled) { call.reject("native_ownership_disabled"); return }
        if (address == null && !synthetic) { call.reject("address_required"); return }
        MeasurementService.start(context, address, synthetic)
        call.resolve(JSObject().put("requested", true))
    }

    @PluginMethod
    fun stopMeasurement(call: PluginCall) {
        MeasurementService.stop(context)
        call.resolve(JSObject().put("seal_started", true).put("state", "SEALING").put("note", "seal_started_is_not_archive_complete").put("requested", true))
    }

    @PluginMethod
    fun dispatchLiveCommand(call: PluginCall) {
        val rt = MeasurementManager.runtime
        if (rt == null) { call.reject("not_running"); return }
        val cmd = JSONObject(call.data.toString())
        val id = cmd.optString("command_id").ifEmpty { null }
        if (id == null) { call.reject("command_id_required"); return }
        rt.sched.post { rt.live.dispatch(cmd) }
        call.resolve(JSObject().put("command_id", id).put("accepted_for_send", true).put("queued_at_native_ms", System.currentTimeMillis()))
    }

    @PluginMethod
    fun getMeasurementSnapshot(call: PluginCall) {
        val rt = MeasurementManager.runtime
        val o = JSObject()
        for ((k, v) in MeasurementManager.snapshotMap()) {
            when (v) {
                null -> o.put(k, JSObject.NULL)
                is Boolean -> o.put(k, v)
                is Long -> o.put(k, v)
                is Double -> o.put(k, v)
                is String -> o.put(k, v)
                else -> o.put(k, v.toString())
            }
        }
        // 계약 MeasurementSnapshot(bridge) 밖의 진단 필드: 배터리 최적화 상태·live 격리 수(T01 계약 반영 전까지 최상위에 둔다)
        o.put("batteryOptimization", json(BatteryPolicy.read(context)))
        if (rt != null) o.put("liveQuarantined", rt.box.quarantined())
        if (rt != null) o.put("uploadCounts", json(rt.uploadCounts()))
        if (rt != null) o.put("bridge", json(BridgeModel.snapshot(rt.inputs(MeasurementManager.state.name, effectiveBlockedReason(MeasurementManager.blockedReason)))))
        call.resolve(o)
    }

    /**
     * 기기 시트 원시 파형 미리보기(시트가 열려 있을 때만 JS 가 1초 폴링). 입력 {seconds?, points?}.
     * 결과는 {eegFp1, eegFp2, ppgRed, ppgIr} 숫자 배열뿐 — 토큰·원문 바이트·URL 은 싣지 않는다. 측정 중이 아니면 빈 배열.
     */
    @PluginMethod
    fun getRawPreview(call: PluginCall) {
        val points = (call.getInt("points") ?: 120).coerceIn(2, 1000)
        val p = MeasurementManager.engine?.rawPreview(points)
        fun arr(l: List<Double>?) = org.json.JSONArray().also { a -> l?.forEach { a.put(it) } }
        call.resolve(JSObject().put("eegFp1", arr(p?.eegFp1)).put("eegFp2", arr(p?.eegFp2)).put("ppgRed", arr(p?.ppgRed)).put("ppgIr", arr(p?.ppgIr)))
    }

    /** 배터리 최적화 상태 읽기(측정 시작 전 안내용). {batteryOptimization: exempt|optimized|restricted|unknown, backgroundRestricted, vendorPolicy, settingsTargets} */
    @PluginMethod
    fun getBatteryOptimization(call: PluginCall) {
        val s = BatteryPolicy.read(context); lastBattery = s.toString()
        call.resolve(json(s))
    }

    /**
     * 사용자가 직접 "제한 없음"을 고르도록 설정 화면을 연다. 예외를 자동으로 걸지 않으며 직접 요청 다이얼로그(REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)도 쓰지 않는다.
     * 입력 {target?: "app_details"|"battery_optimization_list"}, 결과 {opened, target}.
     */
    @PluginMethod
    fun openBatteryOptimizationSettings(call: PluginCall) {
        val host: android.content.Context = activity ?: context
        for (t in BatteryPolicy.settingsTargets(call.getString("target"))) {
            val i = Intent(t.action)
            if (t.withPackageUri) i.data = Uri.parse("package:" + context.packageName)
            if (host !is Activity) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try { host.startActivity(i); call.resolve(JSObject().put("opened", true).put("target", t.id)); return }
            catch (_: ActivityNotFoundException) { } catch (_: SecurityException) { }
        }
        call.resolve(JSObject().put("opened", false).put("target", JSObject.NULL))
    }

    private val syncSeq = BridgeSequencer(System.currentTimeMillis() / 1000)
    private val syncEmitter = SyncEmitter(SyncStatusBoard.global, SyncEventGate(2000)) { name, payload ->
        val rt = MeasurementManager.runtime
        val gen = rt?.sequencer?.managerGeneration ?: syncSeq.managerGeneration
        val seq = rt?.sequencer?.next() ?: syncSeq.next()
        notifyListeners(name, JSObject(BridgeModel.event(name, gen, seq, System.currentTimeMillis(), payload).toString()))
    }

    /** SDD-260: feature.counts · archive.counts · reconcile.state — 변경 즉시, 아니면 2초마다. 화면 표시용(저장 판정에 쓰지 않는다). */
    private fun emitSync() {
        val rt = MeasurementManager.runtime
        val live = rt?.let {
            val u = it.uploadCounts()
            SyncCounts.of(u.optInt("feature_pending"), u.optLong("feature_acked"), u.optLong("feature_quarantined"), it.queue.counts(), it.queue.signalCounts())
        }
        syncEmitter.emit(rt?.cfg?.sessionId, live, System.currentTimeMillis())
    }

    /** foreground 에서만: commandAck → liveStateUpdated → measurementUpdated(전체 snapshot) → archiveStatus 순 batch emit. raw 전량은 보내지 않는다. */
    private fun emitBatch() {
        if (!foreground) return
        emitSync()
        val rt = MeasurementManager.runtime ?: return
        val now = System.currentTimeMillis()
        val gen = rt.sequencer.managerGeneration
        fun send(name: String, payload: JSONObject) {
            notifyListeners(name, JSObject(BridgeModel.event(name, gen, rt.sequencer.next(), now, payload).toString()))
        }
        val st = MeasurementManager.state.name; val br = effectiveBlockedReason(MeasurementManager.blockedReason)
        val acks = ArrayList<JSONObject>(); rt.live.acks.drainTo(acks)
        for (a in acks) send("commandAck", a)
        val evs = ArrayList<JSONObject>(); rt.live.events.drainTo(evs)
        for (e in evs) if (e.has("event_id")) send("liveStateUpdated", BridgeModel.liveStatePayload(rt.cfg.sessionId, e))
        val inputs = rt.inputs(st, br)
        send("measurementUpdated", BridgeModel.snapshot(inputs))
        send("archiveStatus", BridgeModel.archiveStatusPayload(rt.cfg.sessionId, BridgeModel.queue(inputs), null,
            rt.lastArchiveStage?.takeIf { it in setOf("presign", "put", "verify") }, rt.lastArchiveCode))
    }

    private companion object {
        val AUTH_HTTP: okhttp3.OkHttpClient = okhttp3.OkHttpClient.Builder().callTimeout(15, java.util.concurrent.TimeUnit.SECONDS).build()
    }
}
