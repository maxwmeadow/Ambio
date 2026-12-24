/** Column widths for a table on a phone, from its text alone, so a table being written never jumps to be measured. */

export const COLUMN_MIN = 90
export const COLUMN_MAX = 240

/** Wide scripts and emoji take about two Latin letters. */
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u
const letters = (text: string) => [...text].reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0)

/** One width per column, enough for its longest cell up to the maximum, where cells wrap. `letter` is a letter's width. */
export function columnWidths(rows: readonly (readonly string[])[], letter: number, padding: number): number[] {
  const widths: number[] = []
  for (const row of rows) {
    row.forEach((text, column) => {
      const wanted = Math.min(COLUMN_MAX, Math.max(COLUMN_MIN, Math.ceil(letters(text) * letter) + padding))
      widths[column] = Math.max(widths[column] ?? 0, wanted)
    })
  }
  return widths
}
