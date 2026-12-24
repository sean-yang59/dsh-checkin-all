// lib/providers/dumate.js — 百度 DuMate（搭子）签到领积分（双端）+ 成长计划抽奖
//
// 接口（DuMate 桌面端自己用的，走 console.bce.baidu.com，认证靠解密出来的 cookie）：
//   GET  /api/dumate/points/loginBonusInfo   签到状态
//   POST /api/dumate/points/loginBonus       领今天的分
//   GET  /api/dumate/points/quota_overview   积分总览（带 ignoreLoginBonus=true 才不触发签到）
//
// 抽奖（「成长计划」活动 growth_plan_2026，2026-12-31 结束）：
//   GET  /api/dumate/activity/growth-plan/draw/status?source=pc   剩余次数 + 奖池 + 我的中奖记录
//   POST /api/dumate/activity/growth-plan/draw                    抽一次
//   POST /api/dumate/activity/growth-plan/prize/claim             领实物奖（要填收货人，插件不代领）
// 次数是活动发的（邀请好友、完成成长计划任务），免费、不花积分；没有次数时接口回
// {"code":410112,"message":"抽奖次数不足"}。request-id 要同时放进 body 的 x-bce-request-id
// 和请求头 X-Bce-Request-Id，照 App 的写法来。
//
// 双端签到：服务端按 x-dumate-client-type 区分「网页端 / 客户端」，两端每天各能领一次
// （网页端 200 + 客户端 300 = 500，entranceText 原话「每日签到双端领 500 积分」）。
// loginBonusInfo 的 hasIssued 是「当前这一端」今天领没领，signInDays / totalPoints 是账户共享的
// （双端都签的日子在 signInDays 里出现两次）。所以这里两端各查一次、各领一次。
// 客户端那端还要带 dumate-version；X-Dumate-Device-Id / X-Dumate-Channel 有就带（App 也是可选的）。
//
// 关键：请求必须带 **csrftoken** 头，值来自 bce-user-info cookie（去掉引号）。
// 少了它服务端一律回 {"success":false,"message":{"global":"登录凭证已过期，请重新登录"}}——
// 这句话是误导的，cookie 其实好好的。
//
// 凭据：DuMate 把 cookie 加密存在 auth.json 的 cookies 字段里：
//   base64( iv(12) || authTag(16) || ciphertext )，AES-256-GCM
//   密钥是同目录的 .cookie-key（32 字节）
// 目录：~/Library/Application Support/qianfan-desktop-app
//
// 「今天」按北京时间算（接口返回的 signInDays 是北京日期），和灵犀一样。

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createDecipheriv, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getManual, listAccounts } from '../checkin-secrets.js'
import { OUTCOME, mergeAccountResults } from './base.js'
import { CHECKIN_TZ, beijingDayKey } from '../tz.js'

const HOST = 'https://console.bce.baidu.com'
/** DuMate 按北京时间算日期 */
export const DUMATE_TZ = CHECKIN_TZ
/** 桌面端上报的版本号（dumate-version 头 + UA），跟本机 App 保持一致即可 */
export const DUMATE_VERSION = '1.0.99'

const HEADERS = {
  accept: 'application/json',
  'content-type': 'application/json',
  origin: HOST,
  referer: `${HOST}/`,
  'user-agent': `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) DuMate/${DUMATE_VERSION} Chrome/150.0.7871.114 Electron/43.1.1 Safari/537.36`,
}

/** 双端：网页端 + 客户端，每天各领一次 */
export const DUMATE_ENDS = Object.freeze([
  Object.freeze({ id: 'web', label: '网页端' }),
  Object.freeze({ id: 'desktop', label: '客户端' }),
])

/** DuMate 的数据目录 */
export function dumateDataDir(env = process.env) {
  const override = (env.DUMATE_DATA_DIR || '').trim()
  if (override) return override
  const home = env.HOME || homedir()
  const candidates = [
    join(home, 'Library', 'Application Support', 'qianfan-desktop-app'),
    join(home, 'AppData', 'Roaming', 'qianfan-desktop-app'),
    join(home, '.config', 'qianfan-desktop-app'),
  ]
  for (const dir of candidates) if (existsSync(dir)) return dir
  return candidates[0]
}

/**
 * 客户端那端的附加头（和 App 的 bceConsoleRequest 一致）：
 *   dumate-version      App 版本
 *   X-Dumate-Device-Id  {数据目录}/qianfan_desk_xdg/data/sts/device_id.json 里的 device_id（没有就不带）
 *   X-Dumate-Channel    {数据目录}/channel_distributor 文件内容，没有就 default
 * 手动 Cookie / VPS 场景读不到这些文件也能签，服务端只按 client-type + cookie 区分端。
 */
export async function desktopExtras(env = process.env) {
  const dir = dumateDataDir(env)
  const headers = { 'dumate-version': DUMATE_VERSION }
  try {
    const parsed = JSON.parse(await readFile(join(dir, 'qianfan_desk_xdg', 'data', 'sts', 'device_id.json'), 'utf8'))
    const id = parsed && typeof parsed.device_id === 'string' ? parsed.device_id.trim() : ''
    if (id) headers['x-dumate-device-id'] = id
  } catch { /* 没有设备号文件就不带 */ }
  let channel = ''
  try { channel = (await readFile(join(dir, 'channel_distributor'), 'utf8')).trim() } catch { /* 没有渠道文件 */ }
  headers['x-dumate-channel'] = channel || 'default'
  return headers
}

/**
 * 解密 DuMate 的 cookie 数组。
 * @returns {Promise<Array<{name,value,domain,expirationDate}>>}
 */
export async function decryptCookies(env = process.env) {
  const dir = dumateDataDir(env)
  const authPath = join(dir, 'auth.json')
  const keyPath = join(dir, '.cookie-key')
  if (!existsSync(authPath)) {
    throw Object.assign(new Error('没找到 DuMate 的 auth.json，确认搭子装好并登录过'), { code: 'DUMATE_NO_AUTH' })
  }
  if (!existsSync(keyPath)) {
    throw Object.assign(new Error('没找到 DuMate 的 .cookie-key，无法解密登录凭据'), { code: 'DUMATE_NO_KEY' })
  }
  const key = await readFile(keyPath)
  if (key.length !== 32) {
    throw Object.assign(new Error(`DuMate 的 .cookie-key 长度不对（${key.length}，应为 32）`), { code: 'DUMATE_BAD_KEY' })
  }
  const auth = JSON.parse(await readFile(authPath, 'utf8'))
  const encoded = auth && auth.cookies
  if (typeof encoded !== 'string' || !encoded) {
    throw Object.assign(new Error('DuMate 的 auth.json 里没有 cookies，先在搭子里登录一次'), { code: 'DUMATE_NOT_LOGGED_IN' })
  }
  const buffer = Buffer.from(encoded, 'base64')
  const iv = buffer.subarray(0, 12)
  const tag = buffer.subarray(12, 28)
  const ciphertext = buffer.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  const cookies = JSON.parse(plaintext)
  if (!Array.isArray(cookies)) {
    throw Object.assign(new Error('DuMate 的 cookie 解出来不是数组'), { code: 'DUMATE_BAD_COOKIES' })
  }
  return cookies
}

/** 按 hostname 过滤出该带的 cookie（和 App 的 buildCookieHeader 一致） */
export function cookiesForHost(cookies, hostname) {
  const matched = cookies.filter((c) => {
    if (!c || !c.name || !c.value) return false
    const domain = String(c.domain || '').replace(/^\./, '')
    if (!domain) return true
    return hostname === domain || hostname.endsWith(`.${domain}`)
  })
  return matched
}

/** csrftoken 头：来自 bce-user-info cookie，去掉首尾引号 */
export function csrfToken(cookies, hostname) {
  const found = cookiesForHost(cookies, hostname).find(c => c.name === 'bce-user-info')
  return found ? String(found.value).replace(/^["']+|["']+$/g, '') : ''
}

/** 把 "a=1; b=2" 这种 Cookie 串解析成 cookie 数组（给手动配置用） */
export function parseCookieHeader(header) {
  return String(header || '').split(/;\s*/).filter(Boolean).map((pair) => {
    const i = pair.indexOf('=')
    if (i <= 0) return null
    return { name: pair.slice(0, i).trim(), value: pair.slice(i + 1) }
  }).filter(Boolean)
}

/** 「只用本机 App 的登录」的标记 */
const LOCAL = Object.freeze({ local: true })

async function session(env, account = null) {
  // account = LOCAL：只读本机 App（多账号时本机那个也单独签）
  const localOnly = Boolean(account && account.local === true)
  // 指定了账号（多账号）：直接用这个账号的 cookie
  if (account && !localOnly && account.cookie) {
    const cookieHeader = String(account.cookie).trim()
    const csrf = csrfToken(parseCookieHeader(cookieHeader), new URL(HOST).hostname)
    if (!csrf) {
      throw Object.assign(new Error('这个账号的 Cookie 里没有 bce-user-info（csrftoken）'), { code: 'DUMATE_NO_CSRF' })
    }
    return { cookieHeader, csrf, account }
  }
  // 手动配置优先：直接给 Cookie 串（含 bce-user-info 做 csrftoken）
  const accounts = localOnly ? [] : await listAccounts('dumate', env)
  const first = accounts.find(a => a.cookie)
  if (first) {
    const cookieHeader = String(first.cookie).trim()
    const csrf = csrfToken(parseCookieHeader(cookieHeader), new URL(HOST).hostname)
    if (!csrf) {
      throw Object.assign(new Error('手动 Cookie 里没有 bce-user-info（csrftoken）'), { code: 'DUMATE_NO_CSRF' })
    }
    return { cookieHeader, csrf, account: first }
  }
  const manual = localOnly ? null : await getManual('dumate', env)
  if (manual?.cookie) {
    const cookieHeader = String(manual.cookie).trim()
    const csrf = csrfToken(parseCookieHeader(cookieHeader), new URL(HOST).hostname)
    if (!csrf) {
      throw Object.assign(new Error('手动 Cookie 里没有 bce-user-info（csrftoken）'), { code: 'DUMATE_NO_CSRF' })
    }
    return { cookieHeader, csrf }
  }
  const cookies = await decryptCookies(env)
  const hostname = new URL(HOST).hostname
  const matched = cookiesForHost(cookies, hostname)
  const cookieHeader = matched.map(c => `${c.name}=${c.value}`).join('; ')
  const csrf = csrfToken(cookies, hostname)
  if (!cookieHeader) {
    throw Object.assign(new Error('DuMate 的 cookie 里没有能用于 console.bce.baidu.com 的项'), { code: 'DUMATE_NO_COOKIE' })
  }
  if (!csrf) {
    throw Object.assign(new Error('DuMate 的 cookie 里没有 bce-user-info（csrftoken），先在搭子里重新登录'), { code: 'DUMATE_NO_CSRF' })
  }
  return { cookieHeader, csrf }
}

async function call(path, { method = 'GET', env = process.env, body, timeoutMs = 20_000, account = null, clientType = 'web', headers = {} } = {}) {
  const { cookieHeader, csrf } = await session(env, account)
  const data = method === 'POST' ? JSON.stringify(body === undefined ? {} : body) : undefined
  const response = await fetch(`${HOST}${path}`, {
    method,
    headers: {
      ...HEADERS,
      'x-dumate-client-type': clientType,
      ...(clientType === 'desktop' ? await desktopExtras(env) : {}),
      cookie: cookieHeader,
      csrftoken: csrf,
      ...(data ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(data ? { body: data } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* 非 JSON */ }
  if (!response.ok || !json) {
    throw Object.assign(
      new Error(`DuMate 接口返回 HTTP ${response.status}`),
      { code: 'DUMATE_HTTP_ERROR', detail: text.slice(0, 300) },
    )
  }
  // 业务失败：注意「登录凭证已过期」也可能是缺 csrftoken 头导致的，这里带上 code 便于排查
  if (json.success === false) {
    const message = typeof json.message === 'string'
      ? json.message
      : (json.message && (json.message.global || Object.values(json.message)[0])) || '未知错误'
    throw Object.assign(new Error(message), { code: 'DUMATE_API_ERROR', detail: json })
  }
  return json
}

export { beijingDayKey }

/**
 * 把 DuMate 的签到信息归一化成面板认的签到表。
 * loginBonusInfo 给的是 hasIssued / signInDays / totalTimes / totalPoints，
 * 没有逐天明细，所以这里按 signInDays 造一张「最近 7 天」的表。
 */
export function normalizeDumatePanel(info, now = new Date()) {
  const days = Array.isArray(info && info.signInDays) ? info.signInDays : []
  const todayKey = beijingDayKey(now)
  const hasIssued = Boolean(info && info.hasIssued)
  const perDay = Number(info && info.totalPoints) && Number(info.totalTimes)
    ? Math.round(Number(info.totalPoints) / Number(info.totalTimes))
    : 0

  // 最近 7 天（含今天），标出签过哪几天
  const list = []
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * 86_400_000)
    const key = beijingDayKey(d)
    const signed = days.includes(key)
    const isToday = key === todayKey
    list.push({
      dayNo: 7 - i,
      date: key,
      points: signed ? perDay : perDay,
      bonusPoints: 0,
      // 1 未到 / 2 可领 / 3 已领 / 4 未开放
      status: signed ? 3 : isToday ? (hasIssued ? 3 : 2) : 1,
      isToday,
    })
  }

  const today = list.find(d => d.isToday) || null
  return {
    scene: 0,
    days: list,
    today,
    claimable: Boolean(today && today.status === 2),
    claimedDays: list.filter(d => d.status === 3).length,
    totalPoints: Number(info && info.totalPoints) || 0,
    // 搭子的 totalPoints 本身就是账户累计（服务端算的），给面板一个统一字段
    accountCredits: Number(info && info.totalPoints) || 0,
    totalTimes: Number(info && info.totalTimes) || 0,
    consecutiveDays: countStreak(days, todayKey),
    todayReward: perDay,
    entranceText: (info && info.entranceText) || '',
    issuedToast: (info && info.issuedToast) || '',
  }
}

/** 从 signInDays 里数出连续签到天数（从今天或昨天往前数） */
export function countStreak(signInDays, todayKey) {
  if (!Array.isArray(signInDays) || !signInDays.length) return 0
  const set = new Set(signInDays)
  const pad = n => String(n).padStart(2, '0')
  const shift = (base, days) => {
    const d = new Date(`${base}T12:00:00Z`)
    d.setUTCDate(d.getUTCDate() + days)
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  }
  // 今天没签就从昨天开始数（昨天签过也算连续）
  let cursor = set.has(todayKey) ? todayKey : shift(todayKey, -1)
  let streak = 0
  while (set.has(cursor)) {
    streak += 1
    cursor = shift(cursor, -1)
  }
  return streak
}

export function describeDumatePanel(panel) {
  if (!panel || !panel.days.length) return '签到信息读不出来'
  const today = panel.today
  if (!today) return '签到信息里没有今天'
  if (today.status === 3) {
    return `今天（${today.date}）已经签过了${panel.totalPoints ? `，累计 ${panel.totalPoints} 积分` : ''}`
  }
  if (today.status === 2) {
    return `今天（${today.date}）还没签${panel.todayReward ? `，可领约 ${panel.todayReward} 积分` : ''}`
  }
  return `今天（${today.date}）不可签`
}

/**
 * 双端签到表：在单端归一化的基础上，用两端各自的 hasIssued 决定今天还能不能领。
 * infos = { web: loginBonusInfo.result | null, desktop: ... }，errors = { web: Error, desktop: Error }。
 * signInDays / totalPoints 两端返回的是同一份账户数据，取读到的那一端即可。
 */
export function normalizeDumateDualPanel(infos, now = new Date(), errors = {}) {
  const web = infos && infos.web
  const desktop = infos && infos.desktop
  const base = normalizeDumatePanel(web || desktop || {}, now)
  const ends = DUMATE_ENDS.map((e) => {
    const info = infos && infos[e.id]
    const error = errors && errors[e.id]
    return {
      id: e.id,
      label: e.label,
      // true 已领 / false 可领 / null 没读到
      issued: info ? Boolean(info.hasIssued) : null,
      ...(error ? { error: error.message } : {}),
    }
  })
  const claimable = ends.some(e => e.issued === false)
  const allIssued = ends.every(e => e.issued === true)
  const today = base.today
    ? { ...base.today, status: claimable ? 2 : allIssued ? 3 : base.today.status }
    : base.today
  const days = base.days.map(d => (d.isToday && today ? { ...d, status: today.status } : d))
  return {
    ...base,
    days,
    today,
    claimable,
    claimedDays: days.filter(d => d.status === 3).length,
    ends,
  }
}

export function describeDumateDualPanel(panel) {
  if (!panel || !panel.today) return describeDumatePanel(panel)
  const date = panel.today.date
  const ends = panel.ends || []
  const issued = ends.filter(e => e.issued === true).map(e => e.label)
  const pending = ends.filter(e => e.issued === false).map(e => e.label)
  const broken = ends.filter(e => e.issued === null)
  let text
  if (!pending.length && issued.length === ends.length && ends.length) {
    text = `今天（${date}）双端都已签过${panel.totalPoints ? `，累计 ${panel.totalPoints} 积分` : ''}`
  } else if (issued.length && pending.length) {
    text = `今天（${date}）${issued.join('、')}已签，${pending.join('、')}还没签`
  } else if (pending.length) {
    text = `今天（${date}）${pending.join('、')}都还没签`
  } else {
    text = describeDumatePanel(panel)
  }
  if (broken.length) text += `（${broken.map(e => e.label).join('、')}状态读不到）`
  return text
}

/** 两端各查一次签到状态；全读不到才抛错，单端读不到记在 errors 里 */
async function fetchEndInfos({ env = process.env, account = null } = {}) {
  const opt = account ? { account } : {}
  const settled = await Promise.allSettled(
    DUMATE_ENDS.map(e => call('/api/dumate/points/loginBonusInfo', { env, clientType: e.id, ...opt })),
  )
  const infos = {}
  const errors = {}
  DUMATE_ENDS.forEach((e, i) => {
    const s = settled[i]
    if (s.status === 'fulfilled') infos[e.id] = s.value.result || {}
    else errors[e.id] = s.reason
  })
  if (!infos.web && !infos.desktop) throw errors.web || errors.desktop
  return { infos, errors }
}

/** 一次运行最多抽几次：服务端 remaining 万一不变，也不能在这儿空转 */
export const DUMATE_DRAW_LIMIT = 10

/** 抽奖开关：DUMATE_DRAW=0 关掉（默认开；次数是活动白给的，不花积分） */
export function drawEnabled(env = process.env) {
  const v = String(env.DUMATE_DRAW ?? '').trim().toLowerCase()
  return !(v === '0' || v === 'false' || v === 'no' || v === 'off')
}

/** draw/status 归一化：剩余次数 + 奖池 + 我的中奖记录 */
export function normalizeDrawStatus(result) {
  const r = result || {}
  const remaining = Number(r.remaining_draws)
  return {
    remaining: Number.isFinite(remaining) && remaining > 0 ? Math.floor(remaining) : 0,
    prizes: Array.isArray(r.prizes) ? r.prizes : [],
    myPrizes: Array.isArray(r.my_prizes) ? r.my_prizes : [],
  }
}

export async function fetchDrawStatus({ env = process.env, account = null } = {}) {
  const json = await call('/api/dumate/activity/growth-plan/draw/status?source=pc', {
    env, account, clientType: 'desktop',
  })
  return normalizeDrawStatus(json.result)
}

/** 抽一次：request-id 同时放 body 和请求头（和 App 的 draw() 一致） */
export async function drawOnce({ env = process.env, account = null } = {}) {
  const requestId = randomUUID()
  const json = await call('/api/dumate/activity/growth-plan/draw', {
    method: 'POST',
    env,
    account,
    clientType: 'desktop',
    body: { source: 'pc', 'x-bce-request-id': requestId },
    headers: { 'X-Bce-Request-Id': requestId },
  })
  const r = json.result || {}
  const rest = Number(r.remaining_draws)
  return {
    recordId: r.draw_record_id || '',
    name: r.prize_name || '',
    type: r.prize_type || '',
    value: Number(r.prize_value) || 0,
    remaining: Number.isFinite(rest) ? Math.max(0, Math.floor(rest)) : null,
  }
}

/**
 * 把现有的免费次数抽完（最多 maxDraws 次）。
 * 抽奖是签到的附带动作：次数不足 / 风控 / 接口报错都不往上抛，放在 error 里由调用方写进消息。
 */
export async function drawAll({ env = process.env, account = null, maxDraws = DUMATE_DRAW_LIMIT } = {}) {
  const status = await fetchDrawStatus({ env, account })
  const draws = []
  let remaining = status.remaining
  let error = null
  while (remaining > 0 && draws.length < maxDraws) {
    try {
      const one = await drawOnce({ env, account })
      draws.push(one)
      remaining = one.remaining === null ? Math.max(0, remaining - 1) : one.remaining
    } catch (e) {
      error = e
      break
    }
  }
  return { before: status.remaining, remaining, draws, error }
}

/** 抽奖结果 → { count, points, names, physical, membership } */
export function summarizeDraws(draws) {
  const list = Array.isArray(draws) ? draws.filter(Boolean) : []
  return {
    count: list.length,
    // 积分奖才是到账的积分；实物 / 会员卡不改积分
    points: list.filter(d => d.type === 'POINTS').reduce((s, d) => s + (Number(d.value) || 0), 0),
    names: list.map(d => d.name || '奖品').filter(Boolean),
    physical: list.filter(d => d.type === 'PHYSICAL'),
    membership: list.filter(d => d.type === 'MEMBERSHIP'),
  }
}

/** 抽奖结果的一句话，接在签到消息后面 */
export function describeDraws(result) {
  if (!result) return ''
  if (result.error) return `；抽奖失败：${result.error.message}`
  const s = summarizeDraws(result.draws)
  if (!s.count) return ''
  let text = `；抽奖 ${s.count} 次：${s.names.join('、')}`
  if (s.points) text += `，共 +${s.points} 积分`
  if (s.physical.length) {
    text += `；实物奖（${s.physical.map(d => d.name).join('、')}）要去 App 的成长计划里领，并填收货信息`
  }
  return text
}

export function createDumateProvider({ log = () => {}, env = process.env } = {}) {
  const account = async () => {
    try {
      const { csrf } = await session(env)
      const dir = dumateDataDir(env)
      return {
        loggedIn: true,
        label: '已登录',
        detail: `csrftoken · ${dir.split('/').pop()}`,
      }
    } catch (error) {
      return { loggedIn: false, label: '未登录', detail: error.message, code: error.code }
    }
  }

  const panelOf = async () => {
    const { infos, errors } = await fetchEndInfos({ env })
    const panel = normalizeDumateDualPanel(infos, new Date(), errors)
    return { ...panel, timeZone: DUMATE_TZ, description: describeDumateDualPanel(panel) }
  }

  return {
    id: 'dumate',
    name: '百度 DuMate',
    short: '搭子',
    color: '#2932e1',
    unit: '积分',
    /** 按北京时间算日期 */
    timeZoneMode: 'fixed',
    timeZone: DUMATE_TZ,

    account,
    needsLogin: async () => !(await account()).loggedIn,
    panel: panelOf,

    /** 单个账号签一次：网页端、客户端各领各的，领完把免费抽奖次数抽掉 */
    async runOne(account, { trigger = 'manual', dryRun = false, label = '' } = {}) {
      const startedAt = Date.now()
      const opt = account ? { account } : {}
      /** 抽奖：次数不够、风控、接口报错都不影响签到结果 */
      const lottery = async () => {
        if (!drawEnabled(env)) return null
        try {
          const r = await drawAll({ env, ...opt })
          if (r.draws.length) log(`dsh-checkin-all: [搭子] 抽奖 ${r.draws.length} 次：${summarizeDraws(r.draws).names.join('、')}`)
          return r
        } catch (error) {
          log(`dsh-checkin-all: [搭子] 抽奖失败 ${error.message}`, 'warn')
          return { draws: [], error }
        }
      }
      try {
        const { infos, errors } = await fetchEndInfos({ env, ...opt })
        const before = normalizeDumateDualPanel(infos, new Date(), errors)
        log(`dsh-checkin-all: [搭子] ${describeDumateDualPanel(before)}`)
        const day = beijingDayKey()

        if (dryRun) {
          // 干跑只看次数，不抽
          let drawsAvailable = null
          if (drawEnabled(env)) {
            drawsAvailable = await fetchDrawStatus({ env, ...opt }).then(s => s.remaining).catch(() => null)
          }
          return {
            ok: true, outcome: OUTCOME.DRY, provider: 'dumate', trigger, timeZone: DUMATE_TZ,
            panel: before, day, elapsedMs: Date.now() - startedAt,
            ...(drawsAvailable === null ? {} : { drawsAvailable }),
            message: describeDumateDualPanel(before)
              + (drawsAvailable ? `；还有 ${drawsAvailable} 次抽奖` : ''),
          }
        }

        const pending = DUMATE_ENDS.filter(e => infos[e.id] && !infos[e.id].hasIssued)
        if (!pending.length) {
          // 有一端没读到、另一端已签：不能算「今天已完成」，抛错让调度稍后再试那一端
          if (errors.web || errors.desktop) throw errors.web || errors.desktop
          // 签到早领过了，但成长计划的抽奖次数可能还在：照样抽掉
          const draw = await lottery()
          const drawn = draw && draw.draws.length ? summarizeDraws(draw.draws) : null
          return {
            ok: true,
            outcome: drawn ? OUTCOME.CLAIMED : OUTCOME.ALREADY,
            provider: 'dumate', trigger, timeZone: DUMATE_TZ,
            points: drawn ? drawn.points : 0,
            dayNo: before.today ? before.today.dayNo : 0, day,
            consecutiveDays: before.consecutiveDays,
            panel: before,
            ...(drawn ? { draws: draw.draws } : {}),
            message: describeDumateDualPanel(before) + describeDraws(draw),
            elapsedMs: Date.now() - startedAt,
          }
        }

        // 逐端领：每领一次读回账户总积分，差值就是这一端领到的分
        let totalPoints = Number((infos.web || infos.desktop).totalPoints) || 0
        const gainedPerEnd = {}
        const claimErrors = []
        for (const e of pending) {
          try {
            await call('/api/dumate/points/loginBonus', { method: 'POST', env, body: {}, clientType: e.id, ...opt })
            infos[e.id] = { ...infos[e.id], hasIssued: true }
            let gained = 0
            try {
              const info2 = await call('/api/dumate/points/loginBonusInfo', { env, clientType: e.id, ...opt })
              const newTotal = Number(info2.result && info2.result.totalPoints) || 0
              gained = Math.max(0, newTotal - totalPoints)
              if (newTotal) totalPoints = newTotal
              infos[e.id] = info2.result || infos[e.id]
            } catch { /* 读不到就用 0，下面统一兜底 */ }
            gainedPerEnd[e.id] = gained
          } catch (error) {
            claimErrors.push({ end: e, error })
          }
        }
        if (!Object.keys(gainedPerEnd).length) throw claimErrors[0].error

        const after = normalizeDumateDualPanel(infos, new Date(), errors)
        const gained = Object.values(gainedPerEnd).reduce((s, n) => s + n, 0) || after.todayReward || 0
        const breakdown = DUMATE_ENDS
          .filter(e => gainedPerEnd[e.id] !== undefined)
          .map(e => `${e.label} +${gainedPerEnd[e.id]}`)
          .join('，')
        // 签到领完再抽：成长计划有靠签到攒次数的情况，顺序反了会少抽
        const draw = await lottery()
        const drawn = draw && draw.draws.length ? summarizeDraws(draw.draws) : null
        const result = {
          ok: true,
          outcome: OUTCOME.CLAIMED,
          provider: 'dumate',
          trigger,
          timeZone: DUMATE_TZ,
          points: gained + (drawn ? drawn.points : 0),
          dayNo: after.today ? after.today.dayNo : 0,
          day,
          panel: after,
          consecutiveDays: after.consecutiveDays,
          elapsedMs: Date.now() - startedAt,
          ...(drawn ? { draws: draw.draws } : {}),
          message: `签到成功${gained ? `，+${gained} 积分` : ''}${breakdown ? `（${breakdown}）` : ''}`
            + (after.consecutiveDays > 1 ? `（连续 ${after.consecutiveDays} 天）` : '')
            + (after.totalPoints ? `，累计 ${after.totalPoints}` : '')
            + (claimErrors.length ? `；${claimErrors.map(c => `${c.end.label}领取失败：${c.error.message}`).join('；')}` : '')
            + describeDraws(draw),
        }
        log(`dsh-checkin-all: [搭子] ${result.message}`)
        return result
      } catch (error) {
        log(`dsh-checkin-all: [搭子] ${label ? label + ' ' : ''}签到失败 ${error.message}`, 'warn')
        throw error
      }
    },

    /** 多账号：逐个签 */
    async run({ trigger = 'manual', dryRun = false } = {}) {
      const accounts = await listAccounts('dumate', env)
      if (!accounts.length) return this.runOne(null, { trigger, dryRun })
      const results = []
      // 本机 DuMate 登着的账号也签（多账号互不顶替）；读不到本机登录就跳过
      const local = await session(env, LOCAL).catch(() => null)
      if (local && !accounts.some(a => String(a.cookie || '').trim() === local.cookieHeader)) {
        const label = '本机 DuMate'
        try {
          results.push({ ok: true, key: 'local', label, result: await this.runOne(LOCAL, { trigger, dryRun, label }) })
        } catch (error) {
          results.push({ ok: false, key: 'local', label, error: error.message, code: error.code })
        }
      }
      for (const a of accounts) {
        const label = a.name || `#${a.id}`
        const key = `m:${a.id}`
        if (!a.cookie) {
          results.push({ ok: false, key, label, error: '这个账号没填 Cookie' })
          continue
        }
        try {
          results.push({ ok: true, key, label, result: await this.runOne(a, { trigger, dryRun, label }) })
        } catch (error) {
          results.push({ ok: false, key, label, error: error.message, code: error.code })
        }
      }
      return mergeAccountResults('dumate', results, { trigger, dryRun, unit: '积分', tz: DUMATE_TZ })
    },

    /** DuMate 没有可脚本化的登录：去 App 里登录 */
    async loginStart() {
      throw Object.assign(
        new Error('DuMate 的登录要在 App 里完成：打开百度搭子 → 登录 → 回来刷新'),
        { code: 'DUMATE_MANUAL_LOGIN' },
      )
    },

    normalize: normalizeDumatePanel,
  }
}
