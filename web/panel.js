/* dsh-checkin-all 面板 —— 顶部索引（每个签到服务一张卡）+ 下面切到对应详情 */

const $ = selector => document.querySelector(selector)
const BASE = '/api-dsh-checkin-all'

const esc = value => String(value == null ? '' : value)
  .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(BASE + path, {
    method,
    credentials: 'same-origin',
    headers: method === 'POST' || method === 'DELETE'
      ? { 'content-type': 'application/json', 'x-dsh-checkin-all': '1' }
      : undefined,
    body: method === 'POST' || method === 'DELETE' ? JSON.stringify(body || {}) : undefined,
  })
  // DSH 的鉴权拦截器对未认证请求回 401 + 空 body：直接 r.json() 会炸成
  // "Unexpected end of JSON input"，这里先读文本再解析，空响应给一句人话
  const text = await response.text()
  if (!text) {
    throw new Error(response.status === 401
      ? 'DSH 登录状态已失效，刷新页面或重新打开 DSH 后再试'
      : `接口没有返回内容（HTTP ${response.status}）`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`接口返回的不是 JSON（HTTP ${response.status}）：${text.slice(0, 120)}`)
  }
}

/* ── 状态 ── */

let STATUS = null
// 空字符串 = 只看卡片（首页）；点了某张卡才有值 → 显示该服务详情
let CURRENT = ''
const PANELS = new Map() // id -> 签到表（缓存，切回不闪）

/* ── 界面偏好（存 localStorage）── */
const PREFS_KEY = 'dsh-checkin-all:prefs'

/** 哪些服务被用户手动折叠/展开 */
function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    const j = raw ? JSON.parse(raw) : {}
    return {
      order: Array.isArray(j.order) ? j.order : [],        // 自定义排序（id 数组）
      collapsed: j.collapsed && typeof j.collapsed === 'object' ? j.collapsed : {}, // id -> true/false
      autoCollapse: j.autoCollapse !== false,              // 默认自动折叠「不用关注」的
    }
  } catch {
    return { order: [], collapsed: {}, autoCollapse: true }
  }
}
function savePrefs(next) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)) } catch { /* 隐私模式就算了 */ }
}
let PREFS = loadPrefs()

function xhxPending(p) {
  if (p?.id !== 'xiaohuanxiong') return false
  const st = p.state || {}
  const pending = a => a?.outcome === 'not_yet' && a.day === st.recent?.[0]?.day
  return pending(st.lastAttempt) || Object.values(st.accounts || {}).some(pending)
}

/** 「不用关注」的服务：自动折起来，省地方 */
function isIdle(p) {
  const st = p.state || {}
  if (!p.account || !p.account.loggedIn) return true          // 未登录
  if (xhxPending(p)) return false                           // 可能还需网页领取
  if (!p.config || !p.config.enabled) return true             // 自动签到关着
  const last = st.lastAttempt
  const outcome = (last && last.outcome) || ''
  if (outcome === 'no_task' || outcome === 'not_yet') return true  // 没这玩法 / 还没到轮次
  return false
}

/** 按用户排序排好，没排过的保持原顺序跟在后面 */
function orderedProviders(list) {
  const rank = new Map(PREFS.order.map((id, i) => [id, i]))
  return [...list].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER
    const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER
    return ra - rb
  })
}

let bannerTimer = 0
function banner(text, kind = 'info', action) {
  const el = $('#banner')
  el.className = `banner ${kind}`
  el.innerHTML = esc(text)
  if (action) {
    const link = document.createElement('a')
    link.textContent = action.label
    link.onclick = action.onClick
    el.append(' ', link)
  }
  clearTimeout(bannerTimer)
  if (kind === 'ok') bannerTimer = setTimeout(() => el.classList.add('hidden'), 6000)
}
function hideBanner() { $('#banner').classList.add('hidden') }

const STATUS_TAG = { 1: '未到', 2: '可领', 3: '已领', 4: '未开放' }

/* ── 顶部索引卡片 ── */

function providerOf(id) {
  return (STATUS && STATUS.providers || []).find(p => p.id === id) || null
}

/* ── 服务图标：内置服务用 web/icons/ 下打包好的官方 logo；自定义服务等没有图标的用品牌色首字母兜底 ── */
const ICON_FILES = {
  minimax: 'minimax.png',
  lingxi: 'lingxi.png',
  dumate: 'dumate.png',
  astudio: 'astudio.png',
  qoder: 'qoder.png',
  trae: 'trae.png',
  doubao: 'doubao.png',
  codearts: 'codearts.png',
  buddy: 'buddy.png',
  'buddy-intl': 'buddy.png',
  xiaohuanxiong: 'xiaohuanxiong.png',
  teleagent: 'teleagent.png',
  officeace: 'officeace.png',
  epic: 'epic.svg',
  lobsterai: 'lobsterai.png',
}
function serviceIcon(p, cls = '') {
  const file = ICON_FILES[p.id]
  const raw = String(p.short || p.name || p.id || '?').trim()
  const initial = esc((raw[0] || '?').toUpperCase())
  const brand = esc(p.color || '#6b7280')
  const fallback = `<span class="logo-fallback"${file ? ' style="display:none"' : ''}>${initial}</span>`
  const img = file
    ? `<img src="${BASE}/icons/${file}" alt="" loading="lazy" draggable="false" onerror="this.style.display='none';this.nextElementSibling.style.display='inline-flex'">`
    : ''
  // 国际版和国内版共用同一个 logo：给国际版叠一个「国际」角标，卡片和标题里都能一眼分开
  const badge = p.id === 'buddy-intl' ? '<span class="sicon-badge">国际</span>' : ''
  return `<span class="sicon${cls ? ` ${cls}` : ''}${badge ? ' sicon-intl' : ''}" style="--brand:${brand}" aria-hidden="true">${img}${fallback}${badge}</span>`
}

/** 这个服务今天的计划时刻 HH:MM（没有就算了） */
function planClock(p) {
  const plan = p && p.plan
  if (!plan || !Number.isInteger(plan.minutes)) return ''
  const min = Math.max(0, Math.min(23 * 60 + 59, plan.minutes))
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
}

/** 调度一句话：固定每天几点 / 窗口内随机 */
function scheduleText(p) {
  const s = p.schedule || {}
  if (!p.config || !p.config.enabled) return '自动签到已关闭'
  if (s.mode === 'random' && s.window) return `窗口 ${s.window.start}-${s.window.end} 随机`
  const clock = planClock(p)
  return clock ? `每天 ${p.config.time}（今天 ${clock}）` : `每天 ${p.config.time}`
}

/** 列表里的一行（VS Code 扩展列表式） */
function rowHTML(p, { dragging = false } = {}) {
  const st = p.state || {}
  const last = st.lastAttempt
  const todayDone = st.claimedToday
  const pendingPoints = xhxPending(p)
  const on = p.config && p.config.enabled
  const lastOutcome = (last && last.outcome) || ''
  const benign = lastOutcome === 'no_task' || lastOutcome === 'not_yet'
  const needsLogin = lastOutcome === 'needs_login'
  const loggedIn = Boolean(p.account && p.account.loggedIn)

  // 凭据文件还在、但服务端已经拒了（needs_login）：不能还写「已登录」
  const expired = needsLogin || (p.account && p.account.label === '登录已过期')
  const loginText = expired
    ? '已过期'
    : p.id === 'qoder' && !loggedIn ? '未配置'
    : p.noLogin ? (p.account && p.account.linked ? '已登录' : '手动标记') : loggedIn ? '已登录' : '未登录'

  let checkKind
  let checkText
  if (expired) {
    checkKind = 'bad'
    checkText = '需重登'
  } else if (!loggedIn) {
    checkKind = 'idle'
    checkText = '无法签'
  } else if (pendingPoints) {
    checkKind = 'warn'
    checkText = '待确认'
  } else if (todayDone) {
    checkKind = 'ok'
    checkText = p.id === 'epic' ? '本周已领' : last && last.points > 0 ? `已签 +${last.points}` : '已签'
  } else if (lastOutcome === 'to_claim') {
    checkKind = 'warn'
    checkText = '待领取'
  } else if (benign) {
    checkKind = 'idle'
    checkText = lastOutcome === 'no_task' ? (p.id === 'epic' ? '本周没有' : '无任务') : '未到轮次'
  } else if (last && !last.ok) {
    checkKind = 'bad'
    checkText = '上次失败'
  } else {
    checkKind = 'warn'
    checkText = '未签'
  }

  let description
  if (expired) description = '登录已过期，请重新登录后再签到'
  else if (!loggedIn) description = `${loginText}，登录后即可使用自动签到`
  else if (pendingPoints) description = '到官网确认积分'
  else if (todayDone) {
    description = p.id === 'epic'
      ? '已登录，本周免费游戏已领取'
      : last && last.points > 0 ? `已登录，今日签到已获得 ${last.points} 积分` : '已登录，今日已完成签到'
  } else if (lastOutcome === 'to_claim') description = p.id === 'epic' ? '已登录，本周有免费游戏待领取' : '已登录，有奖励待领取'
  else if (lastOutcome === 'no_task') description = p.id === 'epic' ? '已登录，本周没有免费游戏' : '已登录，今天没有签到任务'
  else if (lastOutcome === 'not_yet') description = '已登录，当前还未到签到轮次'
  else if (last && !last.ok) description = '已登录，上次签到失败，请稍后重试'
  else description = p.id === 'epic' ? '已登录，本周免费游戏尚未领取' : '已登录，今日还没有完成签到'

  const meta = p.script
    ? `本地脚本 · ${scheduleText(p)}`
    : `${p.id === 'epic' ? '每周免费游戏' : `连续 ${st.streak || 0} 天`} · ${on ? scheduleText(p) : '自动签到已关闭'}`
  return `<li class="prow-item${dragging ? ' dragging' : ''}" data-id="${esc(p.id)}" draggable="true">
    <button type="button" class="prow${p.id === CURRENT ? ' on' : ''}" data-id="${esc(p.id)}"
      style="--brand:${esc(p.color)}"
      title="${esc(p.name)}｜${esc(loginText)}｜${esc(checkText)}｜${esc(meta)}">
      ${serviceIcon(p, 'sicon-lg')}
      <span class="imeta">
        <span class="iname">${esc(p.short)}</span>
        <span class="idesc${expired || (last && !last.ok) ? ' bad-t' : ''}">${esc(description)}</span>
        <span class="imeta-sub">${esc(meta)}</span>
      </span>
      <span class="istate ${checkKind}">${esc(checkText)}</span>
    </button>
  </li>`
}

function renderIndex() {
  const box = $('#index')
  const idleBox = $('#idle-group')
  const idleToggle = $('#idle-toggle')
  const empty = $('#empty')
  // Epic 不是签到服务：单独一张卡（renderEpicHome），不混在签到列表里
  const all = ((STATUS && STATUS.providers) || []).filter(p => p.id !== 'epic')
  renderEpicHome()

  if (!all.length) {
    box.innerHTML = ''
    if (idleBox) { idleBox.innerHTML = ''; idleBox.classList.add('hidden') }
    if (idleToggle) idleToggle.classList.add('hidden')
    if (empty) empty.classList.remove('hidden')
    return
  }
  if (empty) empty.classList.add('hidden')

  const list = orderedProviders(all)
  // 分两组：需要关注的（直接列出）/ 不用关注的（可折叠）
  const active = []
  const idle = []
  for (const p of list) {
    const userSays = PREFS.collapsed[p.id]           // true=手动折叠 / false=手动展开
    const shouldCollapse = userSays === undefined
      ? (PREFS.autoCollapse && isIdle(p))
      : userSays === true
    if (shouldCollapse) idle.push(p)
    else active.push(p)
  }

  const idleCollapsed = idle.length > 0 && PREFS.collapsed.__idle !== false
  box.innerHTML = active.map(p => rowHTML(p)).join('')
  if (idleBox) {
    if (idle.length) {
      idleBox.innerHTML = idle.map(p => rowHTML(p)).join('')
      idleBox.classList.toggle('hidden', idleCollapsed)
    } else {
      idleBox.innerHTML = ''
      idleBox.classList.add('hidden')
    }
  }
  if (idleToggle) {
    if (idle.length) {
      idleToggle.classList.remove('hidden')
      idleToggle.setAttribute('aria-expanded', String(!idleCollapsed))
      idleToggle.innerHTML = `<span class="chev">${idleCollapsed ? '▸' : '▾'}</span>
        ${idleCollapsed ? `已折叠 ${idle.length} 个（不用关注）` : `收起 ${idle.length} 个不用关注的`}`
    } else {
      idleToggle.classList.add('hidden')
    }
  }

  // 点击一行 → 看详情
  for (const el of box.querySelectorAll('.prow')) {
    el.onclick = () => select(el.dataset.id)
  }
  if (idleBox) {
    for (const el of idleBox.querySelectorAll('.prow')) {
      el.onclick = () => select(el.dataset.id)
    }
  }
  if (idleToggle && idle.length) {
    idleToggle.onclick = () => {
      const nowCollapsed = PREFS.collapsed.__idle === false   // 当前是展开的 → 要收起
      PREFS.collapsed.__idle = nowCollapsed ? true : false
      savePrefs(PREFS)
      renderIndex()
    }
  }
  wireDrag(box)
  if (idleBox) wireDrag(idleBox)
}

/** 拖动排序：拖到另一行上就换位，松手存顺序 */
function wireDrag(box) {
  let dragId = ''
  const rows = [...box.querySelectorAll('.prow-item')]
  for (const el of rows) {
    el.addEventListener('dragstart', (e) => {
      dragId = el.dataset.id
      el.classList.add('dragging')
      try { e.dataTransfer.setData('text/plain', dragId); e.dataTransfer.effectAllowed = 'move' } catch { /* 忽略 */ }
    })
    el.addEventListener('dragend', () => {
      dragId = ''
      for (const c of box.querySelectorAll('.prow-item')) c.classList.remove('dragging', 'drop-target')
    })
    el.addEventListener('dragover', (e) => {
      if (!dragId || el.dataset.id === dragId) return
      e.preventDefault()
      el.classList.add('drop-target')
    })
    el.addEventListener('dragleave', () => el.classList.remove('drop-target'))
    el.addEventListener('drop', (e) => {
      e.preventDefault()
      el.classList.remove('drop-target')
      const from = dragId || e.dataTransfer?.getData('text/plain')
      const to = el.dataset.id
      if (!from || from === to) return
      reorder(from, to)
    })
  }
}

/** 把 from 挪到 to 的位置 */
function reorder(from, to) {
  const all = (STATUS && STATUS.providers) || []
  const ids = orderedProviders(all).map(p => p.id)
  const i = ids.indexOf(from)
  const j = ids.indexOf(to)
  if (i < 0 || j < 0) return
  ids.splice(i, 1)
  ids.splice(j, 0, from)
  PREFS.order = ids
  savePrefs(PREFS)
  renderIndex()
}

/* ── 详情：和原来那张卡一致 ── */

/**
 * 把详情里的卡片做成可折叠。
 *
 * 第一张（概览：登录状态 / 立即签到）保持原样——它是入口，不该藏。
 * 其余每张加一个橙色三角箭头，默认折叠；点标题或箭头展开。
 * 展开状态记在 sessionStorage，切服务回来还是原样。
 */
function makeCollapsible(box) {
  const cards = [...box.querySelectorAll('section.card')]
  cards.forEach((card, idx) => {
    if (idx === 0) return  // 概览卡不动
    if (card.dataset.static === '1') return  // 主角卡（Epic 免费游戏列表）一直展开
    const head = card.querySelector('.card-head')
    if (!head || head.dataset.collapsible === '1') return
    head.dataset.collapsible = '1'

    // 标题文本：优先 h2，其次 card-head 里的第一个文本节点
    const h2 = head.querySelector('h2')
    const title = h2 ? h2.textContent.trim() : ''

    // 把 head 变成可点的按钮式结构，前面插三角
    const chev = document.createElement('span')
    chev.className = 'chev'
    chev.textContent = '▸'
    chev.setAttribute('aria-hidden', 'true')
    head.insertBefore(chev, head.firstChild)
    head.classList.add('collapsible-head')
    head.setAttribute('role', 'button')
    head.setAttribute('tabindex', '0')
    if (title) head.setAttribute('aria-label', `${title}（点击展开）`)

    // 除 head 之外的内容包起来，方便整体隐藏
    const body = document.createElement('div')
    body.className = 'card-body'
    while (head.nextSibling) body.appendChild(head.nextSibling)
    card.appendChild(body)

    // 恢复上次的展开状态（按 服务id + 卡片标题 做 key）
    const key = `dsh-checkin-all:card:${CURRENT}:${title}`
    let open = false
    try { open = sessionStorage.getItem(key) === '1' } catch { /* 忽略 */ }

    const apply = (next) => {
      card.classList.toggle('collapsed', !next)
      chev.textContent = next ? '▾' : '▸'
      head.setAttribute('aria-expanded', String(next))
      head.setAttribute('aria-label', `${title}（点击${next ? '收起' : '展开'}）`)
      try { sessionStorage.setItem(key, next ? '1' : '0') } catch { /* 忽略 */ }
    }
    apply(open)

    const toggle = () => apply(card.classList.contains('collapsed'))
    head.addEventListener('click', (e) => {
      // head 里的按钮（刷新 / 配置凭据等）不触发折叠
      if (e.target.closest('button')) return
      toggle()
    })
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() }
    })
  })
}

function renderDetail() {
  const p = providerOf(CURRENT)
  const box = $('#detail')
  const content = box ? box.querySelector('.detailContent') : null
  // 没选中 → 详情整块隐藏，列表铺满
  if (!p) {
    if (content) content.innerHTML = ''
    box.classList.add('hidden')
    const page = $('#page')
    if (page) page.classList.remove('hasDetails')
    return
  }
  box.classList.remove('hidden')
  const pageEl = $('#page')
  if (pageEl) pageEl.classList.add('hasDetails')
  const st = p.state || {}
  const account = p.account || {}
  const minutes = account.loggedIn ? Math.round((account.expiresInSec || 0) / 60) : 0

  // 凭据在、但服务端拒了（上次结果是 needs_login）：显示「已过期」并提示重新贴
  const expiredNow = Boolean(st.lastAttempt && st.lastAttempt.outcome === 'needs_login')
  const accountValue = expiredNow
    ? `登录已过期 · ${st.lastAttempt.message || '重新配置凭据'}`
    : account.loggedIn
      ? `${account.label}${minutes > 0 ? ` · ${minutes} 分钟后过期` : account.detail ? ` · ${account.detail}` : ''}`
      : (account.label || '未登录') + (account.detail ? `（${account.detail}）` : '')

  const last = st.lastAttempt
  const lastText = last
    ? `${new Date(last.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${last.message || last.outcome}`
    : ''

  const canLogin = ['minimax', 'codearts', 'buddy', 'buddy-intl', 'xiaohuanxiong', 'teleagent', 'officeace', 'epic', 'lobsterai'].includes(p.id)
  // 浏览器授权式登录（没有设备码，弹窗里只显示「等待浏览器授权」）
  const browserLogin = p.id === 'codearts' || p.id === 'buddy' || p.id === 'buddy-intl' || p.id === 'officeace' || p.id === 'lobsterai' || WINDOW_LOGIN_IDS.includes(p.id)
  // 支持手动配置凭据的服务
  const canManual = ['lingxi', 'dumate', 'astudio', 'trae', 'codearts', 'xiaohuanxiong', 'teleagent', 'lobsterai'].includes(p.id)
  // 只能登录、不能手填凭据，但也有多个账号要列出来（可删）
  const listOnly = p.id === 'officeace' || p.id === 'epic'
  const isDoubao = p.id === 'doubao'
  const isBuddy = p.id === 'buddy' || p.id === 'buddy-intl'
  const isBuddyIntl = p.id === 'buddy-intl'
  const isQoder = p.id === 'qoder'
  // Epic 免费游戏：不签到、不攒分，主角是「本周免费游戏」列表
  const isEpic = p.id === 'epic'
  // 本地脚本：详情里多一块「脚本」编辑区，没有登录/凭据概念，也没有本周签到表
  const isScript = Boolean(p.script)
  const manualHint = {
    lingxi: 'wps_sid 的值',
    dumate: '完整 Cookie 串（含 bce-user-info）',
    astudio: 'accountId,token,ssoSessionId（逗号分隔）',
    trae: 'Cloud-IDE-JWT token',
    codearts: '华为云 AK/SK：access_key_id,secret_access_key[,security_token]（逗号分隔）',
    xiaohuanxiong: 'xhx_token 的值，或整条 Cookie（不想手填就点上面的「登录」，弹窗口自己登）',
    teleagent: 'operationToken 的值，或整条 Cookie（不想手填就点上面的「登录」，弹窗口自己登）',
    lobsterai: 'accessToken 或 accessToken,refreshToken（逗号分隔），也可以直接粘贴 {"accessToken":"…","refreshToken":"…"}',
  }[p.id]

  content.innerHTML = `
    <section class="card">
      <div class="card-head">
        <h2 class="title-with-toggle">${serviceIcon(p, 'sicon-lg')}${esc(p.name)}${isEpic ? `
          <label class="toggle" title="关掉后首页不显示、不自动检查、不提醒，首页可随时再打开">
            <input type="checkbox" id="p-epic-show" checked><span class="track"><span class="knob"></span></span>
          </label>` : ''}</h2>
        <div class="head-actions">
          ${canLogin && (!account.loggedIn || expiredNow || isBuddy || p.id === 'epic' || p.id === 'lobsterai' || WINDOW_LOGIN_IDS.includes(p.id)) ? `<button class="btn tiny" id="btn-login">${p.id === 'epic' && account.linked ? '再加一个账号' : '登录'}</button>` : ''}
          ${canManual ? '<button class="btn tiny" id="btn-cred">配置凭据</button>' : ''}
          ${isQoder ? '<button class="btn tiny" id="btn-qoder">配置令牌</button>' : ''}
          ${isDoubao ? '<button class="btn tiny" id="btn-doubao">配置 Cookie</button>' : ''}
          ${isBuddy ? '<button class="btn tiny" id="btn-buddy">手动粘贴</button>' : ''}
          <button class="btn tiny primary" id="btn-checkin">${isEpic ? '检查一遍' : '立刻签到'}</button>
          <button class="btn tiny" id="btn-close-detail" title="收起详情，回到首页">收起 ▴</button>
        </div>
      </div>
      <div class="row"><span class="label">登录状态</span>
        <span class="value ${account.loggedIn && !expiredNow ? 'ok' : 'bad'}">${esc(accountValue)}</span></div>
      <div class="row"><span class="label">${isEpic ? '自动检查' : '自动签到'}</span>
        <span class="value ${p.config && p.config.enabled ? '' : 'warn'}">${
          p.config && p.config.enabled
            ? `${esc(scheduleText(p))}${p.timeZoneMode === 'fixed' ? `（${esc(p.timeZone)}）` : ''}${p.config.catchUp ? ' · 可补签' : ''}`
            : '已关闭'
        }</span></div>
      ${isEpic ? '' : `<div class="row"><span class="label">连续签到</span>
        <span class="value">${st.streak ? `${st.streak} 天` : '—'}</span></div>`}
      ${p.id === 'xiaohuanxiong' ? `<div class="row"><span class="label">可用积分</span>
        <span class="value" id="xhx-balance">—</span></div>
      <div id="xhx-claim" class="row${xhxPending(p) ? '' : ' hidden'}">
        <span class="label"><a class="link" href="https://xiaohuanxiong.com/work/home" target="_blank" rel="noreferrer">去官网领取 ↗</a></span>
        <span class="value">同一账号领取后点「立刻签到」核对</span></div>` : isEpic ? '' : `<div class="row"><span class="label">累计${esc(p.unit)}</span>
        <span class="value">${(() => {
          const cached = PANELS.get(p.id)
          const accountTotal = cached && (cached.accountCredits ?? cached.totalClaimedCredits ?? cached.totalPoints)
          const shown = accountTotal || st.totalPoints
          return shown ? `${shown}` : '—'
        })()}</span></div>`}
      ${lastText ? `<div class="row"><span class="label">最近一次</span>
        <span class="value ${xhxPending(p) ? 'warn' : last.ok ? 'ok' : 'bad'}">${esc(lastText)}</span></div>` : ''}
      ${accountRows(st.accounts)}
    </section>

    ${isEpic ? `
    <section class="card" data-static="1">
      <div class="card-head">
        <h2 id="week-title">本周免费游戏</h2>
        <button class="btn tiny" id="btn-refresh">刷新</button>
      </div>
      <div id="week" class="epic-games"><span class="muted">读取中…</span></div>
      <div id="week-note" class="note hidden"></div>
      <p class="hint">「去领取」会在你自己的浏览器里打开 Epic 的下单页（那边登录着就直接是 0 元下单，没登录会先让你登一次，之后浏览器会一直记着）。${account.linked
        ? '领完切回这里会自动查游戏库，查到了就显示「已入库」，不用手动标记。'
        : '领完回来点「我领好了」，这周就算领过了。登录 Epic 之后能自动查游戏库，不用手动标记。'}</p>
    </section>
    ` : ''}

    ${isQoder ? `
    <section class="card" id="qoder-card">
      <div class="card-head"><h2>Qoder 令牌</h2><span class="hint" id="qoder-status"></span></div>
      <div class="field">
        <p class="hint"><b>Windows 和 Linux</b> 请使用个人访问令牌（PAT）。只有 macOS 支持自动读取本机 Qoder App 登录。可在这里添加多个账号。</p>
      </div>
      <div class="field">
        <p class="hint">令牌在 <b>Qoder 网页版</b>创建，不在桌面 App 里，所以 App 里翻不到。步骤：浏览器登录 Qoder →
          <a class="link" href="https://qoder.com/account/integrations" target="_blank" rel="noreferrer">海外版 ↗</a> /
          <a class="link" href="https://qoder.cn/account/integrations" target="_blank" rel="noreferrer">国内版 ↗</a> →
          点「创建令牌」→ 复制。令牌以 <code>pt-</code> 开头，只显示一次。旧版页面可能在「设置 → API 令牌」或「账号 → 集成」下面。</p>
      </div>
      <div class="field">
        <label for="qoder-pat">个人访问令牌（PAT）</label>
        <input type="password" id="qoder-pat" placeholder="pt-... 粘贴令牌">
      </div>
      <div class="field">
        <label for="qoder-name">备注名（可选）</label>
        <input type="text" id="qoder-name" placeholder="例如：主号 / 小号">
      </div>
      <div class="field">
        <label for="qoder-region">区域</label>
        <select id="qoder-region">
          <option value="cn">国内版（openapi.qoder.com.cn）</option>
          <option value="intl">海外版（openapi.qoder.sh）</option>
        </select>
      </div>
      <div class="actions">
        <button class="btn primary" id="btn-qoder-add">添加令牌</button>
        <span id="qoder-msg" class="hint"></span>
      </div>
      <div id="qoder-list" class="field"></div>
    </section>
    ` : ''}

    ${isDoubao ? `
    <section class="card" id="doubao-card">
      <div class="card-head"><h2>豆包 Cookie</h2><span class="hint" id="doubao-status"></span></div>
      <div class="field">
        <p class="hint">豆包的「天天领额度」需要<b>个人账号</b>的登录 Cookie。从浏览器开发者工具 → 网络 → 任意请求的请求头里复制整条 Cookie 粘贴到这里。</p>
        <p class="hint"><b>工作版 / 飞书企业账号没有这个玩法</b>——服务端任务列表里只有 <code>chat_activity</code>（聊天任务）和累计额度里程碑，没有 <code>daily_signin</code>，签到接口会直接回「系统错误」。这不是 Cookie 的问题，换个人豆包账号登录就行。</p>
      </div>
      <div class="field">
        <label for="doubao-cookie">Cookie（doubao.com）</label>
        <textarea id="doubao-cookie" rows="3" placeholder="整条 Cookie"></textarea>
      </div>
      <div class="field">
        <label for="doubao-name">备注名（可选）</label>
        <input type="text" id="doubao-name" placeholder="例如：主号">
      </div>
      <div class="actions">
        <button class="btn primary" id="btn-doubao-add">添加账号</button>
        <button class="btn" id="btn-doubao-scan">从本机豆包读</button>
        <span id="doubao-msg" class="hint"></span>
      </div>
      <div id="doubao-list" class="field"></div>
    </section>
    ` : ''}

    ${isBuddy ? `
    <section class="card" id="buddy-card" data-region="${isBuddyIntl ? 'intl' : 'cn'}">
      <div class="card-head"><h2>${isBuddyIntl ? 'WorkBuddy 国际版账号' : 'WorkBuddy 账号'}</h2><span class="hint" id="buddy-status"></span></div>
      <div class="field">
        <p class="hint">${isBuddyIntl
          ? '当前是<b>国际版</b>（www.workbuddy.ai）：点上面的「登录」会打开国际版授权页。'
          : '当前是<b>国内版</b>（copilot.tencent.com）：点上面的「登录」会打开国内版授权页。'}
          也可以手动粘贴：登录对应站点后，打开开发者工具 → 网络 → 任意 API 请求，从请求头里复制 <code>Authorization</code> 的 <code>Bearer</code> 后面那串。</p>
      </div>
      <div class="field">
        <label for="buddy-token">access_token</label>
        <textarea id="buddy-token" rows="2" placeholder="Bearer 后面那串"></textarea>
      </div>
      <div class="field">
        <label for="buddy-name">备注名（可选）</label>
        <input type="text" id="buddy-name" placeholder="例如：主号">
      </div>
      <div class="actions">
        <button class="btn primary" id="btn-buddy-add">添加账号</button>
        <span id="buddy-msg" class="hint"></span>
      </div>
      <div id="buddy-list" class="field"></div>
    </section>
    ` : ''}

    ${canManual || listOnly ? `
    <section class="card" id="cred-card">
      <div class="card-head">
        <h2>账号</h2>
        <span class="hint" id="cred-status"></span>
      </div>
      <div id="cred-list" class="field"></div>
      ${listOnly ? `<p class="hint">${isEpic
        ? '点上面的「登录」用设备码登录 Epic（和电视、主机上登录一样），一次登录长期有效，之后每天自动查游戏库看领没领。插件只保存 Epic 发的设备凭据，不碰密码；改密码或在 Epic 账号设置里撤销后需要重新登录。删除只删本机记录。'
        : '每点一次上面的「登录」就加一个账号（同一个华为云项目再登录是更新那个账号）。每个账号各签各的，互不影响。'}</p>
      <div class="actions"><button class="btn" id="btn-cred-clear">清空全部</button><span id="cred-msg" class="hint"></span></div>` : `
      ${p.id === 'lobsterai' ? `<p class="hint">这台电脑上装了 <b>LobsterAI 桌面端</b>并登录着的，会自动读它的登录状态（只读，不改 App 的数据），不用在这里配。要加别的号：点上面的「登录」在浏览器里授权一次，或手动粘贴令牌（accessToken 30 天、refreshToken 180 天，过期会自动续）。</p>` : ''}
      <div class="field">
        <label for="cred-value">${esc(manualHint)}</label>
        <textarea id="cred-value" rows="3" placeholder="${esc(manualHint)}"></textarea>
      </div>
      <div class="field">
        <label for="cred-name">备注名（可选，多账号时区分用）</label>
        <input type="text" id="cred-name" placeholder="例如：主号 / 小号">
      </div>
      <div class="actions">
        <button class="btn primary" id="btn-cred-save">添加账号</button>
        <button class="btn" id="btn-cred-clear">清空全部</button>
        <span id="cred-msg" class="hint"></span>
      </div>`}
    </section>
    ` : ''}

    ${isEpic ? '' : `<section class="card">
      <div class="card-head">
        <h2 id="week-title">本周签到表</h2>
        <button class="btn tiny" id="btn-refresh">刷新</button>
      </div>
      <div id="week" class="week"><span class="muted">读取中…</span></div>
      <div id="week-note" class="note hidden"></div>
    </section>`}

    ${isEpic ? '' : (() => {
      const sched = p.schedule || {}
      const mode = sched.mode === 'random' ? 'random' : 'fixed'
      const win = sched.window && typeof sched.window === 'object' ? sched.window : { start: '07:00', end: '09:00' }
      return `<section class="card">
      <div class="card-head"><h2>设置</h2></div>
      <div class="field">
        <label class="switch">
          <input type="checkbox" id="p-enabled" ${p.config && p.config.enabled ? 'checked' : ''}>
          <span>每天自动签到</span>
        </label>
      </div>
      <div class="field">
        <label for="p-mode">调度方式</label>
        <select id="p-mode">
          <option value="fixed" ${mode === 'fixed' ? 'selected' : ''}>每天固定时间</option>
          <option value="random" ${mode === 'random' ? 'selected' : ''}>窗口内随机一个时刻</option>
        </select>
      </div>
      <div class="field${mode === 'fixed' ? '' : ' hidden'}" id="row-fixed">
        <label for="p-time">签到时间</label>
        <input type="time" id="p-time" step="60" value="${esc(p.config ? p.config.time : '09:00')}">
        <span class="hint">${p.timeZoneMode === 'fixed' ? `按 ${esc(p.timeZone)} 算日期` : '按本机时区'}</span>
      </div>
      <div class="field${mode === 'random' ? '' : ' hidden'}" id="row-random">
        <label for="p-window-start">随机窗口</label>
        <input type="time" id="p-window-start" step="60" value="${esc(win.start)}">
        <span class="hint">到</span>
        <input type="time" id="p-window-end" step="60" value="${esc(win.end)}">
        <span class="hint">同一天内，不支持跨午夜</span>
      </div>
      <div class="field${mode === 'random' ? '' : ' hidden'}" id="row-plan">
        <label>今日计划</label>
        <span class="value" id="plan-text">${esc(planClock(p) || '还没抽')}</span>
        <button type="button" class="btn tiny" id="btn-reroll">重新抽签</button>
        <span class="hint">当天已经签过就不能重抽</span>
      </div>
      <div class="field">
        <label class="switch">
          <input type="checkbox" id="p-catchup" ${p.config && p.config.catchUp ? 'checked' : ''}>
          <span>睡过头也补签</span>
        </label>
      </div>
      <div class="actions">
        <button class="btn primary" id="btn-save">保存设置</button>
        <span id="save-msg" class="hint"></span>
      </div>
    </section>`
    })()}

    ${isScript ? `<section class="card" id="script-card">
      <div class="card-head"><h2>脚本</h2><span class="hint" id="script-state">读取中…</span></div>
      <p class="hint">命令、参数、工作目录、环境变量只从本机的 custom-services.json 读；每次运行都会把输出写到 <code>~/.dsh/dsh-checkin-all/logs/script/</code>。</p>
      <p class="hint">账号只提供 ID / 名字：账号级的 env、args 会被忽略（防止通过通用账号接口注入 <code>NODE_OPTIONS</code> 之类的变量）。按账号区分的凭据请写在下面的服务级环境变量里，或让脚本自己读 <code>DSH_CHECKIN_ALL_ACCOUNT_ID</code>。</p>
      <div class="field">
        <label for="sc-command">命令</label>
        <input type="text" id="sc-command" placeholder="node / /usr/local/bin/checkin" disabled>
      </div>
      <div class="field">
        <label for="sc-args">参数</label>
        <textarea id="sc-args" rows="2" placeholder="每行一个参数" disabled></textarea>
      </div>
      <div class="field">
        <label for="sc-cwd">工作目录</label>
        <input type="text" id="sc-cwd" placeholder="留空 = 继承 DSH 的目录；要写就写绝对路径" disabled>
      </div>
      <div class="field">
        <label for="sc-timeout">超时（毫秒）</label>
        <input type="number" id="sc-timeout" min="1000" max="1800000" step="1000" disabled>
      </div>
      <div class="field">
        <label class="switch"><input type="checkbox" id="sc-shell" disabled><span>通过 shell 执行（慎用）</span></label>
      </div>
      <div class="field">
        <label for="sc-env">环境变量</label>
        <textarea id="sc-env" rows="3" placeholder="KEY=值，每行一个；留空保留已有值" disabled></textarea>
        <span class="hint" id="sc-env-hint"></span>
      </div>
      <div class="field"><label for="sc-success">成功匹配</label><input type="text" id="sc-success" placeholder="正则，可空" disabled></div>
      <div class="field"><label for="sc-already">今天已签匹配</label><input type="text" id="sc-already" placeholder="正则，可空" disabled></div>
      <div class="field"><label for="sc-needs">需重新登录匹配</label><input type="text" id="sc-needs" placeholder="正则，可空" disabled></div>
      <div class="field"><label for="sc-failure">失败匹配</label><input type="text" id="sc-failure" placeholder="正则，可空" disabled></div>
      <div class="field"><label for="sc-points">积分匹配</label><input type="text" id="sc-points" placeholder="正则，第一个捕获组是积分，可空" disabled></div>
      <div class="actions">
        <button class="btn primary" id="btn-script-save">保存脚本</button>
        <button class="btn" id="btn-script-test">测试运行</button>
        <span id="script-msg" class="hint"></span>
      </div>
      <pre id="script-test-output" class="script-out hidden"></pre>
    </section>` : ''}

    ${isEpic ? `<section class="card">
      <div class="card-head"><h2>最近几周</h2></div>
      <div id="epic-weeks" class="eweeks"><span class="muted">读取中…</span></div>
    </section>` : `<section class="card">
      <div class="card-head"><h2>最近 14 天</h2></div>
      <div id="history" class="history"><span class="muted">读取中…</span></div>
    </section>`}`

  // 除第一张概览卡外，其余卡片都做成可折叠（默认折叠）
  makeCollapsible(content)

  $('#btn-checkin').onclick = () => checkin(p.id)
  $('#btn-close-detail').onclick = () => select('')
  const refreshBtn = $('#btn-refresh')
  if (refreshBtn) refreshBtn.onclick = () => loadPanel(p.id, { force: true })
  const saveBtn0 = $('#btn-save')
  if (saveBtn0) saveBtn0.onclick = () => saveProviderConfig(p.id)
  const modeSel = $('#p-mode')
  if (modeSel) {
    modeSel.onchange = () => {
      const random = modeSel.value === 'random'
      const fixedRow = $('#row-fixed')
      const randomRow = $('#row-random')
      const planRow = $('#row-plan')
      if (fixedRow) fixedRow.classList.toggle('hidden', random)
      if (randomRow) randomRow.classList.toggle('hidden', !random)
      if (planRow) planRow.classList.toggle('hidden', !random)
    }
  }
  const rerollBtn = $('#btn-reroll')
  if (rerollBtn) rerollBtn.onclick = () => rerollPlan(p.id)
  const epicShow = $('#p-epic-show')
  if (epicShow) epicShow.onchange = () => { if (!epicShow.checked) void setEpicShown(false) }
  const loginBtn = $('#btn-login')
  if (loginBtn) loginBtn.onclick = () => startLogin(p.id)

  // Qoder 令牌配置
  const qoderBtn = $('#btn-qoder')
  const qoderCard = $('#qoder-card')
  if (qoderCard && qoderBtn) {
    qoderBtn.onclick = () => { qoderCard.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
    $('#btn-qoder-add').onclick = () => addQoderPat()
    loadQoderList()
  }

  // 豆包 Cookie（多账号）
  const doubaoBtn = $('#btn-doubao')
  const doubaoCard = $('#doubao-card')
  if (doubaoCard && doubaoBtn) {
    doubaoBtn.onclick = () => { doubaoCard.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
    $('#btn-doubao-add').onclick = () => addDoubaoCookie()
    const scanBtn = $('#btn-doubao-scan')
    if (scanBtn) scanBtn.onclick = () => scanDoubaoCookie()
    loadDoubaoList()
  }

  // WorkBuddy（多账号）
  const buddyBtn = $('#btn-buddy')
  const buddyCard = $('#buddy-card')
  if (buddyCard && buddyBtn) {
    buddyBtn.onclick = () => { buddyCard.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
    $('#btn-buddy-add').onclick = () => addBuddyAccount()
    loadBuddyList()
  }

  // 手动凭据配置
  const credBtn = $('#btn-cred')
  const credCard = $('#cred-card')
  if (credCard) {
    if (credBtn) credBtn.onclick = () => { credCard.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
    const saveBtn = $('#btn-cred-save')
    if (saveBtn) saveBtn.onclick = () => saveCredential(p.id)
    $('#btn-cred-clear').onclick = () => clearCredential(p.id)
    loadCredentialStatus(p.id)
  }

  // 本地脚本：详情里的脚本编辑区
  if (isScript) {
    const saveScriptBtn = $('#btn-script-save')
    if (saveScriptBtn) saveScriptBtn.onclick = () => saveScriptDef(p.id)
    const testBtn = $('#btn-script-test')
    if (testBtn) testBtn.onclick = () => testScript(p.id)
    loadScriptDef(p.id)
  }

  renderHistory(st.recent)
  const cached = PANELS.get(p.id)
  if (cached) renderWeek(cached)
  else if (!isScript) loadPanel(p.id)
}

/** 加载豆包 Cookie 列表 */
async function loadDoubaoList() {
  const box = $('#doubao-list')
  const status = $('#doubao-status')
  if (!box) return
  try {
    const r = await api('/doubao')
    if (!r.ok) { box.innerHTML = `<span class="muted">${esc(r.message || '读取失败')}</span>`; return }
    const list = r.doubaos || []
    if (status) status.textContent = list.length ? `已配置 ${list.length} 个账号` : '未配置'
    if (!list.length) { box.innerHTML = '<span class="muted">还没有配置 Cookie</span>'; return }
    box.innerHTML = list.map((d) => `
      <div class="row">
        <span class="label">${esc(d.name || `#${d.id}`)}${d.from ? ` · 来自${esc(d.from)}` : ''}</span>
        <span class="value">
          <button class="btn tiny" data-doubao-del="${esc(d.id)}">删除</button>
        </span>
      </div>`).join('')
    for (const btn of box.querySelectorAll('[data-doubao-del]')) {
      btn.onclick = () => removeDoubaoCookie(btn.dataset.doubaoDel)
    }
  } catch (e) {
    box.innerHTML = `<span class="muted">${esc(e.message)}</span>`
  }
}

/** 添加豆包 Cookie */
async function addDoubaoCookie() {
  const msg = $('#doubao-msg')
  const cookie = $('#doubao-cookie').value.trim()
  const name = $('#doubao-name').value.trim()
  if (!cookie) { if (msg) msg.textContent = '请输入 Cookie'; return }
  try {
    const r = await api('/doubao', { method: 'POST', body: { cookie, name } })
    if (r.ok) {
      if (msg) { msg.textContent = '已添加'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      $('#doubao-cookie').value = ''
      $('#doubao-name').value = ''
      loadDoubaoList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '添加失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `添加失败：${e.message}`
  }
}

/** 当前 WorkBuddy 卡片对应的产品线（cn 国内版 / intl 国际版） */
function buddyCardRegion() {
  const card = $('#buddy-card')
  return (card && card.dataset.region) === 'intl' ? 'intl' : 'cn'
}

/** 加载 WorkBuddy 账号列表（只看当前卡片的产品线） */
async function loadBuddyList() {
  const box = $('#buddy-list')
  const status = $('#buddy-status')
  if (!box) return
  try {
    const region = buddyCardRegion()
    const r = await api(`/buddy?region=${encodeURIComponent(region)}`)
    if (!r.ok) { box.innerHTML = `<span class="muted">${esc(r.message || '读取失败')}</span>`; return }
    const list = r.accounts || []
    if (status) status.textContent = list.length ? `已配置 ${list.length} 个账号` : '未配置'
    if (!list.length) { box.innerHTML = '<span class="muted">还没有配置账号</span>'; return }
    box.innerHTML = list.map((a) => `
      <div class="row">
        <span class="label">${esc(a.name || (a.region === 'intl' ? '国际版' : '国内版'))}</span>
        <span class="value"><button class="btn tiny" data-buddy-del="${a.index}">删除</button></span>
      </div>`).join('')
    for (const btn of box.querySelectorAll('[data-buddy-del]')) {
      btn.onclick = () => removeBuddyAccount(Number(btn.dataset.buddyDel))
    }
  } catch (e) {
    box.innerHTML = `<span class="muted">${esc(e.message)}</span>`
  }
}

/** 添加 WorkBuddy 账号 */
async function addBuddyAccount() {
  const msg = $('#buddy-msg')
  const token = $('#buddy-token').value.trim()
  const region = buddyCardRegion()
  const name = $('#buddy-name').value.trim()
  if (!token) { if (msg) msg.textContent = '请输入 access_token'; return }
  try {
    const r = await api('/buddy', { method: 'POST', body: { token, region, name } })
    if (r.ok) {
      if (msg) { msg.textContent = '已添加'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      $('#buddy-token').value = ''
      $('#buddy-name').value = ''
      loadBuddyList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '添加失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `添加失败：${e.message}`
  }
}

/** 删除 WorkBuddy 账号（按 accounts[] 真实下标，带 region 防误删） */
async function removeBuddyAccount(index) {
  const msg = $('#buddy-msg')
  try {
    const region = buddyCardRegion()
    const r = await api(`/buddy?index=${index}&region=${encodeURIComponent(region)}`, { method: 'DELETE' })
    if (r.ok) {
      if (msg) { msg.textContent = '已删除'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      loadBuddyList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '删除失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `删除失败：${e.message}`
  }
}

/** 从本机豆包电脑版 / 浏览器读 Cookie（macOS 会问一次钥匙串权限） */
async function scanDoubaoCookie() {
  const msg = $('#doubao-msg')
  if (msg) msg.textContent = '正在读本机豆包的登录…'
  try {
    const r = await api('/doubao', { method: 'POST', body: { fromLocal: true } })
    if (r.ok) {
      if (msg) { msg.textContent = `已从「${r.from || '本机豆包'}」读到了`; setTimeout(() => { if (msg) msg.textContent = '' }, 3000) }
      loadDoubaoList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '读取失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `读取失败：${e.message}`
  }
}

/** 删除豆包 Cookie */
async function removeDoubaoCookie(id) {
  const msg = $('#doubao-msg')
  try {
    const r = await api(`/doubao?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (r.ok) {
      if (msg) { msg.textContent = '已删除'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      loadDoubaoList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '删除失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `删除失败：${e.message}`
  }
}

/** 加载 Qoder 令牌列表（脱敏显示） */
async function loadQoderList() {
  const box = $('#qoder-list')
  const status = $('#qoder-status')
  if (!box) return
  try {
    const r = await api('/qoder')
    if (!r.ok) { box.innerHTML = `<span class="muted">${esc(r.message || '读取失败')}</span>`; return }
    const qoders = r.qoders || []
    if (status) status.textContent = qoders.length ? `已配置 ${qoders.length} 个令牌` : '未配置'
    if (!qoders.length) { box.innerHTML = '<span class="muted">还没有配置令牌</span>'; return }
    box.innerHTML = qoders.map((q) => `
      <div class="row">
        <span class="label">${esc(q.name || `#${q.id}`)} · ${q.region === 'intl' ? '海外' : '国内'}</span>
        <span class="value">
          ${q.fromEnv ? '环境变量（只读）' : `<button class="btn tiny" data-qoder-del="${esc(q.id)}">删除</button>`}
        </span>
      </div>`).join('')
    for (const btn of box.querySelectorAll('[data-qoder-del]')) {
      btn.onclick = () => removeQoderPat(btn.dataset.qoderDel)
    }
  } catch (e) {
    box.innerHTML = `<span class="muted">${esc(e.message)}</span>`
  }
}

/** 添加 Qoder PAT（服务端会先验证 PAT 有效性） */
async function addQoderPat() {
  const msg = $('#qoder-msg')
  const pat = $('#qoder-pat').value.trim()
  const name = $('#qoder-name').value.trim()
  const region = $('#qoder-region').value
  if (!pat) { if (msg) msg.textContent = '请输入 PAT'; return }
  try {
    const r = await api('/qoder', { method: 'POST', body: { pat, name, region } })
    if (r.ok) {
      if (msg) { msg.textContent = '已添加'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      $('#qoder-pat').value = ''
      $('#qoder-name').value = ''
      loadQoderList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '添加失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `添加失败：${e.message}`
  }
}

/** 删除 Qoder PAT */
async function removeQoderPat(id) {
  const msg = $('#qoder-msg')
  try {
    const r = await api(`/qoder?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (r.ok) {
      if (msg) { msg.textContent = '已删除'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      loadQoderList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '删除失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `删除失败：${e.message}`
  }
}

/**
 * 多账号：每个账号最近一次的结果各占一行（只有两个以上账号才显示）。
 * 一个账号失败不会被别的账号的成功盖住，定时器也只会因为它没签上而稍后重试。
 */
function accountRows(accounts) {
  const list = accounts && typeof accounts === 'object' ? Object.values(accounts) : []
  if (list.length < 2) return ''
  const tone = (a) => (['no_task', 'not_yet'].includes(a.outcome) ? 'warn' : a.ok ? 'ok' : 'bad')
  return list.map((a) => `<div class="row"><span class="label">· ${esc(a.label || '账号')}</span>
        <span class="value ${tone(a)}">${esc(a.message || a.outcome || '')}</span></div>`).join('')
}

/** 读某个服务的手动凭据状态（脱敏，只显示「已配置」） */
/** 各服务的凭据字段（多账号里每个账号存的就是这些） */
const CRED_FIELDS = {
  lingxi: (v) => ({ wps_sid: v }),
  dumate: (v) => ({ cookie: v }),
  astudio: (v) => {
    const [accountId, token, ssoSessionId] = v.split(',').map(x => x.trim())
    if (!accountId || !token) return { error: 'AStudio 需要 accountId 和 token（逗号分隔）' }
    return { accountId, token, ...(ssoSessionId ? { ssoSessionId } : {}) }
  },
  trae: (v) => ({ token: v }),
  codearts: (v) => {
    const [access_key_id, secret_access_key, security_token] = v.split(',').map(x => x.trim())
    if (!access_key_id || !secret_access_key) return { error: 'CodeArts 需要 access_key_id 和 secret_access_key（逗号分隔）' }
    return { access_key_id, secret_access_key, ...(security_token ? { security_token } : {}) }
  },
  doubao: (v) => ({ cookie: v }),
  // 小浣熊：整条 Cookie（含 =）就存 cookie，否则当成裸 token
  xiaohuanxiong: (v) => {
    const text = String(v || '').trim().replace(/^Bearer\s+/i, '')
    if (!text) return { error: '请粘贴 xhx_token 或整条 Cookie' }
    if (text.includes('=')) return { cookie: text }
    return { cookie: `xhx_token=${text}`, token: text }
  },
  // TeleAgent：整条 Cookie（含 =）就存 cookie，否则当成裸 operationToken
  teleagent: (v) => {
    const text = String(v || '').trim().replace(/^Bearer\s+/i, '')
    if (!text) return { error: '请粘贴 operationToken 或整条 Cookie' }
    if (text.includes('=')) return { cookie: text }
    return { cookie: `operationToken=${text}`, token: text }
  },
  // LobsterAI：JSON（桌面端 SQLite 里的 auth_tokens）或 accessToken[,refreshToken]；账号标识从 JWT 里读
  lobsterai: (v) => {
    const text = String(v || '').trim()
    if (!text) return { error: '请粘贴 accessToken 或 accessToken,refreshToken' }
    let accessToken = ''
    let refreshToken = ''
    if (text.startsWith('{')) {
      try {
        const j = JSON.parse(text)
        accessToken = String(j.accessToken || j.access_token || '').trim()
        refreshToken = String(j.refreshToken || j.refresh_token || '').trim()
      } catch {
        return { error: 'JSON 解析失败，应该是 {"accessToken":"…","refreshToken":"…"}' }
      }
    } else {
      const parts = text.replace(/^Bearer\s+/i, '').split(/[\s,]+/).filter(Boolean)
      accessToken = parts[0] || ''
      refreshToken = parts[1] || ''
    }
    if (!accessToken) return { error: '没找到 accessToken' }
    let userId = ''
    let yid = ''
    try {
      const part = accessToken.split('.')[1] || ''
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')
      const payload = JSON.parse(atob(b64))
      if (payload.sub !== undefined && payload.sub !== null && payload.sub !== '') userId = String(payload.sub)
      if (typeof payload.yid === 'string' && payload.yid) yid = payload.yid
    } catch { /* 不是 JWT 也不拦着，服务端会判 */ }
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(userId ? { userId } : {}),
      ...(yid ? { yid } : {}),
    }
  },
}

/** 加载账号列表（多账号） */
async function loadCredentialStatus(id) {
  const box = $('#cred-list')
  const status = $('#cred-status')
  if (!box) return
  try {
    const r = await api(`/accounts?provider=${encodeURIComponent(id)}`)
    if (!r.ok) { box.innerHTML = `<span class="muted">${esc(r.message || '读取失败')}</span>`; return }
    const list = r.accounts || []
    if (status) {
      status.textContent = list.length ? `${list.length} 个账号` : '还没有账号'
      status.className = list.length ? 'hint ok' : 'hint'
    }
    if (!list.length) {
      box.innerHTML = '<span class="muted">还没有配置账号</span>'
      return
    }
    box.innerHTML = list.map((a) => `
      <div class="row">
        <span class="label">${esc(a.name || `账号 #${a.id}`)}</span>
        <span class="value"><button class="btn tiny" data-cred-del="${esc(a.id)}">删除</button></span>
      </div>`).join('')
    for (const btn of box.querySelectorAll('[data-cred-del]')) {
      btn.onclick = () => removeCredentialAccount(id, btn.dataset.credDel)
    }
  } catch (e) {
    box.innerHTML = `<span class="muted">${esc(e.message)}</span>`
  }
}

/** 添加一个账号 */
async function saveCredential(id) {
  const value = $('#cred-value').value.trim()
  const name = ($('#cred-name') && $('#cred-name').value.trim()) || ''
  const msg = $('#cred-msg')
  if (!value) { if (msg) msg.textContent = '请输入凭据值'; return }
  const make = CRED_FIELDS[id]
  if (!make) { if (msg) msg.textContent = '这个服务不支持手动配置'; return }
  const fields = make(value)
  if (fields.error) { if (msg) msg.textContent = fields.error; return }
  try {
    const r = await api(`/accounts?provider=${encodeURIComponent(id)}`, {
      method: 'POST', body: { entry: { ...fields, ...(name ? { name } : {}) } },
    })
    if (r.ok) {
      if (msg) { msg.textContent = `已添加（#${r.id}）`; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      $('#cred-value').value = ''
      if ($('#cred-name')) $('#cred-name').value = ''
      loadCredentialStatus(id)
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '添加失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `添加失败：${e.message}`
  }
}

/** 删一个账号 */
async function removeCredentialAccount(id, accountId) {
  const msg = $('#cred-msg')
  try {
    const r = await api(`/accounts?provider=${encodeURIComponent(id)}&id=${encodeURIComponent(accountId)}`, { method: 'DELETE' })
    if (r.ok) {
      if (msg) { msg.textContent = '已删除'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      loadCredentialStatus(id)
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '删除失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `删除失败：${e.message}`
  }
}

/** 清空该服务的全部账号 */
async function clearCredential(id) {
  const msg = $('#cred-msg')
  try {
    const list = (await api(`/accounts?provider=${encodeURIComponent(id)}`)).accounts || []
    if (!list.length) { if (msg) msg.textContent = '本来就没有账号'; return }
    for (const a of list) {
      await api(`/accounts?provider=${encodeURIComponent(id)}&id=${encodeURIComponent(a.id)}`, { method: 'DELETE' })
    }
    if (msg) { msg.textContent = '已清空'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
    loadCredentialStatus(id)
    await refresh({ withPanels: false })
  } catch (e) {
    if (msg) msg.textContent = `清空失败：${e.message}`
  }
}

/** Epic 免费游戏列表：每款一行，没领的给「去领取 ↗」+「我领好了」 */
/** 一款免费游戏一行：没领的给「去领取 ↗」+「我领好了」 */
function epicRowHTML(g, linked) {
  return `<div class="egame${g.claimed ? ' done' : ''}">
      ${g.image ? `<img class="eimg" src="${esc(g.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="eimg"></div>'}
      <div class="einfo">
        <div class="etitle">${esc(g.title)}</div>
        <div class="emeta">${g.originalPrice ? `原价 ${esc(g.originalPrice)} · ` : ''}免费到 ${esc(g.endText)}</div>
        ${g.regionLocked ? `<div class="elock">${esc(g.regionLockedName)}商店里没有这款，${esc(g.regionLockedName)}账号可能领不了；能不能领，点「去领取」看 Epic 结账页怎么说。Epic 账号的地区是注册时定的，换不了；手上有别的地区的 Epic 账号，就在插件里登录它（「登录」或「再加一个账号」），插件会按它的地区算</div>` : ''}
        ${g.multi && !g.regionLocked ? epicAccountRowsHTML(g) : ''}
        <div class="eacts">
          ${g.inLibrary
            ? '<span class="eok">✓ 已入库</span>'
            : g.claimed
              ? `<span class="eok">✓ 已领（手动标记）</span><button class="btn tiny" data-epic-unmark="${esc(g.offerId)}">撤销</button>`
              : `<a class="btn tiny primary" data-epic-claim="1" href="${esc(g.claimUrl)}" target="_blank" rel="noreferrer">去领取 ↗</a>
                 <button class="btn tiny" data-epic-mark="${esc(g.offerId)}" title="${linked ? '游戏库里还没查到；确实领了就点这个' : ''}">我领好了</button>`}
          <a class="link" href="${esc(g.pageUrl)}" target="_blank" rel="noreferrer">商店页</a>
        </div>
      </div>
    </div>`
}

/** 神秘游戏揭晓前写「假日神秘游戏 第 2 款」，别的照原名（已转义） */
function epicTitle(g) {
  if (!g.mystery) return esc(g.title)
  return `${g.mystery.holiday ? '假日' : ''}神秘游戏${g.mystery.no ? ` 第 ${g.mystery.no} 款` : ''}`
}

/** 下一轮的游戏：也带封面，只是还领不了 */
function epicSoonHTML(g) {
  const title = g.mystery ? `${epicTitle(g)} <span class="echip holiday">揭晓前保密</span>` : esc(g.title)
  return `<div class="egame soon${g.mystery ? ' mystery' : ''}">
      ${g.image ? `<img class="eimg" src="${esc(g.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="eimg"></div>'}
      <div class="einfo">
        <div class="etitle">${title}</div>
        <div class="emeta">${g.originalPrice ? `原价 ${esc(g.originalPrice)} · ` : ''}${esc(g.startText)} 开始，免费到 ${esc(g.endText)}</div>
        <div class="eacts"><span class="esoon">还没开始</span><a class="link" href="${esc(g.pageUrl)}" target="_blank" rel="noreferrer">商店页</a></div>
      </div>
    </div>`
}

/** Epic 假日活动（神秘游戏）在不在进行：列表里出现 Mystery Game … Holiday Sale 就算 */
function epicHoliday(current, upcoming) {
  return [...current, ...upcoming].some(g => g.mystery && g.mystery.holiday)
}

/** 活动横幅：下一款神秘游戏几号揭晓；免费期一天左右的就是「每天一款」 */
function epicEventHTML(current, upcoming) {
  if (!epicHoliday(current, upcoming)) return ''
  const next = upcoming.find(g => g.mystery)
  const daily = next && Date.parse(next.endDate) - Date.parse(next.startDate) <= 36 * 3600_000
  const when = !next ? '每款揭晓前都保密'
    : daily ? `${esc(next.startText)} 起每天换一款，揭晓前保密` : `下一款 ${esc(next.startText)} 揭晓`
  // 这一轮的你都领不了（锁区）：别只喊「进行中」，先说清楚
  const locked = current.length > 0 && current.every(g => g.regionLocked)
  const now = locked ? `这一款${esc(current[0].regionLockedName)}领不了 · ` : ''
  return `<div class="eevent">🎁 Epic 假日神秘游戏进行中 · ${now}${when}</div>`
}

/** 本周的游戏；这周没有就把下一轮的带图列出来 */
function epicListHTML(current, upcoming, linked) {
  const event = epicEventHTML(current, upcoming)
  if (current.length) return event + current.map(g => epicRowHTML(g, linked)).join('')
  if (upcoming.length) return `${event}<div class="eup-head">这会儿没有免费游戏，下一轮：</div>${upcoming.map(epicSoonHTML).join('')}`
  return '<span class="muted">这会儿没有免费游戏，等下一轮</span>'
}

/**
 * 几个号的时候，每个号一行：已入库 / 待领取（复制领取链接）/ 领不了。
 * 「去领取」打开的是浏览器里登录的那个号；给别的号领，复制链接到那个号的浏览器（另一个 Chrome 用户、无痕窗口）里打开。
 */
function epicAccountRowsHTML(g) {
  const rows = (g.perAccount || []).map((a) => {
    const who = `<span class="eacc-name">${esc(a.name)}</span><span class="eacc-region">${esc(a.region)}</span>`
    if (a.state === 'owned') return `<div class="eacc owned">${who}<span class="eacc-state">✓ 已入库</span></div>`
    if (a.state === 'locked') return `<div class="eacc locked">${who}<span class="eacc-state">领不了（${esc(a.region)}没有这款）</span></div>`
    return `<div class="eacc missing">${who}<span class="eacc-state">待领取</span>
      <button class="btn tiny" data-epic-open="${esc(g.offerId)}" data-account="${esc(a.accountId)}" data-url="${esc(g.claimUrl)}"
        title="在插件给这个号开的专用浏览器窗口里打开游戏页，点「获取」领取（第一次要在窗口里登录一下 Epic）">用这个号领 ↗</button></div>`
  }).join('')
  return rows ? `<div class="eaccs">${rows}</div>` : ''
}

function wireEpicRows(box, linked) {
  for (const el of box.querySelectorAll('[data-epic-open]')) {
    el.onclick = async () => {
      el.disabled = true
      try {
        const r = await api('/epic/open', { method: 'POST', body: { offerId: el.dataset.epicOpen, accountId: el.dataset.account } })
        if (r.ok) {
          EPIC_RECHECK = true
          el.textContent = '已在专用窗口打开'
          banner(r.firstTime || r.needLogin
            ? `「${r.account}」的专用窗口里还没登录：先在窗口里登录这个号（登完会自动跳回游戏页），再点「获取」→「下订单」。以后这个窗口会一直登录着`
            : `已在「${r.account}」的专用窗口打开游戏页：点「获取」→「下订单」即可，领完切回这里会自动查游戏库`, 'info')
        } else if (r.code === 'EPIC_NO_BROWSER') {
          // DSH 跑在服务器上 / 没装 Chrome：退回让你自己复制链接
          window.prompt(`${r.message}。复制这个链接，到登录着这个号的浏览器（另一个 Chrome 用户或无痕窗口）里打开：`, el.dataset.url)
        } else {
          banner(r.message || '打不开', 'bad')
        }
      } catch (error) {
        banner(`打不开：${error.message}`, 'bad')
      } finally {
        setTimeout(() => { el.disabled = false; el.textContent = '用这个号领 ↗' }, 2500)
      }
    }
  }
  // 点了「去领取」：等你从浏览器切回来，自动再查一次游戏库（登录了才有用）
  for (const el of box.querySelectorAll('[data-epic-claim]')) el.addEventListener('click', () => { EPIC_RECHECK = linked })
  for (const el of box.querySelectorAll('[data-epic-mark]')) el.onclick = () => markEpic(el.dataset.epicMark, true, el)
  for (const el of box.querySelectorAll('[data-epic-unmark]')) el.onclick = () => markEpic(el.dataset.epicUnmark, false, el)
}

let EPIC_HOME_ERROR = ''

/** Epic「最近几周」：每轮送了哪几款、领没领（Epic 一周一换，按天列没意义） */
function renderEpicWeeks(weeks) {
  const box = $('#epic-weeks')
  if (!box) return
  if (!Array.isArray(weeks) || !weeks.length) {
    box.innerHTML = '<span class="muted">还没有记录：装上插件之后每周会记一笔</span>'
    return
  }
  box.innerHTML = weeks.map(w => {
    const all = w.games.length
    // 这一轮还没结束：说「还没领」，别让人以为已经错过了
    const live = Date.parse(w.endDate) > Date.now()
    const tag = w.claimed === all ? '<span class="echip ok">都领了</span>'
      : w.claimed ? `<span class="echip warn">领了 ${w.claimed}/${all}</span>`
        : live ? '<span class="echip warn">还没领</span>' : '<span class="echip">没领</span>'
    const perAcc = (w.accounts || []).map(a => `<span class="echip${a.got === a.total ? ' ok' : ''}">${esc(a.name)} ${a.got}/${a.total}</span>`).join('')
    return `<div class="eweek">
      <div class="eweek-head"><span class="eweek-date">${esc(w.startText)} 起</span>${tag}${perAcc}</div>
      ${w.games.map(g => `<div class="eweek-game${g.claimed ? ' done' : ''}">
        <span class="mark">${g.claimed ? '✓' : '·'}</span>
        ${g.pageUrl ? `<a class="link" href="${esc(g.pageUrl)}" target="_blank" rel="noreferrer">${esc(g.title)}</a>` : esc(g.title)}
      </div>`).join('')}
    </div>`
  }).join('')
}

/** Epic 开着吗（设置里 epic: false 就是关了） */
function epicShown() {
  return !(STATUS && STATUS.config && STATUS.config.epic === false)
}

/** 打开 / 关掉 Epic：关掉 = 首页不显示、不自动检查、不提醒 */
async function setEpicShown(on) {
  try {
    const r = await api('/config', { method: 'POST', body: { epic: Boolean(on) } })
    if (!r.ok) { banner(r.message || '没保存上', 'bad'); return }
    if (!on) {
      PANELS.delete('epic')
      if (CURRENT === 'epic') CURRENT = ''
    }
    // 先刷新再提示：refresh 会按登录状态重设横幅，放前面会被冲掉
    await refresh({ withPanels: false })
    banner(on ? 'Epic 免费游戏已打开' : 'Epic 免费游戏已关掉：首页可以随时再打开', on ? 'ok' : 'info')
  } catch (error) {
    banner(`没保存上：${error.message}`, 'bad')
  }
}

/** 首页的 Epic 卡：本周的游戏 + 领取按钮直接摆出来，不用点进详情 */
function renderEpicHome() {
  const box = $('#epic-home')
  if (!box) return
  const p = providerOf('epic')
  // 只在首页显示：看别的服务详情时不占地方，看 Epic 详情时详情页里已经有完整列表
  if (!p || CURRENT) { box.classList.add('hidden'); return }
  box.classList.remove('hidden')
  // 关掉了：不显示卡片，只留一个不起眼的「再打开」入口
  if (!epicShown()) {
    box.classList.remove('card')
    box.classList.add('off')
    box.innerHTML = '<button type="button" class="epic-restore" id="ehome-restore">＋ 显示 Epic 每周免费游戏</button>'
    $('#ehome-restore').onclick = () => setEpicShown(true)
    return
  }
  box.classList.add('card')
  box.classList.remove('off')
  const panel = PANELS.get('epic')
  const linked = Boolean(p.account && p.account.linked)
  const games = panel && panel.epic ? panel.epic.current : null
  const upcoming = panel && panel.epic ? panel.epic.upcoming : []
  // 锁区领不了的不算「待领取」
  const mine = games ? games.filter(g => !g.regionLocked) : []
  const left = mine.filter(g => !g.claimed).length
  const folded = PREFS.collapsed.__epic === true
  box.classList.toggle('folded', folded)
  const region = (panel && panel.epic && panel.epic.regionName) || '国区'
  const chip = (!games ? ''
    : !mine.length ? `<span class="echip">${games.length ? `${esc(region)}没有` : '本周没有'}</span>`
      : left ? `<span class="echip warn">${left} 款待领取</span>` : '<span class="echip ok">本周已领</span>')
    + (games && epicHoliday(games, upcoming || []) ? ' <span class="echip holiday">🎁 假日神秘游戏</span>' : '')
  box.innerHTML = `
    <div class="card-head">
      <h2 class="ehome-title" id="ehome-toggle" role="button" tabindex="0" aria-expanded="${!folded}" title="${folded ? '点一下展开' : '点一下收起'}"><span class="chev">${folded ? '▸' : '▾'}</span>${serviceIcon(p)}Epic 每周免费游戏 ${chip}</h2>
      <div class="head-actions">
        ${linked ? '' : '<button class="btn tiny" id="ehome-login" title="登录后自动查游戏库，领完不用手动标记">登录 Epic</button>'}
        <button class="btn tiny" id="ehome-more" title="登录账号、开关、领取记录">详情</button>
      </div>
    </div>
    <div class="epic-games ehome-body">${games
      ? epicListHTML(games, upcoming || [], linked)
      : `<span class="muted">${esc(EPIC_HOME_ERROR || '读取中…')}</span>`}</div>
    ${games && games.length && upcoming && upcoming.length ? `<div class="eup ehome-body">下一轮：${upcoming.map(g => `<a class="link" href="${esc(g.pageUrl)}" target="_blank" rel="noreferrer">${epicTitle(g)}</a>（${esc(g.startText)} 开始）`).join('、')}</div>` : ''}`
  wireEpicRows(box, linked)
  $('#ehome-more').onclick = () => select('epic')
  const toggle = $('#ehome-toggle')
  const flip = () => {
    PREFS.collapsed.__epic = !folded
    savePrefs(PREFS)
    renderEpicHome()
  }
  toggle.onclick = flip
  toggle.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip() } }
  const loginBtn = $('#ehome-login')
  if (loginBtn) loginBtn.onclick = () => startLogin('epic')
}

function renderEpic(panel) {
  const box = $('#week')
  if (!box) return
  const { current = [], upcoming = [], linked = false } = panel.epic || {}
  box.innerHTML = epicListHTML(current, upcoming, linked)
    + (current.length && upcoming.length
      ? `<div class="eup"><div class="eup-head">下一轮预告</div>${upcoming.map(g => `<div class="eup-row">
          <a class="link" href="${esc(g.pageUrl)}" target="_blank" rel="noreferrer">${epicTitle(g)}</a>
          <span class="hint">${esc(g.startText)} 开始</span></div>`).join('')}</div>`
      : '')
  wireEpicRows(box, linked)
  renderEpicWeeks(panel.epic && panel.epic.history)
  const note = $('#week-note')
  if (note) {
    note.textContent = panel.noteText || ''
    note.classList.toggle('hidden', !panel.noteText)
  }
}

let EPIC_RECHECK = false
window.addEventListener('focus', () => {
  if (!EPIC_RECHECK) return
  EPIC_RECHECK = false
  // 稍等一下：Epic 下单完成到游戏库里出现有几秒延迟
  setTimeout(async () => {
    try {
      const r = await api('/checkin', { method: 'POST', body: { id: 'epic' } })
      if (r.ok && r.result && r.result.outcome === 'already_claimed') banner('Epic：游戏库里查到了，本周已领', 'ok')
      if (r.status) STATUS = r.status
    } catch { /* 下次刷新再说 */ }
    await loadPanel('epic', { force: true })
    renderIndex()
  }, 3000)
})

async function markEpic(offerId, claimed, btn) {
  if (btn) btn.disabled = true
  try {
    const r = await api('/epic', { method: 'POST', body: { offerId, claimed } })
    if (!r.ok) {
      banner(r.message || '没记上', 'bad')
      return
    }
    if (r.panel) {
      PANELS.set('epic', r.panel)
      if (CURRENT === 'epic') renderWeek(r.panel)
      renderEpicHome()
    }
    // 「本周全领了」要落到记账里，卡片才会变成「本周已领」
    const all = r.panel && r.panel.epic && r.panel.epic.current
    if (claimed && all && all.length && all.every(g => g.claimed)) {
      await api('/checkin', { method: 'POST', body: { id: 'epic' } }).catch(() => null)
    }
    await refresh({ withPanels: false })
  } catch (error) {
    banner(`没记上：${error.message}`, 'bad')
  } finally {
    if (btn) btn.disabled = false
  }
}

function renderWeek(panel) {
  if (panel && panel.epic) return renderEpic(panel)
  const box = $('#week')
  if (!box) return
  if (!panel || !Array.isArray(panel.days) || !panel.days.length) {
    box.innerHTML = '<span class="muted">签到表读不出来</span>'
    return
  }

  // 「每日登录积分」型服务（如 AStudio）：只显示今天一天，标题改成「每日登录」
  const isDaily = panel.style === 'daily'
  const title = $('#week-title')
  if (title) title.textContent = isDaily ? '每日登录积分' : '本周签到表'

  if (isDaily) {
    const day = panel.days[0]
    const done = day.status === 3
    // tag 可以由 provider 自己给（有的服务是「已领」有的服务是「已到账」）
    const tag = day.tag || (done ? '已到账' : '可领取')
    box.innerHTML = `<div class="day ${done ? 'claimed' : day.status === 2 ? 'claimable' : ''} today">
      <div class="no">今天</div>
      <div class="pts">+${day.points}</div>
      <div class="tag">${esc(tag)}</div>
    </div>`
  } else {
    box.innerHTML = panel.days.map((day) => {
      const cls = day.status === 3 ? 'claimed' : day.status === 2 ? 'claimable' : ''
      const bonus = day.bonusPoints ? `<div class="tag">+${day.bonusPoints} 奖励</div>` : ''
      return `<div class="day ${cls}${day.isToday ? ' today' : ''}">
        <div class="no">第 ${day.dayNo} 天</div>
        <div class="pts">${day.points}</div>
        <div class="tag">${STATUS_TAG[day.status] || day.status}</div>
        ${bonus}
      </div>`
    }).join('')
  }

  const note = $('#week-note')
  if (!note) return
  const parts = []
  if (isDaily) {
    // provider 给了自己的说法就用它（TeleAgent 是「点一下才领」，不是自动到账）
    if (panel.noteText) parts.push(panel.noteText)
    else {
      parts.push(panel.today.status === 3
        ? `今天已自动到账 +${panel.today.points} 积分`
        : `今天可领取 +${panel.today.points} 积分`)
    }
  } else if (panel.today) {
    parts.push(panel.today.status === 3
      ? `今天（第 ${panel.today.dayNo} 天）已签，+${panel.today.points + panel.today.bonusPoints}`
      : panel.today.status === 2
        ? `今天（第 ${panel.today.dayNo} 天）还没签，可领 ${panel.today.points + panel.today.bonusPoints}`
        : `今天（第 ${panel.today.dayNo} 天）不可领`)
  }
  if (!isDaily && panel.consecutiveDays !== undefined) parts.push(`连续 ${panel.consecutiveDays} 天`)
  if (!isDaily) parts.push(`本周已领 ${panel.claimedDays} 天，共 ${panel.totalPoints}`)
  if (CURRENT === 'xiaohuanxiong') {
    $('#xhx-balance').textContent = panel.accountCredits ?? '—'
    $('#xhx-claim').classList.toggle('hidden', !panel.claimable && !xhxPending(providerOf(CURRENT)))
  } else if (panel.accountCredits) parts.push(`账户累计 ${panel.accountCredits}`)
  note.textContent = parts.join(' · ')
  note.classList.remove('hidden')
}

function renderHistory(recent) {
  const box = $('#history')
  if (!box) return
  if (!Array.isArray(recent) || !recent.length) {
    box.innerHTML = '<span class="muted">还没有签到记录</span>'
    return
  }
  const max = Math.max(1, ...recent.map(r => (r.entry && r.entry.points) || 0))
  box.innerHTML = recent.map(({ day, entry }) => {
    const points = entry ? entry.points : 0
    const width = entry ? Math.max(6, Math.round((points / max) * 100)) : 0
    const label = !entry
      ? '没记录'
      : entry.outcome === 'claimed'
        ? `+${points}`
        : entry.outcome === 'already_claimed'
          ? '已签过'
          : entry.outcome
    return `<div class="hrow${entry ? '' : ' miss'}">
      <span class="hday">${esc(day.slice(5))}</span>
      <span class="hbar"><i style="width:${width}%"></i></span>
      <span class="hval">${esc(label)}</span>
    </div>`
  }).join('')
}

/* ── 动作 ── */

async function loadPanel(id, { force = false } = {}) {
  const week = $('#week')
  if (week && id === CURRENT && !force && !PANELS.has(id)) week.innerHTML = '<span class="muted">读取中…</span>'
  try {
    const r = await api(`/signin?id=${encodeURIComponent(id)}`)
    if (r.ok) {
      // /signin 返回的是平铺的签到表 { ok, id, days, today, ... }，不是 { panel: {...} }
      PANELS.set(id, r)
      if (id === CURRENT) renderWeek(r)
      if (id === 'epic') { EPIC_HOME_ERROR = ''; renderEpicHome() }
    } else {
      PANELS.delete(id)
      if (id === 'epic') { EPIC_HOME_ERROR = r.message || '读不到本周免费游戏'; renderEpicHome() }
      if (id === CURRENT) week.innerHTML = `<span class="muted">${esc(r.message || '读不到签到表')}</span>`
    }
  } catch (error) {
    if (id === CURRENT && week) week.innerHTML = `<span class="muted">${esc(error.message)}</span>`
  }
}

async function refresh({ withPanels = true } = {}) {
  try {
    const status = await api('/status')
    STATUS = status
    // 选中的服务没了就回到首页（不再自动选第一个）
    if (CURRENT && !providerOf(CURRENT)) CURRENT = ''
    $('#version').textContent = status.version ? `v${status.version}` : ''
    const p = providerOf(CURRENT)
    $('#subtitle').textContent = p
      ? `${p.name}${p.config && p.config.enabled ? ` · ${scheduleText(p)}` : ' · 自动签到已关'}`
      : '每天自动领积分'
    renderIndex()
    renderDetail()
    // 首页的 Epic 卡要数据：第一次进来拉一次
    if (!PANELS.has('epic') && providerOf('epic') && epicShown()) void loadPanel('epic')
    if (withPanels && p) {
      for (const item of status.providers || []) {
        if (!item.account || !item.account.loggedIn) continue
        void loadPanel(item.id)
      }
    }
    // 有未登录的服务，给个提示
    const notLogged = (status.providers || []).filter(x => !x.account || !x.account.loggedIn)
    if (notLogged.length) {
      const first = notLogged[0]
      banner(`${first.name} 还没登录。`, 'warn',
        first.id === 'minimax' ? { label: '去登录', onClick: () => startLogin('minimax') } : null)
    } else {
      hideBanner()
    }
  } catch (error) {
    banner(`读取状态失败：${error.message}`, 'bad')
  }
}

/** 点一行看详情；再点同一行收起 */
function select(id) {
  const next = (id === CURRENT) ? '' : id
  CURRENT = next || ''
  hideBanner()
  renderIndex()
  renderDetail()
  const p = providerOf(CURRENT)
  if (p) {
    $('#subtitle').textContent = `${p.name}${p.config && p.config.enabled ? ` · ${scheduleText(p)}` : ' · 自动签到已关'}`
    // 换服务时详情滚回顶部，免得还停在上一份的长页面中间
    const scroll = $('#detail .detailScroll')
    if (scroll) scroll.scrollTop = 0
  } else {
    $('#subtitle').textContent = '每天自动领积分'
  }
}

/** 全部签到（顶部按钮） */
async function checkinAll() {
  const btn = $('#btn-checkin-all')
  if (btn) { btn.disabled = true; btn.textContent = '签到中…' }
  hideBanner()
  try {
    const r = await api('/checkin', { method: 'POST', body: {} })
    if (r.ok) {
      const list = Array.isArray(r.results) ? r.results : []
      const okCount = list.filter(x => x && x.ok).length
      banner(list.length ? `签完了：${okCount}/${list.length} 个服务成功` : '签到完成', 'ok')
    } else {
      banner(r.message || '签到失败', 'bad')
    }
    if (r.status) {
      STATUS = r.status
      renderIndex()
      renderDetail()
    } else {
      await refresh({ withPanels: false })
    }
  } catch (error) {
    banner(`签到请求失败：${error.message}`, 'bad')
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '全部签到' }
  }
}

async function checkin(id) {
  const btn = $('#btn-checkin')
  const idleLabel = id === 'epic' ? '检查一遍' : '立刻签到'
  if (btn) { btn.disabled = true; btn.textContent = id === 'epic' ? '检查中…' : '签到中…' }
  hideBanner()
  try {
    const r = await api('/checkin', { method: 'POST', body: { id } })
    if (r.ok) {
      const pending = id === 'xiaohuanxiong' && (r.result.outcome === 'not_yet'
        || r.result.perAccount?.some(a => a.outcome === 'not_yet'))
      const kind = pending || r.result.outcome === 'to_claim' ? 'warn' : r.result.outcome === 'claimed' ? 'ok' : 'info'
      banner(r.result.message || '签到完成', kind)
      if (r.result.panel) {
        PANELS.set(id, r.result.panel)
        if (id === CURRENT) renderWeek(r.result.panel)
      } else if (id === 'xiaohuanxiong') {
        PANELS.delete(id)
      } else if (id === 'epic') {
        void loadPanel(id, { force: true })
      }
    } else {
      banner(r.message || '签到失败', 'bad')
      if (r.code === 'AUTH_REQUIRED' || r.code === 'AUTH_INVALID_GRANT') {
        banner(`${r.message}。点这里用设备码登录。`, 'warn', { label: '去登录', onClick: () => startLogin('minimax') })
      }
    }
    if (r.status) {
      STATUS = r.status
      renderIndex()
      const st = providerOf(id)
      if (id === 'xiaohuanxiong' && id === CURRENT && st) renderDetail()
      else if (st) renderHistory(st.state.recent)
    } else {
      await refresh({ withPanels: false })
    }
  } catch (error) {
    banner(`签到请求失败：${error.message}`, 'bad')
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = idleLabel }
  }
}

async function saveProviderConfig(id) {
  const btn = $('#btn-save')
  const msg = $('#save-msg')
  if (btn) btn.disabled = true
  if (msg) msg.textContent = ''
  const mode = $('#p-mode') && $('#p-mode').value === 'random' ? 'random' : 'fixed'
  const time = ($('#p-time') && $('#p-time').value) || '09:00'
  const start = ($('#p-window-start') && $('#p-window-start').value) || '07:00'
  const end = ($('#p-window-end') && $('#p-window-end').value) || '09:00'
  try {
    const r = await api('/config', {
      method: 'POST',
      body: {
        providers: {
          [id]: {
            enabled: $('#p-enabled').checked,
            catchUp: $('#p-catchup').checked,
            // 调度按服务保存：mode/time/window 一起提交，窗口变了当天会重新抽
            schedule: { mode, time, window: { start, end } },
          },
        },
      },
    })
    if (r.ok) {
      if (msg) { msg.textContent = '已保存'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '保存失败'
    }
  } catch (error) {
    if (msg) msg.textContent = `保存失败：${error.message}`
  } finally {
    if (btn) btn.disabled = false
  }
}

/** 重新抽今天的签（已经签过会被拒绝） */
async function rerollPlan(id) {
  const btn = $('#btn-reroll')
  const msg = $('#save-msg')
  if (btn) btn.disabled = true
  try {
    const r = await api('/plan', { method: 'POST', body: { id } })
    if (r.ok) {
      const clock = r.plan && Number.isInteger(r.plan.minutes)
        ? `${String(Math.floor(r.plan.minutes / 60)).padStart(2, '0')}:${String(r.plan.minutes % 60).padStart(2, '0')}`
        : ''
      if (msg) msg.textContent = clock ? `今天重新抽到 ${clock}` : '已重新抽签'
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.reason === 'already_done' ? '今天已经签过了，明天会重新抽' : (r.message || '重抽失败')
    }
  } catch (error) {
    if (msg) msg.textContent = `重抽失败：${error.message}`
  } finally {
    if (btn) btn.disabled = false
  }
}

/* ── 本地脚本：读取 / 保存 / 测试运行 ── */

let SCRIPT_DEF = null

function fillField(selector, value) {
  const el = $(selector)
  if (!el) return
  el.value = value === undefined || value === null ? '' : String(value)
  el.disabled = false
}

async function loadScriptDef(id) {
  const state = $('#script-state')
  try {
    const r = await api('/custom')
    const def = (r.services || []).find(s => s.id === id && s.kind === 'script')
    if (!def) { if (state) state.textContent = '读不到脚本定义'; return }
    SCRIPT_DEF = def
    const s = def.script || {}
    const j = def.judge || {}
    fillField('#sc-command', s.command)
    fillField('#sc-args', (Array.isArray(s.args) ? s.args : []).join('\n'))
    fillField('#sc-cwd', s.cwd || '')
    fillField('#sc-timeout', s.timeoutMs || 120000)
    const shell = $('#sc-shell')
    if (shell) { shell.checked = s.shell === true; shell.disabled = false }
    fillField('#sc-env', '')
    const envHint = $('#sc-env-hint')
    if (envHint) {
      const count = Array.isArray(s.env) ? s.env.length : 0
      envHint.textContent = count ? `已有 ${count} 个变量（留空保留）` : '还没有环境变量'
    }
    fillField('#sc-success', j.successMatch || '')
    fillField('#sc-already', j.alreadyMatch || '')
    fillField('#sc-needs', j.needsLoginMatch || '')
    fillField('#sc-failure', j.failureMatch || '')
    fillField('#sc-points', j.pointsMatch || '')
    if (state) state.textContent = def.notes || ''
  } catch (error) {
    if (state) state.textContent = error.message
  }
}

async function saveScriptDef(id) {
  const msg = $('#script-msg')
  const def = SCRIPT_DEF
  if (!def) { if (msg) msg.textContent = '还没读到脚本定义'; return }
  const args = String($('#sc-args').value || '').split('\n').map(x => x.trim()).filter(Boolean)
  const env = {}
  for (const line of String($('#sc-env').value || '').split('\n')) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    env[line.slice(0, idx).trim()] = line.slice(idx + 1)
  }
  const service = {
    id,
    kind: 'script',
    name: def.name,
    short: def.short,
    color: def.color,
    unit: def.unit,
    ...(def.notes ? { notes: def.notes } : {}),
    script: {
      command: $('#sc-command').value.trim(),
      args,
      cwd: $('#sc-cwd').value.trim(),
      shell: Boolean($('#sc-shell').checked),
      timeoutMs: Number($('#sc-timeout').value) || 120000,
      // 留空 = 保留已有变量（服务端按 key 合并）
      env,
    },
    judge: {
      exitCode: Number.isInteger(def.judge && def.judge.exitCode) ? def.judge.exitCode : 0,
      successMatch: $('#sc-success').value.trim(),
      alreadyMatch: $('#sc-already').value.trim(),
      needsLoginMatch: $('#sc-needs').value.trim(),
      failureMatch: $('#sc-failure').value.trim(),
      pointsMatch: $('#sc-points').value.trim(),
    },
  }
  if (msg) msg.textContent = '保存中…'
  try {
    const r = await api('/custom', { method: 'POST', body: { service } })
    if (r.ok) {
      if (msg) { msg.textContent = '已保存'; setTimeout(() => { if (msg) msg.textContent = '' }, 2500) }
      await refresh({ withPanels: false })
      loadScriptDef(id)
    } else if (msg) {
      msg.textContent = r.message || '保存失败'
    }
  } catch (error) {
    if (msg) msg.textContent = `保存失败：${error.message}`
  }
}

async function testScript(id) {
  const msg = $('#script-msg')
  const out = $('#script-test-output')
  if (msg) msg.textContent = '运行中…'
  try {
    const r = await api('/script/test', { method: 'POST', body: { id } })
    if (!r.result) {
      if (msg) msg.textContent = r.message || '运行失败'
      return
    }
    const res = r.result
    if (msg) msg.textContent = r.ok ? '运行完成' : '运行结束（未判定成功）'
    if (!out) return
    out.classList.remove('hidden')
    out.textContent = [
      `结果：${res.outcome}${res.points ? ` +${res.points}` : ''}`,
      `消息：${res.message || ''}`,
      `退出码：${res.exitCode === null || res.exitCode === undefined ? '—' : res.exitCode}${res.timedOut ? '（超时）' : ''}  耗时：${res.durationMs || 0}ms`,
      res.logFile ? `日志：${res.logFile}` : '',
      '',
      '## stdout',
      res.stdout || '',
      '',
      '## stderr',
      res.stderr || '',
    ].join('\n')
  } catch (error) {
    if (msg) msg.textContent = `运行失败：${error.message}`
  }
}

/* ── 登录（设备码 / 浏览器授权 / 弹独立窗口自己登） ── */

// 这两个服务的登录方式是「插件开一个专用 Chrome 窗口，用户自己登，我们从窗口里取 cookie」
const WINDOW_LOGIN_IDS = ['xiaohuanxiong', 'teleagent']
const WINDOW_LOGIN_LABEL = { xiaohuanxiong: '商汤小浣熊', teleagent: 'TeleAgent' }

let loginPoll = 0
// 正在登录的是哪个服务：关闭弹窗时要按它去取消，不能用 CURRENT
// （CURRENT 是「详情页在看哪个」，两者不一定一致）
let loginTarget = ''
async function startLogin(id, opts = {}) {
  hideBanner()
  loginTarget = id
  try {
    // WorkBuddy：国内版卡片登录国内授权页，国际版卡片登录国际授权页
    const region = id === 'buddy-intl' ? 'intl' : id === 'buddy' ? 'cn' : undefined
    // Epic 已经登录过一个号：这次是加第二个号，让插件开一个不带旧登录的干净窗口
    const epicAdding = id === 'epic' && Boolean(providerOf('epic') && providerOf('epic').account && providerOf('epic').account.linked)
    const qs = (region ? `&region=${encodeURIComponent(region)}` : '') + (epicAdding ? '&clean=1' : '')
    const info = await api(`/login/start?id=${encodeURIComponent(id)}${qs}`, { method: 'POST' })
    if (!info.ok) {
      banner(info.message || '申请登录码失败', 'bad')
      return
    }
    const isBrowserLogin = info.userCode === '' || info.userCode === undefined
    $('#login').classList.remove('hidden')
    $('#login-title').textContent = `登录 ${providerOf(id) ? providerOf(id).name : ''}`
    // 回调是 127.0.0.1 本地地址的服务（LobsterAI）：VPS / 远程时浏览器打不开回调页，可以粘贴回调地址
    const remoteCallback = Boolean(info.remote && info.callbackUri)
    const pasteBox = $('#login-paste')
    const pasteToggle = $('#login-paste-toggle')
    // 默认收起来：弹窗先和别的服务一样只显示链接 + 等待；VPS 上打不开 127.0.0.1 时点那行字再展开
    if (pasteBox) pasteBox.classList.add('hidden')
    if (pasteToggle) pasteToggle.classList.toggle('hidden', !remoteCallback)
    if (remoteCallback) {
      if ($('#login-paste-hint')) {
        $('#login-paste-hint').textContent =
          `回调地址是 ${info.callbackUri}，只在这台运行插件的机器上有效。浏览器登录完会跳到这个地址、打不开是正常的：`
          + '把地址栏里那一整条地址（http://127.0.0.1:…/auth/callback?code=…）复制下来，粘贴到下面提交即可。'
      }
      if ($('#login-callback-input')) $('#login-callback-input').value = ''
      if ($('#login-paste-msg')) $('#login-paste-msg').textContent = ''
    }
    // 浏览器授权式登录没有设备码：把码框藏起来，只留「去授权」链接
    const codeBox = $('#login-code') && $('#login-code').closest('.code-box')
    if (codeBox) codeBox.style.display = isBrowserLogin ? 'none' : ''
    const copyBtn = $('#copy-code')
    if (copyBtn) copyBtn.style.display = isBrowserLogin ? 'none' : ''
    $('#login-code').textContent = info.userCode || ''
    $('#login-link').href = info.verificationUriComplete || info.verificationUri
    const buddyLoginLabel = id === 'buddy-intl' ? '打开 WorkBuddy 国际版登录页 ↗' : '打开 WorkBuddy 登录页 ↗'
    $('#login-link').textContent = !isBrowserLogin
      ? (info.verificationUriComplete || info.verificationUri)
      : (id === 'buddy' || id === 'buddy-intl' ? buddyLoginLabel : id === 'lobsterai' ? '打开 LobsterAI 登录页 ↗' : '打开华为云登录页 ↗')
    // 独立窗口登录走的是插件自己开的那个窗口：给个官网链接反而误导（那边登录我们读不到 cookie）
    const isWindowLogin = WINDOW_LOGIN_IDS.includes(id)
    $('#login-link').style.display = isWindowLogin ? 'none' : ''
    if (isBrowserLogin) {
      const mins = Math.round((info.expiresInSec || 180) / 60)
      if (isWindowLogin) {
        // 「独立窗口登录」：插件开一个专用 Chrome 窗口，用户自己登，登完自动取 token
        $('#login-hint').textContent =
          `已弹出一个独立的 ${WINDOW_LOGIN_LABEL[id] || ''} 登录窗口，账号密码只输给官网，插件不碰。`
          + `登录成功后窗口会自动关掉、凭据自动保存（${mins} 分钟内有效）。`
        $('#login-status').textContent = '等待你在那个窗口里登录…'
      } else {
        const site = id === 'buddy' ? 'WorkBuddy 登录页' : id === 'buddy-intl' ? 'WorkBuddy 国际版登录页' : id === 'lobsterai' ? 'LobsterAI 登录页' : '华为云登录页'
        $('#login-hint').textContent = info.opened
          ? `已在浏览器打开${site}。在那里登录并同意授权，这个窗口会自动完成（${mins} 分钟内有效）。`
          : `浏览器没自动打开的话，点下面的链接登录并授权（${mins} 分钟内有效）。`
        $('#login-status').textContent = '等待浏览器授权…'
      }
    } else {
      $('#login-hint').textContent = id !== 'epic'
        ? '在浏览器里打开下面的地址，输入设备码确认一次即可（和 App 里登录是同一个流程）。'
        : !epicAdding
          ? '在浏览器里打开下面的地址，登录 Epic 并确认设备码。一次登录长期有效，以后自动查游戏库。'
          : info.cleanWindow
            // 干净窗口里没有任何 Epic 登录：用户在里面登要加的号，确认完窗口自动关
            ? '已经打开了一个干净的浏览器窗口（里面没有你已登录的 Epic 号）。在那个窗口里登录要加的账号（比如美区号），确认设备码，完成后窗口会自动关掉。这个窗口会留给这个号当专用窗口，以后点它的「用这个号领」就在里面打开，不用再登录。不要点下面的链接：它会在你平时的浏览器里打开，那里登录的是老号。'
            : `${info.windowError ? `${info.windowError}。` : ''}要加的是另一个 Epic 账号：用无痕（隐私）窗口打开下面的地址，登录那个号再确认。直接在平时的浏览器里打开，确认的会是那里已登录的老号。`
      $('#login-status').textContent = `等待确认…（${Math.round(info.expiresInSec / 60)} 分钟内有效）`
    }

    clearInterval(loginPoll)
    if (isBrowserLogin && isWindowLogin) {
      // 窗口登录：窗口开着，用户在里头自己登。这里**轮询**（poll=1），
      // 每 2 秒问一次「好了没」，好了就收工；太长的单次请求会被服务端掐断。
      let ticks = 0
      const tick = async () => {
        ticks += 1
        // 让用户看到「还在等」是有进展的，不是卡住了
        if (ticks > 1 && $('#login-status').textContent.startsWith('等待')) {
          $('#login-status').textContent = `等待你在那个窗口里登录…（已等 ${ticks * 2} 秒）`
        }
        try {
          const r = await api(`/login/wait?id=${encodeURIComponent(id)}&poll=1`, { method: 'POST' })
          if (r.ok) {
            clearInterval(loginPoll)
            loginPoll = 0
            $('#login').classList.add('hidden')
            banner(`${WINDOW_LOGIN_LABEL[id] || ''} 登录成功${r.account ? `（${r.account}）` : ''}，凭据已保存`, 'ok')
            await refresh()
          } else if (!r.pending) {
            clearInterval(loginPoll)
            loginPoll = 0
            if (r.code === 'XHX_WINDOW_CLOSED' || r.code === 'TA_WINDOW_CLOSED') {
              $('#login-status').textContent = '登录窗口被关掉了。要登录就再点一次卡片上的「登录」'
              $('#login-hint').textContent = '没登完也不要紧，凭据没保存，不会记成已登录。'
            } else if (r.code === 'XHX_NO_BROWSER' || r.code === 'TA_NO_BROWSER') {
              $('#login-status').textContent = '本机没找到 Chrome / Edge'
              $('#login-hint').textContent = '装一个 Chrome 或 Edge 就能点「登录」弹窗口；也可以「配置凭据」直接粘 Cookie。'
            } else {
              $('#login-status').textContent = r.message || '登录失败'
            }
          }
        } catch (e) {
          clearInterval(loginPoll)
          loginPoll = 0
          $('#login-status').textContent = `登录失败：${e.message}`
        }
      }
      loginPoll = setInterval(tick, 2000)
      // 别等 2 秒才有第一次反馈
      void tick()
      return
    }
    if (isBrowserLogin) {
      // 浏览器授权式（CodeArts / WorkBuddy）：/login/wait 是一次性的长请求
      // （服务端等到回调才返回），所以只发一次，不要每 3 秒重发——
      // 否则会在服务端堆出一串等待。
      $('#login-status').textContent = '等待浏览器授权…'
      try {
        const r = await api(`/login/wait?id=${encodeURIComponent(id)}${qs}`, { method: 'POST' })
        if (r.ok) {
          $('#login').classList.add('hidden')
          const who = id === 'buddy' ? 'WorkBuddy' : id === 'buddy-intl' ? 'WorkBuddy 国际版' : id === 'codearts' ? 'CodeArts' : id === 'officeace' ? 'OfficeAce' : id === 'lobsterai' ? 'LobsterAI' : (WINDOW_LOGIN_LABEL[id] || '服务')
          banner(`${who} 登录成功，凭据已保存`, 'ok')
          await refresh()
        } else {
          $('#login-status').textContent = r.message || '登录失败'
        }
      } catch (e) {
        $('#login-status').textContent = `登录失败：${e.message}`
      }
      return
    }
    loginPoll = setInterval(async () => {
      try {
        const r = await api(`/login/wait?id=${encodeURIComponent(id)}`, { method: 'POST' })
        if (r.ok) {
          clearInterval(loginPoll)
          $('#login').classList.add('hidden')
          PANELS.delete(id)
          await refresh()
          // refresh 之后再出横幅：refresh 会重画顶部提示，先出的会被盖掉
          if (r.existing) {
            banner(`这个 Epic 账号（${r.account}）早就登录过了，没有新增。要加另一个号：先在浏览器里退出 Epic，或用无痕窗口打开登录地址，再用那个号登录`, 'warn')
          } else {
            banner(r.account ? `登录成功（${r.account}）` : '登录成功', 'ok')
          }
        } else if (r.code !== 'OAUTH_ABORTED') {
          $('#login-status').textContent = r.message || '等待确认…'
        }
      } catch { /* 继续等 */ }
    }, 3000)
  } catch (error) {
    banner(`申请登录码失败：${error.message}`, 'bad')
  }
}

function closeLogin() {
  clearInterval(loginPoll)
  $('#login').classList.add('hidden')
  const target = loginTarget || CURRENT || 'minimax'
  loginTarget = ''
  void api(`/login/cancel?id=${encodeURIComponent(target)}`, { method: 'POST' }).catch(() => {})
}

/* ── 绑定 ── */

$('#login-close').onclick = closeLogin
const submitLoginCallback = async () => {
  const input = (($('#login-callback-input') && $('#login-callback-input').value) || '').trim()
  const msg = $('#login-paste-msg')
  if (!input) { if (msg) msg.textContent = '先把浏览器地址栏里的地址粘贴进来'; return }
  const btn = $('#login-callback-submit')
  if (btn) btn.disabled = true
  if (msg) msg.textContent = '提交中…'
  try {
    const r = await api(`/login/submit?id=${encodeURIComponent(loginTarget || CURRENT || 'lobsterai')}`, {
      method: 'POST', body: { input },
    })
    if (r.ok) {
      if (msg) msg.textContent = r.message || '已提交，正在完成登录…'
      if ($('#login-callback-input')) $('#login-callback-input').value = ''
    } else if (msg) {
      msg.textContent = r.message || '提交失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `提交失败：${e.message}`
  } finally {
    if (btn) btn.disabled = false
  }
}
if ($('#login-callback-submit')) $('#login-callback-submit').onclick = submitLoginCallback
if ($('#login-paste-open')) $('#login-paste-open').onclick = (e) => {
  e.preventDefault()
  const box = $('#login-paste')
  if (box) box.classList.remove('hidden')
  const toggle = $('#login-paste-toggle')
  if (toggle) toggle.classList.add('hidden')
  const input = $('#login-callback-input')
  if (input) input.focus()
}
$('#copy-code').onclick = async () => {
  const code = $('#login-code').textContent
  try {
    await navigator.clipboard.writeText(code)
    $('#copy-code').textContent = '已复制'
    setTimeout(() => { $('#copy-code').textContent = '复制' }, 1800)
  } catch {
    const range = document.createRange()
    range.selectNodeContents($('#login-code'))
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  }
}

refresh()
// 面板开着的时候每分钟对一次表（App 那边也可能刚签过）
setInterval(() => { if (!document.hidden) void refresh({ withPanels: false }) }, 60_000)

/* ── 添加签到服务 ── */

/** 打开「添加服务」弹窗 */
async function showAddServicePrompt() {
  const box = $('#addsvc')
  if (!box) return
  box.classList.remove('hidden')
  switchTab('ai')
  try {
    const kind = $('#addsvc-kind') && $('#addsvc-kind').value === 'script' ? 'script' : 'http'
    const r = await api('/custom', { method: 'POST', body: { prompt: true, kind } })
    if (r.ok && $('#addsvc-prompt')) $('#addsvc-prompt').value = r.prompt || ''
  } catch (e) {
    if ($('#prompt-msg')) $('#prompt-msg').textContent = `取提示词失败：${e.message}`
  }
  loadCustomList()
}

function switchTab(name) {
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.tab === name)
  for (const id of ['ai', 'manual']) {
    const el = $(`#tab-${id}`)
    if (el) el.classList.toggle('hidden', id !== name)
  }
}

/** 已导入的自定义服务列表 */
async function loadCustomList() {
  const box = $('#custom-list')
  if (!box) return
  try {
    const r = await api('/custom')
    const list = r.services || []
    if (!list.length) { box.innerHTML = '<span class="muted">还没有自定义服务</span>'; return }
    box.innerHTML = list.map((s) => `
      <div class="row">
        <span class="label">${esc(s.name)}（${esc(s.id)}）</span>
        <span class="value"><button class="btn tiny" data-custom-del="${esc(s.id)}">删除</button></span>
      </div>`).join('')
    for (const btn of box.querySelectorAll('[data-custom-del]')) {
      btn.onclick = () => removeCustomService(btn.dataset.customDel)
    }
  } catch (e) {
    box.innerHTML = `<span class="muted">${esc(e.message)}</span>`
  }
}

/** 导入一段定义 */
async function importCustomService() {
  const ta = $('#addsvc-json')
  const msg = $('#import-msg')
  const text = ta ? ta.value.trim() : ''
  if (!text) { if (msg) msg.textContent = '先把 JSON 粘进来'; return }
  if (msg) msg.textContent = '导入中…'
  try {
    const r = await api('/custom', { method: 'POST', body: { text } })
    if (r.ok) {
      if (msg) msg.textContent = `已导入「${r.service?.name || r.id}」，卡片已出现`
      if (ta) ta.value = ''
      loadCustomList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '导入失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `导入失败：${e.message}`
  }
}

/** 删一个自定义服务 */
async function removeCustomService(id) {
  const msg = $('#import-msg')
  try {
    const r = await api(`/custom?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (r.ok) {
      if (msg) msg.textContent = '已删除'
      loadCustomList()
      await refresh({ withPanels: false })
    } else if (msg) {
      msg.textContent = r.message || '删除失败'
    }
  } catch (e) {
    if (msg) msg.textContent = `删除失败：${e.message}`
  }
}

/* 弹窗事件 */
for (const t of document.querySelectorAll('.tab')) {
  t.onclick = () => switchTab(t.dataset.tab)
}
if ($('#addsvc-close')) $('#addsvc-close').onclick = () => $('#addsvc').classList.add('hidden')
if ($('#addsvc')) {
  $('#addsvc').onclick = (e) => { if (e.target.id === 'addsvc') $('#addsvc').classList.add('hidden') }
}
if ($('#btn-copy-prompt')) {
  $('#btn-copy-prompt').onclick = async () => {
    const ta = $('#addsvc-prompt')
    const msg = $('#prompt-msg')
    try {
      await navigator.clipboard.writeText(ta.value)
      if (msg) { msg.textContent = '已复制，去对话里粘贴'; setTimeout(() => { if (msg) msg.textContent = '' }, 3000) }
    } catch {
      ta.select()
      if (msg) msg.textContent = '自动复制失败，已选中，按 Cmd+C 复制'
    }
  }
}
if ($('#btn-import-svc')) $('#btn-import-svc').onclick = () => importCustomService()

/* 顶部：全部签到 / 添加服务 */
if ($('#btn-checkin-all')) $('#btn-checkin-all').onclick = () => checkinAll()
if ($('#btn-add-service')) $('#btn-add-service').onclick = () => showAddServicePrompt()

/* 提示词按「网页接口 / 本地脚本」切换 */
if ($('#addsvc-kind')) {
  $('#addsvc-kind').onchange = async () => {
    const kind = $('#addsvc-kind').value === 'script' ? 'script' : 'http'
    try {
      const r = await api('/custom', { method: 'POST', body: { prompt: true, kind } })
      if (r.ok && $('#addsvc-prompt')) $('#addsvc-prompt').value = r.prompt || ''
    } catch (e) {
      if ($('#prompt-msg')) $('#prompt-msg').textContent = `取提示词失败：${e.message}`
    }
  }
}
