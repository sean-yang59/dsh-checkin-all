// lib/providers/script.js — 用户自定义「本地脚本」签到服务
//
// 和 custom.js 实现同一套 provider 契约，所以调度器、面板、AI 工具都不用特殊处理。
// 区别只有 run()：不请求 HTTP，而是跑本地命令。
//
// 信任边界（和 PR 里写的一致）：
//   - 命令、参数、cwd、env 只从本机 custom-services.json（0600）读。这份文件与「能改它」
//     是同一种信任级别——写它的人本来就能在本机执行命令。
//   - 面板的 /script/test 只接受已保存的 id，不接受请求体里的 command/args。
//   - 通用 /accounts 接口允许给任意服务写任意字段；脚本服务因此**忽略**账号级的
//     env / args（否则 NODE_OPTIONS、LD_PRELOAD 这类变量等于任意代码执行）。
//   - 默认 shell:false；只有配置里显式 shell:true 才交给 shell。
//   - 每个账号串行跑（同 IP / 同账号不并发），stdout/stderr 截断后写 0600 日志，
//     每个服务只保留最近 N 份。

import { readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { listAccounts } from '../checkin-secrets.js'
import { pluginHome } from '../paths.js'
import { judgeScript } from '../script-judge.js'
import { runScript } from '../script-runner.js'
import { isSettled, loadState } from '../store.js'
import { CHECKIN_TZ, beijingDayKey } from '../tz.js'
import { mergeAccountResults, OUTCOME } from './base.js'

/** 每个脚本服务保留最近多少份运行日志 */
const LOG_KEEP = 20

function safeName(value) {
  return String(value || 'script').replace(/[^\w.-]/g, '_').slice(0, 64)
}

/**
 * 只保留最近 LOG_KEEP 份日志。
 * 只动自己 logs/script/<id>/ 里以 .log 结尾的文件，别的一概不碰。
 */
async function pruneLogs(dir) {
  try {
    const names = (await readdir(dir)).filter((name) => name.endsWith('.log')).sort()
    const extra = names.slice(0, Math.max(0, names.length - LOG_KEEP))
    for (const name of extra) await rm(join(dir, name), { force: true })
  } catch { /* 目录还不存在：第一次跑 */ }
}

export function createScriptProvider(def, { log = () => {}, env = process.env } = {}) {
  const id = def.id
  const script = def.script || {}
  const judge = def.judge || {}
  const timeoutMs = Number(script.timeoutMs) || 120_000
  /** 只提示一次「账号里的 env/args 被忽略」，别每次签到刷屏 */
  let warnedAccountFields = false

  const accountsOf = () => listAccounts(id, env)

  /**
   * 账号级的 env / args 一律不认。
   * /accounts 是通用接口，谁都能往 entry 里塞字段；把它当环境变量传给孩子进程，
   * NODE_OPTIONS=--require /path/x.js 就能执行任意代码。脚本要额外参数请改服务级配置。
   */
  const noteIgnoredAccountFields = (account) => {
    if (warnedAccountFields || !account || typeof account !== 'object') return
    const hasEnv = account.env && typeof account.env === 'object' && Object.keys(account.env).length > 0
    const hasArgs = Array.isArray(account.args) && account.args.length > 0
    if (!hasEnv && !hasArgs) return
    warnedAccountFields = true
    log(`dsh-checkin-all: ${id} 的账号里带了 ${[hasEnv ? 'env' : '', hasArgs ? 'args' : ''].filter(Boolean).join('/')}，已忽略（脚本只使用服务级配置）`, 'warn')
  }

  const execute = async (account, { trigger = 'manual', label = '' } = {}) => {
    const prefix = label ? `${label}：` : ''
    noteIgnoredAccountFields(account)
    const args = [...(script.args || [])]
    const extraEnv = {
      DSH_CHECKIN_ALL_ITEM_ID: String(id),
      DSH_CHECKIN_ALL_ACCOUNT_ID: account ? String(account.id || '') : '',
      DSH_CHECKIN_ALL_ACCOUNT_NAME: account ? String(account.name || '') : '',
      DSH_CHECKIN_ALL_TRIGGER: String(trigger || 'manual'),
      DSH_CHECKIN_ALL_DRY_RUN: trigger === 'dry-run' ? '1' : '0',
    }
    const logFile = join(
      pluginHome(env),
      'logs',
      'script',
      safeName(id),
      `${new Date().toISOString().replace(/[:.]/g, '-')}-${safeName(account ? account.id : 'local')}.log`,
    )
    const exec = await runScript({
      command: script.command,
      args,
      cwd: script.cwd || undefined,
      env: { ...(script.env || {}), ...extraEnv },
      shell: script.shell === true,
      timeoutMs,
      logFile,
    })
    await pruneLogs(dirname(logFile))
    const verdict = judgeScript(judge, exec)
    return {
      ...verdict,
      message: `${prefix}${verdict.message}`,
      exitCode: exec.code,
      signal: exec.signal,
      timedOut: exec.timedOut,
      durationMs: exec.durationMs,
      stdout: exec.stdout,
      stderr: exec.stderr,
      command: script.command,
      args,
      logFile,
    }
  }

  /** 今天还没完成的账号（都完成时返回空数组，避免重复跑已签的号） */
  const pendingOf = async (accounts) => {
    const state = await loadState(env)
    const own = state.providers && state.providers[id]
    const today = beijingDayKey()
    const recorded = own && own.accounts
      ? Object.entries(own.accounts).filter(([, a]) => a && a.day === today)
      : []
    if (!recorded.length) return accounts
    const done = new Set(recorded.filter(([, a]) => isSettled(a, id)).map(([key]) => key))
    return accounts.filter((a) => !done.has(`s:${a.id}`))
  }

  return {
    id,
    name: def.name,
    short: def.short,
    color: def.color,
    unit: def.unit,
    timeZoneMode: 'fixed',
    timeZone: CHECKIN_TZ,
    custom: true,
    script: true,
    timeoutMs,

    async account() {
      const list = await accountsOf()
      if (!list.length) {
        return {
          loggedIn: true,
          label: '本机脚本',
          detail: '无需账号，运行时跑一次',
          accounts: 0,
        }
      }
      return {
        loggedIn: true,
        label: list.length > 1 ? `已配置 ${list.length} 个账号` : '已配置',
        detail: list.map((a) => a.name || `#${a.id}`).join('、'),
        accounts: list.length,
      }
    },

    async needsLogin() {
      return false
    },

    async panel() {
      return {
        style: 'script',
        days: [],
        today: null,
        claimable: false,
        claimedDays: 0,
        totalPoints: 0,
        timeZone: CHECKIN_TZ,
        description: '本地脚本签到',
      }
    },

    async run({ trigger = 'manual', dryRun = false } = {}) {
      // 干跑要真的告诉脚本（DSH_CHECKIN_ALL_DRY_RUN=1），并且结果按 dry-run 记账
      const effective = dryRun ? 'dry-run' : trigger
      const accounts = await accountsOf()
      if (!accounts.length) {
        const r = await execute(null, { trigger: effective })
        return {
          ...r,
          outcome: dryRun ? OUTCOME.DRY : r.outcome,
          ok: dryRun ? true : r.ok,
          message: dryRun ? `（干跑，不记账）${r.message}` : r.message,
          provider: id,
          trigger,
          timeZone: CHECKIN_TZ,
          day: beijingDayKey(),
        }
      }

      // 重试只跑今天还没完成的账号：已经签上的号不再重复执行脚本
      const targets = await pendingOf(accounts)
      if (!targets.length) {
        return mergeAccountResults(
          id,
          accounts.map((account) => ({
            ok: true,
            key: `s:${account.id}`,
            label: account.name || `#${account.id}`,
            result: { ok: true, outcome: OUTCOME.ALREADY, message: '今天已签' },
          })),
          { trigger, dryRun, unit: def.unit, tz: CHECKIN_TZ },
        )
      }

      const results = []
      for (const account of targets) {
        const label = account.name || `#${account.id}`
        try {
          const executed = await execute(account, { trigger: effective, label })
          // 干跑：脚本可能真的做了事（全靠它自己看 DSH_CHECKIN_ALL_DRY_RUN），
          // 结果一律记 dry-run，别在面板上显示成「已签」。
          if (dryRun) {
            executed.outcome = OUTCOME.DRY
            executed.ok = true
            executed.message = `（干跑，不记账）${executed.message}`
          }
          results.push({ ok: true, key: `s:${account.id}`, label, result: executed })
        } catch (error) {
          results.push({ ok: false, key: `s:${account.id}`, label, error: error.message })
        }
      }

      // 上次已完成的账号，这次没重跑也要带进汇总里，不然会被算成「失败/丢失」
      const ranKeys = new Set(targets.map((a) => `s:${a.id}`))
      for (const account of accounts) {
        const key = `s:${account.id}`
        if (ranKeys.has(key)) continue
        results.push({
          ok: true,
          key,
          label: account.name || `#${account.id}`,
          result: { ok: true, outcome: OUTCOME.ALREADY, message: '今天已签' },
        })
      }

      return mergeAccountResults(id, results, { trigger, dryRun, unit: def.unit, tz: CHECKIN_TZ })
    },

    /** 面板「测试运行」用：跑一次、不记账、返回完整输出 */
    async test({ accountId = '' } = {}) {
      const accounts = await accountsOf()
      const account = accountId
        ? accounts.find((a) => String(a.id) === String(accountId))
        : accounts[0]
      if (accountId && !account) {
        const error = new Error(`账号 ${accountId} 不存在`)
        error.code = 'SCRIPT_ACCOUNT_NOT_FOUND'
        throw error
      }
      const label = account ? (account.name || `#${account.id}`) : ''
      return execute(account || null, { trigger: 'test', label })
    },

    async loginStart() {
      throw Object.assign(
        new Error(`「${def.name}」是本地脚本：请在详情里编辑脚本或环境变量`),
        { code: 'SCRIPT_MANUAL_CONFIG' },
      )
    },
  }
}
