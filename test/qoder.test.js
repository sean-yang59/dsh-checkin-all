import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { addQoder, loadQoders, secretsPath } from '../lib/checkin-secrets.js'
import { claimableCampaign, createQoderProvider, qoderCheckin, todaysBenefit } from '../lib/providers/qoder.js'
import { Runner } from '../lib/runner.js'
import { createScheduler } from '../lib/scheduler.js'
import { loadState, providerConfig, providerDoneToday, recordAttempt } from '../lib/store.js'

const day = '2026-12-15'
const refresh = Date.parse('2026-12-15T10:00:00+08:00')
const previous = {
  actionType: 'CLAIM_BENEFIT', campaignId: 'previous', claimStatus: 'CLAIMABLE',
  startAt: '2026-12-14T10:00:00+08:00', endAt: refresh,
}
const current = {
  actionType: 'CLAIM_BENEFIT', campaignId: 'today', claimStatus: 'CLAIMABLE',
  beginAt: refresh / 1000, endAt: '2026-12-16T10:00:00+08:00', benefit: { amount: 100 },
}

async function tempEnv(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-qoder-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return { HOME: dir, APPDATA: dir, DSH_CHECKIN_ALL_HOME: join(dir, 'plugin') }
}

test('Qoder 北京时间凌晨到 09:59:59.999，两种状态都不算今天，也不发请求', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T00:00:00+08:00') })
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new Error('不应联网') })
  for (const now of [Date.now(), Date.parse('2026-12-15T00:47:00+08:00'), refresh - 1]) {
    t.mock.timers.setTime(now)
    for (const claimStatus of ['CLAIMABLE', 'CLAIMED']) {
      const payload = { campaigns: [{ ...previous, claimStatus }] }
      assert.equal(claimableCampaign(payload, now), undefined)
      assert.equal(todaysBenefit(payload, now), undefined)
    }
    await assert.rejects(qoderCheckin('test-pat', 'cn'), { code: 'QODER_NOT_REFRESHED' })
    await assert.rejects(qoderCheckin(undefined, 'intl', 'test-token'), { code: 'QODER_NOT_REFRESHED' })
  }
  assert.equal(request.mock.callCount(), 0)
})

test('Qoder 换轮时跳过上一轮，列表只含旧活动时等待刷新', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: refresh })
  let campaigns
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { campaigns } }))
  for (const old of [
    previous,
    { ...previous, endAt: undefined },
    { ...previous, startAt: undefined },
    { ...previous, startAt: String(Date.parse(previous.startAt)), endAt: undefined },
    { ...previous, claimStatus: 'CLAIMED', endAt: refresh + 1000 },
  ]) {
    campaigns = [old]
    await assert.rejects(qoderCheckin(undefined, 'cn', 'test-token'), { code: 'QODER_NOT_REFRESHED' })
    campaigns = [old, current]
    assert.equal(claimableCampaign({ campaigns }), current)
    assert.equal(todaysBenefit({ campaigns }), current)
  }
  campaigns = [previous, { ...current, claimStatus: 'CLAIMED' }]
  assert.deepEqual(await qoderCheckin(undefined, 'cn', 'test-token'), {
    state: 'already', campaignStart: refresh, credit: 100,
  })
  campaigns = [{ ...current, claimStatus: 'PENDING' }]
  await assert.rejects(qoderCheckin(undefined, 'cn', 'test-token'), { code: 'QODER_NOT_REFRESHED' })
  campaigns = []
  await assert.rejects(qoderCheckin(undefined, 'cn', 'test-token'), { code: 'QODER_NO_CAMPAIGN' })
  assert.ok(request.mock.calls.every(c => !c.arguments[0].endsWith('/claim')))
})

test('Qoder 手动早签不记完成，单独设置的早签时间也不会耗尽重试，10:00 正常签一次', async t => {
  const env = await tempEnv(t)
  await addQoder({ pat: 'test-pat', region: 'cn' }, env)
  const runner = new Runner({ env })
  const cfg = { enabled: true, time: '09:00', catchUp: false, providers: { qoder: { time: '00:30' } } }
  const scheduler = createScheduler({
    config: async () => cfg, state: () => loadState(env), providers: () => [{ id: 'qoder' }],
    env,
    run: (only, opts) => runner.runAll({ ...opts, only }),
  })
  t.after(() => scheduler.stop())
  const early = Date.parse('2026-12-15T00:30:00+08:00')
  t.mock.timers.enable({ apis: ['Date'], now: early })
  const request = t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/exchange')) return Response.json({ token: 'test-token' })
    if (url.endsWith('/campaigns')) return Response.json({ campaigns: [previous, current] })
    if (url.endsWith('/today/claim')) return Response.json({ status: 'CLAIMED' })
    throw new Error('请求了错误的活动')
  })

  const result = await runner.run('qoder')
  assert.equal(result.outcome, 'not_yet')
  assert.equal(result.perAccount[0].outcome, 'not_yet')
  const panel = await runner.panel('qoder')
  assert.equal(panel.claimable, false)
  assert.equal(panel.today.tag, '未到轮次')
  const st = await loadState(env)
  assert.deepEqual(st.providers.qoder.days, {})
  assert.equal(providerDoneToday(st, 'qoder'), false)
  assert.equal(providerConfig(cfg, 'qoder').time, '10:00')
  assert.equal(providerConfig({ providers: { qoder: { time: '11:30' } } }, 'qoder').time, '11:30')
  for (const minutes of [0, 1, 3, 7, 15, 31]) {
    t.mock.timers.setTime(early + minutes * 60_000)
    await scheduler.tick()
  }
  assert.equal(scheduler.failuresOf('qoder'), 0)
  assert.equal(request.mock.callCount(), 0)
  t.mock.timers.setTime(refresh)
  assert.equal((await runner.panel('qoder')).claimable, true)
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(request.mock.callCount(), 3)
  const done = await loadState(env)
  assert.equal(providerDoneToday(done, 'qoder'), true)
  assert.equal(done.providers.qoder.days[day].points, 100)
})

test('Qoder 在 Windows 提示配置 PAT，显式启用后可使用两区的环境变量', async t => {
  const env = await tempEnv(t)
  env.QODERCN_PERSONAL_ACCESS_TOKEN = 'test-cn-pat'
  env.QODER_PERSONAL_ACCESS_TOKEN = 'test-intl-pat'
  const provider = createQoderProvider({ env, platform: 'win32' })
  const unconfigured = await provider.account()
  assert.equal(unconfigured.loggedIn, false)
  assert.match(unconfigured.detail, /Windows.*个人访问令牌/)
  await assert.rejects(provider.run(), { code: 'QODER_NOT_CONFIGURED', message: unconfigured.detail })

  env.DSH_CHECKIN_ALL_QODER_ENV = '1'
  t.mock.timers.enable({ apis: ['Date'], now: refresh })
  const account = await provider.account()
  assert.equal(account.loggedIn, true)
  assert.equal((await provider.panel()).accounts, 2)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/exchange')) {
      requests.push([new URL(url).host, JSON.parse(init.body).personal_token])
      return Response.json({ token: 'test-token' })
    }
    return Response.json({ campaigns: [{ ...current, claimStatus: 'CLAIMED' }] })
  })
  const result = await provider.run()
  assert.equal(result.outcome, 'already_claimed')
  assert.deepEqual(requests, [['openapi.qoder.com.cn', 'test-cn-pat'], ['openapi.qoder.sh', 'test-intl-pat']])
  assert.doesNotMatch(JSON.stringify({ account, result }), /test-(cn|intl)-pat/)
  await assert.rejects(readFile(secretsPath(env)), { code: 'ENOENT' })
})

test('Qoder 环境变量和已保存的 PAT 去重，编辑面板账号不保存环境变量', async t => {
  const env = {
    ...await tempEnv(t), DSH_CHECKIN_ALL_QODER_ENV: '1',
    QODERCN_PERSONAL_ACCESS_TOKEN: '  test-saved-pat ', QODER_PERSONAL_ACCESS_TOKEN: 'test-env-pat',
  }
  const id = await addQoder({ pat: 'test-saved-pat', region: 'cn', name: '主号' }, env)
  assert.deepEqual((await loadQoders(env)).map(q => q.id), [id, 'env-intl'])
  assert.doesNotMatch(await readFile(secretsPath(env), 'utf8'), /test-env-pat/)
  env.QODER_PERSONAL_ACCESS_TOKEN = ' '
  assert.deepEqual((await loadQoders(env)).map(q => q.name), ['主号'])
})

test('Qoder 旧版 10 点前的误记不会挡住当天重试或覆盖新一轮积分', async t => {
  const env = await tempEnv(t)
  t.mock.timers.enable({ apis: ['Date'], now: refresh - 1 })
  for (const id of ['qoder', 'other']) {
    await recordAttempt(id, { day, ok: true, outcome: 'claimed', points: 200 }, env)
  }
  t.mock.timers.setTime(refresh)
  const st = await loadState(env)
  assert.equal(providerDoneToday(st, 'qoder'), false)
  assert.equal(providerDoneToday(st, 'other'), true)
  await recordAttempt('qoder', { day, ok: true, outcome: 'claimed', points: 100 }, env)
  const done = await loadState(env)
  assert.equal(providerDoneToday(done, 'qoder'), true)
  assert.equal(done.providers.qoder.days[day].points, 100)
  assert.equal(done.providers.qoder.days['2026-12-14'].points, 200)
  assert.equal(done.providers.qoder.totalPoints, 300)
})

test('Qoder 多账号换轮有先后，已签的账号不会挡住另一个账号刷新后重试', async t => {
  const env = await tempEnv(t)
  for (const region of ['cn', 'intl']) await addQoder({ pat: 'test-' + region, region }, env)
  t.mock.timers.enable({ apis: ['Date'], now: refresh })
  const claims = []
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/exchange')) return Response.json({ token: 'test-token' })
    if (url.endsWith('/campaigns')) {
      if (new URL(url).host === 'openapi.qoder.com.cn') {
        return Response.json({ campaigns: [{ ...current, claimStatus: 'CLAIMED' }] })
      }
      return Response.json({ campaigns: [Date.now() === refresh ? previous : current] })
    }
    claims.push(new URL(url).pathname)
    return Response.json({ data: { replayed: true } })
  })
  const runner = new Runner({ env })
  const scheduler = createScheduler({
    config: () => runner.config(), state: () => loadState(env), providers: () => [{ id: 'qoder' }],
    env,
    run: (only, opts) => runner.runAll({ ...opts, only }),
  })
  t.after(() => scheduler.stop())
  await scheduler.tick()
  assert.equal(providerDoneToday(await loadState(env), 'qoder'), false)
  assert.deepEqual(claims, [])
  t.mock.timers.setTime(refresh + 60_000)
  await scheduler.tick()
  assert.deepEqual(claims, ['/sash/api/v1/me/campaigns/today/claim'])
  assert.equal(providerDoneToday(await loadState(env), 'qoder'), true)
})
