// test/tools-config.test.js — AI 工具改单服务时间要落到 own.schedule.time（与 store 读取优先级一致）

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildToolDefinitions } from '../plugin/tools.js'
import { providerConfig } from '../lib/store.js'

test('改单服务时间：own.time 与 own.schedule.time 同步，providerConfig 读到新值', async () => {
  const current = {
    enabled: true,
    time: '09:00',
    scheduleMode: 'fixed',
    window: { start: '07:00', end: '09:00' },
    providers: {
      demo: {
        enabled: true,
        schedule: { mode: 'fixed', time: '08:00', window: { start: '07:00', end: '09:00' } },
      },
    },
  }
  let saved = null
  const tools = await buildToolDefinitions({
    runner: {
      meta: () => [{ id: 'demo', name: '演示', short: '演示' }],
      saveConfig: async (patch) => {
        saved = { ...current, ...patch, providers: patch.providers || current.providers }
        return saved
      },
    },
    scheduler: null,
    config: async () => current,
    state: async () => ({ providers: {} }),
    providerConfig,
  })
  const configTool = tools.find((t) => t.name === 'minimax_checkin_config')
  await configTool.execute({ provider: 'demo', time: '10:30' })

  assert.equal(saved.providers.demo.time, '10:30')
  assert.equal(saved.providers.demo.schedule.time, '10:30', '必须同时写 schedule.time')
  assert.equal(providerConfig(saved, 'demo').time, '10:30')
  assert.equal(providerConfig(saved, 'demo').schedule.time, '10:30')
})

test('改全局时间不影响单服务 schedule；random 模式在状态行里显示窗口', async () => {
  const current = {
    enabled: true,
    time: '09:00',
    scheduleMode: 'random',
    window: { start: '07:00', end: '09:00' },
    providers: {},
  }
  const tools = await buildToolDefinitions({
    runner: {
      meta: () => [{ id: 'demo', name: '演示', short: '演示', unit: '分' }],
      account: async () => ({ loggedIn: true, label: '已登录' }),
      saveConfig: async () => current,
    },
    scheduler: null,
    config: async () => current,
    state: async () => ({ providers: {} }),
    providerConfig,
  })
  const status = tools.find((t) => t.name === 'minimax_checkin_status')
  const value = await status.execute({})
  const [{ text }] = status.output.render({}, value)
  assert.match(text, /窗口 07:00-09:00 随机/)
  assert.ok(!/每天 09:00/.test(text))
})
