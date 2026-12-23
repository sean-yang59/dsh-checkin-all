/* global window, document */
// plugin/client.js — dsh-checkin-all 的界面
//
// 手写单文件 bundle，没有构建链：由 dsh web 客户端的 ModuleLoader 注入（写法照 dsh-pick / dsh-tingdong）。
// 挂两处：
//   - 左侧栏的一个入口（点开是整页面板，iframe 指向 /api-dsh-checkin-all/panel）
//   - 「设置 → 自动签到」（精简版：状态 / 立刻签 / 开关 / 打开面板）
// 硬约束：界面崩了不能影响 dsh，注册一律包在 try/catch 里。

window.__ModuleLoader__.load({
  id: 'dsh-checkin-all',
  factory: (require) => {
    const module = { exports: {} }
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const isZh = () => {
      const l = (document.documentElement.lang || navigator.language || 'zh').toLowerCase()
      return l.startsWith('zh')
    }
    const L = (zh, en) => (isZh() ? zh : en)

    const C = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      sub: 'var(--dsw-alias-label-secondary, #888)',
      faint: 'var(--dsw-alias-label-tertiary, #999)',
      border: 'var(--dsw-alias-border-l3, rgba(127,127,127,.25))',
      accent: 'var(--dsw-alias-link, #2f6bff)',
      danger: '#c94040',
      ok: '#0f9d58',
      warn: '#d97a06',
    }

    const BASE = '/api-dsh-checkin-all'

    /** 拼接口地址：调用方传 'status' 或 '/status' 都行，别拼成 /api-dsh-checkin-allstatus */
    const url = (path) => `${BASE}/${String(path || '').replace(/^\/+/, '')}`

    async function api(path, method = 'GET', body) {
      const r = await fetch(url(path), {
        method,
        credentials: 'same-origin',
        headers: method === 'POST' ? { 'content-type': 'application/json', 'x-dsh-checkin-all': '1' } : undefined,
        body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
      })
      // DSH 鉴权失败是 401 + 空 body：直接 r.json() 会抛 "Unexpected end of JSON input"
      const text = await r.text()
      if (!text) {
        throw new Error(r.status === 401
          ? L('DSH 登录状态已失效，重新打开 DSH 后再试', 'DSH session expired; reopen DSH')
          : L(`接口没有返回内容（HTTP ${r.status}）`, `Empty response (HTTP ${r.status})`))
      }
      try {
        return JSON.parse(text)
      } catch {
        throw new Error(L(`接口返回的不是 JSON（HTTP ${r.status}）`, `Not JSON (HTTP ${r.status})`))
      }
    }

    function Btn({ onClick, disabled, primary, title, children }) {
      return h('button', {
        type: 'button', onClick, disabled, title,
        style: {
          appearance: 'none', fontFamily: 'inherit', fontSize: 12, lineHeight: '18px',
          padding: '3px 10px', borderRadius: 6, cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? 0.6 : 1, whiteSpace: 'nowrap',
          border: '1px solid ' + (primary ? C.accent : C.border),
          background: primary ? C.accent : 'transparent',
          color: primary ? '#fff' : C.text,
        },
      }, children)
    }

    function Section({ title, children }) {
      return h('div', { style: { marginTop: 18 } },
        h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 6 } }, title),
        h('div', { style: { fontSize: 12.5, color: C.sub, lineHeight: 1.7 } }, children))
    }

    /** 一行状态：左边标签、右边值 */
    function Row({ label, value, tone }) {
      const color = tone === 'ok' ? C.ok : tone === 'warn' ? C.warn : tone === 'bad' ? C.danger : C.text
      return h('div', {
        style: {
          display: 'flex', alignItems: 'baseline', justifyContent: 'space-between',
          gap: 12, padding: '4px 0', borderBottom: '1px solid ' + C.border,
        },
      },
        h('span', { style: { fontSize: 12, color: C.faint, flex: 'none' } }, label),
        h('span', { style: { fontSize: 12.5, color, textAlign: 'right', wordBreak: 'break-word' } }, value))
    }

    /** 状态块（面板和设置页共用） */
    function useStatus() {
      const [status, setStatus] = useState(null)
      const [error, setError] = useState('')
      const reload = () => {
        api('status').then(j => { setStatus(j); setError('') }).catch(e => setError(e.message))
      }
      useEffect(() => { reload() }, [])
      return { status, error, reload, setStatus }
    }

    /**
     * /status 现在是按服务分发的：{ version, config, timeZone, providers: [{ id, short, config, account, state }] }。
     * 每个字段都要兜底——这里一抛错，整个设置页就被 React 卸载成一片空白（#2）。
     */
    function StatusRows({ status }) {
      if (!status) return h('div', { style: { fontSize: 12, color: C.faint } }, L('读取中…', 'Loading…'))
      const config = status.config || {}
      const timeZone = status.timeZone || ''
      const providers = Array.isArray(status.providers) ? status.providers : []
      const rows = providers.map((p, i) => {
        const account = (p && p.account) || {}
        const st = (p && p.state) || {}
        const own = (p && p.config) || {}
        const schedule = (p && p.schedule) || null
        const plan = (p && p.plan) || null
        const last = st.lastAttempt || null
        const bits = [account.label || (account.loggedIn ? L('已登录', 'Signed in') : L('未登录', 'Not signed in'))]
        if (own.enabled === false) bits.push(L('自动签到已关', 'auto off'))
        else if (schedule && schedule.mode === 'random') bits.push(L(`窗口 ${schedule.window.start}-${schedule.window.end} 随机`, `random in ${schedule.window.start}-${schedule.window.end}`))
        if (plan && Number.isInteger(plan.minutes)) {
          const hh = String(Math.floor(plan.minutes / 60)).padStart(2, '0')
          const mm = String(plan.minutes % 60).padStart(2, '0')
          bits.push(L(`今日 ${hh}:${mm}`, `today ${hh}:${mm}`))
        }
        if (st.claimedToday) bits.push(L('今天已签', 'done today'))
        if (st.streak) bits.push(L(`连续 ${st.streak} 天`, `${st.streak} days`))
        if (last && last.ok === false && (last.message || last.outcome)) bits.push(String(last.message || last.outcome))
        return h(Row, {
          key: (p && p.id) || i,
          label: (p && (p.short || p.name || p.id)) || '?',
          value: bits.join(' · '),
          tone: !account.loggedIn ? 'bad' : last && last.ok === false ? 'warn' : 'ok',
        })
      })
      const win = (config.window && typeof config.window === 'object') ? config.window : { start: '07:00', end: '09:00' }
      const random = config.scheduleMode === 'random'
      return h('div', null,
        h(Row, {
          label: L('自动签到', 'Schedule'),
          value: config.enabled
            ? (random
                ? L(`窗口 ${win.start}-${win.end} 内随机${timeZone ? `（${timeZone}）` : ''}`, `random in ${win.start}-${win.end}${timeZone ? ` (${timeZone})` : ''}`)
                : L(`每天 ${config.time || '—'}${timeZone ? `（${timeZone}）` : ''}`, `Daily ${config.time || '—'}${timeZone ? ` (${timeZone})` : ''}`))
            : L('已关闭', 'Off'),
          tone: config.enabled ? undefined : 'warn',
        }),
        rows.length
          ? rows
          : h('div', { style: { fontSize: 12, color: C.faint, paddingTop: 6 } }, L('还没有可显示的服务', 'No services yet')))
    }

    /** /checkin 的返回：指定服务时是 { result }，全签时是 { results: [] } */
    function checkinMessage(reply) {
      if (reply && reply.result && reply.result.message) return reply.result.message
      if (reply && Array.isArray(reply.results) && reply.results.length) {
        const ok = reply.results.filter(r => r && r.ok).length
        const failed = reply.results.length - ok
        return failed
          ? L(`签完了：${ok} 个成功，${failed} 个没成功（详情看下面）`, `Done: ${ok} ok, ${failed} failed (see below)`)
          : L(`签完了：${ok} 个服务都成功`, `Done: all ${ok} services ok`)
      }
      if (reply && reply.message) return reply.message
      return reply && reply.ok === false ? L('失败', 'Failed') : L('完成', 'Done')
    }

    // —— 整页面板：全幅 iframe（左侧栏入口点进来就是这个） ——
    function CheckinPage() {
      return h('div', {
        style: {
          width: '100%', height: '100%', minHeight: 0,
          display: 'flex', flexDirection: 'column', color: C.text,
        },
      },
        h('iframe', {
          src: BASE + '/panel',
          title: 'dsh-checkin-all',
          style: { width: '100%', height: '100%', border: 0, display: 'block', flex: '1 1 auto', minHeight: 0, background: 'transparent' },
        }))
    }

    // —— 设置页 ——
    let panelApi = null

    function SettingsSection() {
      const { status, error, reload } = useStatus()
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const [openMsg, setOpenMsg] = useState('')

      const checkin = async () => {
        setBusy(true); setMsg('')
        try {
          setMsg(checkinMessage(await api('checkin', 'POST')))
          reload()
        } catch (e) {
          setMsg(L('请求失败：', 'Request failed: ') + e.message)
        } finally {
          setBusy(false)
        }
      }

      const toggle = async (enabled) => {
        try {
          await api('config', 'POST', { enabled })
          reload()
        } catch (e) {
          setMsg(L('保存失败：', 'Save failed: ') + e.message)
        }
      }

      const openPanel = () => {
        try {
          if (!panelApi || typeof panelApi.selectPanel !== 'function') throw new Error('no panel api')
          panelApi.selectPanel(PANEL_ID)
          setOpenMsg(L('已切换到「自动签到」页', 'Opened the Auto check-in page'))
        } catch {
          setOpenMsg(L('在左侧栏点「自动签到」打开', 'Open it from the left sidebar'))
        }
      }

      return h('div', { style: { color: C.text } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 15, fontWeight: 650 } }, L('自动签到', 'Auto check-in')),
          status && status.version ? h('span', { style: { fontSize: 12, color: C.sub } }, 'v' + status.version) : null,
          h(Btn, { onClick: checkin, disabled: busy, primary: true }, busy ? L('签到中…', 'Signing…') : L('立刻签到', 'Check in')),
          status && status.config
            ? h(Btn, { onClick: () => toggle(!status.config.enabled) },
                status.config.enabled ? L('关闭自动签到', 'Turn off auto check-in') : L('开启自动签到', 'Turn on auto check-in'))
            : null),
        msg ? h('div', { style: { fontSize: 12, color: C.sub, marginBottom: 8 } }, msg) : null,
        error ? h('div', { style: { fontSize: 12, color: C.danger, marginBottom: 8 } }, error) : null,

        h(StatusRows, { status }),

        h(Section, { title: L('怎么打开', 'How to open') },
          h('div', null, L(
            '完整的签到面板在左侧栏：点「自动签到」就能整页打开。',
            'The full panel lives in the left sidebar: click "Auto check-in".')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
            h(Btn, { onClick: openPanel }, L('打开面板', 'Open panel')),
            openMsg ? h('span', { style: { fontSize: 12, color: C.faint } }, openMsg) : null)),

        h(Section, { title: L('它怎么工作', 'How it works') },
          h('div', null, L(
            '各服务使用本机 App 的登录或面板里添加的令牌、Cookie。Qoder 仅在 macOS 支持自动读取 App 登录。' +
            '每天到点（北京时间）调用各服务的官方签到接口签一次；也可以设成「窗口内随机一个时刻」。不保存你的账号密码，也不上传任何东西。',
            'Services use local app sign-ins or tokens and cookies added in the panel. Qoder app sign-in is available on macOS only. ' +
            'The plugin signs in once a day at your chosen time (Beijing time), or at a random time inside a window. ' +
            'No password is stored and nothing is uploaded.'))),

        h(Section, { title: L('在对话里用', 'From the chat') },
          h('div', null, L(
            '直接说「帮我签到」「MiniMax 积分还有多少」「以后每天 8 点签」就行。命令：/checkin 状态｜签到｜时间 09:00｜开启｜关闭｜登录',
            'Just say "check in for me", "how many MiniMax points do I have", "sign me in at 8am daily". ' +
            'Commands: /checkin status | checkin | time 09:00 | on | off | login'))))
    }

    const PANEL_ID = 'dsh-checkin-all'

    function PanelIcon({ size = 16, active }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 32 32', fill: 'none',
        style: active ? { opacity: 1 } : undefined,
      },
        h('rect', { x: 3, y: 3, width: 26, height: 26, rx: 7, stroke: 'currentColor', strokeWidth: 2.2 }),
        h('path', { d: 'M10 17l4 4 8-9', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    const injectSlots = ['slots', 'layout']

    function apply(ctx) {
      const effect = (fn, label) => (ctx.effect ? ctx.effect(fn, label) : fn())

      // 左侧栏入口 + 整页：不再占对话页右侧栏
      try {
        const slots = ctx.slots || (ctx.get && ctx.get('slots'))
        if (!slots || typeof slots.register !== 'function') throw new Error('no slots')
        // 图标是组件，走 register 的第二个参数（不是 props.icon），并且要 inject 到槽里才生效
        const registerEntry = () => slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          // 紧跟「插件」那一组
          order: 1,
          label: () => L('自动签到', 'Auto check-in'),
        }, PanelIcon)
        effect(
          () => (slots.inject ? slots.inject('sidebar.panellist', registerEntry) : registerEntry()),
          'dsh-checkin-all: sidebar panellist',
        )
        effect(() => (slots.inject
          ? slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, CheckinPage))
          : slots.register({ name: 'main', key: PANEL_ID }, CheckinPage)), 'dsh-checkin-all: main page')
      } catch (error) {
        console.warn('[dsh-checkin-all] 左侧栏注册失败', error)
      }

      // 设置页里的「打开面板」需要 layout 的 selectPanel
      try {
        const layout = ctx.layout || (ctx.get && ctx.get('layout'))
        if (layout && typeof layout.selectPanel === 'function') {
          panelApi = layout
          effect(() => () => { if (panelApi === layout) panelApi = null }, 'dsh-checkin-all: layout api')
        }
      } catch (error) {
        console.warn('[dsh-checkin-all] layout 取用失败', error)
      }

      try {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'dsh-checkin-all', order: 31, label: () => L('自动签到', 'Auto check-in') },
            SettingsSection,
          ))
      } catch (error) {
        console.warn('[dsh-checkin-all] 设置页注册失败', error)
      }
    }

    module.exports = { name: 'dsh-checkin-all', inject: injectSlots, apply }
    return module.exports
  },
})
