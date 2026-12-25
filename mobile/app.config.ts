import type { ConfigContext, ExpoConfig } from 'expo/config'

// Development, preview and production builds install side by side, each with
// its own bundle identifier and name (plan §9.1). eas.json sets APP_VARIANT.
const variant = process.env.APP_VARIANT ?? 'development'
const suffix = variant === 'production' ? '' : `.${variant === 'preview' ? 'preview' : 'dev'}`
const label = variant === 'production' ? 'Ambio' : variant === 'preview' ? 'Ambio Preview' : 'Ambio Dev'

// The bundle identifier is permanent once the app is on the App Store.
const bundleId = `com.maxwmeadow.ambio${suffix}`

// The Expo project (expo.dev/@maxwmeadows-team/ambio), owned by the team
// account rather than the personal one. `eas init --id <id>` cannot write to a
// dynamic config, so the id lives here.
const EAS_PROJECT_ID = '680570be-9d16-4462-99d6-da7471a83aa8'

// The Keychain group the notification extension reads its keys from: the
// extension's own, so it can reach nothing else of the app's (targets/alerts).
const TEAM = '649HW5K49J'
const ALERT_KEYS = `${TEAM}.${bundleId}.alerts`

// The camera and image picker plugins write the same keys, so each use is worded once for every plugin;
// `false` would delete the microphone text dictation needs.
const MICROPHONE_USE = 'Ambio uses the microphone while you dictate a message. Your voice is transcribed on this iPhone and not recorded.'
const CAMERA_USE = 'Ambio uses the camera to read the pairing code your computer shows and to take photos you attach to a message.'

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: label,
  slug: 'ambio',
  owner: 'maxwmeadows-team',
  scheme: `ambio${suffix.replace('.', '-')}`,
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  experiments: { inlineModules: { watchedDirectories: ['./native'] } },
  ios: {
    appleTeamId: TEAM,
    infoPlist: { NSSupportsLiveActivities: true },
    entitlements: {
      'aps-environment': variant === 'development' ? 'development' : 'production',
      // The app's own group first: what is saved without naming a group goes there, as before.
      'keychain-access-groups': [`${TEAM}.${bundleId}`, ALERT_KEYS],
    },
    bundleIdentifier: bundleId,
    supportsTablet: true,
    // Only standard algorithms (Ed25519, HMAC, TLS, Noise with standard ciphers),
    // so the export-compliance question is answered here, not per build.
    config: { usesNonExemptEncryption: false },
    // The Ambio account for the hosted relay (accounts/src/auth.ts).
    usesAppleSignIn: true,
  },
  android: {
    package: bundleId,
    adaptiveIcon: {
      backgroundColor: '#244b45',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
  },
  web: { favicon: './assets/favicon.png' },
  plugins: [
    '@bacons/apple-targets',
    'expo-router',
    'expo-font',
    ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 160, backgroundColor: '#244b45' }],
    // The camera reads the pairing QR code and takes photos the person attaches; nothing is recorded.
    ['expo-camera', { cameraPermission: CAMERA_USE, microphonePermission: MICROPHONE_USE, recordAudioAndroid: false }],
    ['expo-image-picker', { cameraPermission: CAMERA_USE, photosPermission: 'Ambio opens your photos so you can attach them to a message for your agent.', microphonePermission: MICROPHONE_USE }],
    'expo-secure-store',
    'expo-notifications',
    'expo-sharing',
    'expo-apple-authentication',
    // Ambio Pro (StoreKit 2), checked by accounts/src/appstore.ts.
    'expo-iap',
    // Dictation asks for on-device recognition only, so the voice never leaves the phone and nothing is recorded.
    ['expo-speech-recognition', {
      microphonePermission: MICROPHONE_USE,
      speechRecognitionPermission: 'Ambio turns what you dictate into text on this iPhone, for the message you are writing.',
    }],
  ],
  extra: { alertKeys: ALERT_KEYS, eas: { projectId: EAS_PROJECT_ID } },
})
