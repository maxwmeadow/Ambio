// Metro for an app that also bundles the repository's src/shared code
// (plan §9.2). Packages imported from src/shared (including helpers Babel
// adds) resolve as if imported from mobile/, so the phone never picks up the
// desktop app's node_modules at the repository root.
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const shared = path.resolve(__dirname, '../src/shared') + path.sep
const fromApp = path.join(__dirname, 'index.ts')

config.watchFolders = [...(config.watchFolders ?? []), shared]
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]

const upstream = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const bare = !moduleName.startsWith('.') && !path.isAbsolute(moduleName)
  const next = bare && context.originModulePath.startsWith(shared) ? { ...context, originModulePath: fromApp } : context
  return upstream ? upstream(next, moduleName, platform) : next.resolveRequest(next, moduleName, platform)
}

module.exports = config
