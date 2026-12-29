plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "{{ANDROID_PACKAGE}}"
    compileSdk = libs.versions.compileSdk.get().toInt()

    defaultConfig {
        applicationId = "{{ANDROID_PACKAGE}}"
        minSdk = libs.versions.minSdk.get().toInt()
        targetSdk = libs.versions.targetSdk.get().toInt()
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        debug {
            // Debug builds accept test overrides (intent extras, see DebugOverrides.kt). No backend is built
            // in: UI tests pass the fixture server's address; to look at real data on a device build with
            //   ./gradlew -PdataBase=https://api.example.com :app:assembleDebug
            buildConfigField("boolean", "ALLOW_OVERRIDES", "true")
            // A build for a real device (scripts/ui-test.sh device passes -PgloopIdSuffix=.dev) is an app of its
            // own beside the one the owner uses. Empty everywhere else.
            (project.findProperty("gloopIdSuffix") as String?)?.takeIf { it.isNotEmpty() }?.let { applicationIdSuffix = it }
            buildConfigField("String", "DATA_BASE", "\"${(project.findProperty("dataBase") as String?) ?: ""}\"")
        }
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            // Release has no override channel. Put the production backend here when the product has one.
            buildConfigField("boolean", "ALLOW_OVERRIDES", "false")
            buildConfigField("String", "DATA_BASE", "\"\"")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(project(":domain"))
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    debugImplementation(libs.compose.ui.test.manifest)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
}
