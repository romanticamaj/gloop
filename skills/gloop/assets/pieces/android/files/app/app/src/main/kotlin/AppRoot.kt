package {{ANDROID_PACKAGE}}

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import {{ANDROID_PACKAGE}}.domain.A11yID
import {{ANDROID_PACKAGE}}.domain.LaunchConfig
import {{ANDROID_PACKAGE}}.domain.daysBetween
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate

@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun AppRoot(config: LaunchConfig) {
    val dark = when (config.colorScheme) {
        "dark" -> true
        "light" -> false
        else -> isSystemInDarkTheme()
    }
    MaterialTheme(colorScheme = if (dark) darkColorScheme() else lightColorScheme()) {
        // testTagsAsResourceId makes every testTag visible to UI Automator and accessibility tools as a
        // resource id. A sheet or dialog is a separate window: set it again on that window's root.
        Surface(Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }) {
            HomeScreen(config)
        }
    }
}

/**
 * The one screen of the skeleton. It shows the three things the harness has to be able to control:
 * the injected "today", a value from a pure function, and the answer of the backend the build points at.
 */
@Composable
fun HomeScreen(config: LaunchConfig) {
    val today = remember(config) { config.effectiveToday(LocalDate.now().toString()) }
    var backend by remember { mutableStateOf("loading") }
    LaunchedEffect(config) { backend = loadBackend(config) }

    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("{{APP_NAME}}", style = MaterialTheme.typography.headlineLarge, modifier = Modifier.testTag(A11yID.homeTitle))
        Text(today, modifier = Modifier.testTag(A11yID.homeToday))
        Text(daysLeftText(today), modifier = Modifier.testTag(A11yID.homeDaysLeft))
        Text(backend, modifier = Modifier.testTag(A11yID.homeBackend))
    }
}

private fun daysLeftText(today: String): String {
    val n = daysBetween(today, "${today.take(4)}-12-31") ?: return "-"
    return "$n days left this year"
}

/** The same four outcomes and the same words as iOS `BackendState.text`. */
private suspend fun loadBackend(config: LaunchConfig): String {
    val base = config.dataBase ?: return "no backend configured"
    return withContext(Dispatchers.IO) {
        try {
            val connection = URL("${base.trimEnd('/')}/v1/hello").openConnection() as HttpURLConnection
            connection.connectTimeout = 5_000
            connection.readTimeout = 5_000
            connection.useCaches = false
            config.fixtureScenario?.let { connection.setRequestProperty("x-fixture-scenario", it) }
            config.fixtureFault?.let { connection.setRequestProperty("x-fixture-fault", it) }
            val status = connection.responseCode
            val text = (if (status in 200..299) connection.inputStream else connection.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            val body = runCatching { JSONObject(text) }.getOrNull()
            if (status == 200 && body?.has("message") == true) body.getString("message")
            else "error: ${body?.optString("error")?.takeIf { it.isNotEmpty() } ?: "http_$status"}"
        } catch (e: java.io.IOException) {
            "error: unreachable"
        }
    }
}
