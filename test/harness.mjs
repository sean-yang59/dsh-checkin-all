// test/harness.mjs — 端到端自测用的独立服务（不参与 npm test）
//
// 起一个真的 HTTP 服务：真的 createHandler、真的 createScheduler、真的本地脚本 provider，
// 只把 15 个内置服务换成 2 个演示 provider——这样浏览器里点「全部签到」不会去真的打各家接口。
//
// 用法：
//   DCA_E2E_PORT=4789 node test/harness.mjs
// 打开 http://127.0.0.1:4789/api-dsh-checkin-all/panel

import { createServer } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createHandler } from '../lib/server.js'
import { createScheduler } from '../lib/scheduler.js'
import { createScriptProvider } from '../lib/providers/script.js'
import { loadCustomServices, upsertCustomService } from '../lib/custom-services.js'
import { loadConfig, loadState, recordAttempt } from '../lib/store.js'
import { beijingDayKey } from '../lib/tz.js'

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
const PREFIX = '/api-dsh-checkin-all'
const PORT = Number(process.env.DCA_E2E_PORT) || 4789
const HOME = process.env.DCA_E2E_HOME || await mkdtemp(join(tmpdir(), 'dca-e2e-'))
const env = { ...process.env, HOME, DSH_CHECKIN_ALL_HOME: join(HOME, 'plugin') }

const log = (message) => console.log(`[harness] ${message}`)

/** 演示 provider：不联网，只返回固定结果（记账走真实的 store） */
function demoProvider(id, name, points) {
  const tz = 'Asia/Shanghai'
  return {
    id,
    name,
    short: name,
    color: '#2f6bff',
    unit: '积分',
    timeZoneMode: 'fixed',
    timeZone: tz,
    async account() {
      return { loggedIn: true, label: '已登录', detail: '演示服务，不联网' }
    },
    async needsLogin() {
      return false
    },
    async panel() {
      const days = Array.from({ length: 7 }, (_, i) => ({
        dayNo: i + 1,
        points: points,
        status: i < 3 ? 3 : 2,
        isToday: i === 2,
      }))
      return {
        style: 'week',
        days,
        today: { dayNo: 3, points, status: 2 },
        claimable: true,
        claimedDays: 3,
        totalPoints: points * 3,
        timeZone: tz,
        description: '演示服务',
      }
    },
    async run() {
      return { ok: true, outcome: 'claimed', points, message: `演示签到成功 +${points} 积分`, provider: id, timeZone: tz }
    },
  }
}

class FakeRunner {
  constructor() {
    this.list = []
  }

  async reload() {
    const defs = await loadCustomServices(env)
    this.list = [
      demoProvider('demoAlpha', '演示签到 A', 10),
      demoProvider('demoBeta', '演示签到 B', 20),
      ...defs.filter((d) => d && d.kind === 'script').map((d) => createScriptProvider(d, { log, env })),
    ]
    return this.list
  }

  get(id) {
    return this.list.find((p) => p.id === id) || null
  }

  meta() {
    return this.list.map((p) => ({
      id: p.id,
      name: p.name,
      short: p.short,
      color: p.color,
      unit: p.unit,
      timeZoneMode: p.timeZoneMode,
      timeZone: p.timeZone || '',
      ...(p.custom ? { custom: true } : {}),
      ...(p.script ? { script: true, timeoutMs: p.timeoutMs } : {}),
      ...(p.noLogin ? { noLogin: true } : {}),
    }))
  }

  async metaAsync() {
    return this.meta()
  }

  async account(id) {
    const p = this.get(id)
    if (!p) throw Object.assign(new Error(`未知的签到服务：${id}`), { code: 'UNKNOWN_PROVIDER' })
    return p.account()
  }

  async panel(id) {
    const p = this.get(id)
    if (!p) throw Object.assign(new Error(`未知的签到服务：${id}`), { code: 'UNKNOWN_PROVIDER' })
    return p.panel()
  }

  async run(id, { trigger = 'manual' } = {}) {
    const p = this.get(id)
    if (!p) throw Object.assign(new Error(`未知的签到服务：${id}`), { code: 'UNKNOWN_PROVIDER' })
    const result = await p.run({ trigger })
    await recordAttempt(id, { ...result, day: beijingDayKey() }, env)
    return result
  }

  async runAll({ trigger = 'manual', only = null } = {}) {
    const targets = (only ? this.list.filter((p) => only.includes(p.id)) : this.list)
    const out = []
    for (const p of targets) {
      try {
        out.push(await this.run(p.id, { trigger }))
      } catch (error) {
        out.push({ ok: false, outcome: error.code || 'error', provider: p.id, message: error.message })
      }
    }
    return out
  }

  async testScript(id, { accountId = '' } = {}) {
    const p = this.get(id)
    if (!p) throw Object.assign(new Error(`未知的签到服务：${id}`), { code: 'UNKNOWN_PROVIDER' })
    if (typeof p.test !== 'function') throw Object.assign(new Error('不是本地脚本服务'), { code: 'NOT_SCRIPT_PROVIDER' })
    return p.test({ accountId })
  }
}

/** 预置一个本地脚本签到服务（浏览器里直接能看到脚本卡与「测试运行」） */
async function seedScriptService() {
  await upsertCustomService({
    id: 'demoScript',
    kind: 'script',
    name: '演示脚本签到',
    short: '脚本签到',
    color: '#7c4dff',
    unit: '积分',
    notes: '演示用：跑 node -e 打印一行成功信息',
    script: {
      command: process.execPath,
      args: ['-e', 'console.log("签到成功 +5 积分")'],
      timeoutMs: 20_000,
      env: { DEMO_TOKEN: 'demo-token-value' },
    },
    judge: {
      successMatch: '签到成功',
      alreadyMatch: '今天已签',
      failureMatch: '签到失败',
      pointsMatch: '\\+\\s*(\\d+)',
    },
  }, env)
}

await seedScriptService()
const runner = new FakeRunner()
await runner.reload()

const scheduler = createScheduler({
  config: () => loadConfig(env),
  state: () => loadState(env),
  providers: () => runner.meta(),
  run: (only, { trigger }) => runner.runAll({ trigger, only }),
  log,
  env,
})

const handler = createHandler({
  prefix: PREFIX,
  pkgRoot: PKG_ROOT,
  runner,
  scheduler,
  version: '1.5.15-fork.1-e2e',
  log,
  env,
})

const server = createServer((req, res) => { void handler(req, res) })
server.listen(PORT, '127.0.0.1', () => {
  log(`home: ${join(HOME, 'plugin')}`)
  log(`panel: http://127.0.0.1:${PORT}${PREFIX}/panel`)
})
