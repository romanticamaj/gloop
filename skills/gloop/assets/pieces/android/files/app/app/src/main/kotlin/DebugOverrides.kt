package {{ANDROID_PACKAGE}}

import android.content.Context
import android.content.Intent
import {{ANDROID_PACKAGE}}.domain.LaunchConfig

/**
 * The Android side of the iOS launch arguments: the same names, passed as intent extras.
 *
 *     adb -s <serial> shell am start -n <package>/.MainActivity -e <PREFIX>_TODAY 2026-01-15
 *
 * Only builds with BuildConfig.ALLOW_OVERRIDES (debug) read them. Release ignores every extra.
 */
object DebugOverrides {
    fun fromIntent(intent: Intent?): LaunchConfig {
        val arguments = buildMap {
            if (BuildConfig.ALLOW_OVERRIDES) {
                for (name in LaunchConfig.names) {
                    val key = LaunchConfig.key(name)
                    intent?.getStringExtra(key)?.let { put(key, it) }
                }
            }
        }
        return LaunchConfig.resolve(arguments, debug = BuildConfig.ALLOW_OVERRIDES, production = BuildConfig.DATA_BASE)
    }
}

/**
 * Everything the app persists. `<PREFIX>_RESET YES` wipes it so each UI test starts from a fresh install.
 * When you add a store (DataStore, database, cache directory), clear it here too.
 */
object AppState {
    fun reset(context: Context) {
        context.filesDir.listFiles()?.forEach { it.deleteRecursively() }
        context.cacheDir.listFiles()?.forEach { it.deleteRecursively() }
    }
}
