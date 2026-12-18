// macOS packaging. Signing and notarization switch on when the Developer ID credentials are
// present in the environment (CSC_LINK, CSC_KEY_PASSWORD, APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD,
// APPLE_TEAM_ID); without them the build is unsigned and meant for local testing only.
const signed = Boolean(process.env.CSC_LINK)

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'app.whale.desktop',
  productName: 'Whale',
  directories: { output: 'dist', buildResources: 'build' },
  // out/licenses holds the licence texts of the fonts and the agent SDK that ship inside the app.
  files: ['out/**/*', 'package.json'],
  asar: true,
  mac: {
    category: 'public.app-category.finance',
    target: [
      { target: 'dmg', arch: ['arm64'] },
      { target: 'zip', arch: ['arm64'] }
    ],
    // With a Developer ID: hardened runtime and notarization. Without one: an ad-hoc signature,
    // which Apple Silicon requires after the fuses are flipped and which lets an unpackaged
    // build run on the machine that made it (it will not pass Gatekeeper on another Mac).
    hardenedRuntime: signed,
    gatekeeperAssess: false,
    identity: signed ? undefined : '-',
    notarize: signed,
    minimumSystemVersion: '13.0'
  },
  artifactName: 'Whale-${version}-${arch}.${ext}',
  // Turn off everything that would let another process run code as Whale.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableCookieEncryption: true,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    loadBrowserProcessSpecificV8Snapshot: false,
    // Left on: this is what lets Electron serve Whale's own bundled page from app.asar.
    // Whale never loads remote pages (a packaged app ignores ELECTRON_RENDERER_URL).
    grantFileProtocolExtraPrivileges: true
  },
  publish: null
}
