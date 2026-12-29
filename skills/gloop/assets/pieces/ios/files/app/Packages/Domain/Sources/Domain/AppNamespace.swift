/// The two prefixes that keep this app's test hooks apart from every other app on the machine.
/// Android has the same object with the same values (apps/android/domain/.../AppNamespace.kt).
public enum AppNamespace {
    /// Launch arguments are `-<arg>_<NAME> <value>`, for example `-{{ARG_PREFIX}}_TODAY 2026-01-15`.
    public static let arg = "{{ARG_PREFIX}}"
    /// Accessibility ids are `<id>.<screen>.<element>[.<qualifier>]`.
    public static let id = "{{ID_PREFIX}}"
}
