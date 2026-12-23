// test/script-judge.test.js — 本地脚本输出判定（纯函数）
//
// 判定顺序是这个功能的契约：先看「跑起来没有」，再看用户自己写的正则，
// 最后才轮到退出码。顺序错了会把「今天已签」判成失败，或者把超时当成成功。

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { judgeScript } from '../lib/script-judge.js'
import { OUTCOME } from '../lib/providers/base.js'

const ok = (stdout = '', extra = {}) => ({ code: 0, stdout, stderr: '', timedOut: false, spawnError: null, ...extra })

test('退出码 0 + 配置的成功正则：claimed，积分取第一个捕获组', () => {
  const r = judgeScript({ successMatch: '签到成功', pointsMatch: '\\+\\s*(\\d+)' }, ok('签到成功，获得 +15 积分'))
  assert.equal(r.ok, true)
  assert.equal(r.outcome, OUTCOME.CLAIMED)
  assert.equal(r.points, 15)
})

test('启动失败（ENOENT）优先于一切：failed，并给一句人话', () => {
  const error = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
  const r = judgeScript({ successMatch: '签到成功' }, { code: null, stdout: '签到成功', stderr: '', spawnError: error })
  assert.equal(r.outcome, OUTCOME.FAILED)
  assert.match(r.message, /找不到命令/)
})

test('超时优先于自定义正则：failed', () => {
  const r = judgeScript({ successMatch: '签到成功' }, ok('签到成功', { timedOut: true, timeoutMs: 30_000 }))
  assert.equal(r.outcome, OUTCOME.FAILED)
  assert.match(r.message, /超时/)
})

test('needsLoginMatch 先于 alreadyMatch / 退出码', () => {
  const r = judgeScript(
    { needsLoginMatch: '登录.*过期', alreadyMatch: '今天已签', successMatch: '签到成功' },
    ok('登录已过期，今天已签'),
  )
  assert.equal(r.outcome, OUTCOME.NEEDS_LOGIN)
})

test('alreadyMatch 先于退出码：很多脚本「今天已签」会返回 1', () => {
  const r = judgeScript({ alreadyMatch: '今天已签|already' }, ok('今天已签', { code: 1 }))
  assert.equal(r.ok, true)
  assert.equal(r.outcome, OUTCOME.ALREADY)
})

test('failureMatch 先于成功判定', () => {
  const r = judgeScript({ failureMatch: '签到失败', successMatch: '签到成功' }, ok('签到失败：服务端错误'))
  assert.equal(r.outcome, OUTCOME.FAILED)
  assert.match(r.message, /签到失败/)
})

test('退出码不等于配置值时 failed，并带上最后一行输出', () => {
  const r = judgeScript({ exitCode: 0 }, ok('boom\n最大重试次数已用完', { code: 3 }))
  assert.equal(r.outcome, OUTCOME.FAILED)
  assert.match(r.message, /退出码 3/)
  assert.match(r.message, /最大重试次数已用完/)
})

test('配了 successMatch 却没命中：failed（没证据不算成功）', () => {
  const r = judgeScript({ successMatch: '签到成功' }, ok('something else'))
  assert.equal(r.outcome, OUTCOME.FAILED)
})

test('没有任何正则、退出码 0：claimed，消息取最后一行', () => {
  const r = judgeScript({}, ok('done\n今天签到完成'))
  assert.equal(r.outcome, OUTCOME.CLAIMED)
  assert.equal(r.points, 0)
  assert.match(r.message, /今天签到完成/)
})

test('没有捕获组的 pointsMatch：取整段匹配里的数字', () => {
  const r = judgeScript({ pointsMatch: '\\d+分' }, ok('获得 12分'))
  assert.equal(r.outcome, OUTCOME.CLAIMED)
  assert.equal(r.points, 12)
})

test('非法正则不影响判定（忽略该条规则）', () => {
  const r = judgeScript({ successMatch: '[' }, ok('ok'))
  assert.equal(r.outcome, OUTCOME.CLAIMED)
})

test('退出码是 null（进程没正常退出）判 failed，不能当成 0', () => {
  const r = judgeScript({ successMatch: '签到成功' }, { code: null, stdout: '签到成功', stderr: '', timedOut: false, spawnError: null })
  assert.equal(r.ok, false)
  assert.equal(r.outcome, OUTCOME.FAILED)
})

test('被信号杀掉（signal 非空）判 failed', () => {
  const r = judgeScript({ successMatch: '签到成功' }, { code: null, signal: 'SIGKILL', stdout: '签到成功', stderr: '', timedOut: false, spawnError: null })
  assert.equal(r.outcome, OUTCOME.FAILED)
  assert.match(r.message, /SIGKILL/)
})

test('stderr 也参与匹配（脚本常把错误写 stderr）', () => {
  const r = judgeScript({ failureMatch: 'ECONNREFUSED' }, { code: 0, stdout: '', stderr: 'Error: ECONNREFUSED', timedOut: false, spawnError: null })
  assert.equal(r.outcome, OUTCOME.FAILED)
})
