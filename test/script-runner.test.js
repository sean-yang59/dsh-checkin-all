// test/script-runner.test.js — 跑本地命令：cwd / env / 超时杀进程组 / 日志权限

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runScript } from '../lib/script-runner.js'

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'dca-script-'))
}

test('跑命令：拿到 stdout、退出码、cwd 与叠加的环境变量', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const result = await runScript({
    command: process.execPath,
    args: ['-e', 'console.log(process.cwd()); console.log(process.env.DCA_TEST_FLAG)'],
    cwd: dir,
    env: { DCA_TEST_FLAG: 'hello-env' },
    timeoutMs: 10_000,
  })
  assert.equal(result.code, 0)
  assert.equal(result.timedOut, false)
  assert.equal(result.spawnError, null)
  const lines = result.stdout.trim().split('\n')
  assert.equal(lines[0], await realpath(dir))
  assert.equal(lines[1], 'hello-env')
})

test('命令不存在：spawnError，不抛异常', async () => {
  const result = await runScript({ command: '/definitely/not/a/command', timeoutMs: 5_000 })
  assert.equal(result.code, null)
  assert.equal(result.spawnError?.code, 'ENOENT')
})

test('超时会杀掉整个进程组（连子进程一起）', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const pidFile = join(dir, 'child.pid')
  const scriptFile = join(dir, 'spawner.cjs')
  await writeFile(scriptFile, `
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
fs.writeFileSync(process.argv[2], String(child.pid))
setTimeout(() => {}, 60000)
`, 'utf8')

  const result = await runScript({
    command: process.execPath,
    args: [scriptFile, pidFile],
    timeoutMs: 600,
  })
  assert.equal(result.timedOut, true)

  const childPid = Number((await readFile(pidFile, 'utf8')).trim())
  assert.ok(childPid > 0)
  // SIGTERM 之后给一点时间让内核回收
  await new Promise(r => setTimeout(r, 500))
  let alive = true
  try {
    process.kill(childPid, 0)
  } catch (error) {
    alive = error.code !== 'ESRCH'
  }
  assert.equal(alive, false, `子进程 ${childPid} 还活着：进程组没被杀掉`)
})

test('输出写日志文件，权限是 0600', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const logFile = join(dir, 'logs', 'script', 'run.log')
  const result = await runScript({
    command: process.execPath,
    args: ['-e', 'console.log("hello-log")'],
    timeoutMs: 10_000,
    logFile,
  })
  assert.equal(result.code, 0)
  const text = await readFile(logFile, 'utf8')
  assert.match(text, /hello-log/)
  const mode = (await stat(logFile)).mode & 0o777
  assert.equal(mode, 0o600)
})

test('路径里带空格的参数不会经过 shell 被拆开', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const result = await runScript({
    command: process.execPath,
    args: ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', 'a b', '$HOME', '*'],
    timeoutMs: 10_000,
  })
  assert.deepEqual(JSON.parse(result.stdout.trim()), ['a b', '$HOME', '*'])
})

test('shell:true 时才交给 shell（用于用户明确要的管道/重定向）', async () => {
  const result = await runScript({ command: 'echo dca-shell-ok | tr a-z A-Z', shell: true, timeoutMs: 10_000 })
  assert.equal(result.code, 0)
  assert.match(result.stdout, /DCA-SHELL-OK/)
})

test('日志目录权限收紧（不会把凭据目录暴露成 755）', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await chmod(dir, 0o755)
  const logFile = join(dir, 'logs', 'x.log')
  await runScript({ command: process.execPath, args: ['-e', '0'], timeoutMs: 10_000, logFile })
  const mode = (await stat(join(dir, 'logs'))).mode & 0o777
  assert.equal(mode, 0o700)
})
