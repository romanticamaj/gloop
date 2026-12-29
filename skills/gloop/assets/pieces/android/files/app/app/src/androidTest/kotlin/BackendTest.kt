// Protects: the home screen shows what the backend answers, and names the error when the backend fails.
// Scope: app -> HTTP -> fixture server (tools/gloop/fixture-server.mjs), on a real emulator.
package {{ANDROID_PACKAGE}}

import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import {{ANDROID_PACKAGE}}.domain.A11yID
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BackendTest {
    @get:Rule val compose = createEmptyComposeRule()
    private var scenario: ActivityScenario<MainActivity>? = null

    @After fun tearDown() { scenario?.close() }

    /** scripts/ui-test.sh starts the fixture server and passes its address (-e fixtureBase). */
    private fun fixtureBase(): String =
        InstrumentationRegistry.getArguments().getString("fixtureBase")?.takeIf { it.isNotEmpty() }
            ?: throw AssertionError("fixtureBase is not set. Run UI tests through apps/android/scripts/ui-test.sh, which starts the fixture server.")

    /** Same case on iOS: BackendUITests.testShowsBackendMessage */
    @Test fun showsBackendMessage() {
        scenario = launchApp(dataBase = fixtureBase())
        compose.waitText(A11yID.homeBackend, "hello from the fixture server")
    }

    /** Same case on iOS: BackendUITests.testShowsBackendErrorCode */
    @Test fun showsBackendErrorCode() {
        scenario = launchApp(dataBase = fixtureBase(), fault = "internal")
        compose.waitText(A11yID.homeBackend, "error: internal")
    }

    /** Same case on iOS: BackendUITests.testShowsScenarioAnswer */
    @Test fun showsScenarioAnswer() {
        scenario = launchApp(dataBase = fixtureBase(), scenario = "maintenance")
        compose.waitText(A11yID.homeBackend, "back soon")
    }
}
