import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        // 루트는 Main.storyboard 의 초기 뷰컨트롤러(MBBridgeViewController)여야 한다. 앱 로컬 플러그인(NativeMeasurement·
        // NativeAudioRecorder·AppSettings)은 MBBridgeViewController.capacitorDidLoad() 에서만 등록되므로
        // 일반 CAPBridgeViewController 를 만들면 세 플러그인이 모두 'not implemented' 가 된다(PR #373 회귀).
        window?.rootViewController = SceneDelegate.makeRootViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    /// 스토리보드 초기 뷰컨트롤러를 쓰고, 클래스가 다르면(스토리보드 변경 등) MBBridgeViewController 로 보정한다.
    static func makeRootViewController() -> UIViewController {
        if let vc = UIStoryboard(name: "Main", bundle: nil).instantiateInitialViewController(), vc is MBBridgeViewController { return vc }
        return MBBridgeViewController()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
