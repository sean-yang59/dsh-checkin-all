// test/server-script.test.js — 面板接口：脚本测试只认已保存的 id、/custom 脱敏、/plan 重抽、CSRF 头

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createHandler } from '../lib/server.js'
import { Runner } from '../lib/runner.js'
import { ensurePlan, loadState, providerConfig } from '../lib/store.js'
import { addAccount, listAccounts } from '../lib/checkin-secrets.js'
import { upsertCustomService } from '../lib/custom-services.js'

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
const PREFIX = '/api-dsh-checkin-all'

async function tempEnv() {
  const dir = await mkdtemp(join(tmpdir(), 'dca-server-'))
  return { dir, env: { ...process.env, HOME: dir, DSH_CHECKIN_ALL_HOME: join(dir, 'plugin') } }
}

async function startServer(t, env, { scheduler } = {}) {
  const runner = new Runner({ env })
  await runner.reload()
  const planner = scheduler || { reroll: async (id) => ({ ok: true, plan: { id, minutes: 500 } }) }
  const handler = createHandler({
    prefix: PREFIX,
    pkgRoot: PKG_ROOT,
    runner,
    scheduler: planner,
    version: '9.9.9-fork.1',
    env,
  })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return { base, runner, planner }
}

const JSON_HEADERS = { 'content-type': 'application/json', 'x-dsh-checkin-all': '1' }

async function seedScript(env) {
  return upsertCustomService({
    id: 'echoCheckin',
    kind: 'script',
    name: '本地脚本签到',
    short: '脚本',
    color: '#123456',
    unit: '分',
    script: {
      command: process.execPath,
      args: ['-e', 'console.log("签到成功 +7")'],
      timeoutMs: 20_000,
      env: { SECRET_TOKEN: 'top-secret-value' },
    },
    judge: { successMatch: '签到成功', pointsMatch: '\\+\\s*(\\d+)' },
  }, env)
}

test('/script/test 只按已保存的 id 执行：请求体里的 command/args 一律忽略', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const { base } = await startServer(t, env)

  const res = await fetch(`${base}/script/test`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      id: 'echoCheckin',
      // 面板被 XSS 时也不能变成任意命令执行入口
      command: '/bin/sh',
      args: ['-c', 'touch /tmp/dca-pwned'],
    }),
  })
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.equal(body.result.outcome, 'claimed')
  assert.equal(body.result.points, 7)
  assert.equal(body.result.command, process.execPath)
  assert.ok(!body.result.args.includes('/bin/sh'))
})

test('写操作必须带 x-dsh-checkin-all 头，否则 403', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const { base } = await startServer(t, env)

  const res = await fetch(`${base}/script/test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'echoCheckin' }),
  })
  assert.equal(res.status, 403)
  const body = await res.json()
  assert.equal(body.ok, false)
})

test('/custom GET 回脚本定义但环境变量只回 key，不回原文', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const { base } = await startServer(t, env)

  const text = await (await fetch(`${base}/custom`)).text()
  assert.ok(!text.includes('top-secret-value'), '环境变量的值不能出现在响应里')
  const body = JSON.parse(text)
  const def = body.services.find((s) => s.id === 'echoCheckin')
  assert.equal(def.kind, 'script')
  assert.equal(def.script.command, process.execPath)
  assert.deepEqual(def.script.env, [{ key: 'SECRET_TOKEN', hasValue: true }])
  assert.equal(def.judge.successMatch, '签到成功')
})

test('/plan POST 调 scheduler.reroll；/custom 提示词按 kind 返回脚本版', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const seen = []
  const { base } = await startServer(t, env, {
    scheduler: { reroll: async (id) => { seen.push(id); return { ok: true, plan: { minutes: 500 } } } },
  })

  const res = await fetch(`${base}/plan`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ id: 'echoCheckin' }),
  })
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.deepEqual(seen, ['echoCheckin'])

  const promptRes = await fetch(`${base}/custom`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ prompt: true, kind: 'script' }),
  })
  const promptBody = await promptRes.json()
  assert.match(promptBody.prompt, /"kind": "script"/)
  assert.match(promptBody.prompt, /script/)
})

test('删除自定义服务顺带清掉它的计划', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const { base } = await startServer(t, env)

  const schedule = providerConfig({ time: '09:00' }, 'echoCheckin').schedule
  await ensurePlan('echoCheckin', schedule, new Date('2026-12-15T06:00:00+08:00'), env)
  assert.ok((await loadState(env)).plans.echoCheckin)

  const res = await fetch(`${base}/custom?id=echoCheckin`, { method: 'DELETE', headers: JSON_HEADERS })
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.equal((await loadState(env)).plans.echoCheckin, undefined)
})

test('/status 暴露每个服务的 schedule 与今日 plan', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const { base } = await startServer(t, env)

  const body = await (await fetch(`${base}/status`)).json()
  assert.equal(body.version, '9.9.9-fork.1')
  assert.equal(body.config.scheduleMode, 'fixed')
  const p = body.providers.find((x) => x.id === 'echoCheckin')
  assert.ok(p)
  assert.equal(p.script, true)
  assert.equal(p.timeoutMs, 20_000)
  assert.equal(p.schedule.mode, 'fixed')
  assert.ok('plan' in p)
})

test('/plan 拒绝不存在的服务 id', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const { base } = await startServer(t, env)

  const res = await fetch(`${base}/plan`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ id: 'no-such-service' }),
  })
  const body = await res.json()
  assert.equal(body.ok, false)
  assert.equal(body.code, 'UNKNOWN_PROVIDER')
})

test('/checkin 不回完整 stdout/stderr（只留在本机日志）', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const { base } = await startServer(t, env)

  const res = await fetch(`${base}/checkin`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ id: 'echoCheckin' }),
  })
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.equal(body.result.outcome, 'claimed')
  assert.equal(body.result.stdout, undefined)
  assert.equal(body.result.stderr, undefined)
  // 日志路径仍保留，方便用户自己去看
  assert.ok(body.result.logFile)
})

test('删除自定义服务时清掉它的账号凭据', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  await addAccount('echoCheckin', { name: '旧账号' }, env)
  assert.equal((await listAccounts('echoCheckin', env)).length, 1)
  const { base } = await startServer(t, env)

  const res = await fetch(`${base}/custom?id=echoCheckin`, { method: 'DELETE', headers: JSON_HEADERS })
  assert.equal((await res.json()).ok, true)
  assert.equal((await listAccounts('echoCheckin', env)).length, 0)
})

test('/plan 合法 id：provider 校验通过并真的触发 reroll', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await seedScript(env)
  const seen = []
  const { base } = await startServer(t, env, {
    scheduler: { reroll: async (id) => { seen.push(id); return { ok: true, plan: { id, minutes: 500 } } } },
  })

  const res = await fetch(`${base}/plan`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ id: 'echoCheckin' }),
  })
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.deepEqual(seen, ['echoCheckin'])
  assert.equal(body.plan.minutes, 500)
})
