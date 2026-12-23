// lib/store.js — 签到历史与设置（插件自己的小文件，不动任何 App 的东西）
//
// ~/.dsh/dsh-checkin-all/state.json    按服务分开记：{ version, providers: { minimax: {...}, lingxi: {...} } }
// ~/.dsh/dsh-checkin-all/config.json   设置（开关、每个服务几点签、时区覆盖、通知）
//
// 用「先写临时文件再改名」的原子替换：签到状态是钱（积分/智点）的账，不能写一半。
//
// 兼容老版本：老 state.json 是单服务的扁平结构（days/streak 在顶层），读的时候自动
// 当成 minimax 那一份，不会丢历史。

import { createHash, randomBytes, randomInt } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pluginHome } from './paths.js'
import { beijingDayKey, parseHHMM, pointsFromDays, PROVIDER_EARLIEST_TIME, providerRefreshAt, recentDayKeys, shiftDayKey, streakFromDays } from './tz.js'
import { BENIGN_OUTCOMES, DONE_OUTCOMES, NEEDS_USER_OUTCOMES, OUTCOME } from './providers/base.js'
import { exclusive } from './lock.js'

const KEEP_DAYS = 400

export const DEFAULT_CONFIG = {
  enabled: true,
  /** 每天几点签到（北京时间，24 小时制，00:00-23:59） */
  time: '09:00',
  /** 默认调度方式：fixed = 固定 time；random = 在 window 内每天随机一个时刻 */
  scheduleMode: 'fixed',
  /** 随机窗口（同一天内，start < end；暂不支持跨午夜） */
  window: { start: '07:00', end: '09:00' },
  /** 已废弃：签到一律按北京时间，这个字段只为兼容老配置文件保留 */
  timeZone: '',
  /** 起来晚于签到时间也补一次 */
  catchUp: true,
  /** 签完在 DSH 里提示一句 */
  notify: true,
  /** Epic 每周免费游戏：关掉 = 面板不显示、不自动检查、不提醒 */
  epic: true,
  /** 每个服务单独开关，没写的按全局 enabled */
  providers: {},
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** 把分钟数写回 HH:MM */
function formatMinutes(minutes) {
  const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/**
 * 随机窗口：两端都必须是 HH:MM，且 end 必须晚于 start。
 * 不合法整段退回默认（不猜用户意思，也不支持跨午夜）。
 */
export function normalizeWindow(value, fallback = DEFAULT_CONFIG.window) {
  const src = value && typeof value === 'object' ? value : {}
  const startRaw = String(src.start || '')
  const endRaw = String(src.end || '')
  // 两端都得合法：只认对的、把错的换成默认会拼出一个用户没设过的窗口
  if (!HHMM_RE.test(startRaw) || !HHMM_RE.test(endRaw)) return { start: fallback.start, end: fallback.end }
  const startMin = parseHHMM(startRaw)
  const endMin = parseHHMM(endRaw)
  if (endMin <= startMin) return { start: fallback.start, end: fallback.end }
  return { start: startRaw, end: endRaw }
}

/**
 * 调度配置的指纹：时段、窗口任何一项变了，当天的抽签结果作废重抽。
 * 只用稳定字符串算，不依赖时间。
 */
export function scheduleHash(schedule) {
  const s = schedule && typeof schedule === 'object' ? schedule : {}
  const w = normalizeWindow(s.window, DEFAULT_CONFIG.window)
  return createHash('sha256')
    .update(`${s.mode === 'random' ? 'random' : 'fixed'}|${s.time || DEFAULT_CONFIG.time}|${w.start}|${w.end}`)
    .digest('hex')
    .slice(0, 16)
}

/**
 * 算出某一天的签到计划（纯函数）。
 *
 * - fixed：直接用 time
 * - random：在 window 内均匀抽一个分钟（含两端），抽到就用一整天
 * - 同一天、调度指纹没变时沿用 prev，不重抽（否则每次 tick 都会换时间）
 */
export function planFor(schedule, prev = null, now = new Date()) {
  const s = schedule && typeof schedule === 'object' ? schedule : {}
  const day = beijingDayKey(now)
  const hash = scheduleHash(s)
  if (prev && prev.day === day && prev.scheduleHash === hash && Number.isInteger(prev.minutes)) return prev
  const mode = s.mode === 'random' ? 'random' : 'fixed'
  let minutes
  if (mode === 'random') {
    const w = normalizeWindow(s.window, DEFAULT_CONFIG.window)
    const startMin = parseHHMM(w.start)
    const endMin = parseHHMM(w.end)
    minutes = endMin > startMin ? randomInt(startMin, endMin + 1) : startMin
  } else {
    minutes = parseHHMM(s.time)
    if (minutes === null) minutes = parseHHMM(DEFAULT_CONFIG.time)
  }
  return {
    day,
    at: `${day}T${formatMinutes(minutes)}:00+08:00`,
    minutes,
    scheduleHash: hash,
    createdAt: new Date(now).toISOString(),
  }
}

export function statePath(env = process.env) {
  return join(pluginHome(env), 'state.json')
}

export function configPath(env = process.env) {
  return join(pluginHome(env), 'config.json')
}

async function writeAtomic(file, text) {
  const dir = dirname(file)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  // 同 checkin-secrets：已存在的目录不会被 mkdir 的 mode 改，显式收紧一次。
  // 这个目录里同时放着 secrets.json，不能是 755。
  await chmod(dir, 0o700).catch(() => {})
  // 临时文件名带随机串：同一进程里两次写同一个文件（多个服务同时记账）不能共用一个 tmp
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 })
  try {
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
  // 签到历史不算机密，但同目录里是凭据，顺手也收紧
  await chmod(file, 0o600).catch(() => {})
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

/**
 * 日期字符串 YYYY-MM-DD。
 * 签到一律按北京时间算，timeZone 参数只为兼容老调用保留（传了也会被忽略）。
 */
export function dayKey(date = new Date(), _timeZone = '') {
  return beijingDayKey(date)
}

export async function loadConfig(env = process.env) {
  const saved = await readJson(configPath(env), {})
  const merged = { ...DEFAULT_CONFIG, ...(saved && typeof saved === 'object' ? saved : {}) }
  if (!merged.providers || typeof merged.providers !== 'object') merged.providers = {}
  return merged
}

export async function saveConfig(patch, env = process.env) {
  // 读改写整段加锁：面板、AI 工具、终端命令同时改设置时谁也不盖掉谁
  return exclusive(configPath(env), () => saveConfigUnlocked(patch, env))
}

async function saveConfigUnlocked(patch, env) {
  const current = await loadConfig(env)
  const next = { ...current, ...(patch || {}) }
  // 时间必须是 HH:MM
  if (!HHMM_RE.test(String(next.time || ''))) next.time = DEFAULT_CONFIG.time
  if (typeof next.timeZone !== 'string') next.timeZone = ''
  // 调度方式只有两种；随机窗口必须是同一天内 start < end
  if (next.scheduleMode !== 'random') next.scheduleMode = 'fixed'
  next.window = normalizeWindow(next.window, DEFAULT_CONFIG.window)
  next.epic = next.epic !== false
  // providers 按服务合并：面板只改一个服务时不能冲掉别的服务的单独设置。
  // 显式传 providers: null 才是「清空所有单独设置，回退到全局」。
  if (patch && patch.providers === null) {
    next.providers = {}
  } else if (patch && patch.providers && typeof patch.providers === 'object') {
    next.providers = { ...(current.providers || {}) }
    for (const [id, value] of Object.entries(patch.providers)) {
      if (value === null) {
        // 传 null = 删掉这个服务的单独设置，回退全局
        delete next.providers[id]
      } else if (value && typeof value === 'object') {
        next.providers[id] = { ...((current.providers && current.providers[id]) || {}), ...value }
      }
    }
  } else if (!next.providers || typeof next.providers !== 'object') {
    next.providers = {}
  }
  // 每个服务的 schedule 单独校验：null 删掉；mode 只认 fixed/random；time/window 不合法就丢掉该字段
  for (const [id, own] of Object.entries(next.providers)) {
    if (!own || typeof own !== 'object') continue
    if (own.schedule === null) { delete own.schedule; continue }
    if (!own.schedule || typeof own.schedule !== 'object') continue
    const s = own.schedule
    const cleaned = {}
    if (s.mode === 'fixed' || s.mode === 'random') cleaned.mode = s.mode
    if (HHMM_RE.test(String(s.time || ''))) cleaned.time = String(s.time)
    if (s.window && typeof s.window === 'object') cleaned.window = normalizeWindow(s.window, DEFAULT_CONFIG.window)
    if (Object.keys(cleaned).length) next.providers[id] = { ...own, schedule: cleaned }
    else { const copy = { ...own }; delete copy.schedule; next.providers[id] = copy }
  }
  await writeAtomic(configPath(env), `${JSON.stringify(next, null, 2)}\n`)
  return next
}

export { PROVIDER_EARLIEST_TIME }

/** 某个服务的单独设置（没写就跟着全局） */
export function providerConfig(config, id) {
  const own = (config && config.providers && config.providers[id]) || {}
  const ownSchedule = own.schedule && typeof own.schedule === 'object' ? own.schedule : {}
  const mode = ownSchedule.mode === 'fixed' || ownSchedule.mode === 'random'
    ? ownSchedule.mode
    : (config && config.scheduleMode === 'random' ? 'random' : 'fixed')
  const configured = HHMM_RE.test(String(ownSchedule.time || ''))
    ? ownSchedule.time
    : HHMM_RE.test(String(own.time || ''))
      ? own.time
      : (config && config.time) || DEFAULT_CONFIG.time
  // 单独设置也不能早于换轮，否则会提前耗尽重试次数或错过不补签时的 30 分钟窗口。
  const earliest = PROVIDER_EARLIEST_TIME[id]
  const time = earliest && configured < earliest ? earliest : configured
  const window = normalizeWindow(
    (ownSchedule.window && typeof ownSchedule.window === 'object' ? ownSchedule.window : null)
      || (config && config.window),
    DEFAULT_CONFIG.window,
  )
  // 随机窗口也不能早于换轮：起点抬到 earliest，终点跟着抬（保证仍 start < end）
  let startMin = parseHHMM(window.start)
  let endMin = parseHHMM(window.end)
  if (earliest && startMin < parseHHMM(earliest)) {
    startMin = parseHHMM(earliest)
    if (endMin <= startMin) endMin = Math.min(23 * 60 + 59, startMin + 60)
  }
  const schedule = {
    mode,
    time,
    window: { start: formatMinutes(startMin), end: formatMinutes(endMin) },
  }
  // Epic 整个关掉了：不管单独设置怎么写，都不自动检查
  const off = id === 'epic' && config && config.epic === false
  return {
    enabled: off ? false : own.enabled === undefined ? Boolean(config && config.enabled) : Boolean(own.enabled),
    time,
    catchUp: own.catchUp === undefined ? Boolean(config && config.catchUp) : Boolean(own.catchUp),
    schedule,
  }
}

// ── 状态 ──

function emptyProviderState() {
  return { lastAttempt: null, lastClaim: null, days: {}, streak: 0, totalPoints: 0, serverStreak: null }
}

/** 把老的单服务扁平结构搬成 providers.minimax */
function migrateLegacy(saved) {
  const looksLegacy = saved && (saved.days || saved.streak !== undefined || saved.lastAttempt)
    && !saved.providers
  if (!looksLegacy) return null
  return {
    // 迁移结果保持 version: 2（老版本按这个数判断结构）
    version: 2,
    providers: {
      minimax: {
        lastAttempt: saved.lastAttempt || null,
        lastClaim: saved.lastClaim || null,
        days: saved.days && typeof saved.days === 'object' ? saved.days : {},
        streak: Number(saved.streak) || 0,
        totalPoints: Number(saved.totalPoints) || 0,
      },
    },
    plans: {},
  }
}

export async function loadState(env = process.env) {
  const saved = await readJson(statePath(env), null)
  if (!saved || typeof saved !== 'object') {
    return { version: 2, providers: {}, plans: {} }
  }
  const migrated = migrateLegacy(saved)
  if (migrated) return migrated
  const providers = {}
  for (const [id, value] of Object.entries(saved.providers || {})) {
    providers[id] = {
      lastAttempt: value.lastAttempt || null,
      lastClaim: value.lastClaim || null,
      days: value.days && typeof value.days === 'object' ? value.days : {},
      streak: Number(value.streak) || 0,
      totalPoints: Number(value.totalPoints) || 0,
      // 服务端给的连续天数（没有这个概念的服务这里是 null）
      serverStreak: value.serverStreak === undefined || value.serverStreak === null
        ? null
        : Number(value.serverStreak) || 0,
      // 多账号：每个账号最近一次的结果（key 由 provider 给，稳定不随改名变）
      ...(value.accounts && typeof value.accounts === 'object' ? { accounts: value.accounts } : {}),
    }
  }
  // 计划（随机抽签结果）：老版本没有，读成空对象。
  // version 保持 2：老版本按这个数判断结构，新增的 plans 是向后兼容的附加字段。
  const plans = saved.plans && typeof saved.plans === 'object' ? saved.plans : {}
  return { version: 2, providers, plans }
}

export async function saveState(state, env = process.env) {
  return exclusive(statePath(env), () => saveStateUnlocked(state, env))
}

async function saveStateUnlocked(state, env) {
  // 每个服务只留最近 400 天
  for (const value of Object.values(state.providers || {})) {
    const keys = Object.keys(value.days || {}).sort()
    if (keys.length > KEEP_DAYS) {
      for (const key of keys.slice(0, keys.length - KEEP_DAYS)) delete value.days[key]
    }
  }
  if (!state.plans || typeof state.plans !== 'object') state.plans = {}
  await writeAtomic(statePath(env), `${JSON.stringify(state, null, 2)}\n`)
  return state
}

/**
 * 取（必要时抽取）某个服务「今天」的签到计划，并落盘。
 *
 * 读改写整段加锁：调度器和面板同时触发时只能有一份计划——
 * 两个人各抽一个时间，谁后写谁生效，面板显示的和实际执行的就对不上了。
 */
export async function ensurePlan(id, schedule, now = new Date(), env = process.env) {
  return exclusive(statePath(env), async () => {
    const state = await loadState(env)
    if (!state.plans || typeof state.plans !== 'object') state.plans = {}
    const prev = state.plans[id] || null
    const plan = planFor(schedule, prev, now)
    if (!prev || plan.day !== prev.day || plan.scheduleHash !== prev.scheduleHash || plan.minutes !== prev.minutes) {
      const today = beijingDayKey(now)
      // 只留当天的计划：昨天的抽签结果没有意义，还会越攒越多
      for (const key of Object.keys(state.plans)) {
        if (key !== id && state.plans[key] && state.plans[key].day !== today) delete state.plans[key]
      }
      state.plans[id] = plan
      await saveStateUnlocked(state, env)
    }
    return state.plans[id]
  })
}

/**
 * 今天还没签时，重新抽一次。
 * 已经签过（claimed / already_claimed）就拒绝——重抽一个已经过去的时间会误导用户。
 */
export async function rerollPlan(id, schedule, now = new Date(), env = process.env) {
  return exclusive(statePath(env), async () => {
    const state = await loadState(env)
    const today = beijingDayKey(now)
    const own = state.providers && state.providers[id]
    const entry = own ? dayEntry(own, id, today) : null
    if (entry && DONE_OUTCOMES.has(entry.outcome)) {
      return { ok: false, reason: 'already_done', plan: (state.plans && state.plans[id]) || null }
    }
    if (!state.plans || typeof state.plans !== 'object') state.plans = {}
    const prev = state.plans[id] || null
    let plan = planFor(schedule, null, now)
    // 随机窗口不止一分钟时，尽量给一个不同的时刻（抽不到就算了，不强求）
    for (let i = 0; i < 8 && prev && plan.day === prev.day && plan.minutes === prev.minutes; i += 1) {
      plan = planFor(schedule, null, now)
    }
    state.plans[id] = plan
    await saveStateUnlocked(state, env)
    return { ok: true, plan }
  })
}

/** 删掉某个服务的计划（删服务时用） */
export async function deletePlan(id, env = process.env) {
  return exclusive(statePath(env), async () => {
    const state = await loadState(env)
    if (!state.plans || !state.plans[id]) return false
    delete state.plans[id]
    await saveStateUnlocked(state, env)
    return true
  })
}

/** 取某个服务的记录（没有就建一个空的） */
export function providerState(state, id) {
  if (!state.providers) state.providers = {}
  if (!state.providers[id]) state.providers[id] = emptyProviderState()
  return state.providers[id]
}

/**
 * 记一次签到尝试（成功 / 已签 / 失败都记）。
 *
 * 记账规则（这几条以前是错的，会把人骗了）：
 *   - 只有 claimed / already_claimed 才写进 days 并参与连续天数；dry-run、失败不写
 *   - 同一天重复记录是幂等的：不会把连续天数越加越多
 *   - 连续天数按 days 里的真实日期重算，不做累加
 *   - 累计积分按 days 里 claimed 的分重算，不做累加
 *   - 服务端给了连续天数（灵犀/DuMate）就以服务端为准，断了能立刻看出来
 *
 * @param {string} id 服务 id
 * @param {object} result provider 返回的结果
 */
export async function recordAttempt(id, result, env = process.env) {
  // 读改写整段加锁：几个服务并行签到、各自记账时不能互相覆盖
  return exclusive(statePath(env), () => recordAttemptUnlocked(id, result, env))
}

/** 把多账号的逐条结果整理成 { key: 最近一次结果 }（只保留这次跑到的账号 = 现在还在的账号） */
function accountsFrom(perAccount, day, at) {
  const out = {}
  perAccount.forEach((p, i) => {
    if (!p || typeof p !== 'object') return
    const key = String(p.key || p.label || i + 1)
    out[key] = {
      label: String(p.label || key),
      day,
      at,
      ok: Boolean(p.ok),
      outcome: String(p.outcome || (p.ok ? 'claimed' : 'failed')),
      points: Number(p.points) || 0,
      message: String(p.message || ''),
    }
  })
  return out
}

// 旧版可能在换轮前就记了「今天已签」。有明确时间戳时允许重签，也不能沿用上一轮的分数。
function dayEntry(own, id, day) {
  const entry = own?.days?.[day]
  // #10：旧版小浣熊可能把 granted:false 写成已领。升级当天先让调度器复核一次。
  if (id === 'xiaohuanxiong' && entry?.outcome === OUTCOME.ALREADY && !entry.verified) return null
  if (entry?.at && PROVIDER_EARLIEST_TIME[id] && Date.parse(entry.at) < providerRefreshAt(id, day)) return null
  return entry
}

async function recordAttemptUnlocked(id, result, env) {
  const state = await loadState(env)
  const own = providerState(state, id)
  const day = result.day || dayKey(new Date(), result.timeZone || '')
  own.lastAttempt = {
    at: new Date().toISOString(),
    day,
    ok: Boolean(result.ok),
    outcome: result.outcome || '',
    points: Number(result.points) || 0,
    dayNo: Number(result.dayNo) || 0,
    message: result.message || '',
  }

  if (Array.isArray(result.perAccount) && result.outcome !== 'dry-run') {
    own.accounts = accountsFrom(result.perAccount, day, own.lastAttempt.at)
  }

  const done = Boolean(result.ok) && DONE_OUTCOMES.has(result.outcome)

  if (done) {
    const previous = dayEntry(own, id, day)
    // 重签成功才纠正旧版的错日记录。上一轮确实领到的分保留在昨天，不覆盖已有的领取记录。
    const early = own.days[day]
    if (!previous && early?.outcome === OUTCOME.CLAIMED) {
      const yesterday = shiftDayKey(day, -1)
      if (own.days[yesterday]?.outcome !== OUTCOME.CLAIMED) {
        own.days[yesterday] = { ...early, day: yesterday }
      }
    }
    // 同一天已经记过：保留更「有料」的那条（claimed 优于 already_claimed，且不丢分）
    const keepClaimed = previous
      && previous.outcome === 'claimed'
      && (result.outcome !== 'claimed' || (Number(previous.points) || 0) >= (Number(result.points) || 0))
    own.days[day] = {
      day,
      outcome: keepClaimed ? previous.outcome : (result.outcome || 'claimed'),
      ...(id === 'xiaohuanxiong' ? { verified: true } : {}),
      points: keepClaimed ? (Number(previous.points) || 0) : (Number(result.points) || 0),
      dayNo: Number(result.dayNo) || Number(previous && previous.dayNo) || 0,
      at: own.lastAttempt.at,
    }
    // lastClaim 只记真的领到分的那次
    if (result.outcome === 'claimed' && (Number(result.points) || 0) > 0) {
      own.lastClaim = { ...own.lastAttempt }
    }
  } else if (id === 'xiaohuanxiong' && result.outcome === OUTCOME.NOT_YET && result.panel?.claimable
    && own.days[day]?.outcome === OUTCOME.ALREADY && !own.days[day].verified) {
    // 仅纠正旧版当天的误报，不改历史、已核实的记录或真实领取的分数。
    delete own.days[day]
  } else if (result.outcome === 'dry-run') {
    // 只看没领：什么都不改，连失败计数都不动
    await saveState(state, env)
    return state
  }

  // 账本重算（不是累加）
  own.streak = streakFromDays(own.days)
  own.totalPoints = pointsFromDays(own.days)

  // 服务端连续天数优先：断了要立刻显示断，不能继续挂着旧数字。
  // 只认服务端真的报了数字的情况——AStudio 这类没有连续天数概念的压根不传，
  // 不能让它把本地重算出来的连续天数清零。
  const serverStreak = Number(result.consecutiveDays)
  const hasServerStreak = result.consecutiveDays !== undefined
    && result.consecutiveDays !== null
    && Number.isFinite(serverStreak)
    && serverStreak >= 0
  if (done && hasServerStreak) {
    own.serverStreak = serverStreak
    own.streak = serverStreak
  }

  await saveState(state, env)
  return state
}

/** 今天签过了吗（按天，按服务） */
export function claimedToday(state, id, timeZone = '') {
  const own = state && state.providers ? state.providers[id] : null
  if (!own || !own.days) return false
  const day = dayKey(new Date(), timeZone)
  const entry = dayEntry(own, id, day)
  return Boolean(entry && (entry.outcome === 'claimed' || entry.outcome === 'already_claimed'))
}

/**
 * 今天还要重试的账号。Qoder 各账号可能尚未换轮，小浣熊各账号可能尚未到账。
 * 多账号时一个账号失败不该被别的账号的成功盖住（#多账号互不冲突）。
 */
export function pendingAccounts(state, id) {
  const own = state && state.providers ? state.providers[id] : null
  if (!own || !own.accounts) return []
  const today = dayKey()
  return Object.entries(own.accounts)
    .filter(([, a]) => a && a.day === today && !isSettled(a, id))
    .map(([key, a]) => ({ key, ...a }))
}

/** 这个账号今天的结果是不是不用再试了 */
export function isSettled(a, id) {
  const outcome = String((a && a.outcome) || '')
  if ((id === 'qoder' || id === 'xiaohuanxiong') && outcome === OUTCOME.NOT_YET) return false
  return DONE_OUTCOMES.has(outcome) || BENIGN_OUTCOMES.has(outcome) || NEEDS_USER_OUTCOMES.has(outcome) || outcome === 'dry-run'
}

/** 这个服务今天彻底签完了吗：当天有成功记录，而且没有还要重试的账号 */
export function providerDoneToday(state, id) {
  return claimedToday(state, id) && pendingAccounts(state, id).length === 0
}

/** 最近 N 天的记录（新的在前），给面板画表。日期一律北京时间 */
export function recentDays(state, id, count = 14, _timeZone = '') {
  const own = state && state.providers ? state.providers[id] : null
  return recentDayKeys(count).map((day, i) => ({
    day,
    entry: (i === 0 ? dayEntry(own, id, day) : own?.days?.[day]) || null,
  }))
}
