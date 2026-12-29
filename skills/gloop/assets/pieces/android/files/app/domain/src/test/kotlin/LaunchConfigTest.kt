// Protects: test hooks work in Debug and do nothing in Release.
// Scope: LaunchConfig.resolve (pure function).
package {{ANDROID_PACKAGE}}.domain

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class LaunchConfigTest {
    private fun args(vararg pairs: Pair<String, String>) = pairs.associate { LaunchConfig.key(it.first) to it.second }

    @Test fun debugReadsEveryHook() {
        val c = LaunchConfig.resolve(
            args("RESET" to "YES", "TODAY" to "2026-01-15", "DATA_BASE" to "http://10.0.2.2:1234",
                "COLOR_SCHEME" to "dark", "FIXTURE_SCENARIO" to "empty", "FIXTURE_FAULT" to "internal"),
            debug = true,
        )
        assertEquals(LaunchConfig("http://10.0.2.2:1234", "2026-01-15", true, "dark", "empty", "internal"), c)
    }

    @Test fun releaseIgnoresEveryHook() {
        val c = LaunchConfig.resolve(
            args("RESET" to "YES", "TODAY" to "2026-01-15", "DATA_BASE" to "http://10.0.2.2:1234", "COLOR_SCHEME" to "dark",
                "FIXTURE_FAULT" to "internal"),
            debug = false, production = "https://api.example.test",
        )
        assertEquals(LaunchConfig(dataBase = "https://api.example.test"), c)
    }

    @Test fun invalidValuesAreDropped() {
        val c = LaunchConfig.resolve(
            args("TODAY" to "tomorrow", "DATA_BASE" to "ftp://example.test", "COLOR_SCHEME" to "sepia", "RESET" to "maybe"),
            debug = true,
        )
        assertEquals(LaunchConfig(), c)
    }

    @Test fun effectiveTodayPrefersTheInjectedDate() {
        assertEquals("2026-01-15", LaunchConfig(today = "2026-01-15").effectiveToday("1999-12-31"))
        assertEquals("1999-12-31", LaunchConfig().effectiveToday("1999-12-31"))
    }
}
