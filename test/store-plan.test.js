// test/store-plan.test.js — 每日随机抽签：窗口校验、跨天/换设置重抽、落盘与权限

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DEFAULT_CONFIG, configPath, deletePlan, ensurePlan, loadConfig, loadState, normalizeWindow, planFor, providerConfig,
  recordAttempt, rerollPlan, saveConfig, statePath,
} from '../lib/store.js'
import { beijingDayKey, parseHHMM } from '../lib/tz.js'

async function tempEnv() {
  const dir = await mkdtemp(join(tmpdir(), 'dca-plan-'))
  return { dir, env: { ...process.env, HOME: dir, DSH_CHECKIN_ALL_HOME: join(dir, 'plugin') } }
}

const at = (iso) => new Date(iso)

test('窗口校验：不合法、end <= start、跨午夜一律回退默认', () => {
  assert.deepEqual(normalizeWindow({ start: '07:30', end: '09:15' }), { start: '07:30', end: '09:15' })
  assert.deepEqual(normalizeWindow({ start: '9:00', end: '10:00' }), DEFAULT_CONFIG.window)
  assert.deepEqual(normalizeWindow({ start: '10:00', end: '10:00' }), DEFAULT_CONFIG.window)
  assert.deepEqual(normalizeWindow({ start: '23:00', end: '01:00' }), DEFAULT_CONFIG.window)
  assert.deepEqual(normalizeWindow(null), DEFAULT_CONFIG.window)
})

test('固定时间：plan 就是当天那个时刻，同一天不重算', () => {
  const schedule = { mode: 'fixed', time: '08:20', window: { start: '07:00', end: '09:00' } }
  const now = at('2026-12-15T08:00:00+08:00')
  const first = planFor(schedule, null, now)
  assert.equal(first.day, '2026-12-15')
  assert.equal(first.minutes, parseHHMM('08:20'))
  assert.equal(first.at, '2026-12-15T08:20:00+08:00')
  const again = planFor(schedule, first, at('2026-12-15T23:59:00+08:00'))
  assert.deepEqual(again, first, '同一天、同设置必须沿用，不能每次 tick 都换时刻')
})

test('随机窗口：1000 次都落在窗口里（含两端）', () => {
  const schedule = { mode: 'random', time: '09:00', window: { start: '07:00', end: '07:05' } }
  const now = at('2026-12-15T07:00:00+08:00')
  const seen = new Set()
  for (let i = 0; i < 1000; i += 1) {
    const plan = planFor(schedule, null, now)
    const min = plan.minutes
    assert.ok(min >= 7 * 60 && min <= 7 * 60 + 5, `越界：${min}`)
    seen.add(min)
  }
  // 6 个可能值，抽 1000 次全都出现是很稳的（概率 6 * (5/6)^1000 ≈ 0）
  assert.equal(seen.size, 6)
})

test('跨天重抽；设置一变 scheduleHash 变化也重抽', () => {
  const schedule = { mode: 'random', time: '09:00', window: { start: '07:00', end: '09:00' } }
  const first = planFor(schedule, null, at('2026-12-15T06:00:00+08:00'))
  const nextDay = planFor(schedule, first, at('2026-12-16T06:00:00+08:00'))
  assert.equal(nextDay.day, '2026-12-16')
  assert.notEqual(nextDay.scheduleHash, undefined)
  const changed = planFor({ ...schedule, window: { start: '08:00', end: '10:00' } }, nextDay, at('2026-12-16T07:00:00+08:00'))
  assert.notEqual(changed.scheduleHash, nextDay.scheduleHash)
  assert.equal(changed.day, '2026-12-16')
})

test('ensurePlan 落盘：state.json 0600，第二次读到的还是同一份', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const schedule = { mode: 'random', time: '09:00', window: { start: '07:00', end: '09:00' } }
  const now = at('2026-12-15T06:00:00+08:00')
  const first = await ensurePlan('demo', schedule, now, env)
  assert.equal(first.day, '2026-12-15')
  const mode = (await stat(statePath(env))).mode & 0o777
  assert.equal(mode, 0o600)

  const state = await loadState(env)
  assert.deepEqual(state.plans.demo, first)
  assert.equal(state.version, 2, 'version 保持 2：plans 只是向后兼容的附加字段')

  const second = await ensurePlan('demo', schedule, at('2026-12-15T06:05:00+08:00'), env)
  assert.deepEqual(second, first)
})

test('只保留当天的计划：换天时旧的被清掉', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const schedule = { mode: 'fixed', time: '09:00', window: { start: '07:00', end: '09:00' } }
  await ensurePlan('old', schedule, at('2026-12-14T23:00:00+08:00'), env)
  await ensurePlan('new', schedule, at('2026-12-15T07:00:00+08:00'), env)
  const state = await loadState(env)
  assert.equal(state.plans.old, undefined)
  assert.equal(state.plans.new.day, '2026-12-15')
})

test('rerollPlan：今天签过就拒绝；没签就换一份并落盘', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const schedule = { mode: 'random', time: '09:00', window: { start: '07:00', end: '09:00' } }
  const now = at('2026-12-15T06:00:00+08:00')
  const first = await ensurePlan('demo', schedule, now, env)
  const rolled = await rerollPlan('demo', schedule, at('2026-12-15T06:10:00+08:00'), env)
  assert.equal(rolled.ok, true)
  assert.equal(rolled.plan.day, first.day)
  // 窗口跨度 120 分钟，重抽到同一个时刻的概率极低；真撞上也允许
  assert.ok(rolled.plan.minutes >= 7 * 60 && rolled.plan.minutes <= 9 * 60)

  await recordAttempt('demo', { ok: true, outcome: 'claimed', points: 1, day: beijingDayKey(now) }, env)
  const refused = await rerollPlan('demo', schedule, now, env)
  assert.equal(refused.ok, false)
  assert.equal(refused.reason, 'already_done')
})

test('deletePlan 清掉记录', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const schedule = { mode: 'fixed', time: '09:00', window: { start: '07:00', end: '09:00' } }
  await ensurePlan('demo', schedule, at('2026-12-15T06:00:00+08:00'), env)
  assert.equal(await deletePlan('demo', env), true)
  assert.equal(await deletePlan('demo', env), false)
  assert.deepEqual((await loadState(env)).plans, {})
})

test('providerConfig 暴露 schedule：单独设置优先、换轮服务不许早于 10:00', () => {
  const cfg = {
    enabled: true,
    time: '09:00',
    scheduleMode: 'random',
    window: { start: '07:00', end: '09:00' },
    providers: {
      demo: { schedule: { mode: 'fixed', time: '08:10', window: { start: '07:00', end: '09:00' } } },
      qoder: { schedule: { mode: 'random', window: { start: '08:00', end: '09:00' } } },
    },
  }
  const demo = providerConfig(cfg, 'demo')
  assert.equal(demo.schedule.mode, 'fixed')
  assert.equal(demo.schedule.time, '08:10')
  const qoder = providerConfig(cfg, 'qoder')
  assert.equal(qoder.schedule.mode, 'random')
  assert.ok(qoder.schedule.window.start >= '10:00', '窗口起点不能早于换轮时间')
  assert.ok(qoder.schedule.window.end > qoder.schedule.window.start)
  const other = providerConfig(cfg, 'lingxi')
  assert.equal(other.schedule.mode, 'random')
  assert.deepEqual(other.schedule.window, { start: '07:00', end: '09:00' })
})

test('saveConfig 校验调度设置；providers[id].schedule=null 回退全局', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let cfg = await saveConfig({ scheduleMode: 'bogus', window: { start: '10:00', end: '09:00' } }, env)
  assert.equal(cfg.scheduleMode, 'fixed')
  assert.deepEqual(cfg.window, DEFAULT_CONFIG.window)

  cfg = await saveConfig({ providers: { demo: { schedule: { mode: 'random', window: { start: '07:00', end: '08:00' } } } } }, env)
  assert.equal(cfg.providers.demo.schedule.mode, 'random')
  cfg = await saveConfig({ providers: { demo: { schedule: null } } }, env)
  assert.equal(cfg.providers.demo.schedule, undefined)
})

test('老配置（没有 scheduleMode/window）：按固定时间 + 默认窗口工作，保存后补齐字段', async (t) => {
  const { dir, env } = await tempEnv()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'plugin'), { recursive: true })
  await writeFile(configPath(env), JSON.stringify({
    enabled: true,
    time: '08:30',
    catchUp: true,
    providers: { demo: { time: '08:10' } },
  }), 'utf8')

  const cfg = await loadConfig(env)
  assert.equal(cfg.scheduleMode, 'fixed')
  assert.deepEqual(cfg.window, DEFAULT_CONFIG.window)
  const own = providerConfig(cfg, 'demo')
  assert.equal(own.schedule.mode, 'fixed')
  assert.equal(own.schedule.time, '08:10')
  assert.deepEqual(own.schedule.window, DEFAULT_CONFIG.window)

  const plan = planFor(own.schedule, null, new Date('2026-12-15T07:00:00+08:00'))
  assert.equal(plan.minutes, 8 * 60 + 10)

  // 旧文件里没有的顶层字段，保存时补上默认值，但不冲掉原来的 time
  const next = await saveConfig({ enabled: true }, env)
  assert.equal(next.time, '08:30')
  assert.equal(next.providers.demo.time, '08:10')
  assert.equal(next.scheduleMode, 'fixed')
})
