import Foundation

/// Test hooks, parsed in one pure function so they can be unit tested.
/// Debug builds read launch arguments; Release builds get production values whatever is passed.
///
///     -<PREFIX>_RESET YES             wipe persisted state before the first screen
///     -<PREFIX>_TODAY 2026-01-15      the date the app believes it is
///     -<PREFIX>_DATA_BASE <url>       backend base URL (the fixture server in UI tests)
///     -<PREFIX>_COLOR_SCHEME dark     light | dark
///     -<PREFIX>_FIXTURE_SCENARIO <n>  sent as the x-fixture-scenario request header
///     -<PREFIX>_FIXTURE_FAULT <code>  sent as the x-fixture-fault request header
///
/// Add a hook here (and in Android's LaunchConfig.kt, same name) whenever a test needs to pin something that
/// would otherwise vary: a random seed, a location, a signed-in user, a push payload.
public struct LaunchConfig: Sendable, Equatable {
    /// Production backend. nil until the product has one.
    public static let production: URL? = nil

    public var dataBase: URL?
    public var today: String?
    public var reset: Bool
    public var colorScheme: String?
    public var fixtureScenario: String?
    public var fixtureFault: String?

    public init(dataBase: URL? = nil, today: String? = nil, reset: Bool = false, colorScheme: String? = nil,
                fixtureScenario: String? = nil, fixtureFault: String? = nil) {
        self.dataBase = dataBase
        self.today = today
        self.reset = reset
        self.colorScheme = colorScheme
        self.fixtureScenario = fixtureScenario
        self.fixtureFault = fixtureFault
    }

    public static let names = ["RESET", "TODAY", "DATA_BASE", "COLOR_SCHEME", "FIXTURE_SCENARIO", "FIXTURE_FAULT"]
    public static func key(_ name: String) -> String { "\(AppNamespace.arg)_\(name)" }

    /// `arguments` maps full keys (`<PREFIX>_TODAY`) to values.
    public static func resolve(arguments: [String: String], debug: Bool) -> LaunchConfig {
        guard debug else { return LaunchConfig(dataBase: production) }
        func value(_ name: String) -> String? { arguments[key(name)] }
        var config = LaunchConfig(dataBase: production)
        if let text = value("DATA_BASE"), let url = URL(string: text), let scheme = url.scheme?.lowercased(),
           scheme == "http" || scheme == "https", url.host != nil {
            config.dataBase = url
        }
        if let text = value("TODAY"), daysBetween(from: text, to: text) != nil { config.today = text }
        config.reset = ["YES", "1", "TRUE"].contains((value("RESET") ?? "").uppercased())
        if let text = value("COLOR_SCHEME"), text == "light" || text == "dark" { config.colorScheme = text }
        if let text = value("FIXTURE_SCENARIO"), !text.isEmpty { config.fixtureScenario = text }
        if let text = value("FIXTURE_FAULT"), !text.isEmpty { config.fixtureFault = text }
        return config
    }

    /// Reads the process's launch arguments (`-KEY value` pairs land in the UserDefaults argument domain).
    public static func current(debug: Bool) -> LaunchConfig {
        var arguments: [String: String] = [:]
        for name in names {
            if let v = UserDefaults.standard.object(forKey: key(name)) { arguments[key(name)] = "\(v)" }
        }
        return resolve(arguments: arguments, debug: debug)
    }

    /// The injected date, or the device's local calendar date. The only place the app asks what day it is.
    public func effectiveToday(now: Date, calendar: Calendar = .current) -> String {
        if let today { return today }
        let c = calendar.dateComponents([.year, .month, .day], from: now)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}
