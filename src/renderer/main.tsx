import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { GlobalCommands } from './app/GlobalCommands'
import { ErrorBoundary } from './components/ErrorBoundary'
import { TextFieldMenu } from './components/TextFieldMenu'
// Bundled rather than fetched from Google Fonts: nothing leaves the machine
// just to draw the interface, and the app looks right offline.
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/ibm-plex-sans/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import '@fontsource/jetbrains-mono/600.css'
import '@fontsource/jetbrains-mono/700.css'
import 'katex/dist/katex.min.css'
import './styles/appearance.css'
import './styles/global.css'
import './styles/tour.css'
import './styles/motion.css'
// Per-track stylesheets. Loading them here keeps two long-running worktrees
// out of global.css, which is the one file guaranteed to conflict.
import './styles/agents.css'
import './styles/spine.css'
import './styles/proposal.css'
import './styles/connectAgent.css'
import './styles/windows.css'
import './styles/bins.css'
import './styles/drawer.css'
import './styles/infraSidebar.css'
import './styles/drafts.css'
import './styles/appChrome.css'
import './styles/investigations.css'
import './styles/reviewChanges.css'
import './styles/markdownMath.css'
import { startAgentPreferences } from './agentPreferences'

// Uncaught errors reach the log (warnings and errors are kept in
// ~/.ambio/logs/renderer.log) instead of vanishing with the console.
window.addEventListener('error', event => {
  console.error('[renderer] uncaught error:', event.error ?? event.message)
})
window.addEventListener('unhandledrejection', event => {
  console.error('[renderer] unhandled rejection:', event.reason)
})

const detectedPlatform = window.ambio?.platform
  || (navigator.userAgent.includes('Mac') ? 'darwin' : navigator.userAgent.includes('Win') ? 'win32' : 'linux')
document.documentElement.dataset.platform = detectedPlatform

// The host keeps the person's agent choices; this window mirrors them.
startAgentPreferences()

const root = document.getElementById('root')
if (!root) {
  console.error('[ambio] #root element not found - check index.html')
} else {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
        <GlobalCommands />
        <TextFieldMenu />
      </ErrorBoundary>
    </React.StrictMode>
  )
}
