/** The timing of a split-flap rename (SplitFlapTitle), kept apart so it can be tested. */

const GLYPHS = 'ABCDEFGHIKLMNOPRSTUVWXYZ'
/** Each letter turns over twice through other letters before landing. */
const FLIPS = 3
export const FLIP_MS = 80
/** The whole board starts turning within this, however long the name. */
const SPREAD_MS = 800

/** The letters on the board at a moment: each one leaves the old name for the new. */
export function splitFlapFrames(from: string, to: string): Array<{ at: number; index: number; char: string }> {
  const length = Math.max(from.length, to.length)
  const stagger = Math.min(45, SPREAD_MS / Math.max(1, length))
  const frames: Array<{ at: number; index: number; char: string }> = []
  for (let index = 0; index < length; index++) {
    for (let flip = 1; flip <= FLIPS; flip++) {
      const char = flip === FLIPS ? to[index] ?? '' : GLYPHS[(index * 7 + flip * 11) % GLYPHS.length]
      frames.push({ at: Math.round(index * stagger + (flip - 1) * FLIP_MS), index, char })
    }
  }
  return frames
}
