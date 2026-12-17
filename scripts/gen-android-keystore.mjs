// Generate the Google Play "upload key" for Android release builds.
// Creates android/upload-keystore.jks + android/keystore.properties
// (both git-ignored). Run once; back both files up somewhere safe
// (password manager / offline drive) — losing the upload key means
// asking Google support to reset it before you can ship an update.
//
// Usage: node scripts/gen-android-keystore.mjs
// Refuses to overwrite an existing keystore.
import { existsSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const keystore = "android/upload-keystore.jks";
const propsFile = "android/keystore.properties";
if (existsSync(keystore) || existsSync(propsFile)) {
  console.error(`Refusing to overwrite: ${keystore} or ${propsFile} already exists.`);
  process.exit(1);
}

const password = randomBytes(24).toString("hex");
const alias = "transport-upload";

// keytool ships with the JDK. JAVA_HOME\ bin\keytool works on Windows too,
// where a bare `keytool` may not be on PATH.
const javaHome = process.env.JAVA_HOME;
const keytool = javaHome
  ? `${javaHome}\\bin\\keytool.exe`
  : process.platform === "win32"
    ? "keytool.exe"
    : "keytool";

execFileSync(keytool, [
  "-genkeypair",
  "-keystore", keystore,
  "-storepass", password,
  "-keypass", password,
  "-alias", alias,
  "-keyalg", "RSA",
  "-keysize", 2048,
  "-validity", "10000",
  "-dname", "CN=Transport, O=Beebus, C=NP",
], { stdio: "inherit" });

writeFileSync(
  propsFile,
  [
    `storeFile=upload-keystore.jks`,
    `storePassword=${password}`,
    `keyAlias=${alias}`,
    `keyPassword=${password}`,
    "",
  ].join("\n")
);
console.log(`\nCreated ${keystore} and ${propsFile}.`);
console.log("BACK THESE UP (password manager + offline copy). They are git-ignored.");
