/** Display state only. OAuth credentials never cross the preload bridge. */
export interface ChatGPTProfile {
  id: string
  label: string
  email?: string
  connected: boolean
  sharing: boolean
  model?: string
  models?: string[]
  /** Each model's own reasoning levels, from the catalog. */
  thinking?: Record<string, import('./agentChat').ChatModelThinking>
}

export interface ChatGPTState {
  profiles: ChatGPTProfile[]
  activeId?: string
  model?: string
  signingIn: boolean
  secureStorage: boolean
  modelError?: string
}

export interface ChatGPTModel { slug: string; displayName: string; thinking?: import('./agentChat').ChatModelThinking }

export const CHATGPT_USAGE_URL = 'https://chatgpt.com/#settings/Usage'
