// test/scheduler-plan.test.js — 定时器按「今天的计划」触发：固定时间、随机窗口、补签边界

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createScheduler } from '../lib/scheduler.js'
import {
  ensurePlan, loadState, providerConfig, recordAttempt, rerollPlan, saveState, scheduleHash,
} from '../lib/store.js'
import { beijingDayKey } from '../lib/tz.js'

async function tempEnv() {
  const dir = await mkdtemp(join(tmpdir(), 'dca-sched-'))
  return { dir, env: { ...process.env, HOME: dir, DSH_CHECKIN_ALL_HOME: join(dir, 'plugin') } }
}

function fakeScheduler(env, cfg, calls) {
  return createScheduler({
    config: async () => cfg,
    state: () => loadState(env),
    providers: () => [{ id: 'demo' }],
    env,
    run: async (only) => {
      calls.push(...(only || []))
      return [{ provider: 'demo', ok: true, outcome: 'claimed', points: 1, message: 'ok' }]
    },
  })
}

/** 直接写一份当天的计划（跳过随机，方便断言边界） */
async function seedPlan(env, cfg, minutes, isoNow) {
  const own = providerConfig(cfg, 'demo')
  const day = beijingDayKey(new Date(isoNow))
  await saveState({
    version: 3,
    providers: {},
    plans: {
      demo: {
        day,
        at: `${day}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00+08:00`,
        minutes,
        scheduleHash: scheduleHash(own.schedule),
        createdAt: new Date(isoNow).toISOString(),
      },
    },
  }, env)
  return own
}

test('固定时间：到点前不签，到点后签一次；计划落盘', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = { enabled: true, time: '09:00', scheduleMode: 'fixed', window: { start: '07:00', end: '09:00' }, providers: {} }
  const calls = []
  const scheduler = fakeScheduler(env, cfg, calls)
  t.after(() => scheduler.stop())

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T08:59:00+08:00') })
  await scheduler.tick()
  assert.deepEqual(calls, [], '还没到点')

  const state = await loadState(env)
  assert.equal(state.plans.demo.day, '2026-12-15')
  assert.equal(state.plans.demo.minutes, 9 * 60)

  t.mock.timers.setTime(Date.parse('2026-12-15T09:00:30+08:00'))
  await scheduler.tick()
  assert.deepEqual(calls, ['demo'])
  await scheduler.tick()
  assert.deepEqual(calls, ['demo'], '今天签过就不重复')
})

test('随机窗口 + 不补签：过了窗口终点就不再签', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = {
    enabled: true, time: '09:00', scheduleMode: 'random', catchUp: false,
    window: { start: '07:00', end: '09:00' }, providers: {},
  }
  await seedPlan(env, cfg, 7 * 60 + 30, '2026-12-15T06:00:00+08:00')
  const calls = []
  const scheduler = fakeScheduler(env, cfg, calls)
  t.after(() => scheduler.stop())

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T09:30:00+08:00') })
  await scheduler.tick()
  assert.deepEqual(calls, [], '窗口已经过去，不补签')
})

test('随机窗口 + 补签：过了窗口终点仍然补一次', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = {
    enabled: true, time: '09:00', scheduleMode: 'random', catchUp: true,
    window: { start: '07:00', end: '09:00' }, providers: {},
  }
  await seedPlan(env, cfg, 7 * 60 + 30, '2026-12-15T06:00:00+08:00')
  const calls = []
  const scheduler = fakeScheduler(env, cfg, calls)
  t.after(() => scheduler.stop())

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T09:30:00+08:00') })
  await scheduler.tick()
  assert.deepEqual(calls, ['demo'])
})

test('随机抽签：第一次 tick 就落盘，之后同一份计划不再变', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = {
    enabled: true, time: '09:00', scheduleMode: 'random', catchUp: true,
    window: { start: '07:00', end: '09:00' }, providers: {},
  }
  const calls = []
  const scheduler = fakeScheduler(env, cfg, calls)
  t.after(() => scheduler.stop())

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T06:00:00+08:00') })
  await scheduler.tick()
  const first = (await loadState(env)).plans.demo
  assert.ok(first.minutes >= 7 * 60 && first.minutes <= 9 * 60)
  await scheduler.tick()
  const second = (await loadState(env)).plans.demo
  assert.deepEqual(second, first)
  assert.deepEqual(calls, [], '抽到的时刻还没到')
})

test('reroll：已经签过的当天拒绝重抽', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = {
    enabled: true, time: '09:00', scheduleMode: 'random', catchUp: true,
    window: { start: '07:00', end: '09:00' }, providers: {},
  }
  await ensurePlan('demo', providerConfig(cfg, 'demo').schedule, new Date('2026-12-15T06:00:00+08:00'), env)

  const scheduler = fakeScheduler(env, cfg, [])
  t.after(() => scheduler.stop())
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T06:30:00+08:00') })
  const rolled = await scheduler.reroll('demo')
  assert.equal(rolled.ok, true)

  await recordAttempt('demo', { ok: true, outcome: 'claimed', points: 1, day: '2026-12-15' }, env)
  const refused = await scheduler.reroll('demo')
  assert.equal(refused.ok, false)
  assert.equal(refused.reason, 'already_done')
})

test('store 层的 rerollPlan 与 scheduler 看到的是同一份计划', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = { enabled: true, time: '09:00', scheduleMode: 'fixed', providers: {} }
  const own = providerConfig(cfg, 'demo')
  await ensurePlan('demo', own.schedule, new Date('2026-12-15T06:00:00+08:00'), env)
  const scheduler = fakeScheduler(env, cfg, [])
  t.after(() => scheduler.stop())
  const plan = await scheduler.planOf('demo')
  assert.equal(plan.minutes, 9 * 60)
  const again = await rerollPlan('demo', own.schedule, new Date('2026-12-15T06:10:00+08:00'), env)
  assert.equal(again.ok, true)
  assert.deepEqual(await scheduler.planOf('demo'), again.plan)
})

test('改了窗口（scheduleHash 变化）当天会重抽，并落在新窗口里', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const before = {
    enabled: true, time: '09:00', scheduleMode: 'random', catchUp: true,
    window: { start: '07:00', end: '08:00' }, providers: {},
  }
  const seeded = await seedPlan(env, before, 7 * 60 + 30, '2026-12-15T06:00:00+08:00')
  const after = { ...before, window: { start: '08:30', end: '09:30' } }
  const calls = []
  const scheduler = fakeScheduler(env, after, calls)
  t.after(() => scheduler.stop())

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T06:10:00+08:00') })
  await scheduler.tick()
  const state = await loadState(env)
  const plan = state.plans.demo
  assert.notEqual(plan.scheduleHash, seeded.scheduleHash, '换窗口后应重抽')
  assert.equal(plan.scheduleHash, scheduleHash(providerConfig(after, 'demo').schedule))
  assert.ok(plan.minutes >= 8 * 60 + 30 && plan.minutes <= 9 * 60 + 30)
  assert.deepEqual(calls, [])
})

test('重启场景：新 scheduler 沿用既有 plan，不重新抽也不提前签', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = {
    enabled: true, time: '09:00', scheduleMode: 'random', catchUp: true,
    window: { start: '07:00', end: '09:00' }, providers: {},
  }
  const first = await ensurePlan('demo', providerConfig(cfg, 'demo').schedule, new Date('2026-12-15T06:00:00+08:00'), env)

  const calls = []
  const scheduler = fakeScheduler(env, cfg, calls)
  t.after(() => scheduler.stop())
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T06:30:00+08:00') })
  await scheduler.tick()
  const again = (await loadState(env)).plans.demo
  assert.deepEqual(again, first, '重启后必须沿用同一份计划')
  assert.deepEqual(calls, [])
})

test('catchUp=false + 固定时间：正好 30 分钟仍然补签', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = {
    enabled: true, time: '09:00', scheduleMode: 'fixed', catchUp: false,
    window: { start: '07:00', end: '09:00' }, providers: {},
  }
  const calls = []
  const scheduler = fakeScheduler(env, cfg, calls)
  t.after(() => scheduler.stop())
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T09:30:00+08:00') })
  await scheduler.tick()
  assert.deepEqual(calls, ['demo'])
})

test('catchUp=false + 固定时间：超过 30 分钟不补签', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = {
    enabled: true, time: '09:00', scheduleMode: 'fixed', catchUp: false,
    window: { start: '07:00', end: '09:00' }, providers: {},
  }
  const calls = []
  const scheduler = fakeScheduler(env, cfg, calls)
  t.after(() => scheduler.stop())
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T09:31:00+08:00') })
  await scheduler.tick()
  assert.deepEqual(calls, [])
})

test('needs_login 不按失败退避（重试没用），当天也不标完成', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cfg = { enabled: true, time: '00:00', scheduleMode: 'fixed', catchUp: true, providers: {} }
  const calls = []
  const scheduler = createScheduler({
    config: async () => cfg,
    state: () => loadState(env),
    providers: () => [{ id: 'demo' }],
    env,
    run: async (only) => {
      calls.push(...(only || []))
      return [{ provider: 'demo', ok: false, outcome: 'needs_login', message: '登录过期' }]
    },
  })
  t.after(() => scheduler.stop())
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T10:00:00+08:00') })
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(calls.length, 1, '当天只提示一次，不反复重试')
  assert.equal(scheduler.failuresOf('demo'), 0, 'needs_login 不该计入失败退避')
})
