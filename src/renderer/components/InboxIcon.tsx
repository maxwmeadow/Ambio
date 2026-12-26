import { Chevron } from './ui/Chevron'

type IconName = 'terminal' | 'close' | 'enlarge' | 'shrink' | 'play' | 'pause' | 'sound' | 'muted' | 'attach' | 'send' | 'sheet' | 'canvas' | 'map' | 'chevron' | 'check' | 'open' | 'copy' | 'help' | 'search' | 'agent' | 'system-open' | 'retry' | 'plus' | 'info' | 'stop' | 'code' | 'system' | 'infra' | 'diff' | 'file' | 'symbol' | 'folder' | 'image' | 'text' | 'mic' | 'fork' | 'tasks'

const paths: Record<Exclude<IconName, 'chevron'>, React.ReactNode> = {
  shrink: <path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" />,
  play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />,
  pause: <path d="M8.5 5.5v13M15.5 5.5v13" strokeWidth="3" />,
  sound: <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" />,
  muted: <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5" />,
  enlarge: <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  attach: <path d="m21.72 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18.28 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />,
  send: <path d="M12 19V5m-6 6 6-6 6 6" />,
  mic: <><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3" /></>,
  sheet: <><path d="M14 3H5v18h14V8zM14 3v5h5M8 12h8M8 16h5" /></>,
  canvas: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M9 9v11" /></>,
  map: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 7h4v10H7zM15 7h2v4h-2zM15 15h2v2h-2z" /></>,
  terminal: <path d="m5 7 5 5-5 5M12 18h7" />,
  check: <path d="m5 12 4 4L19 6" />,
  open: <path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />,
  fork: <><circle cx="6" cy="5" r="2" /><circle cx="18" cy="5" r="2" /><circle cx="12" cy="19" r="2" /><path d="M6 7v1a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4V7M12 12v5" /></>,
  copy: <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M16 8V3H3v13h5" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4m0 3v.1" /></>,
  search: <><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></>,
  agent: <><path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5" /></>,
  'system-open': <><path d="M3 7v10l9 5 9-5V7M12 12v10M3 7l9-5 9 5-9 5zM12 2v5" /><path d="M3 7 1.2 10l9 5L12 12M21 7l1.8 3-9 5L12 12" /></>,
  retry: <><path d="M4 10a8 8 0 1 1 1 7M4 4v6h6" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.1" /></>,
  tasks: <path d="M3 12h4l3-7 4 14 3-7h4" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" />,
  code: <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />,
  diff: <><path d="M7 4v6M4 7h6M4 17h6" /><path d="M14 4h6v16h-6z" /></>,
  system: <path d="M3 6h7l2 2h9v11H3z" />,
  infra: <><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" /></>,
  file: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></>,
  folder: <path d="M3 6h7l2 2h9v11H3z" />,
  image: <><rect x="3" y="4" width="18" height="16" rx="1.5" /><circle cx="9" cy="10" r="1.8" /><path d="m3 18 5-5 4 4 3-3 6 6" /></>,
  text: <path d="M5 5h14M5 9h14M5 13h14M5 17h9" />,
  symbol: <path d="M9 4c-3 0-2 4-3 6-.4.8-1 1.5-2 2 1 .5 1.6 1.2 2 2 1 2 0 6 3 6M15 4c3 0 2 4 3 6 .4.8 1 1.5 2 2-1 .5-1.6 1.2-2 2-1 2 0 6-3 6" />,
}

export function InboxIcon({ name, size = 16 }: { name: IconName; size?: number }) {
  if (name === 'chevron') return <Chevron size={size} />
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}
