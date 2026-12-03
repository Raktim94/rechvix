/**
 * Production-release tweaks, applied on every `expo prebuild` (the android/ folder is generated and not committed):
 *  1. drops the developer-menu overlay permission (SYSTEM_ALERT_WINDOW) from the release manifest (debug builds keep their own copy),
 *  2. makes the camera optional so devices without one can still install,
 *  3. signs release builds with a key kept OUTSIDE the repository, read from RECHVIX_STORE_FILE / RECHVIX_KEY_ALIAS /
 *     RECHVIX_STORE_PASSWORD[_FILE] / RECHVIX_KEY_PASSWORD[_FILE] (environment or ~/.gradle/gradle.properties). Without them the build
 *     falls back to the debug key, which is fine locally and rejected by Google Play.
 */
const { withAndroidManifest, withAppBuildGradle } = require("expo/config-plugins");

const SIGNING_HELPERS = `
    // Release signing is read from outside the repository; see plugins/withProductionRelease.js.
    def rvProp = { String n -> System.getenv(n) ?: (findProperty(n) as String) }
    def rvSecret = { String n ->
        def direct = rvProp(n)
        if (direct) return direct
        def f = rvProp(n + "_FILE")
        return f ? new File(f).text.trim() : null
    }
    def rvStoreFile = rvProp("RECHVIX_STORE_FILE")
`;

const RELEASE_SIGNING = `        if (rvStoreFile) {
            release {
                storeFile file(rvStoreFile)
                storePassword rvSecret("RECHVIX_STORE_PASSWORD")
                keyAlias rvProp("RECHVIX_KEY_ALIAS") ?: "rechvix"
                keyPassword rvSecret("RECHVIX_KEY_PASSWORD") ?: rvSecret("RECHVIX_STORE_PASSWORD")
            }
        }
`;

function withManifest(config) {
  return withAndroidManifest(config, (c) => {
    const m = c.modResults.manifest;
    m.$ = { ...m.$, "xmlns:tools": "http://schemas.android.com/tools" };
    m["uses-permission"] = (m["uses-permission"] ?? []).filter((p) => p.$["android:name"] !== "android.permission.SYSTEM_ALERT_WINDOW");
    const feats = (m["uses-feature"] ?? []).filter((f) => !String(f.$["android:name"]).startsWith("android.hardware.camera"));
    for (const name of ["android.hardware.camera", "android.hardware.camera.autofocus"]) {
      feats.push({ $: { "android:name": name, "android:required": "false", "tools:replace": "android:required" } });
    }
    m["uses-feature"] = feats;
    return c;
  });
}

function withSigning(config) {
  return withAppBuildGradle(config, (c) => {
    let g = c.modResults.contents;
    if (g.includes("rvStoreFile")) return c; // already applied
    g = g.replace(/(\n\s*signingConfigs \{)/, `${SIGNING_HELPERS}$1\n${RELEASE_SIGNING}`);
    // Only the release buildType's signing line; the debug one stays on the debug key.
    g = g.replace(/(buildTypes \{[\s\S]*?\n\s+release \{[\s\S]*?)signingConfig signingConfigs\.debug/, "$1signingConfig rvStoreFile ? signingConfigs.release : signingConfigs.debug");
    c.modResults.contents = g;
    return c;
  });
}

module.exports = (config) => withSigning(withManifest(config));
