import java.io.FileInputStream
import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
    id("com.chaquo.python")
}

// Chaquopy 17 only ships 64-bit CPython 3.13 runtimes. Mirror the ABIs Tauri
// is building for when they are 64-bit, otherwise keep both supported ABIs.
val pythonAbis: List<String> = ((findProperty("abiList") as? String)?.split(',') ?: listOf("arm64-v8a", "x86_64"))
    .filter { it == "arm64-v8a" || it == "x86_64" }
    .ifEmpty { listOf("arm64-v8a", "x86_64") }

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// Local release signing: kept out of git via keystore.properties (ignored by
// gen/android/.gitignore). When the file is absent (e.g. PR builds) the release
// build stays unsigned instead of failing configuration.
val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("keystore.properties")
if (keystorePropertiesFile.exists()) {
    FileInputStream(keystorePropertiesFile).use { keystoreProperties.load(it) }
}

android {
    compileSdk = 37
    namespace = "com.jmcomic.desktop"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.jmcomic.desktop"
        minSdk = 24
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
        ndk {
            abiFilters += pythonAbis
        }
    }
    signingConfigs {
        if (keystorePropertiesFile.exists()) {
            create("release") {
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("password")
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("password")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (keystorePropertiesFile.exists()) {
                signingConfig = signingConfigs.getByName("release")
            }
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

// Mirror the engine's Python sources into the Chaquopy source set at build
// time so `engine/jm_bridge.py` + `engine/jm_engine/` stay the single source
// of truth (no duplicated copy inside the Android project).
val syncEnginePython by tasks.registering(Sync::class) {
    from(rootProject.projectDir.resolve("../../../engine")) {
        include("jm_bridge.py")
        include("jm_engine/**/*.py")
        exclude("**/__pycache__/**")
    }
    into(layout.buildDirectory.dir("python-src"))
}

chaquopy {
    defaultConfig {
        version = "3.13"
        pip {
            // Every runtime dependency is listed explicitly (including
            // transitive ones) so --no-deps can be applied globally: curl_cffi
            // declares cffi>=2.1.1, while the Chaquopy index provides the
            // Android-compatible cffi 1.17.1. The chaquopy-* packages are the
            // shared libraries that Chaquopy's native wheels (pillow, lxml,
            // pyyaml, cffi) link against.
            options("--no-deps")
            install("pillow==11.0.0")
            install("pycryptodome==3.21.0")
            install("pyyaml==6.0.3")
            install("lxml==5.3.0")
            install("cffi==1.17.1")
            install("pycparser")
            install("psutil")
            install("certifi")
            install("img2pdf==0.6.3")
            install("pypdf==7.4.2")
            install("curl_cffi==0.17.1")
            install("jmcomic==2.7.16")
            install("chaquopy-libffi==3.3")
            install("chaquopy-libxml2==2.9.8")
            install("chaquopy-libxslt==1.1.32")
            install("chaquopy-freetype==2.9.1")
            install("chaquopy-libjpeg==1.5.3")
            install("chaquopy-libyaml==0.2.5")
        }
    }
    sourceSets {
        getByName("main") {
            srcDir(layout.buildDirectory.dir("python-src"))
        }
    }
}

tasks.configureEach {
    if (name.contains("Python") && (name.startsWith("generate") || name.startsWith("merge"))) {
        dependsOn(syncEnginePython)
    }
}

apply(from = file("tauri.build.gradle.kts"))
