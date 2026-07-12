/**
 * Vote command parsing for daily theme voting.
 *
 * Closed whitelist — nothing else is ever parsed:
 *   !curse cats       -> curse_cats
 *   !trap drama       -> trap_drama
 *   !bless wholesome  -> bless_wholesome
 *   !mutate alien     -> mutate_alien
 *
 * Rules implemented here (pure text-level rules):
 * - Only the FIRST recognized command in a comment counts; later ones are ignored.
 * - Commands inside fenced code blocks (``` ... ```) are intentionally ignored.
 * - Matching is case-insensitive and tolerates repeated whitespace between the
 *   command word and its argument, but ONLY exact whitelist pairs are valid
 *   (e.g. "!curse drama" is NOT a command).
 */

export const THEME_KEYS = ['curse_cats', 'trap_drama', 'bless_wholesome', 'mutate_alien'] as const
export type ThemeKey = (typeof THEME_KEYS)[number]

/** Exact whitelist: command word -> required argument -> theme key. */
const COMMAND_WHITELIST: ReadonlyArray<{ word: string; arg: string; theme: ThemeKey }> = [
  { word: 'curse', arg: 'cats', theme: 'curse_cats' },
  { word: 'trap', arg: 'drama', theme: 'trap_drama' },
  { word: 'bless', arg: 'wholesome', theme: 'bless_wholesome' },
  { word: 'mutate', arg: 'alien', theme: 'mutate_alien' },
]

/**
 * Removes fenced code blocks (triple backticks) from a comment body.
 * An unterminated fence swallows the rest of the body — consistent with how
 * Reddit renders an unclosed fence as a code block to the end of the comment.
 */
export function stripCodeBlocks(body: string): string {
  let out = ''
  let index = 0
  while (index < body.length) {
    const open = body.indexOf('```', index)
    if (open === -1) {
      out += body.slice(index)
      break
    }
    out += body.slice(index, open)
    const close = body.indexOf('```', open + 3)
    if (close === -1) break // unterminated fence: ignore the rest
    // Replace the fenced region with a space so tokens can't merge across it.
    out += ' '
    index = close + 3
  }
  return out
}

const COMMAND_PATTERN = /!([a-z]+)[ \t]+([a-z]+)/gi

/**
 * Returns the theme key of the FIRST whitelisted command in the body,
 * or null when the comment contains no valid command.
 */
export function parseVoteCommand(body: string): ThemeKey | null {
  const searchable = stripCodeBlocks(body)
  COMMAND_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMMAND_PATTERN.exec(searchable)) !== null) {
    const word = match[1].toLowerCase()
    const arg = match[2].toLowerCase()
    const entry = COMMAND_WHITELIST.find((c) => c.word === word && c.arg === arg)
    // First RECOGNIZED command wins; unknown "!foo bar" tokens are skipped,
    // they neither vote nor block a later valid command.
    if (entry) return entry.theme
  }
  return null
}

/** UTC calendar day (YYYY-MM-DD) for an epoch-milliseconds timestamp. */
export function utcDayOf(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10)
}
