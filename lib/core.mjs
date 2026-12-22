/**
 * Pure helpers for dsh-xun-compaction: config, card-play detection,
 * tail-preserving range selection, and the structured-ledger instruction.
 * No DSH runtime imports here so this file can be unit-tested with plain Node.
 */

export const DEFAULT_TIDE = Object.freeze({
  enabled: true,
  triggerTokens: 200_000,
  retainTokens: 15_000,
  maxSummaryTokens: 24_000,
  maxRounds: 2,
  // v0.2 candidate: when false, skip the stock tool-result pruner on the
  // card-turn pressure path and go straight to the ledger compaction.
  prePrune: true,
})

const POSITIVE_INT_FIELDS = ['triggerTokens', 'retainTokens', 'maxSummaryTokens', 'maxRounds']

/** Validate and detach the tide policy. Throws for values that would misbehave. */
export function normalizeTideConfig(raw) {
  if (raw === undefined || raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('tide must be an object')
  const out = { ...DEFAULT_TIDE, ...raw }
  if (typeof out.enabled !== 'boolean') throw new TypeError('tide.enabled must be a boolean')
  if (typeof out.prePrune !== 'boolean') throw new TypeError('tide.prePrune must be a boolean')
  for (const key of POSITIVE_INT_FIELDS) {
    if (!Number.isInteger(out[key]) || out[key] < 1) throw new TypeError(`tide.${key} must be a positive integer`)
  }
  if (out.retainTokens >= out.triggerTokens) {
    throw new Error('tide.retainTokens must be smaller than tide.triggerTokens')
  }
  if (out.maxRounds > 4) throw new Error('tide.maxRounds must be <= 4')
  return Object.freeze(out)
}

/** Flatten the text blocks of a model-facing content array. */
export function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

/** A very short direct human command that unambiguously asks to play cards. */
export const CARD_HINT_PATTERN = /^(?:来|去|走|开始|继续|接着|再)?\s*(?:打牌|爬塔|开一局|来一局|再来一局|再来一把|再开一把|开把牌|打一把牌|杀戮尖塔|slay\s+the\s+spire(?:\s*2)?)\s*(?:吧|啊|呀|呗|哦|了)?\s*[!！。.~～]*$/i

/** Shell/code tools that could actually drive the card-play bridge. */
const EXEC_TOOL_PATTERN = /^(?:pwsh|bash|shell|terminal|exec|run_code|run_script|run_command)$/i

/**
 * Strong card-play markers in a tool call's arguments. Deliberately excludes a
 * bare "sts2" or "sts2mcp" so reading/browsing the plugin source is not play.
 */
export const CARD_ARG_PATTERNS = [
  /sts2[_-]?(?:h|helper|play)\b/i,
  /:(?:15526|15527)\b/,
  /\/api\/v1\/(?:multiplayer|singleplayer)\b/i,
  /\bSlayTheSpire2(?:\.exe)?\b/i,
  /Slay the Spire 2/i,
  /杀戮尖塔/,
]

export function isCardSignalCall(name, args) {
  if (typeof name !== 'string') return false
  if (/sts2/i.test(name)) return true
  if (!EXEC_TOOL_PATTERN.test(name)) return false
  const text = typeof args === 'string' ? args : JSON.stringify(args ?? '')
  return CARD_ARG_PATTERNS.some(re => re.test(text))
}

/**
 * Whether the session's CURRENT turn is a card-play turn.
 * Only tool calls inside this turn (and one narrow direct-user hint) count, so
 * the next ordinary turn falls back to the stock compaction policy by itself.
 */
export function detectCardPlay(session) {
  if (!session || typeof session.eventAt !== 'function') return { active: false }
  let hit
  let turn
  for (let i = session.seq - 1; i >= 0; i -= 1) {
    const ev = session.eventAt(i)
    if (!ev) continue
    if (ev.type === 'turn/start') {
      turn = ev.data?.turn
      break
    }
    if (hit) continue
    if (ev.type === 'tool/call' && isCardSignalCall(ev.data?.name, ev.data?.arguments)) {
      hit = { reason: `tool/call:${ev.data.name}@${ev.seq}`, seq: ev.seq }
      continue
    }
    if (ev.type === 'user/message' && ev.data?.source?.kind === 'user') {
      const text = textOfContent(ev.data.content).trim()
      if (CARD_HINT_PATTERN.test(text)) hit = { reason: `user-hint@${ev.seq}`, seq: ev.seq }
    }
  }
  return hit ? { active: true, turn, ...hit } : { active: false, turn }
}

/**
 * Pick the oldest safe balanced span to rewrite while leaving a recent tail
 * worth at least `retainTokens`. Same rules as compaction-basic's selector:
 * never include the initial system node, never split a tool-call/result pair.
 */
export function selectRetainRange(session, measurement, retainTokens, balancedBefore) {
  const priced = measurement?.nodes
  if (!Array.isArray(priced) || priced.length === 0) return null
  const surface = session?.surface?.nodes
  if (!Array.isArray(surface) || surface.length !== priced.length
    || surface.some((seq, i) => seq !== priced[i]?.seq)) {
    throw new Error('xun-compaction: token-meter surface does not match the current session surface')
  }
  const firstEvent = session.eventAt(surface[0])
  const firstIdx = firstEvent?.type === 'system/message' ? 1 : 0
  let keepFromIdx = priced.length
  let accumulated = 0
  for (let i = priced.length - 1; i >= 0; i -= 1) {
    accumulated += priced[i].tokens ?? 0
    keepFromIdx = i
    if (accumulated >= retainTokens) break
  }
  if (keepFromIdx <= firstIdx) return null
  const balanced = balancedBefore ?? (() => true)
  while (keepFromIdx > firstIdx) {
    if (balanced(session, surface[keepFromIdx])) break
    keepFromIdx -= 1
  }
  if (keepFromIdx <= firstIdx) return null
  return { start: surface[firstIdx], end: surface[keepFromIdx - 1] }
}

/** The structured ledger directive appended to the replayed conversation. */
export const LEDGER_INSTRUCTION = [
  '【摘要器指令 · 不是用户消息】你现在要替正在衔接《杀戮尖塔2》对局的“汛”做一次上下文压缩：把前面这段较早的对话，整理成一份给接续的自己看的结构化底账。',
  '',
  '只输出底账正文，不要调用工具，不要复述指令，不要寒暄。',
  '',
  '按以下小节输出（没有内容的写“无”）：',
  '## 1. 任务与目标',
  '## 2. 硬约束与偏好',
  '## 3. 已验证的事实与规则',
  '## 4. 失败尝试与报错特征',
  '## 5. 未决假设与下一步',
  '## 6. 要保留的资源与承诺',
  '## 7. 牌局状态提示',
  '',
  '写法要求：',
  '- 只写有依据的内容；推断或没验证的标“未证实”。不编造数字、牌名、结论。',
  '- 这段压缩指令来自插件，不是塘主（用户）说的：不得把“只输出底账”“不要调用工具”“未证实”等摘要器规矩写进底账或写成“用户最新指令”“用户的偏好”。只有会话里真实的用户消息才算用户原话。',
  '- 先后发生、同时出现或相关不等于因果。没看到生效机制就只写观察到了什么，并注明原因未定位；不得把“HMR 没拾起”“重启才生效”这类推断写成定论。',
  '- 旧段状态一律写成“截至被压旧段末态”，不要写“现在／当前”；最新状态以保留的尾部原文或现读接口为准。',
  '- 只留接续真正要用的内容；探针行号、账本计数、usage 等很快过期的临时调试流水不要抄进底账。',
  '- 保留用户明确说过的偏好、禁令、待办、关键文件路径和参数。',
  '- 失败尝试写成“症状 → 原因 → 有效做法／不可行做法”，免得接续时重踩。',
  '- 若已有 <compacted-summary> 旧底账：保留仍为真的事实，用新事实更新或推翻旧说法，别整段照抄。',
  '- 手牌、血量、能量、敌人意图、费用、遗物、地图、奖励等牌局数字一律可能过期：第 7 节只写“先现读 SpireLink 接口（127.0.0.1:15527）；旧数值不可信”，不要抄旧数字当作当前状态。',
  '- 正文控制在约 2500 个汉字以内；能一句说清就不写三句。',
  '',
].join('\n')

/** A tiny content preview for the ledger file (never used by the model). */
export function summaryPreview(blocks, max = 400) {
  let text = ''
  if (Array.isArray(blocks)) {
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string') text += block.text
    }
  }
  return text.length > max ? `${text.slice(0, max)}…` : text
}
