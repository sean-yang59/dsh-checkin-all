// test/client-slots.test.js — 左侧栏入口的注册形态：图标用 register 的第二个参数，并且走 slots.inject

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

async function loadClient() {
  const src = await readFile(new URL('../plugin/client.js', import.meta.url), 'utf8')
  let factory
  const window = { __ModuleLoader__: { load: (def) => { factory = def.factory } } }
  vm.runInNewContext(src, {
    window,
    document: { documentElement: { lang: 'zh-CN' } },
    navigator: { language: 'zh-CN' },
    console,
  })
  const React = {
    createElement: () => null,
    useState: (init) => [init, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  }
  const mod = factory(() => React)
  assert.equal(typeof mod.apply, 'function')
  return mod
}

test('左侧栏入口：register(meta, PanelIcon) 且经 slots.inject 注册', async () => {
  const mod = await loadClient()
  const registered = []
  const injected = []
  const slots = {
    inject: (name, fn) => { injected.push(name); fn() },
    register: (meta, component) => {
      registered.push({ meta, component })
      return () => {}
    },
  }
  mod.apply({ slots, effect: (fn) => fn() })

  const entry = registered.find((item) => item.meta.name === 'sidebar.panellist')
  assert.ok(entry, '没有注册 sidebar.panellist')
  assert.equal(typeof entry.component, 'function', '图标必须是 register 的第二个参数（组件）')
  assert.equal(entry.meta.icon, undefined, '不要再把图标塞进 meta.icon')
  assert.equal(entry.meta.id, 'dsh-checkin-all')
  assert.ok(injected.includes('sidebar.panellist'), '入口要走 slots.inject 才会进槽')

  const mainPage = registered.find((item) => item.meta.name === 'main')
  assert.ok(mainPage, '没有注册 main 整页')
  assert.equal(mainPage.meta.key, 'dsh-checkin-all')
  assert.equal(typeof mainPage.component, 'function')
  assert.ok(injected.includes('main'), '整页也要走 slots.inject')
})
