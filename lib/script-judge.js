// lib/script-judge.js — 把「脚本跑完的输出」判定成签到结果
//
// 自定义脚本的判定顺序（从高到低）：
//   1. 启动失败 / 超时        → failed
//   2. needsLoginMatch 命中   → needs_login（重试没用，等用户处理）
//   3. alreadyMatch 命中      → already_claimed（先于退出码：很多脚本「今天已签」会返回 1）
//   4. failureMatch 命中      → failed
//   5. 退出码不等于配置值      → failed
//   6. 配了 successMatch 但没命中 → failed
//   7. 其余                  → claimed，pointsMatch 第一个捕获组是积分
//
// 只做纯函数判定，不跑进程、不读文件，方便单测。

import { OUTCOME } from './providers/base.js'

function toRegExp(source) {
  if (!source) return null
  try {
    return source instanceof RegExp ? source : new RegExp(String(source), 'i')
  } catch {
    return null
  }
}

function firstMatchLine(text, re) {
  if (!re) return ''
  for (const line of String(text || '').split(/\r?\n/)) {
    if (re.test(line)) return line.trim()
  }
  return ''
}

function lastMeaningfulLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.length ? lines[lines.length - 1] : ''
}

function clip(text, max = 240) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/**
 * @param {object} judge 定义里的 judge 配置
 * @param {object} exec  runScript 的返回
 * @returns {{ok:boolean,outcome:string,points:number,message:string}}
 */
export function judgeScript(judge = {}, exec = {}) {
  const j = judge && typeof judge === 'object' ? judge : {}
  const output = `${exec.stdout || ''}\n${exec.stderr || ''}`

  if (exec.spawnError) {
    const msg = exec.spawnError.code === 'ENOENT'
      ? '找不到命令，检查 command 和 PATH'
      : `无法启动：${exec.spawnError.message || exec.spawnError}`
    return { ok: false, outcome: OUTCOME.FAILED, points: 0, message: msg }
  }

  if (exec.timedOut) {
    return {
      ok: false,
      outcome: OUTCOME.FAILED,
      points: 0,
      message: `执行超时${exec.timeoutMs ? `（${Math.round(exec.timeoutMs / 1000)} 秒）` : ''}`,
    }
  }

  // 没有退出码 / 被信号杀掉：不能当成 0（Number(null) === 0 会把崩溃判成成功）
  if (exec.signal || exec.code === null || exec.code === undefined) {
    return {
      ok: false,
      outcome: OUTCOME.FAILED,
      points: 0,
      message: exec.signal ? `进程被信号 ${exec.signal} 终止` : '进程没有正常退出（没有退出码）',
    }
  }

  const needsLogin = firstMatchLine(output, toRegExp(j.needsLoginMatch))
  if (needsLogin) {
    return { ok: false, outcome: OUTCOME.NEEDS_LOGIN, points: 0, message: clip(needsLogin) }
  }

  const already = firstMatchLine(output, toRegExp(j.alreadyMatch))
  if (already) {
    return { ok: true, outcome: OUTCOME.ALREADY, points: 0, message: clip(already) }
  }

  const failure = firstMatchLine(output, toRegExp(j.failureMatch))
  if (failure) {
    return { ok: false, outcome: OUTCOME.FAILED, points: 0, message: clip(failure) }
  }

  const wantCode = Number.isInteger(j.exitCode) ? j.exitCode : 0
  if (Number(exec.code) !== wantCode) {
    const detail = lastMeaningfulLine(output)
    return {
      ok: false,
      outcome: OUTCOME.FAILED,
      points: 0,
      message: clip(`退出码 ${exec.code === null || exec.code === undefined ? '—' : exec.code}${detail ? `：${detail}` : ''}`),
    }
  }

  const success = toRegExp(j.successMatch)
  const successLine = firstMatchLine(output, success)
  if (success && !successLine) {
    return {
      ok: false,
      outcome: OUTCOME.FAILED,
      points: 0,
      message: clip(`退出码 0，但输出没有匹配「${j.successMatch}」`),
    }
  }

  let points = 0
  const pointsRe = toRegExp(j.pointsMatch)
  if (pointsRe) {
    const m = output.match(pointsRe)
    // 有捕获组就取第一组；没有就从整段匹配里扒第一个数字（用户常直接写 "\d+分"）
    const raw = m ? String(m[1] !== undefined ? m[1] : m[0]) : ''
    const digits = raw.match(/\d+/)
    points = digits ? Number(digits[0]) || 0 : 0
  }

  return {
    ok: true,
    outcome: OUTCOME.CLAIMED,
    points,
    message: clip(successLine || lastMeaningfulLine(output) || '脚本执行成功'),
  }
}
