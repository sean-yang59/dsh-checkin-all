// lib/providers/xiaohuanxiong.js — 商汤小浣熊（xiaohuanxiong.com）每日积分
//
// 网页「领取积分」可能需要安全验证。先按 dsh-model 的方式用 user_info 登录，
// 复查当天的积分和有效期，仍未到账再发心跳和尝试桌面端领取。
// 只用北京时间今天的 daily_grant 流水或 setting_info 的 claimed 状态确认到账。
// 桌面端 granted:false 只表示本次未发放，网页可能仍可领（#10）。
//
// 接口（官网 web/桌面端自己在用的，都在 https://xiaohuanxiong.com）：
//   GET  /api/web/points/v1/balance                     账户余额：available_points / enterprise_topup_points / user_category
//   GET  /api/web/points/v2/bills?paging.limit=N&type=all 积分流水：biz_type=daily_grant / daily_expire / …
//   GET  /api/web/office/v3/setting_info                设置信息，含 daily_point_claim={enabled,status,points}
//   GET  /api/web/auth/v1/user_info                     触发当日登录，已有积分可能只延长有效期
//   POST /api/web/auth/v1/devices_current_heartbeat      登录心跳（X-Client-Platform / X-Client-Version / X-Client-Device-ID）
//   POST /api/web/desktop/v1/login/points/grant          领取每日积分（空 body，返回 data.granted）
//
// 鉴权：cookie `xhx_token`（新版 IAM）或旧版 `<prefix>raccoon_token`；
//       也接受直接给 Bearer token。两条都发，服务端认哪个都行。
//
// 凭据：secrets.json 的 manual.xiaohuanxiong.accounts[]，字段 cookie、token 或 xhx_token。

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { addAccount, listAccounts } from '../checkin-secrets.js'
import { pluginHome } from '../paths.js'
import { CHECKIN_TZ, beijingDayKey } from '../tz.js'
import { OUTCOME, mergeAccountResults } from './base.js'
import { LOGIN_TIMEOUT_MS, LOGIN_URL, chromeExecutable, runBrowserLogin } from './xiaohuanxiong-login.js'

const HOST = 'https://xiaohuanxiong.com'
const TIMEOUT_MS = 20_000

const HEADERS = {
  accept: 'application/json',
  'accept-language': 'zh-CN,zh;q=0.9',
  origin: HOST,
  referer: `${HOST}/work/home`,
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}

/** 免费版每日额度，只用于展示待领金额，不参与记账 */
export const FREE_DAILY_POINTS = 300

const SETTING_PATH = '/api/web/office/v3/setting_info'
const SETTING_ORG_PATH = '/api/web/org/user/office/v1/setting_info'
const GRANT_PATH = '/api/web/desktop/v1/login/points/grant'
const DEFAULT_CLIENT_VERSION = 'v1.3.3'
const DEFAULT_DESKTOP_PLATFORM = 'desktop-windows'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 团队 / 企业号标识：account.org_code 或 office_identity，空 / personal 都算个人号 */
function orgCodeOf(account) {
  const raw = String((account && (account.org_code || account.office_identity)) || '').trim()
  return raw && raw.toLowerCase() !== 'personal' ? raw : ''
}

/** 领积分接口用的桌面平台（去掉 -x64 / -arm64 架构后缀，和官方 webHeaders 一致） */
function desktopPlatformOf(account) {
  const p = String((account && account.platform) || '').trim()
  if (p && p !== 'web') return p.replace(/-(x64|arm64)$/i, '')
  return DEFAULT_DESKTOP_PLATFORM
}

/** 版本头统一成 vX.Y.Z（官方带 v 前缀） */
function clientVersionOf(account) {
  const v = String((account && account.version) || '').trim()
  if (!v) return DEFAULT_CLIENT_VERSION
  return /^v/i.test(v) ? v : `v${v}`
}

function envelopeOk(res) {
  return Boolean(res && res.ok && res.json && (res.code === 0 || res.code === 200))
}

/** 从整条 Cookie 里挑出 token（新版 xhx_token，旧版 *raccoon_token） */
export function tokenFromCookie(cookie) {
  const parts = String(cookie || '').split(/;\s*/)
  const get = (name) => {
    for (const part of parts) {
      const i = part.indexOf('=')
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
    }
    return undefined
  }
  const direct = get('xhx_token')
  if (direct) return direct
  for (const part of parts) {
    const i = part.indexOf('=')
    if (i <= 0) continue
    if (/raccoon_token$/.test(part.slice(0, i).trim())) return part.slice(i + 1).trim()
  }
  return undefined
}

/** 一个账号的鉴权信息：cookie 整条 / token 裸串都认 */
export function authOf(account) {
  const cookie = String((account && account.cookie) || '').trim()
  const rawToken = String(account?.token || account?.xhx_token || '').trim().replace(/^Bearer\s+/i, '')
  if (cookie) {
    return { cookie, token: rawToken || tokenFromCookie(cookie) || '' }
  }
  if (rawToken) {
    // 只给了 token：同时塞进 cookie，服务端两种都认
    return { cookie: `xhx_token=${rawToken}`, token: rawToken }
  }
  return {}
}

/** 设备 ID：同一个账号每次都一样，服务端才不会把心跳当新设备 */
export function deviceIdOf(auth, account) {
  const given = String((account && account.device_id) || '').trim()
  if (given) return given
  const seed = auth.token || auth.cookie || 'raccoon'
  const hex = createHash('sha256').update(`dsh-checkin-all:${seed}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function authHeaders(auth) {
  const headers = { ...HEADERS }
  if (auth.cookie) headers.cookie = auth.cookie
  if (auth.token) headers.authorization = `Bearer ${auth.token}`
  return headers
}

/** 登录失效统一交给 runOne 处理，错误信息不带响应正文。 */
async function call(path, { method = 'GET', auth, headers = {}, body } = {}) {
  const init = {
    method,
    headers: { ...authHeaders(auth), ...headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers['content-type'] = 'application/json'
  }
  let response, text
  try {
    response = await fetch(`${HOST}${path}`, init)
    text = await response.text()
  } catch (error) {
    return { ok: false, networkError: error.message }
  }
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* 非 JSON */ }
  const rawCode = json?.code ?? json?.biz_code
  const code = typeof rawCode === 'number' || /^\d+$/.test(rawCode) ? Number(rawCode) : null
  const message = json ? json.message || json.msg || json.detail : text
  const unauthorized = response.status === 401
    || code === 200001 || code === 200003
    || /authorization/i.test(String(message || ''))
    || (code && code !== 200 && /token.*(?:invalid|expired)|(?:invalid|expired).*token|登录.*(?:失效|过期)/i.test(message))
  if (unauthorized) throw needLogin(`HTTP ${response.status}${code == null ? '' : `，code=${code}`}`)
  return { ok: response.ok, status: response.status, json, code }
}

function needLogin(detail) {
  return Object.assign(
    new Error(`小浣熊登录已失效（${detail}）：在浏览器打开 xiaohuanxiong.com 重新登录，把 Cookie 里的 xhx_token 复制到面板「配置凭据」`),
    { code: 'XHX_NEEDS_LOGIN' },
  )
}

function orgHeaders(account) {
  const org = orgCodeOf(account)
  return org ? { 'x-org-code': org } : {}
}

/** 余额和流水必须与领取使用同一个人或团队身份。 */
async function fetchPointsData(auth, account, path, label) {
  const res = await call(path, { auth, headers: orgHeaders(account) })
  if (res.networkError) {
    throw Object.assign(new Error(`连不上小浣熊：${res.networkError}`), { code: 'XHX_NETWORK' })
  }
  if (!res.ok || !res.json || (res.code !== null && !envelopeOk(res))) {
    throw Object.assign(new Error(`小浣熊${label}接口异常（HTTP ${res.status}）`), { code: 'XHX_HTTP_ERROR' })
  }
  return res.json.data || res.json
}

/** 余额接口：available_points 等 */
async function fetchBalance(auth, account) {
  const data = await fetchPointsData(auth, account, '/api/web/points/v1/balance', '余额')
  return {
    availablePoints: Number(data.available_points ?? data.available ?? data.balance ?? data.total_points ?? data.total ?? data.points) || 0,
    enterpriseTopupPoints: Number(data.enterprise_topup_points) || 0,
    userCategory: data.user_category || '',
    proExpiredAt: data.pro_office_expired_time || '',
  }
}

/** 兼容 dsh-model 处理的几种流水格式。 */
async function fetchBills(auth, account, limit = 20) {
  const data = await fetchPointsData(auth, account, `/api/web/points/v2/bills?paging.limit=${limit}&type=all`, '流水')
  if (Array.isArray(data.items)) return data.items
  if (Array.isArray(data.bills)) return data.bills
  return Array.isArray(data) ? data : []
}

/** 登录心跳：顺手把当日额度有效期续到 7 天 */
async function heartbeat(auth, account) {
  return call('/api/web/auth/v1/devices_current_heartbeat', {
    method: 'POST',
    auth,
    body: {},
    headers: {
      'x-client-platform': String((account && account.platform) || 'web'),
      'x-client-version': String((account && account.version) || ''),
      'x-client-device-id': deviceIdOf(auth, account),
    },
  })
}

/** 读 setting_info：激活当日 Web 会话 + 返回 daily_point_claim（今日积分状态） */
async function fetchSettingInfo(auth, account) {
  const org = orgCodeOf(account)
  const headers = {
    'x-client-platform': 'web',
    'x-client-version': clientVersionOf(account),
    'x-client-device-id': deviceIdOf(auth, account),
    'x-raccoon-language': String((account && account.language) || 'zh'),
  }
  if (org) headers['x-org-code'] = org
  return call(org ? SETTING_ORG_PATH : SETTING_PATH, { auth, headers })
}

/** 从 setting_info 响应里取 daily_point_claim：{ enabled, status, points, claimed } */
export function parseDailyPointClaim(res) {
  const json = res && res.json
  const data = json && (json.data && typeof json.data === 'object' ? json.data : json)
  const raw = data && data.daily_point_claim
  if (!raw || typeof raw !== 'object') return null
  const status = String(raw.status || '').trim().toLowerCase()
  const points = Number(raw.points) || 0
  return {
    enabled: raw.enabled !== false,
    status,
    points,
    claimed: raw.enabled !== false && status === 'claimed',
  }
}

/** 第二步：POST points/grant 领当天积分（空 body） */
async function grantDailyPoints(auth, account) {
  const headers = {
    ...orgHeaders(account),
    'x-client-platform': desktopPlatformOf(account),
    'x-client-version': clientVersionOf(account),
    'x-client-device-id': deviceIdOf(auth, account),
    'x-raccoon-language': String((account && account.language) || 'zh'),
  }
  return call(GRANT_PATH, { method: 'POST', auth, body: {}, headers })
}

/** 同一次查询的余额、流水和领取状态。流水已有今日记录时无需再查设置。 */
async function readXhxPanel(auth, account, day) {
  const balance = await fetchBalance(auth, account)
  const bills = await fetchBills(auth, account)
  let dailyClaim = null
  if (!findTodayGrant(bills, day)) {
    // 同时激活当日 Web 会话。设置接口暂不可用时仍可尝试桌面领取。
    const setting = await fetchSettingInfo(auth, account)
    if (envelopeOk(setting)) dailyClaim = parseDailyPointClaim(setting)
  }
  return normalizeXhxPanel({ balance, bills, dailyClaim, day })
}

/** 今天（北京时间）到账的那笔每日积分；没有就 null */
export function findTodayGrant(items, day = beijingDayKey()) {
  if (!Array.isArray(items)) return null
  for (const item of items) {
    if (!item || item.biz_type !== 'daily_grant') continue
    const at = item.grant_at || item.created_at
    if (!at) continue
    const ms = Date.parse(at)
    if (!Number.isFinite(ms)) continue
    if (beijingDayKey(new Date(ms)) === day) return item
  }
  return null
}

/** 今天到期的每日积分（服务端会另记一笔 daily_expire） */
export function findTodayExpire(items, day = beijingDayKey()) {
  if (!Array.isArray(items)) return null
  for (const item of items) {
    if (!item || item.biz_type !== 'daily_expire') continue
    const at = item.grant_at || item.created_at
    const ms = Date.parse(at || '')
    if (!Number.isFinite(ms)) continue
    if (beijingDayKey(new Date(ms)) === day) return item
  }
  return null
}

/**
 * 归一化成面板认的「一天一张表」。
 * 小浣熊只有「今日额度」这一个格子，所以 days 只有今天一条。
 */
export function normalizeXhxPanel({ balance, bills, dailyClaim = null, day = beijingDayKey() } = {}) {
  const grant = findTodayGrant(bills, day)
  const expire = findTodayExpire(bills, day)
  // setting_info 的 daily_point_claim.status=claimed 也算已领（流水可能还没刷新出来）
  const claimSaysClaimed = Boolean(dailyClaim && dailyClaim.claimed)
  const points = grant
    ? Math.abs(Number(grant.points ?? grant.amount ?? grant.change ?? grant.change_points ?? grant.value) || 0)
    : claimSaysClaimed ? Number(dailyClaim.points) || 0 : 0
  const claimed = Boolean(grant) || claimSaysClaimed
  // 只有流水提供了有效的到期时间，才能区分当天到期和已续期。
  const expireAt = grant?.expire_at || ''
  const expiryMs = Date.parse(expireAt)
  const expiryDay = Number.isFinite(expiryMs) ? beijingDayKey(new Date(expiryMs)) : null
  const extended = expiryDay && expiryDay >= day ? expiryDay > day : null
  // 没到账时格子显示「今天该有多少」，不然「可领取 +0」看不出东西
  const expectedPoints = Number(dailyClaim?.points) || FREE_DAILY_POINTS
  const displayPoints = claimed ? points : expectedPoints
  const available = balance ? Number(balance.availablePoints) || 0 : 0
  const dayCell = {
    dayNo: 1,
    date: day,
    points: displayPoints,
    bonusPoints: 0,
    status: claimed ? 3 : 2,
    isToday: true,
  }
  const description = claimed
    ? `今天已到账${points ? ` +${points} 积分` : ''}${expire ? '，今天有积分过期' : ''}`
    : '今天还没确认到账，可点「立刻签到」重试，或到小浣熊网页点「领取积分」'
  return {
    style: 'daily',
    days: [dayCell],
    today: dayCell,
    claimable: !claimed,
    claimedDays: claimed ? 1 : 0,
    totalPoints: points,
    expectedPoints,
    accountCredits: available,
    timeZone: CHECKIN_TZ,
    description,
    noteText: extended ? `${description}，有效期至 ${expiryDay}` : description,
    dailyGrantPoints: points,
    expireAt,
    extended,
    userCategory: balance ? balance.userCategory : '',
  }
}

export function describeXhxPanel(panel) {
  if (!panel) return '小浣熊签到表读不出来'
  return `${panel.description}（可用 ${panel.accountCredits} 积分）`
}

export function createXiaohuanxiongProvider({ log = () => {}, env = process.env, loginRun = runBrowserLogin, grantRetryMs = 600 } = {}) {
  const accountsOf = async () => listAccounts('xiaohuanxiong', env)
  /** 登录用的 Chrome profile：留在插件目录里，下次登录往往还是登录态 */
  const loginProfileDir = (e = env) => join(pluginHome(e), 'browser', 'xiaohuanxiong')
  /** 当前正在等的登录（loginStart 起，loginWait 收） */
  let pending = null

  const account = async () => {
    const accounts = await accountsOf()
    const usable = accounts.filter((a) => authOf(a).cookie || authOf(a).token)
    if (!usable.length) {
      return {
        loggedIn: false,
        label: '未配置',
        detail: '在「配置凭据」里粘贴 xhx_token（浏览器开发者工具 → Cookie）',
        code: 'XHX_NOT_CONFIGURED',
      }
    }
    const names = usable.map((a) => a.name || `#${a.id}`).join('、')
    return {
      loggedIn: true,
      label: usable.length > 1 ? `已登录 ${usable.length} 个账号` : '已登录',
      detail: `xhx_token · ${names}`,
      accounts: usable.length,
      accountList: usable.map((a) => ({ id: a.id, name: a.name || '' })),
    }
  }

  const panelOf = async () => {
    const accounts = await accountsOf()
    const first = accounts.find((a) => authOf(a).cookie || authOf(a).token)
    if (!first) {
      throw Object.assign(new Error('小浣熊还没配凭据'), { code: 'XHX_NOT_CONFIGURED' })
    }
    return readXhxPanel(authOf(first), first, beijingDayKey())
  }

  const runOne = async (account, { trigger = 'manual', dryRun = false, label = '' } = {}) => {
    const startedAt = Date.now()
    const prefix = label ? `${label}：` : ''
    const auth = authOf(account)
    if (!auth.cookie && !auth.token) {
      throw Object.assign(new Error('这个账号没填 cookie / token'), { code: 'XHX_NO_CREDENTIAL' })
    }
    const day = beijingDayKey()
    try {
      return await runOneInner(account, auth, { trigger, dryRun, label: prefix, day, startedAt })
    } catch (error) {
      // token 失效不是故障，是「等用户重新贴一次」：转成 needs_login，
      // 定时器才不会按失败退避反复重试。
      if (error && error.code === 'XHX_NEEDS_LOGIN') {
        return {
          ok: false,
          outcome: OUTCOME.NEEDS_LOGIN,
          provider: 'xiaohuanxiong', trigger, timeZone: CHECKIN_TZ,
          points: 0, day,
          message: `${prefix}${error.message}`,
        }
      }
      throw error
    }
  }

  const runOneInner = async (account, auth, { trigger, dryRun, label: prefix, day, startedAt }) => {
    const before = await readXhxPanel(auth, account, day)
    log(`dsh-checkin-all: [小浣熊] ${prefix}${describeXhxPanel(before)}`)

    const resultOf = (outcome, panel, points, message) => ({
      ok: true, outcome, provider: 'xiaohuanxiong', trigger,
      timeZone: CHECKIN_TZ, points, day, panel,
      elapsedMs: Date.now() - startedAt,
      message: `${prefix}${message}`,
    })
    if (dryRun) return resultOf(OUTCOME.DRY, before, 0, describeXhxPanel(before))
    if (!before.claimable && before.extended !== false) {
      return resultOf(OUTCOME.ALREADY, before, before.dailyGrantPoints, describeXhxPanel(before))
    }

    // 每次复查都取一组新数据，网络异常不拼接旧余额和新流水，登录失效交给 runOne。
    const verify = async () => {
      try {
        return await readXhxPanel(auth, account, day)
      } catch (error) {
        if (error.code !== 'XHX_NETWORK' && error.code !== 'XHX_HTTP_ERROR') throw error
        return null
      }
    }
    const claimedResult = (panel) => {
      const result = resultOf(OUTCOME.CLAIMED, panel, panel.dailyGrantPoints, `签到成功，${describeXhxPanel(panel)}`)
      log(`dsh-checkin-all: [小浣熊] ${result.message}`)
      return result
    }

    // dsh-model 的登录步骤。只看登录后的流水和领取状态，不以 user_info 成功作为到账凭证。
    const login = await call('/api/web/auth/v1/user_info', { auth, headers: orgHeaders(account) })
    if (login.status === 403) throw needLogin('user_info HTTP 403')
    const afterLogin = await verify()
    if (!before.claimable) {
      // 原本已到账的同一笔积分，延长有效期不计入新增积分，也不重复领取。
      if (afterLogin?.extended) {
        const until = beijingDayKey(new Date(afterLogin.expireAt))
        return resultOf(OUTCOME.ALREADY, afterLogin, 0, `今日积分已续期至 ${until}（可用 ${afterLogin.accountCredits} 积分）`)
      }
      const panel = afterLogin && !afterLogin.claimable ? afterLogin : before
      return resultOf(OUTCOME.ALREADY, panel, panel.dailyGrantPoints, `${describeXhxPanel(panel)}，暂未确认续期`)
    }
    if (afterLogin && !afterLogin.claimable) return claimedResult(afterLogin)

    // 登录后仍未确认到账，保留原有的心跳、桌面领取与独立复查。
    await heartbeat(auth, account)
    const bills = await fetchBills(auth, account)
    if (findTodayGrant(bills, day)) {
      const balance = await fetchBalance(auth, account)
      return claimedResult(normalizeXhxPanel({ balance, bills, day }))
    }

    const grant = await grantDailyPoints(auth, account)
    const granted = envelopeOk(grant) ? grant.json.data?.granted : undefined
    if (granted !== true) {
      // 只记状态码和布尔值，不记录响应正文、请求头或凭据。
      log(`dsh-checkin-all: [小浣熊] points/grant HTTP ${grant.status ?? '-'} code=${grant.code ?? '-'} granted=${granted === false ? 'false' : 'unknown'}`, 'warn')
    }

    // 领取响应不能代替入账凭证。即使 granted:false 也可能在别处刚领到。
    let after = await verify()
    if (granted === true && (!after || after.claimable)) {
      if (grantRetryMs > 0) await sleep(grantRetryMs)
      after = await verify()
    }
    if (after && !after.claimable) return claimedResult(after)

    const reason = granted === false ? '接口返回未发放' : '每日积分还没确认到账'
    const result = resultOf(OUTCOME.NOT_YET, after, 0, `${reason}，请稍后再试，或到小浣熊网页点「领取积分」并完成验证`)
    log(`dsh-checkin-all: [小浣熊] ${result.message}`, 'warn')
    return result
  }

  return {
    id: 'xiaohuanxiong',
    name: '商汤小浣熊',
    short: '小浣熊',
    color: '#FF7A45',
    unit: '积分',
    /** 每日额度按北京时间 00:00 重置 */
    timeZoneMode: 'fixed',
    timeZone: CHECKIN_TZ,

    account,
    needsLogin: async () => !(await account()).loggedIn,
    panel: panelOf,
    runOne,

    async run({ trigger = 'manual', dryRun = false } = {}) {
      const accounts = (await accountsOf()).filter((a) => authOf(a).cookie || authOf(a).token)
      if (!accounts.length) {
        throw Object.assign(new Error('小浣熊还没登录：点面板上的「登录」弹窗口自己登（也可以「配置凭据」粘贴 xhx_token）'), { code: 'XHX_NOT_CONFIGURED' })
      }
      if (accounts.length === 1) {
        return this.runOne(accounts[0], { trigger, dryRun })
      }
      const results = []
      for (const a of accounts) {
        const label = a.name || `#${a.id}`
        try {
          results.push({ ok: true, key: `m:${a.id}`, label, result: await this.runOne(a, { trigger, dryRun, label }) })
        } catch (error) {
          results.push({ ok: false, key: `m:${a.id}`, label, error: error.message, code: error.code })
        }
      }
      return mergeAccountResults('xiaohuanxiong', results, { trigger, dryRun, unit: '积分', tz: CHECKIN_TZ })
    },

    // ── 登录：起一个独立 Chrome 窗口，用户自己登，我们从窗口里取 token ──
    // 全程不接触账号密码，只读登录成功后浏览器写的 cookie。
    async loginStart({ executable = null } = {}) {
      // 连点两次「登录」时先把上一次的等待收掉，别留下没人认领的窗口
      if (pending) {
        try { pending.controller.abort() } catch { /* 已取消 */ }
        pending = null
      }
      // 先确认本机有浏览器，别等用户盯着一个空弹窗
      const exe = executable || chromeExecutable()
      if (!exe) {
        throw Object.assign(
          new Error('本机没找到 Chrome / Edge，装一个就能用「登录」；也可以直接粘贴 Cookie'),
          { code: 'XHX_NO_BROWSER' },
        )
      }
      const profileDir = loginProfileDir(env)
      const controller = new AbortController()
      // loginRun 只是给测试替换用的，正常情况就是 runBrowserLogin
      let saidVerifying = false
      const started = loginRun({
        profileDir,
        executable: exe,
        signal: controller.signal,
        onProgress: ({ phase, elapsedMs }) => {
          if (phase === 'waiting' && elapsedMs) log(`dsh-checkin-all: [小浣熊] 还在等登录…（${Math.round(elapsedMs / 1000)}s）`)
          // 只报第一次：验证失败会按 10s 节流重试，每轮都喊一句只会刷屏
          if (phase === 'verifying' && !saidVerifying) {
            saidVerifying = true
            log('dsh-checkin-all: [小浣熊] 看到登录态了，正在确认…')
          }
        },
      })
      // 整个「等登录 + 存凭据」做成一个共享 promise：loginWait 会被面板轮询，
      // 每次都 await 同一个 promise，凭据只写一次，结果也只会拿到一次。
      const settled = started.then(async (credential) => {
        const entry = { cookie: credential.cookie, savedAt: new Date().toISOString() }
        if (credential.token) entry.token = credential.token
        if (credential.name) entry.name = credential.name
        // 同一个号重复登录要覆盖原来那条，不能越登越多（token 一样即同一个号）
        const existing = (await accountsOf()).find((a) => {
          const auth = authOf(a)
          return auth.token && credential.token && auth.token === credential.token
        })
        if (existing) entry.id = existing.id
        await addAccount('xiaohuanxiong', entry, env)
        log(`dsh-checkin-all: [小浣熊] 登录成功${credential.name ? `（${credential.name}）` : ''}，凭据已保存`)
        return {
          ok: true,
          userCode: '',
          ...(credential.name ? { account: credential.name } : {}),
          ...(Number.isFinite(credential.points) ? { points: credential.points } : {}),
        }
      })
      // 没人 await 时不要冒成 unhandledRejection
      settled.catch(() => {})
      pending = { settled, controller }
      return {
        userCode: '',
        verificationUri: LOGIN_URL,
        verificationUriComplete: LOGIN_URL,
        expiresInSec: Math.round(LOGIN_TIMEOUT_MS / 1000),
        opened: true,
        mode: 'browser-window',
        profileDir,
      }
    },

    /**
     * 等结果。面板是**轮询**这个方法（每 2 秒一次），不是发一次长请求：
     * 服务端的 requestTimeout 会把长请求掐断，轮询更稳，也能显示「还在等」。
     */
    async loginWait({ timeoutMs = LOGIN_TIMEOUT_MS, poll = false } = {}) {
      if (!pending) {
        throw Object.assign(new Error('没有正在进行的小浣熊登录，先点一次「登录」'), { code: 'XHX_NO_PENDING_LOGIN' })
      }
      const current = pending
      let timer
      try {
        const result = await Promise.race([
          current.settled,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(Object.assign(new Error('等登录超时了，再点一次「登录」'), { code: 'XHX_LOGIN_TIMEOUT' })),
              timeoutMs,
            )
            // 刻意不 unref：这个定时器是「这一轮等待」的唯一凭据，
            // unref 掉之后事件循环一空，promise 就永远悬着（测试里直接卡死）。
          }),
        ])
        // 成功了就收掉这次登录：同一次登录只能被认领一次
        if (pending === current) pending = null
        return result
      } catch (error) {
        if (error && error.code === 'XHX_LOGIN_TIMEOUT' && poll) {
          // 面板轮询模式：这一轮只是「还没好」，登录本身继续等，不作废
          return { ok: false, pending: true, code: 'XHX_STILL_WAITING', message: '还在等你在窗口里登录' }
        }
        // 真的超时/取消/窗口被关：把这个登录作废，别让下一次点「登录」撞上死掉的 promise
        if (pending === current) pending = null
        try { current.controller.abort() } catch { /* 已取消 */ }
        throw error
      } finally {
        if (timer) clearTimeout(timer)
      }
    },

    cancelLogin() {
      if (pending) {
        try { pending.controller.abort() } catch { /* 已取消 */ }
        pending = null
      }
    },

    normalize: normalizeXhxPanel,
  }
}
