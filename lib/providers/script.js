// lib/providers/script.js — 用户自定义「本地脚本」签到服务
//
// 和 custom.js 实现同一套 provider 契约，所以调度器、面板、AI 工具都不用特殊处理。
// 区别只有 run()：不请求 HTTP，而是跑本地命令。
//
// 安全边界：
//   - 命令、参数、cwd、env 只从本地 custom-services.json（0600）读；面板的
//     /script/test 只接受已保存的 id，不接受请求体里的 command/args。
//   - 默认 shell:false；只有配置里显式 shell:true 才交给 shell。
//   - 每个账号串行跑（同 IP / 同账号不并发），stdout/stderr 截断后写 0600 日志。

import { join } from 'node:path'
import { listAccounts } from '../checkin-secrets.js'
import { pluginHome } from '../paths.js'
import { judgeScript } from '../script-judge.js'
import { runScript } from '../script-runner.js'
import { CHECKIN_TZ, beijingDayKey } from '../tz.js'
import { OUTCOME } from './base.js'

function safeName(value) {
  return String(value || 'script').replace(/[^\w.-]/g, '_').slice(0, 64)
}

function accountEnv(account) {
  if (!account || typeof account !== 'object') return {}
  return account.env && typeof account.env === 'object' ? account.env : {}
}

function accountArgs(account) {
  if (!account || !Array.isArray(account.args)) return []
  return account.args.map(String)
}

export function createScriptProvider(def, { log = () => {}, env = process.env } = {}) {
  const id = def.id
  const script = def.script || {}
  const judge = def.judge || {}
  const timeoutMs = Number(script.timeoutMs) || 120_000

  const accountsOf = () => listAccounts(id, env)

  const execute = async (account, { trigger = 'manual', label = '' } = {}) => {
    const prefix = label ? `${label}：` : ''
    const args = [...(script.args || []), ...accountArgs(account)]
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
      env: { ...(script.env || {}), ...accountEnv(account), ...extraEnv },
      shell: script.shell === true,
      timeoutMs,
      logFile,
    })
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
      const accounts = await accountsOf()
      if (!accounts.length) {
        const r = await execute(null, { trigger: dryRun ? 'dry-run' : trigger })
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

      const results = []
      for (const account of accounts) {
        const label = account.name || `#${account.id}`
        try {
          results.push({ ok: true, key: `s:${account.id}`, label, result: await execute(account, { trigger, label }) })
        } catch (error) {
          results.push({ ok: false, key: `s:${account.id}`, label, error: error.message })
        }
      }

      const { mergeAccountResults } = await import('./base.js')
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
