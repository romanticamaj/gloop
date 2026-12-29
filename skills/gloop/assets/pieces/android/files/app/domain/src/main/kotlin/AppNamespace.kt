package {{ANDROID_PACKAGE}}.domain

/**
 * The two prefixes that keep this app's test hooks apart from every other app on the machine.
 * iOS has the same object with the same values (apps/ios/Packages/Domain/.../AppNamespace.swift).
 */
object AppNamespace {
    /** Override names are `<ARG>_<NAME>`, for example `{{ARG_PREFIX}}_TODAY`. */
    const val ARG = "{{ARG_PREFIX}}"
    /** Test tags are `<ID>.<screen>.<element>[.<qualifier>]`. */
    const val ID = "{{ID_PREFIX}}"
}
