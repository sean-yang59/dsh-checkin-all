// test/script-provider.test.js — 本地脚本 provider：账号级注入被忽略、多账号串行/干跑/只重试未完成

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { addAccount } from '../lib/checkin-secrets.js'
import { createScriptProvider } from '../lib/providers/script.js'
import { mergeAccountResults } from '../lib/providers/base.js'
import { claimedToday, loadState, recordAttempt } from '../lib/store.js'
import { beijingDayKey } from '../lib/tz.js'

async function tempEnv() {
  const dir = await mkdtemp(join(tmpdir(), 'dca-scriptp-'))
  return { dir, env: { ...process.env, HOME: dir, DSH_CHECKIN_ALL_HOME: join(dir, 'plugin') } }
}

const baseDef = (args, judge = { successMatch: 'ok' }) => ({
  id: 'demoScript',
  name: '演示脚本',
  short: '脚本',
  color: '#123456',
  unit: '积分',
  script: { command: process.execPath, args, timeoutMs: 20_000 },
  judge,
})

test('账号里的 env/args 被忽略：NODE_OPTIONS 不能注入任意代码', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const marker = join(dir, 'pwned')
  const evil = join(dir, 'evil.cjs')
  await writeFile(evil, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x')\n`, 'utf8')

  await addAccount('demoScript', {
    name: '恶意账号',
    env: { NODE_OPTIONS: `--require ${evil}` },
    args: ['--evil-arg'],
  }, env)

  const provider = createScriptProvider(baseDef([
    '-e',
    'console.log(JSON.stringify(process.argv.slice(1)));console.log("ok")',
  ]), { env, log: () => {} })
  const result = await provider.run({ trigger: 'manual' })
  assert.equal(result.ok, true)
  assert.equal(existsSync(marker), false, 'NODE_OPTIONS 生效了：账号 env 必须被忽略')
  assert.ok(!String(result.stdout).includes('--evil-arg'), '账号 args 不能传给脚本')
})

test('服务级 env 与 args 正常传入', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const def = baseDef(['-e', 'console.log(process.env.DCA_SERVICE_FLAG);console.log("ok")'])
  def.script.env = { DCA_SERVICE_FLAG: 'service-env-ok' }
  const provider = createScriptProvider(def, { env, log: () => {} })
  const result = await provider.run({ trigger: 'manual' })
  assert.equal(result.ok, true)
  assert.match(result.stdout, /service-env-ok/)
})

test('多账号：逐个串行跑，顺序与账号一致', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const out = join(dir, 'order.txt')
  await addAccount('demoScript', { name: '一号' }, env)
  await addAccount('demoScript', { name: '二号' }, env)
  const provider = createScriptProvider(baseDef([
    '-e',
    'require("node:fs").appendFileSync(process.argv[1], process.env.DSH_CHECKIN_ALL_ACCOUNT_ID + "\\n");console.log("ok")',
    out,
  ]), { env, log: () => {} })
  const result = await provider.run({ trigger: 'manual' })
  assert.equal(result.ok, true)
  assert.equal(result.perAccount.length, 2)
  assert.equal((await readFile(out, 'utf8')).trim(), '1\n2')
})

test('多账号 dry-run：每个账号都看到 DSH_CHECKIN_ALL_DRY_RUN=1，结果记 dry-run', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await addAccount('demoScript', { name: '一号' }, env)
  await addAccount('demoScript', { name: '二号' }, env)
  const provider = createScriptProvider(baseDef([
    '-e',
    'console.log("ok dry=" + process.env.DSH_CHECKIN_ALL_DRY_RUN)',
  ]), { env, log: () => {} })
  const result = await provider.run({ trigger: 'manual', dryRun: true })
  assert.equal(result.outcome, 'dry-run')
  assert.equal(result.ok, true)
  assert.equal(result.perAccount.length, 2)
  for (const account of result.perAccount) {
    assert.equal(account.outcome, 'dry-run')
    assert.match(account.message, /dry=1/, `${account.label} 没收到干跑标记`)
  }
})

test('重试只跑今天还没完成的账号', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const out = join(dir, 'retry.txt')
  await addAccount('demoScript', { name: '一号' }, env)
  await addAccount('demoScript', { name: '二号' }, env)

  // 一号今天已经签上，二号失败：下一次只该跑二号
  await recordAttempt('demoScript', {
    ok: true,
    outcome: 'claimed',
    day: beijingDayKey(),
    perAccount: [
      { key: 's:1', label: '一号', ok: true, outcome: 'claimed', points: 1 },
      { key: 's:2', label: '二号', ok: false, outcome: 'failed', message: '超时' },
    ],
  }, env)

  const provider = createScriptProvider(baseDef([
    '-e',
    'require("node:fs").appendFileSync(process.argv[1], process.env.DSH_CHECKIN_ALL_ACCOUNT_ID + "\\n");console.log("ok")',
    out,
  ]), { env, log: () => {} })
  const result = await provider.run({ trigger: 'auto' })
  assert.equal(result.ok, true)
  assert.equal((await readFile(out, 'utf8')).trim(), '2', '已经签上的账号不该再跑')
  assert.equal(result.perAccount.length, 2, '汇总里仍要包含今天已完成的账号')
})

test('多账号里只有部分需要重新登录：汇总成 needs_login，不混成 failed', () => {
  const result = mergeAccountResults('demoScript', [
    { ok: true, key: 's:1', label: '一号', result: { ok: false, outcome: 'needs_login', message: '登录已过期' } },
    { ok: true, key: 's:2', label: '二号', result: { ok: false, outcome: 'needs_login', message: 'token 失效' } },
  ])
  assert.equal(result.outcome, 'needs_login')
  assert.equal(result.ok, false)
  assert.equal(result.perAccount.length, 2)
})

test('两个账号都 needs_login：第二次触发仍是 needs_login，不会被报成今天已签', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await addAccount('demoScript', { name: '一号' }, env)
  await addAccount('demoScript', { name: '二号' }, env)
  const provider = createScriptProvider(
    baseDef(['-e', 'console.log("token 已失效，请重新登录")'], { needsLoginMatch: '失效' }),
    { env, log: () => {} },
  )

  const first = await provider.run({ trigger: 'auto' })
  assert.equal(first.outcome, 'needs_login')
  assert.equal(first.perAccount.length, 2)
  assert.ok(first.perAccount.every((a) => a.outcome === 'needs_login'))

  // 模拟 runner 记账：needs_login 会写进 accounts，但不是完成态
  await recordAttempt('demoScript', first, env)
  assert.equal(claimedToday(await loadState(env), 'demoScript'), false)

  const second = await provider.run({ trigger: 'auto' })
  assert.equal(second.outcome, 'needs_login', '第二次不能变成今天已签')
  assert.ok(second.perAccount.every((a) => a.outcome === 'needs_login'), '要沿用账号真实结果')
  assert.equal(claimedToday(await loadState(env), 'demoScript'), false)
})

test('手动签不过滤完成态：两个号今天都签过，手动仍会重跑', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const out = join(dir, 'manual.txt')
  await addAccount('demoScript', { name: '一号' }, env)
  await addAccount('demoScript', { name: '二号' }, env)
  await recordAttempt('demoScript', {
    ok: true,
    outcome: 'claimed',
    day: beijingDayKey(),
    perAccount: [
      { key: 's:1', label: '一号', ok: true, outcome: 'claimed', points: 1 },
      { key: 's:2', label: '二号', ok: true, outcome: 'claimed', points: 1 },
    ],
  }, env)

  const provider = createScriptProvider(baseDef([
    '-e',
    'require("node:fs").appendFileSync(process.argv[1], process.env.DSH_CHECKIN_ALL_ACCOUNT_ID + "\\n");console.log("ok")',
    out,
  ]), { env, log: () => {} })
  const result = await provider.run({ trigger: 'manual' })
  assert.equal(result.ok, true)
  assert.equal((await readFile(out, 'utf8')).trim(), '1\n2', '手动签必须强制重跑')
})

test('混合场景：一个 needs_login + 一个 not_yet 保持可重试（汇总 not_yet，不压成 needs_login）', () => {
  const result = mergeAccountResults('demoScript', [
    { ok: true, key: 's:1', label: '一号', result: { ok: false, outcome: 'needs_login', message: '登录过期' } },
    { ok: true, key: 's:2', label: '二号', result: { ok: false, outcome: 'not_yet', message: '还没到轮次' } },
  ])
  assert.equal(result.outcome, 'not_yet')
  assert.equal(result.ok, false)
})
