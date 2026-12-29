import Domain
import SwiftUI

@main
struct AppMain: App {
    private let config: LaunchConfig

    init() {
        #if DEBUG
        let debug = true
        #else
        let debug = false
        #endif
        // Release builds ignore every launch argument: LaunchConfig.resolve returns production values.
        config = LaunchConfig.current(debug: debug)
        if config.reset { AppState.reset() }
    }

    var body: some Scene {
        WindowGroup {
            HomeScreen(config: config)
                .preferredColorScheme(config.colorScheme.map { $0 == "dark" ? .dark : .light })
        }
    }
}

/// Everything the app persists. `-<PREFIX>_RESET YES` wipes it so each UI test starts from a fresh install.
/// When you add a store (files, keychain, database), clear it here too.
enum AppState {
    static func reset() {
        if let id = Bundle.main.bundleIdentifier {
            UserDefaults.standard.removePersistentDomain(forName: id)
        }
        URLCache.shared.removeAllCachedResponses()
    }
}
