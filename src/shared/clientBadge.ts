/** The desktop and phone scale these coordinates from the same square. */
export const BADGE_SIZE = 25
export const MAX_VISUAL_SLICES = 4
const center = BADGE_SIZE / 2

const logo = (x: number, y: number, size: number) => ({ x, y, size })
const spoke = (x: number, y: number) => ({ x1: center, y1: center, x2: x, y2: y })

/** A slash for a pair. For larger groups keep the center clear for the
 * junction and put one upright mark in each sector, in reading order. */
export function clientBadge(count: number) {
  if (count <= 1) return { logos: [logo(center, center, 17)], dividers: [] }
  if (count === 2) return {
    logos: [logo(7.3, 7.3, 11), logo(17.7, 17.7, 11)],
    dividers: [{ x1: 0, y1: BADGE_SIZE, x2: BADGE_SIZE, y2: 0 }],
  }
  if (count === 3) {
    // A Y: three rays 120 degrees apart, run out to the edge so each third is closed. The first client leads at the top.
    const rise = center / Math.sqrt(3)
    return {
      logos: [logo(center, 4.9, 9), logo(5.6, 18.4, 9.5), logo(19.4, 18.4, 9.5)],
      dividers: [spoke(0, center - rise), spoke(BADGE_SIZE, center - rise), spoke(center, BADGE_SIZE)],
    }
  }
  return {
    logos: [logo(6, 6, 10), logo(19, 6, 10), logo(6, 19, 10), logo(19, 19, 10)],
    dividers: [spoke(center, 0), spoke(BADGE_SIZE, center), spoke(center, BADGE_SIZE), spoke(0, center)],
  }
}
