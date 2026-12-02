// account-meter, reporter mode: the limits file. After each turn with model
// responses of its own, the 5-hour and 7-day usage those responses reported
// (Claude Code's own reading, no request of its own) goes to
// <config folder>/account-meter/usage.json, so other programs on the machine (a
// status bar, the board of the team cockpit) can show them without asking
// anyone. The field names are those of the box's usage.json; the account goes
// in by its short name only: no e-mail, no token, no ID. Engine APIs only, no
// process: written beside the file first and moved over it in one step
// ($.fs.rename), the newest measurement winning across processes. An engine
// without $.fs.rename (Claude Code 2.1.301, the box's) writes no file.
import type { EngineInterface, SessionRateLimit } from 'claude-code'
import { toPercent, toUtc } from './box'

export const LIMITS_DIR = 'account-meter'
export const LIMITS_NAME = 'usage.json'
// A renamed account shows under its new name after this.
export const LABEL_TTL_MS = 5 * 60_000
const MAX_LABEL = 40

export type LimitWindow = { percent: number; resets_at: string | null }
// What usage.json holds outside the box; README.md describes it for readers.
export type Limits = {
  schema: 1
  account: string | null
  source: 'response'
  measured_at: string
  five_hour: LimitWindow | null
  seven_day: LimitWindow | null
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function windowOf(limits: readonly SessionRateLimit[], kind: string): LimitWindow | null {
  const l = limits.find(x => x.kind === kind)
  const percent = l ? toPercent(l.percentUsed) : null
  return l && percent !== null ? { percent, resets_at: toUtc(l.resetsAt) } : null
}

// The file for one reading; null when it has neither window (API key, gateway,
// before the first response).
export function buildLimits(limits: readonly SessionRateLimit[], account: string | null, measuredAtMs: number): Limits | null {
  const five_hour = windowOf(limits, 'five_hour')
  const seven_day = windowOf(limits, 'seven_day')
  if (!five_hour && !seven_day) return null
  const measured_at = toUtc(new Date(measuredAtMs).toISOString())
  if (!measured_at) return null
  return { schema: 1, account, source: 'response', measured_at, five_hour, seven_day }
}

// The first word of the account's name in lower case, as the account switcher
// names an account it saves ("Laura Beispiel" -> "laura").
export function firstName(name: unknown): string | null {
  const first = typeof name === 'string' ? name.trim().split(/\s+/)[0] ?? '' : ''
  const label = first.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_LABEL)
  return label || null
}

const sane = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim().slice(0, MAX_LABEL) : ''
  return s && !s.includes('@') ? s : null
}

// The account's short name as the account switcher shows it: the label in its
// file for this account (<config folder>/account-switcher/accounts/<uuid>[_<org>].json),
// else the first name. That file also holds the account's tokens: only `label`
// is taken from it, nothing else is kept or passed on.
export async function accountLabel(
  $: EngineInterface, store: string, who: { uuid: string; org: string; name: string | null },
): Promise<string | null> {
  let entries: Awaited<ReturnType<EngineInterface['fs']['list']>> = []
  try {
    entries = await $.fs.list(store)
  } catch {
    // no account switcher here
  }
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.startsWith(who.uuid) || !entry.name.endsWith('.json')) continue
    let label: unknown
    try {
      const data: unknown = JSON.parse(await $.fs.read(`${store}/${entry.name}`))
      if (!isObj(data) || data.accountUuid !== who.uuid || (data.organizationUuid ?? '') !== who.org) continue
      label = data.label
    } catch {
      continue
    }
    const s = sane(label)
    if (s) return s
    break
  }
  return firstName(who.name)
}

// Whether this engine moves a file in one step. Claude Code 2.1.301 (the box's)
// has neither $.fs.rename nor $.fs.remove, and a method the engine lacks shows
// only when it is called (it throws at once, a call that is there answers
// later): so once per process the temporary file's name is moved onto itself
// before it exists, which changes nothing on disk. Without it no file is
// written: written in place, a reader could find half of it, and a temporary
// file could not be removed again.
export async function canRename($: EngineInterface, tmp: string): Promise<boolean> {
  let moved: Promise<void>
  try {
    moved = $.fs.rename(tmp, tmp)
  } catch {
    return false
  }
  await moved.catch(() => undefined) // nothing there to move yet
  return true
}

// Writes `file` to `path` unless the file there holds a newer measurement
// (another process, a later turn): to `tmp` first, then moved over `path` in one
// step, so a reader finds the old file or the new one, never half of one. True
// when it wrote; rejects when writing failed (the temporary file is removed).
export async function writeLimits($: EngineInterface, path: string, tmp: string, file: Limits): Promise<boolean> {
  try {
    const there: unknown = JSON.parse(await $.fs.read(path))
    const at = isObj(there) && typeof there.measured_at === 'string' ? Date.parse(there.measured_at) : Number.NaN
    if (Number.isFinite(at) && at > Date.parse(file.measured_at)) return false
  } catch {
    // none yet, or unreadable: written anew
  }
  await $.fs.write(tmp, JSON.stringify(file) + '\n')
  try {
    await $.fs.rename(tmp, path)
  } catch (err) {
    await $.fs.remove(tmp).catch(() => undefined)
    throw err
  }
  return true
}

export function limitsLine(f: Limits): string {
  const w = (x: LimitWindow | null) => (x ? `${Math.round(x.percent)}%` : '?')
  return `5h ${w(f.five_hour)} 7d ${w(f.seven_day)}${f.account ? ` (${f.account})` : ''}`
}
