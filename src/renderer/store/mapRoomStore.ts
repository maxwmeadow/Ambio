import { create } from 'zustand'

/**
 * How wide the map (or the code in its place) is beside the drawer and the
 * open side panels, 0 when they cover it. What the person has to see goes by
 * this: a map this narrow, or not there, cannot be where they are told.
 */
export const useMapRoomStore = create<{ width: number }>(() => ({ width: Infinity }))

/** The least a notice, or a question on an agent's cursor, needs to be read. */
export const NOTICE_ROOM = 460
