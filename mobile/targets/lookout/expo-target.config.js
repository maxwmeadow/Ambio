/** @type {import('@bacons/apple-targets').Config} */
module.exports = {
  type: 'widget',
  name: 'AmbioLookout',
  bundleIdentifier: '.lookout',
  deploymentTarget: '16.2',
  frameworks: ['ActivityKit', 'WidgetKit', 'SwiftUI', 'CryptoKit'],
  images: Object.fromEntries([
    'lookout-night', 'lookout-night-sky', 'claude', 'codex', 'antigravity',
    'githubcopilot', 'cursor', 'devin', 'grok', 'meta',
  ].map(name => [name, { '3x': '../../assets/remote/' + name + '.png' }])),
}
