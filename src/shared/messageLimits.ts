/**
 * Longest message a person may send an agent, in JavaScript string length.
 * The daemon counts the same way (`maxMessageLength` in
 * archd-go/internal/api/inbox.go); change both together.
 */
export const MESSAGE_LIMIT = 50_000

/** Longest input Ambio chat takes: a message and the context attached to it. */
export const CHAT_INPUT_LIMIT = MESSAGE_LIMIT + 16_000

export const characters = (count: number) => `${count.toLocaleString('en-US')} characters`
