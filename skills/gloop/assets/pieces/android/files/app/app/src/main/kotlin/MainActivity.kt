package {{ANDROID_PACKAGE}}

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val config = DebugOverrides.fromIntent(intent)
        if (config.reset && savedInstanceState == null) AppState.reset(this)
        setContent { AppRoot(config) }
    }
}
