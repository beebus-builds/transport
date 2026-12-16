#!/usr/bin/env node

/**
 * Build and deploy the Capacitor native shell.
 *
 * Usage:
 *   npx cap add android     # First time only
 *   npx cap copy            # Copy web assets after build
 *   npx cap open android    # Open Studio to edit native config
 *
 * Android manifest changes required:
 * 1. In android/app/src/main/AndroidManifest.xml:
 *    - Add CAMERA permission (for barcode scanning in future)
 *    - Add ACCESS_BACKGROUND_LOCATION (for always-on GPS)
 *    - Add WAKE_LOCK (keep CPU running)
 *    - Set android:exported="true" for receivers (Android 12+)
 *
 * iOS changes required:
 * 1. In Xcode > Info.plist:
 *    - NSBluetoothAlwaysUsageDescription
 *    - NSLocationAlwaysAndWhenInUseUsageDescription
 *    - NSLocationAlwaysUsageDescription
 * 2. Capabilities > Background Modes > Location updates
 */

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WEB_DIR = ".next/static";
const ANDROID_MANIFEST = "android/app/src/main/AndroidManifest.xml";

console.log("Building web assets first...");
execSync("npm run build", { stdio: "inherit" });

console.log("\nAdding Android platform (if not already added)...");
if (!existsSync("android")) {
  execSync("npx cap add android", { stdio: "inherit" });
}

console.log("\nCopying web assets to Android...");
execSync("npx cap copy android", { stdio: "inherit" });

// Generate Android manifest if it doesn't exist or is placeholder
if (!existsSync(ANDROID_MANIFEST)) {
  const dir = ANDROID_MANIFEST.split("/").slice(0, -1).join("/");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

const manifestContent = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="app.transport.tracker">

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    
    <!-- Background location is declared here but must be granted by the user -->
    <uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    
    <!-- Android 12+ requires foreground service declaration -->
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="Transport Tracker"
        android:theme="@style/AppTheme"
        android:requestLegacyExternalStorage="true"
        android:usesCleartextTraffic="true">
        
        <!-- Background location service -->
        <service
            android:name="com.getcapacitor.Bridge"
            android:exported="false"
            android:foregroundServiceType="location" />
        
        <!-- Receiver to handle location updates -->
        <receiver android:name="com.getcapacitor.LocationReceiver"
            android:exported="true" />
            
    </application>

</manifest>`;

writeFileSync(ANDROID_MANIFEST, manifestContent);
console.log("\nAndroid manifest configured for background location.");

console.log("\n✅ Done! Next steps:");
console.log("   npx cap open android   # Opens Android Studio");
console.log("   - In AndroidManifest.xml, verify permissions are correct");
console.log("   - Build & run on your device");
console.log("   - Grant 'Allow all the time' location permission when prompted");