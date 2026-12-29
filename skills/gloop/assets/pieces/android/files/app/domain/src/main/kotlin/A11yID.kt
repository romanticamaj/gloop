package {{ANDROID_PACKAGE}}.domain

/**
 * Test tags: `<prefix>.<screen>.<element>[.<qualifier>]`, exposed as resource ids (testTagsAsResourceId).
 * UI tests find nodes by these constants only; visible text is used for assertions, never for lookup.
 * iOS declares the same names with the same values in `A11yID.swift`. Add an id on both sides in one change.
 */
@Suppress("ConstPropertyName")
object A11yID {
    const val homeTitle = "${AppNamespace.ID}.home.title"
    const val homeToday = "${AppNamespace.ID}.home.today"
    const val homeDaysLeft = "${AppNamespace.ID}.home.daysLeft"
    const val homeBackend = "${AppNamespace.ID}.home.backend"
}
