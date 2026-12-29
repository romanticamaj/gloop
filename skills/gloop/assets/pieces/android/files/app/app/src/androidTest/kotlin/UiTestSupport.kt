package {{ANDROID_PACKAGE}}

import android.content.Intent
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasTextExactly
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import {{ANDROID_PACKAGE}}.domain.LaunchConfig

/**
 * Launches the app the same way in every UI test: fresh state, a fixed date, an explicit backend.
 * Nothing is left to the emulator's clock, theme or leftovers from the previous test.
 * Mirrors iOS `launchApp` in UITestSupport.swift.
 */
fun launchApp(
    today: String = "2026-01-15",
    dataBase: String? = null,
    colorScheme: String = "light",
    scenario: String? = null,
    fault: String? = null,
): ActivityScenario<MainActivity> {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val intent = Intent(context, MainActivity::class.java).apply {
        putExtra(LaunchConfig.key("RESET"), "YES")
        putExtra(LaunchConfig.key("TODAY"), today)
        putExtra(LaunchConfig.key("COLOR_SCHEME"), colorScheme)
        dataBase?.let { putExtra(LaunchConfig.key("DATA_BASE"), it) }
        scenario?.let { putExtra(LaunchConfig.key("FIXTURE_SCENARIO"), it) }
        fault?.let { putExtra(LaunchConfig.key("FIXTURE_FAULT"), it) }
    }
    return ActivityScenario.launch(intent)
}

/** Waits until the node with this tag shows exactly `text`. Use it for anything that arrives after a request. */
fun ComposeTestRule.waitText(tag: String, text: String, timeoutMs: Long = 20_000) {
    try {
        waitUntil(timeoutMs) { onAllNodes(hasTestTag(tag) and hasTextExactly(text)).fetchSemanticsNodes().isNotEmpty() }
    } catch (e: Throwable) {
        throw AssertionError("test tag \"$tag\" did not show \"$text\" within $timeoutMs ms", e)
    }
}

/** Waits for a node by test tag. On timeout the failure names the tag instead of a bare timeout. */
fun ComposeTestRule.waitTag(tag: String, timeoutMs: Long = 20_000) {
    try {
        waitUntil(timeoutMs) { onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    } catch (e: Throwable) {
        throw AssertionError("no node with test tag \"$tag\" after $timeoutMs ms", e)
    }
}
