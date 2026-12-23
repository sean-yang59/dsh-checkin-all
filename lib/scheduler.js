// lib/scheduler.js — 每个服务每天到点签一次
//
// 不用系统 crontab：插件在 DSH 里跑着就够了（DSH 是常驻的）。
// 每 60 秒核对一次「到点没 / 今天签了没」，所以：
//   - 电脑睡过了签到时间，醒来会补（catchUp）
//   - DSH 半夜才启动，也会补
//   - 手动签过之后不会重复签
// 定时器都 unref()，不阻止 DSH 退出。
//
// 「今天」和「到点没」一律按北京时间算，不跟随本机时区。
// 本机在美西时，晚上 8 点之后就已经是北京的第二天，跟着本机会错一天。
//
// 失败退避：同一个服务连续失败会逐次拉长重试间隔（1/2/4/8/16/32 分钟，封顶 60 分钟），
// 连续失败 6 次后当天不再重试——否则一个没登录的服务会被每天白试 1440 次。

import { ensurePlan, isSettled, providerConfig, providerDoneToday, rerollPlan, scheduleHash } from './store.js'
import { BENIGN_OUTCOMES, NEEDS_USER_OUTCOMES, OUTCOME } from './providers/base.js'
import { beijingDayKey, beijingMinutes, parseHHMM } from './tz.js'

const TICK_MS = 60_000
/** 连续失败这么多次，当天就不再试 */
const MAX_FAILURES = 6
/** 退避上限 */
const MAX_BACKOFF_MS = 60 * 60_000

/** 现在北京时间的分钟数 */
function nowMinutes(now = new Date()) {
  return beijingMinutes(now)
}

/** 分钟数写回 HH:MM（日志、面板用） */
function formatClock(minutes) {
  const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(Number(minutes) || 0)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** 现在到点了吗（北京时间的 HH:MM 已过） */
export function isDue(time, now = new Date()) {
  const target = parseHHMM(time)
  if (target === null) return nowMinutes(now) >= 9 * 60
  return nowMinutes(now) >= target
}

/** 今天 HH:MM 已过多少分钟 */
export function minutesPastDue(time, now = new Date()) {
  const target = parseHHMM(time)
  const t = target === null ? 9 * 60 : target
  return nowMinutes(now) - t
}

/**
 * 退避：连续失败 n 次后要等多久才再试
 * 0 次 → 0（立刻）、1 次 → 1 分钟、2 次 → 2 分钟、3 次 → 4 分钟 …
 */
export function backoffMs(failures = 0) {
  if (!failures || failures < 1) return 0
  return Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** (failures - 1))
}

/**
 * 启动调度器。
 * @param {object} options
 * @param {() => Promise<object>} options.config 取当前设置
 * @param {() => Promise<object>} options.state 取当前状态
 * @param {(ids: string[], opts: object) => Promise<object[]>} options.run 执行签到
 * @param {() => Array<{id:string}>} options.providers 有哪些服务
 * @param {(id: string) => Promise<string>} [options.dayOf] 某服务的「今天」（现在统一北京时间）
 * @param {(msg: string, level?: string) => void} [options.log]
 * @param {(results: object[]) => void} [options.onResult] 签完的回调
 */
export function createScheduler({ config, state, run, providers, dayOf, log = () => {}, onResult = () => {}, env = process.env }) {
  let timer = null
  let stopped = false
  let running = 0
  /** 今天已经自动签过的服务（避免同一分钟里反复触发） */
  const doneToday = new Map()
  /** 每个服务的失败状态：{ day, failures, nextAt } */
  const failures = new Map()

  const clear = () => {
    if (timer) { clearTimeout(timer); timer = null }
  }

  const schedule = async () => {
    clear()
    if (stopped) return
    const cfg = await config()
    // 有任何服务开着就继续轮询
    const anyOn = (providers() || []).some(p => providerConfig(cfg, p.id).enabled)
    if (!anyOn) return
    timer = setTimeout(() => { void tick() }, TICK_MS)
    timer.unref?.()
  }

  /** 这个服务现在能不能试（退避/当日放弃） */
  const canRetry = (id, today, now = Date.now()) => {
    const f = failures.get(id)
    if (!f || f.day !== today) return true
    if (f.failures >= MAX_FAILURES) return false
    return now >= f.nextAt
  }

  const noteFailure = (id, today, now = Date.now()) => {
    const f = failures.get(id)
    const failures_ = f && f.day === today ? f.failures + 1 : 1
    failures.set(id, { day: today, failures: failures_, nextAt: now + backoffMs(failures_) })
    if (failures_ === MAX_FAILURES) {
      log(`dsh-checkin-all: ${id} 今天已经连续失败 ${failures_} 次，今天不再试（明天到点会再来）`, 'warn')
    }
    return failures_
  }

  const noteSuccess = (id) => { failures.delete(id) }

  /** 一次检查：哪些服务到点了、今天还没签，就签它们 */
  const tick = async () => {
    if (stopped) return
    try {
      const cfg = await config()
      const st = await state()
      const now = new Date()
      const today = beijingDayKey(now)
      const nowMin = nowMinutes(now)
      const plans = st.plans && typeof st.plans === 'object' ? st.plans : {}
      const due = []
      for (const provider of providers() || []) {
        const own = providerConfig(cfg, provider.id)
        if (!own.enabled) continue
        // 今天的计划：固定时间直接用；随机窗口就抽一个时刻，抽到后整天不变。
        // 面板显示的和这里执行的是同一份（都落在 state.json 的 plans 里）。
        const hash = scheduleHash(own.schedule)
        let plan = plans[provider.id]
        let fresh = false
        if (!plan || plan.day !== today || plan.scheduleHash !== hash || !Number.isInteger(plan.minutes)) {
          plan = await ensurePlan(provider.id, own.schedule, now, env)
          fresh = true
        }
        if (!plan || !Number.isInteger(plan.minutes)) continue
        if (fresh && own.schedule.mode === 'random') {
          log(`dsh-checkin-all: ${provider.id} 今天随机到 ${formatClock(plan.minutes)}（窗口 ${own.schedule.window.start}-${own.schedule.window.end}）`)
        }
        // 还没到这个服务的时刻
        if (nowMin < plan.minutes) continue
        // catchUp 关掉时：固定时间只补 30 分钟；随机窗口超过窗口终点就不再签
        if (!own.catchUp) {
          if (own.schedule.mode === 'random') {
            const endMin = parseHHMM(own.schedule.window.end)
            if (endMin !== null && nowMin > endMin) continue
          } else if (nowMin - plan.minutes > 30) continue
        }
        // 这个服务今天已经处理过了
        if (doneToday.get(provider.id) === today) continue
        // 手动/App 里已经签过的不重复（北京时间，和记账口径一致）。
        // 多账号：只要还有账号今天没签上（且值得重试），就不算这个服务签完了
        if (providerDoneToday(st, provider.id)) {
          doneToday.set(provider.id, today)
          noteSuccess(provider.id)
          continue
        }
        // 失败退避 / 当日放弃
        if (!canRetry(provider.id, today, now.getTime())) continue
        due.push({ id: provider.id, today })
      }
      if (!due.length) return
      const results = await fire('auto', due.map(d => d.id))
      for (const d of due) {
        const r = (results || []).find(x => x && x.provider === d.id)
        // 多账号：整体算成功，但有账号没签上（不是「没这玩法 / 要重新登录」）→ 按失败退避，稍后再签那几个
        const stuck = r && Array.isArray(r.perAccount) ? r.perAccount.filter(p => p && !isSettled(p, d.id)) : []
        if (r && r.ok && r.outcome !== OUTCOME.NOT_YET && stuck.length) {
          noteFailure(d.id, d.today, now.getTime())
          log(`dsh-checkin-all: ${d.id} 有 ${stuck.length} 个账号没签上，稍后重试：${stuck.map(p => p.label).join('、')}`, 'warn')
        } else if (r && r.ok && r.outcome !== OUTCOME.NOT_YET) {
          doneToday.set(d.id, d.today)
          noteSuccess(d.id)
        } else if (r && r.outcome === OUTCOME.NOT_YET) {
          // 今天还没到轮次（如 Qoder 10:00 才换轮）：**不能标成今天已完成**，
          // 否则 10:00 之后就不会再试了。用退避拉长重试间隔，到点自然会签上。
          noteFailure(d.id, d.today, now.getTime())
          log(`dsh-checkin-all: ${d.id} 还没到轮次，稍后重试：${r.message || ''}`, 'info')
        } else if (r && NEEDS_USER_OUTCOMES.has(r.outcome)) {
          // 凭据过期，必须用户重新登录：重试没用，当天也别标成完成
          // （用户登录后当天还能补签）。只提示一次，不按失败退避刷屏。
          doneToday.set(d.id, d.today)
          noteSuccess(d.id)
          log(`dsh-checkin-all: ${d.id} 需要重新登录：${r.message || ''}`, 'warn')
        } else if (r && BENIGN_OUTCOMES.has(r.outcome)) {
          // 账号没这玩法：今天不用再试了，但也不当失败
          doneToday.set(d.id, d.today)
          noteSuccess(d.id)
          log(`dsh-checkin-all: ${d.id} 今天不签（${r.outcome}）：${r.message || ''}`, 'info')
        } else {
          noteFailure(d.id, d.today, now.getTime())
        }
      }
      onResult(results)
    } catch (error) {
      log(`dsh-checkin-all: 定时检查失败 ${error.message}`, 'warn')
    } finally {
      void schedule()
    }
  }

  // 以前：正在跑时再 fire 会直接拿到「上一次」的结果——上一次签的是别的服务的话，
  // 这次要签的服务根本没跑，还被记成失败。现在每次都真的跑自己要的那几个；
  // 同一个服务被同时要求签，由 runner 合并成一次（不会重复打接口）。
  const fire = async (trigger, only = null) => {
    running += 1
    try {
      return await run(only, { trigger })
    } finally {
      running -= 1
    }
  }

  return {
    start() {
      stopped = false
      // 启动后 8 秒先看一眼：别和 DSH 自己的启动抢资源
      const first = setTimeout(() => { void tick() }, 8_000)
      first.unref?.()
      void schedule()
    },
    stop() {
      stopped = true
      clear()
    },
    /** 手动签（可指定服务，不传就全部） */
    runNow(ids = null) {
      // 手动签不受退避限制，顺手把失败计数清掉
      if (ids) for (const id of ids) noteSuccess(id)
      else failures.clear()
      return fire('manual', ids)
    },
    /** 立刻重新算下一次时间（改了设置后调用） */
    reschedule: schedule,
    /** 现在在跑吗 */
    get busy() { return running > 0 },
    /** 某个服务今天是不是已经自动签过了 */
    doneTodayOf(id) {
      return doneToday.get(id) || beijingDayKey()
    },
    /** 某个服务今天的失败次数（面板/调试用） */
    failuresOf(id) {
      const f = failures.get(id)
      return f && f.day === beijingDayKey() ? f.failures : 0
    },
    /**
     * 重新抽今天的签（随机窗口）。已经签过就拒绝，由调用方告诉用户。
     * 抽完清掉这个服务的退避计数：新时刻到了就该正常试一次。
     */
    async reroll(id) {
      const cfg = await config()
      const own = providerConfig(cfg, id)
      const result = await rerollPlan(id, own.schedule, new Date(), env)
      if (result && result.ok) {
        failures.delete(id)
        doneToday.delete(id)
      }
      return result
    },
    /** 某个服务今天的计划（还没算就返回 null） */
    async planOf(id) {
      const st = await state()
      return (st.plans && st.plans[id]) || null
    },
    /** 直接跑一次检查（测试用） */
    tick,
  }
}
