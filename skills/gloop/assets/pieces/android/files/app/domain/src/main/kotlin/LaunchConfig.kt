package {{ANDROID_PACKAGE}}.domain

/**
 * Test hooks, parsed in one pure function so they can be unit tested. Mirrors iOS `LaunchConfig.swift`:
 * the same names, the same validation. Debug builds read them from intent extras; Release builds get
 * production values whatever is passed.
 *
 *     <PREFIX>_RESET YES             wipe persisted state before the first screen
 *     <PREFIX>_TODAY 2026-01-15      the date the app believes it is
 *     <PREFIX>_DATA_BASE <url>       backend base URL (the fixture server in UI tests)
 *     <PREFIX>_COLOR_SCHEME dark     light | dark
 *     <PREFIX>_FIXTURE_SCENARIO <n>  sent as the x-fixture-scenario request header
 *     <PREFIX>_FIXTURE_FAULT <code>  sent as the x-fixture-fault request header
 *
 * Add a hook here (and in iOS, same name) whenever a test needs to pin something that would otherwise vary:
 * a random seed, a location, a signed-in user, a push payload.
 */
data class LaunchConfig(
    val dataBase: String? = null,
    val today: String? = null,
    val reset: Boolean = false,
    val colorScheme: String? = null,
    val fixtureScenario: String? = null,
    val fixtureFault: String? = null,
) {
    /** The injected date, or the caller's idea of the device's local date. */
    fun effectiveToday(deviceToday: String): String = today ?: deviceToday

    companion object {
        val names = listOf("RESET", "TODAY", "DATA_BASE", "COLOR_SCHEME", "FIXTURE_SCENARIO", "FIXTURE_FAULT")
        fun key(name: String) = "${AppNamespace.ARG}_$name"

        /** `arguments` maps full keys (`<PREFIX>_TODAY`) to values. `production` is the build's own backend. */
        fun resolve(arguments: Map<String, String>, debug: Boolean, production: String? = null): LaunchConfig {
            val base = production?.takeIf { it.isNotEmpty() }
            if (!debug) return LaunchConfig(dataBase = base)
            fun value(name: String) = arguments[key(name)]
            val url = value("DATA_BASE")?.takeIf { Regex("^https?://[^/\\s]+.*$", RegexOption.IGNORE_CASE).matches(it) }
            val today = value("TODAY")?.takeIf { daysBetween(it, it) != null }
            val scheme = value("COLOR_SCHEME")?.takeIf { it == "light" || it == "dark" }
            return LaunchConfig(
                dataBase = url ?: base,
                today = today,
                reset = (value("RESET") ?: "").uppercase() in setOf("YES", "1", "TRUE"),
                colorScheme = scheme,
                fixtureScenario = value("FIXTURE_SCENARIO")?.takeIf { it.isNotEmpty() },
                fixtureFault = value("FIXTURE_FAULT")?.takeIf { it.isNotEmpty() },
            )
        }
    }
}
