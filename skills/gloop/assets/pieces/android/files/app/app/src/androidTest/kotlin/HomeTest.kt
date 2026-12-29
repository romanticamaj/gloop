// Protects: the home screen shows the injected date and the value derived from it.
// Scope: intent extras -> LaunchConfig -> HomeScreen, on a real emulator.
package {{ANDROID_PACKAGE}}

import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import {{ANDROID_PACKAGE}}.domain.A11yID
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HomeTest {
    @get:Rule val compose = createEmptyComposeRule()
    private var scenario: ActivityScenario<MainActivity>? = null

    @After fun tearDown() { scenario?.close() }

    /** Same case on iOS: HomeUITests.testShowsInjectedToday */
    @Test fun showsInjectedToday() {
        scenario = launchApp(today = "2026-01-15")
        compose.waitTag(A11yID.homeToday)
        compose.onNodeWithTag(A11yID.homeToday).assertTextEquals("2026-01-15")
        compose.onNodeWithTag(A11yID.homeDaysLeft).assertTextEquals("350 days left this year")
        compose.onNodeWithTag(A11yID.homeBackend).assertTextEquals("no backend configured")
    }
}
