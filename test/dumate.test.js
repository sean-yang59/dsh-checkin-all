// test/dumate.test.js — 百度 DuMate（搭子）双端签到：两端各查各领（mock fetch）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  normalizeDumateDualPanel, describeDumateDualPanel, desktopExtras,
  createDumateProvider, beijingDayKey, DUMATE_VERSION, summarizeDraws,
} from '../lib/providers/dumate.js'
import { addAccount } from '../lib/checkin-secrets.js'

const NOW = new Date('2026-11-02T03:20:00Z') // 北京 11-02

function info(over = {}) {
  return { hasIssued: false, totalTimes: 1, totalPoints: 500, signInDays: ['2026-11-01'], ...over }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

test('DuMate 双端归一化：一端已签一端可领 → 今天仍可领', () => {
  const panel = normalizeDumateDualPanel({
    web: info({ hasIssued: true, signInDays: ['2026-11-01', '2026-11-02'] }),
    desktop: info({ hasIssued: false, signInDays: ['2026-11-01', '2026-11-02'] }),
  }, NOW)
  assert.equal(panel.claimable, true)
  assert.equal(panel.today.status, 2)
  assert.deepEqual(panel.ends.map(e => e.issued), [true, false])
  assert.match(describeDumateDualPanel(panel), /网页端已签，客户端还没签/)
})

test('DuMate 双端归一化：两端都签了才算已签', () => {
  const days = ['2026-11-01', '2026-11-02', '2026-11-02']
  const panel = normalizeDumateDualPanel({
    web: info({ hasIssued: true, totalPoints: 1000, signInDays: days }),
    desktop: info({ hasIssued: true, totalPoints: 1000, signInDays: days }),
  }, NOW)
  assert.equal(panel.claimable, false)
  assert.equal(panel.today.status, 3)
  assert.match(describeDumateDualPanel(panel), /双端都已签过/)
})

test('DuMate 双端归一化：两端都没签', () => {
  const panel = normalizeDumateDualPanel({ web: info(), desktop: info() }, NOW)
  assert.equal(panel.claimable, true)
  assert.match(describeDumateDualPanel(panel), /都还没签/)
})

test('DuMate 双端归一化：一端读不到时不当成可领，也不当成已完成', () => {
  const panel = normalizeDumateDualPanel(
    { web: info({ hasIssued: true, signInDays: ['2026-11-01', '2026-11-02'] }), desktop: null },
    NOW,
    { desktop: new Error('网络超时') },
  )
  assert.equal(panel.claimable, false)
  assert.equal(panel.ends[1].issued, null)
  assert.match(describeDumateDualPanel(panel), /客户端状态读不到/)
})

test('DuMate 客户端附加头：设备号 / 渠道有就带，没有就只带版本和 default 渠道', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dm-extras-'))
  try {
    const env = { ...process.env, DUMATE_DATA_DIR: dir }
    const bare = await desktopExtras(env)
    assert.equal(bare['dumate-version'], DUMATE_VERSION)
    assert.equal(bare['x-dumate-channel'], 'default')
    assert.equal(bare['x-dumate-device-id'], undefined)

    await mkdir(join(dir, 'qianfan_desk_xdg', 'data', 'sts'), { recursive: true })
    await writeFile(join(dir, 'qianfan_desk_xdg', 'data', 'sts', 'device_id.json'), JSON.stringify({ device_id: 'dev-123' }))
    await writeFile(join(dir, 'channel_distributor'), 'official\n')
    const full = await desktopExtras(env)
    assert.equal(full['x-dumate-device-id'], 'dev-123')
    assert.equal(full['x-dumate-channel'], 'official')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

/** 起一个临时环境 + 一个手动 Cookie 账号，mock fetch 按端返回状态 */
async function withAccount(fn) {
  const home = await mkdtemp(join(tmpdir(), 'dm-run-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'dm-data-'))
  const env = { ...process.env, DSH_CHECKIN_ALL_HOME: home, DUMATE_DATA_DIR: dataDir }
  try {
    await addAccount('dumate', { cookie: 'a=1; bce-user-info="tok"' }, env)
    await fn(env)
  } finally {
    await rm(home, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  }
}

test('DuMate 双端签到：两端都没签时各领一次，积分分开算', async () => {
  await withAccount(async (env) => {
    const today = beijingDayKey()
    const state = {
      web: { hasIssued: false, totalPoints: 8000 },
      desktop: { hasIssued: false, totalPoints: 8000 },
    }
    const posts = []
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url, opts = {}) => {
      const path = String(url).replace('https://console.bce.baidu.com', '')
      const ct = (opts.headers || {})['x-dumate-client-type']
      if (path === '/api/dumate/points/loginBonus' && opts.method === 'POST') {
        posts.push(ct)
        state[ct].hasIssued = true
        state.web.totalPoints += ct === 'web' ? 200 : 300
        state.desktop.totalPoints = state.web.totalPoints
        return jsonResponse({ success: true, result: true })
      }
      if (path === '/api/dumate/points/loginBonusInfo') {
        return jsonResponse({ success: true, result: { ...state[ct], totalTimes: 37, signInDays: [today] } })
      }
      return jsonResponse({ success: false, message: 'unexpected' }, 404)
    }
    try {
      const r = await createDumateProvider({ env }).run({})
      assert.equal(r.ok, true)
      assert.equal(r.outcome, 'claimed')
      assert.equal(r.points, 500)
      assert.deepEqual(posts, ['web', 'desktop'])
      assert.match(r.message, /网页端 \+200/)
      assert.match(r.message, /客户端 \+300/)
      assert.equal(r.panel.claimable, false)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 双端签到：两端都已签 → already_claimed，不再 POST', async () => {
  await withAccount(async (env) => {
    let posts = 0
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url, opts = {}) => {
      if (opts.method === 'POST') { posts += 1; return jsonResponse({ success: true }) }
      return jsonResponse({ success: true, result: info({ hasIssued: true, totalPoints: 8800 }) })
    }
    try {
      const r = await createDumateProvider({ env }).run({})
      assert.equal(r.outcome, 'already_claimed')
      assert.equal(posts, 0)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 双端签到：网页端已签、客户端还没签 → 只领客户端', async () => {
  await withAccount(async (env) => {
    const today = beijingDayKey()
    const state = {
      web: { hasIssued: true, totalPoints: 8200 },
      desktop: { hasIssued: false, totalPoints: 8200 },
    }
    const posts = []
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url, opts = {}) => {
      const path = String(url).replace('https://console.bce.baidu.com', '')
      const ct = (opts.headers || {})['x-dumate-client-type']
      if (path === '/api/dumate/points/loginBonus' && opts.method === 'POST') {
        posts.push(ct)
        state[ct].hasIssued = true
        state.web.totalPoints += 300
        state.desktop.totalPoints = state.web.totalPoints
        return jsonResponse({ success: true, result: true })
      }
      return jsonResponse({ success: true, result: { ...state[ct], totalTimes: 37, signInDays: [today, today] } })
    }
    try {
      const r = await createDumateProvider({ env }).run({})
      assert.equal(r.outcome, 'claimed')
      assert.equal(r.points, 300)
      assert.deepEqual(posts, ['desktop'])
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 双端签到：客户端状态读不到但网页端可领 → 先领网页端，不报错', async () => {
  await withAccount(async (env) => {
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url, opts = {}) => {
      const path = String(url).replace('https://console.bce.baidu.com', '')
      const ct = (opts.headers || {})['x-dumate-client-type']
      if (ct === 'desktop' && opts.method !== 'POST') return jsonResponse({ success: false, message: '服务器内部错误' }, 500)
      if (path === '/api/dumate/points/loginBonus' && opts.method === 'POST') {
        return jsonResponse({ success: true, result: true })
      }
      return jsonResponse({ success: true, result: info({ hasIssued: false, totalPoints: 8000 }) })
    }
    try {
      const r = await createDumateProvider({ env }).run({})
      assert.equal(r.ok, true)
      assert.equal(r.outcome, 'claimed')
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 双端签到：网页端已签但客户端读不到 → 抛错让调度重试，不误标已完成', async () => {
  await withAccount(async (env) => {
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url, opts = {}) => {
      const ct = (opts.headers || {})['x-dumate-client-type']
      if (ct === 'desktop') return jsonResponse({ success: false, message: '服务器内部错误' }, 500)
      return jsonResponse({ success: true, result: info({ hasIssued: true, totalPoints: 8200 }) })
    }
    try {
      const r = await createDumateProvider({ env }).run({})
      assert.equal(r.ok, false)
      assert.equal(r.outcome, 'failed')
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
// ── 成长计划抽奖 ───────────────────────────────────────────────────────────────

/**
 * mock 一套「成长计划」接口。
 * signin: 'already' 两端今天都已签（只看抽奖）/ 'fresh' 两端都还没签（签到 + 抽奖）
 */
function mockLottery({ remaining, prizes = [], signin = 'already' }) {
  const signedAtStart = signin !== 'fresh'
  const state = { remaining, posted: [], statusCalls: 0, total: 9000, signed: { web: signedAtStart, desktop: signedAtStart } }
  globalThis.fetch = async (url, opts = {}) => {
    const path = String(url).replace('https://console.bce.baidu.com', '')
    const ct = (opts.headers || {})['x-dumate-client-type']
    if (path.startsWith('/api/dumate/activity/growth-plan/draw/status')) {
      state.statusCalls += 1
      return jsonResponse({ success: true, result: { remaining_draws: state.remaining, prizes: [], my_prizes: [] } })
    }
    if (path === '/api/dumate/activity/growth-plan/draw' && opts.method === 'POST') {
      state.posted.push({ body: JSON.parse(opts.body || '{}'), headers: opts.headers, clientType: ct })
      const prize = prizes[state.posted.length - 1]
      if (!state.remaining || !prize) return jsonResponse({ success: false, code: 410112, message: '抽奖次数不足' })
      state.remaining -= 1
      return jsonResponse({
        success: true,
        result: { draw_record_id: `dr_${state.posted.length}`, prize_value: 0, remaining_draws: state.remaining, ...prize },
      })
    }
    if (path === '/api/dumate/points/loginBonus' && opts.method === 'POST') {
      state.signed[ct] = true
      state.total += ct === 'web' ? 200 : 300
      return jsonResponse({ success: true, result: true })
    }
    if (path === '/api/dumate/points/loginBonusInfo') {
      return jsonResponse({ success: true, result: info({ hasIssued: state.signed[ct], totalPoints: state.total }) })
    }
    return jsonResponse({ success: false, message: 'unexpected' }, 404)
  }
  return state
}

test('DuMate 抽奖：签到早签过但次数还在 → 照样抽，积分记账、实物奖提示去 App 领', async () => {
  await withAccount(async (env) => {
    const origFetch = globalThis.fetch
    const state = mockLottery({
      remaining: 2,
      prizes: [
        { prize_type: 'POINTS', prize_name: '1000积分', prize_value: 1000 },
        { prize_type: 'PHYSICAL', prize_name: 'AirPods', prize_value: 999 },
      ],
    })
    try {
      const r = await createDumateProvider({ env }).run({})
      assert.equal(r.outcome, 'claimed')
      assert.equal(r.points, 1000)
      assert.equal(state.posted.length, 2)
      // request-id 同时进 body 和请求头，两次不是同一个
      assert.ok(state.posted[0].body['x-bce-request-id'])
      assert.equal(state.posted[0].headers['X-Bce-Request-Id'], state.posted[0].body['x-bce-request-id'])
      assert.notEqual(state.posted[0].body['x-bce-request-id'], state.posted[1].body['x-bce-request-id'])
      assert.equal(state.posted[0].body.source, 'pc')
      assert.equal(state.posted[0].clientType, 'desktop')
      assert.match(r.message, /抽奖 2 次：1000积分、AirPods/)
      assert.match(r.message, /共 \+1000 积分/)
      assert.match(r.message, /实物奖（AirPods）要去 App/)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 抽奖：新签到 + 抽到积分 → 当日积分是签到分加抽奖分', async () => {
  await withAccount(async (env) => {
    const origFetch = globalThis.fetch
    const state = mockLottery({
      remaining: 1,
      signin: 'fresh',
      prizes: [{ prize_type: 'POINTS', prize_name: '50积分', prize_value: 50 }],
    })
    try {
      const r = await createDumateProvider({ env }).run({})
      assert.equal(r.outcome, 'claimed')
      assert.equal(r.points, 550)
      assert.equal(state.posted.length, 1)
      assert.match(r.message, /签到成功/)
      assert.match(r.message, /抽奖 1 次：50积分，共 \+50 积分/)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 抽奖：次数不足只记一句失败，不影响签到结果', async () => {
  await withAccount(async (env) => {
    const origFetch = globalThis.fetch
    mockLottery({ remaining: 1, prizes: [] })
    try {
      const r = await createDumateProvider({ env }).run({})
      assert.equal(r.outcome, 'already_claimed')
      assert.match(r.message, /抽奖失败：抽奖次数不足/)
      assert.match(r.message, /双端都已签过/)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 抽奖：干跑只读次数，不发抽奖请求', async () => {
  await withAccount(async (env) => {
    const origFetch = globalThis.fetch
    const state = mockLottery({ remaining: 3 })
    try {
      const r = await createDumateProvider({ env }).run({ dryRun: true })
      assert.equal(r.outcome, 'dry-run')
      assert.equal(state.posted.length, 0)
      assert.match(r.message, /还有 3 次抽奖/)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 抽奖：DUMATE_DRAW=0 时完全不碰抽奖接口', async () => {
  await withAccount(async (env) => {
    const origFetch = globalThis.fetch
    const state = mockLottery({ remaining: 5, signin: 'fresh', prizes: [{ prize_type: 'POINTS', prize_name: '50积分', prize_value: 50 }] })
    try {
      const r = await createDumateProvider({ env: { ...env, DUMATE_DRAW: '0' } }).run({})
      assert.equal(r.outcome, 'claimed')
      assert.equal(r.points, 500)
      assert.equal(state.statusCalls, 0)
      assert.equal(state.posted.length, 0)
      assert.doesNotMatch(r.message, /抽奖/)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

test('DuMate 抽奖结果汇总：只把积分奖算进积分，实物 / 会员卡只报名字', () => {
  const s = summarizeDraws([
    { type: 'POINTS', name: '50积分', value: 50 },
    { type: 'MEMBERSHIP', name: '搭子Pro月卡', value: 59 },
    { type: 'SURPRISE', name: '惊喜积分包', value: 0 },
  ])
  assert.equal(s.count, 3)
  assert.equal(s.points, 50)
  assert.deepEqual(s.names, ['50积分', '搭子Pro月卡', '惊喜积分包'])
  assert.equal(s.physical.length, 0)
})
