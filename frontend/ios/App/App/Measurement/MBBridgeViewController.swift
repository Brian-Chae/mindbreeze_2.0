import UIKit
import Capacitor

/// Main.storyboard 의 브리지 뷰컨트롤러. 앱 로컬 플러그인(NativeMeasurement)을 등록한다.
class MBBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        // iOS 26부터 웹뷰의 상단 스크롤 효과가 상태바 경계에 띠를 그린다.
        if #available(iOS 26.0, *) {
            bridge?.webView?.scrollView.topEdgeEffect.isHidden = true
        }
        bridge?.registerPluginInstance(NativeMeasurementPlugin())
        bridge?.registerPluginInstance(NativeAudioRecorderPlugin())
        bridge?.registerPluginInstance(AppSettingsPlugin())
        NSLog("[MBBridge] 앱 로컬 플러그인 등록 완료(NativeMeasurement·NativeAudioRecorder·AppSettings)")
    }
}
