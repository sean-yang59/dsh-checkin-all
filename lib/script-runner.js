// lib/script-runner.js — 跑一个本地签到脚本
//
// 约束：
//   - 默认 shell:false：command + args 直接 spawn，不经过 shell，避免配置里一个引号
//     就把命令变成另一件事。只有用户显式打开 shell 才走 shell。
//   - stdin 关闭：签到脚本应该是非交互的；需要 TTY 的登录脚本请先在终端跑通。
//   - 超时先 SIGTERM 整个进程组，5 秒后 SIGKILL，避免脚本里再起子进程后残留。
//   - stdout/stderr 各保留 256KB，完整输出写到 0600 的日志文件（如果给了 logFile）。
//
// 这个文件不读配置、不碰 state，只负责执行，方便单测。

import { spawn } from 'node:child_process'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const MAX_OUTPUT = 256 * 1024
const KILL_GRACE_MS = 5_000

function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

function appendCapped(current, chunk) {
  const next = current + chunk.toString('utf8')
  return next.length > MAX_OUTPUT ? next.slice(next.length - MAX_OUTPUT) : next
}

function killTree(child, signal) {
  if (!child || !child.pid) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } else {
      // detached:true 之后子进程是进程组组长，负 pid 能连它起的子进程一起杀
      process.kill(-child.pid, signal)
    }
  } catch {
    try { child.kill(signal) } catch { /* 已经退出 */ }
  }
}

async function writeLog(logFile, text) {
  if (!logFile) return
  await mkdir(dirname(logFile), { recursive: true, mode: 0o700 })
  await chmod(dirname(logFile), 0o700).catch(() => {})
  await writeFile(logFile, text, { encoding: 'utf8', mode: 0o600 })
  await chmod(logFile, 0o600).catch(() => {})
}

/**
 * @param {object} options
 * @param {string} options.command
 * @param {string[]} [options.args]
 * @param {string} [options.cwd]
 * @param {Record<string,string>} [options.env] 叠加在 process.env 上
 * @param {boolean} [options.shell]
 * @param {number} [options.timeoutMs]
 * @param {string} [options.logFile]
 * @returns {Promise<{code:number|null,signal:string|null,stdout:string,stderr:string,timedOut:boolean,spawnError:Error|null,durationMs:number,timeoutMs:number}>}
 */
export function runScript({
  command,
  args = [],
  cwd,
  env = {},
  shell = false,
  timeoutMs = 120_000,
  logFile = '',
} = {}) {
  const startedAt = Date.now()
  return new Promise((resolve) => {
    let child
    let settled = false
    let timedOut = false
    let spawnError = null
    let stdout = ''
    let stderr = ''
    let timer = null
    let killTimer = null

    const finish = (code, signal) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      const result = {
        code: code === undefined ? null : code,
        signal: signal === undefined ? null : signal,
        stdout: stripAnsi(stdout),
        stderr: stripAnsi(stderr),
        timedOut,
        spawnError,
        durationMs: Date.now() - startedAt,
        timeoutMs,
      }
      const logText = [
        `# dsh-checkin-all script`,
        `command: ${command}`,
        `args: ${JSON.stringify(args)}`,
        `cwd: ${cwd || ''}`,
        `exit: ${result.code} signal: ${result.signal} timedOut: ${result.timedOut}`,
        `durationMs: ${result.durationMs}`,
        '',
        '## stdout',
        result.stdout,
        '',
        '## stderr',
        result.stderr,
        '',
      ].join('\n')
      Promise.resolve(writeLog(logFile, logText))
        .catch(() => {})
        .finally(() => resolve(result))
    }

    try {
      child = spawn(command, args, {
        cwd: cwd || undefined,
        env: { ...process.env, ...env },
        shell: Boolean(shell),
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      spawnError = error
      finish(null, null)
      return
    }

    child.stdout?.on('data', (chunk) => { stdout = appendCapped(stdout, chunk) })
    child.stderr?.on('data', (chunk) => { stderr = appendCapped(stderr, chunk) })
    child.on('error', (error) => {
      spawnError = error
      finish(null, null)
    })
    child.on('close', (code, signal) => finish(code, signal))

    timer = setTimeout(() => {
      timedOut = true
      killTree(child, 'SIGTERM')
      killTimer = setTimeout(() => killTree(child, 'SIGKILL'), KILL_GRACE_MS)
      killTimer.unref?.()
    }, Math.max(1, timeoutMs))
    timer.unref?.()
  })
}
