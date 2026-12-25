/** @type {import('@bacons/apple-targets').Config} */
module.exports = {
  type: 'notification-service',
  name: 'AmbioAlerts',
  // Also the Keychain group its keys are kept in (app.config.ts).
  bundleIdentifier: '.alerts',
  deploymentTarget: '16.2',
  frameworks: ['UserNotifications', 'CryptoKit', 'Security'],
}
