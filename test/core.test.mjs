import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CARD_HINT_PATTERN,
  LEDGER_INSTRUCTION,
  detectCardPlay,
  isCardSignalCall,
  normalizeTideConfig,
  selectRetainRange,
  summaryPreview,
  textOfContent,
} from '../lib/core.mjs'

function makeSession(events, surfaceNodes) {
  const stored = events.map((event, index) => ({ seq: index, ...event }))
  return {
    seq: stored.length,
    eventAt: index => stored[index],
    surface: { nodes: surfaceNodes ?? [] },
  }
}

const call = (name, args) => ({ type: 'tool/call', data: { name, arguments: args } })
const turnStart = turn => ({ type: 'turn/start', data: { turn } })
const user = text => ({
  type: 'user/message',
  data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
})

test('tide config fills defaults and validates ratios/bounds', () => {
  const config = normalizeTideConfig(undefined)
  assert.equal(config.enabled, true)
  assert.equal(config.triggerTokens, 200_000)
  assert.equal(config.retainTokens, 15_000)
  assert.equal(config.maxSummaryTokens, 24_000)
  assert.equal(config.maxRounds, 2)
  assert.equal(config.prePrune, true, 'legacy config without the field keeps v0.1 behaviour')
  assert.equal(normalizeTideConfig({ prePrune: false }).prePrune, false)
  assert.throws(() => normalizeTideConfig({ retainTokens: 200_000 }), /smaller/)
  assert.throws(() => normalizeTideConfig({ maxRounds: 9 }), /<= 4/)
  assert.throws(() => normalizeTideConfig({ enabled: 'yes' }), /boolean/)
  assert.throws(() => normalizeTideConfig({ prePrune: 'no' }), /boolean/)
  assert.throws(() => normalizeTideConfig({ triggerTokens: 1.5 }), /positive integer/)
})

test('card signals: real bridge commands count, browsing plugin source does not', () => {
  assert.equal(isCardSignalCall('pwsh', '& $py tmp\\sts2_h.py brief'), true)
  assert.equal(isCardSignalCall('pwsh', 'Invoke-RestMethod http://127.0.0.1:15527/api/v1/multiplayer'), true)
  assert.equal(isCardSignalCall('bash', 'curl -s localhost:15526/api/v1/singleplayer'), true)
  assert.equal(isCardSignalCall('sts2_brief', '{}'), true)
  assert.equal(isCardSignalCall('pwsh', 'Get-ChildItem tmp-sts2mcp\\STS2MCP-main'), false)
  assert.equal(isCardSignalCall('read', '{"file_path":"...\\\\sts2-play\\\\SKILL.md"}'), false)
  assert.equal(isCardSignalCall('grep', 'sts2-play'), false)
})

test('only a very short direct human command counts as a play hint', () => {
  for (const text of ['打牌', '来打牌吧', '继续爬塔！', '再来一局', '开一局', 'Slay the Spire 2']) {
    assert.equal(CARD_HINT_PATTERN.test(text), true, text)
  }
  for (const text of [
    '咱们打完牌这个插件自动压缩上下文的功能就停用了对吧？',
    '打牌时不用手动调 compaction 设置',
    '行吧你先干着吧一会咱俩试试',
    '汛醒了之后先别着急动手',
  ]) {
    assert.equal(CARD_HINT_PATTERN.test(text), false, text)
  }
})

test('detectCardPlay sees only the current turn', () => {
  const events = [
    turnStart(1),
    user('来打牌吧'),
    call('pwsh', '& $py tmp\\sts2_h.py brief'),
    turnStart(2),
    user('把刚才那个聊完再记录一下'),
    { type: 'assistant/message', data: {} },
  ]
  assert.equal(detectCardPlay(makeSession(events)).active, false)
  events.push(call('pwsh', '& $py tmp\\sts2_h.py brief'))
  const hit = detectCardPlay(makeSession(events))
  assert.equal(hit.active, true)
  assert.equal(hit.turn, 2)
  assert.match(hit.reason, /tool\/call:pwsh/)
})

test('user hint activates a card turn before the first tool call', () => {
  const session = makeSession([turnStart(7), user('继续打牌'), { type: 'assistant/message', data: {} }])
  const hit = detectCardPlay(session)
  assert.equal(hit.active, true)
  assert.equal(hit.turn, 7)
  assert.match(hit.reason, /user-hint/)
})

test('selectRetainRange keeps the priced tail and never includes the system head', () => {
  const nodes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  const events = nodes.map((seq) => (
    seq === 0 ? { type: 'system/message', data: {} } : { type: 'user/message', data: {} }
  ))
  const session = makeSession(events, nodes)
  const measurement = { nodes: nodes.map(seq => ({ seq, tokens: 10, heuristicTokens: 10 })) }
  const range = selectRetainRange(session, measurement, 30)
  assert.deepEqual(range, { start: 1, end: 6 })
  assert.deepEqual(selectRetainRange(session, measurement, 0), { start: 1, end: 8 }, 'keeps at least the newest node')
  assert.equal(selectRetainRange(session, measurement, 1000), null)
})

test('selectRetainRange backs the boundary up until it is tool-pair balanced', () => {
  const nodes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  const session = makeSession(nodes.map(() => ({ type: 'user/message', data: {} })), nodes)
  session.eventAt = () => ({ type: 'system/message' }) // node 0 is the system head
  const measurement = { nodes: nodes.map(seq => ({ seq, tokens: 10 })) }
  const balanced = (_session, seq) => seq < 7
  const range = selectRetainRange(session, measurement, 30, balanced)
  assert.deepEqual(range, { start: 1, end: 5 })
})

test('selectRetainRange refuses a mismatched measurement surface', () => {
  const session = makeSession([{ type: 'system/message' }], [0])
  assert.throws(
    () => selectRetainRange(session, { nodes: [{ seq: 99, tokens: 1 }] }, 1),
    /does not match/,
  )
  assert.equal(selectRetainRange(session, { nodes: [{ seq: 0, tokens: 5 }] }, 1), null)
})

test('ledger instruction names every ledger section and forbids stale card numbers', () => {
  for (const heading of [
    '任务与目标', '硬约束与偏好', '已验证的事实与规则', '失败尝试与报错特征',
    '未决假设与下一步', '要保留的资源与承诺', '牌局状态提示',
  ]) assert.ok(LEDGER_INSTRUCTION.includes(heading), heading)
  assert.ok(LEDGER_INSTRUCTION.includes('SpireLink'))
  assert.ok(LEDGER_INSTRUCTION.includes('15527'))
  assert.ok(LEDGER_INSTRUCTION.includes('未证实'))
  assert.ok(LEDGER_INSTRUCTION.includes('不要调用工具'))
  assert.ok(LEDGER_INSTRUCTION.includes('<compacted-summary>'))
  assert.ok(LEDGER_INSTRUCTION.includes('不是塘主（用户）说的'))
  assert.ok(LEDGER_INSTRUCTION.includes('“用户最新指令”'))
  assert.ok(LEDGER_INSTRUCTION.includes('不等于因果'))
  assert.ok(LEDGER_INSTRUCTION.includes('截至被压旧段末态'))
})

test('small helpers flatten text blocks and delimit previews', () => {
  assert.equal(textOfContent([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'ab')
  assert.equal(summaryPreview([{ type: 'text', text: 'abcdef' }], 3), 'abc…')
  assert.equal(summaryPreview([{ type: 'text', text: 'abc' }], 10), 'abc')
})
