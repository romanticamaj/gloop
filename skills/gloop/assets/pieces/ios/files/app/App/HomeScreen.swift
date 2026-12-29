import Domain
import SwiftUI

/// The one screen of the skeleton. It shows the three things the harness has to be able to control:
/// the injected "today", a value from a pure function, and the answer of the backend the build points at.
struct HomeScreen: View {
    let config: LaunchConfig
    @State private var backend = BackendState.idle

    private var today: String { config.effectiveToday(now: Date()) }

    var body: some View {
        VStack(spacing: 16) {
            Text("{{APP_NAME}}")
                .font(.largeTitle)
                .accessibilityIdentifier(A11yID.homeTitle)
            Text(today)
                .accessibilityIdentifier(A11yID.homeToday)
            Text(daysLeftText)
                .accessibilityIdentifier(A11yID.homeDaysLeft)
            Text(backend.text)
                .accessibilityIdentifier(A11yID.homeBackend)
        }
        .padding()
        .task { await load() }
    }

    private var daysLeftText: String {
        let year = String(today.prefix(4))
        guard let n = daysBetween(from: today, to: "\(year)-12-31") else { return "-" }
        return "\(n) days left this year"
    }

    private func load() async {
        guard let base = config.dataBase else {
            backend = .notConfigured
            return
        }
        backend = .loading
        var request = URLRequest(url: base.appendingPathComponent("v1/hello"))
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if let scenario = config.fixtureScenario {
            request.setValue(scenario, forHTTPHeaderField: "x-fixture-scenario")
        }
        if let fault = config.fixtureFault {
            request.setValue(fault, forHTTPHeaderField: "x-fixture-fault")
        }
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let body = try? JSONDecoder().decode([String: String].self, from: data)
            if status == 200, let message = body?["message"] {
                backend = .message(message)
            } else {
                backend = .failed(body?["error"] ?? "http_\(status)")
            }
        } catch {
            backend = .failed("unreachable")
        }
    }
}

enum BackendState: Equatable {
    case idle, loading, notConfigured
    case message(String)
    case failed(String)

    var text: String {
        switch self {
        case .idle, .loading: return "loading"
        case .notConfigured: return "no backend configured"
        case .message(let m): return m
        case .failed(let code): return "error: \(code)"
        }
    }
}
