import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// :domain is pure Kotlin for the JVM: no Android dependency, no I/O, no clock. Its tests run on any machine
// (macOS or Linux) without an emulator. Rules that iOS implements too live here, under the same names.
plugins {
    alias(libs.plugins.kotlin.jvm)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
    testImplementation(libs.kotlinx.serialization.json)
}

tasks.test {
    useJUnitPlatform()
    // Tests must not depend on the machine's time zone: run them in an unusual one on purpose, so code that
    // silently uses the default zone fails here instead of on a user's phone.
    systemProperty("user.timezone", "Pacific/Chatham")
    // Shared test vectors (parity piece): one JSON per pure function, read by both platforms' unit tests.
    // The directory arrives with the parity piece; without it there is nothing to declare. (Gradle rejects a
    // missing directory input even when it is marked optional.)
    val vectors = rootDir.resolve("../../shared/vectors")
    systemProperty("gloop.vectorsDir", vectors.absolutePath)
    if (vectors.isDirectory) inputs.dir(vectors).withPropertyName("sharedVectors")
    testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
