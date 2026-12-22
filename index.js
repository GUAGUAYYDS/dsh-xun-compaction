/**
 * dsh-xun-compaction — 汛的上下文潮汐。
 *
 * Replaces compaction-basic inside the standard preset with a subclass that
 *   - delegates to the stock compaction policy on every non-card turn, and
 *   - on card-play turns proactively condenses an older balanced span into a
 *     structured ledger once the measured context reaches `tide.triggerTokens`,
 *     keeping a recent verbatim tail worth `tide.retainTokens`.
 *
 * The stock automatic listener, durable compaction transaction, lock, surface
 * replacement, retries and overflow recovery are all inherited unchanged.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import { toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { BlockAssembler, LlmError, contentHasImage } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import {
  LEDGER_INSTRUCTION,
  detectCardPlay,
  normalizeTideConfig,
  selectRetainRange,
  summaryPreview,
} from './lib/core.mjs'

const tideSchema = z.object({
  enabled: z.boolean(),
  triggerTokens: z.number().step(1).min(1),
  retainTokens: z.number().step(1).min(0),
  maxSummaryTokens: z.number().step(1).min(1),
  maxRounds: z.number().step(1).min(1),
  // Optional so an older config keeps the validated v0.1 behaviour.
  prePrune: z.boolean().default(true),
})

const numberSchema = z.number()
const nonNegativeIntSchema = z.number().step(1).min(0)
const positiveIntSchema = z.number().step(1).min(1)

/** The base policy is kept at compaction-basic's shipped defaults unless configured. */
export default class XunCompactionEngine extends BasicCompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']

  static Config = z.object({
    // Inherited BasicCompactionConfig fields (all optional, same defaults as stock).
    thresholdRatio: numberSchema,
    headroomTokens: nonNegativeIntSchema,
    retainRatio: numberSchema,
    retainTokens: nonNegativeIntSchema,
    summarizationProvider: z.string(),
    summarizationModel: z.string(),
    maxTokens: positiveIntSchema,
    compactionRetries: nonNegativeIntSchema,
    maxOverflowRetries: nonNegativeIntSchema,
    modelPolicies: z.array(z.any()),
    auto: z.boolean(),
    // Our card-play policy.
    tide: tideSchema,
  })

  constructor(ctx, config = {}) {
    const { tide, ...basic } = config ?? {}
    super(ctx, basic)
    this.tide = normalizeTideConfig(tide)
    this.armedTurn = new WeakMap()
  }

  /** Append one JSON line. Logging must never break a turn. */
  writeLedger(session, record) {
    try {
      const cwd = session?.header?.cwd
      if (typeof cwd !== 'string' || cwd.length === 0) return
      const file = join(cwd, 'tmp', 'xun-compaction', 'ledger.jsonl')
      mkdirSync(dirname(file), { recursive: true })
      appendFileSync(file, `${JSON.stringify({ t: new Date().toISOString(), sessionId: session.id, ...record })}\n`)
    } catch {
      // best-effort diagnostics only
    }
  }

  /**
   * Called by the inherited automatic pre-step listener (and by overflow
   * recovery). Non-card turns take the completely stock path.
   */
  async compactIfNeeded(agent, trigger, signal) {
    if (!this.tide.enabled) return super.compactIfNeeded(agent, trigger, signal)
    const hit = detectCardPlay(agent.session)
    if (!hit.active) return super.compactIfNeeded(agent, trigger, signal)

    // Provider-confirmed overflow keeps the stock maximal balanced reduction.
    if (trigger !== 'pressure') return super.compactIfNeeded(agent, trigger, signal)

    const session = agent.session
    let measured
    try {
      measured = this.ctx.tokenMeter.measure(session)
    } catch {
      measured = undefined
    }
    this.writeLedger(session, {
      kind: 'check',
      turn: hit.turn ?? null,
      reason: hit.reason,
      tokens: measured?.totalTokens ?? null,
      threshold: this.tide.triggerTokens,
      retainTarget: this.tide.retainTokens,
      prePrune: this.tide.prePrune,
    })

    const armedKey = hit.turn ?? 'no-turn'
    if (this.armedTurn.get(session) !== armedKey) {
      this.armedTurn.set(session, armedKey)
      this.writeLedger(session, {
        kind: 'armed',
        turn: hit.turn ?? null,
        reason: hit.reason,
        tokens: measured?.totalTokens ?? null,
        threshold: this.tide.triggerTokens,
        retainTarget: this.tide.retainTokens,
        prePrune: this.tide.prePrune,
      })
    }

    try {
      return await this.tidePressure(agent, signal)
    } catch (error) {
      this.writeLedger(session, {
        kind: 'error',
        message: error instanceof Error ? error.message.slice(0, 800) : String(error).slice(0, 800),
      })
      throw error
    }
  }

  /** Card-turn pressure policy: trigger by absolute measured total, keep a recent tail. */
  async tidePressure(agent, signal) {
    const session = agent.session
    const meter = this.ctx.tokenMeter
    const header = session.requestHeader()
    if (header === undefined) return null
    const target = header.config
    if (typeof target?.provider !== 'string' || target.provider.length === 0
      || typeof target?.model !== 'string' || target.model.length === 0) return null

    const measure = () => meter.measure(session, header)
    let measurement = measure()
    const beforeEverything = measurement.totalTokens
    if (beforeEverything < this.tide.triggerTokens) return null

    // Same optional deterministic pass as the stock backend: only after the
    // threshold already qualified, never on every step.
    // v0.2 candidate (`prePrune: false`): skip that pass on the card-turn
    // pressure path and go straight to the ledger compaction. Evidence from the
    // 2026-12-19 full run: rewriting an old tool result here invalidated the
    // provider prefix cache, so the next main call (or the summary call in the
    // same check) paid a large missing-input bill. Non-card turns and overflow
    // still use the inherited stock path unchanged.
    let prunedChars = 0
    if (this.tide.prePrune) {
      let pruner
      try {
        pruner = this.ctx.get('toolResultPruner')
      } catch {
        pruner = undefined
      }
      if (pruner !== undefined) {
        try {
          const pruned = pruner.pruneSession(session)
          prunedChars = pruned?.charsRemoved ?? 0
        } catch (error) {
          this.writeLedger(session, {
            kind: 'prune-error',
            message: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
          })
        }
        if (prunedChars > 0) measurement = measure()
      }
    }
    if (measurement.totalTokens < this.tide.triggerTokens) {
      if (prunedChars > 0) {
        this.writeLedger(session, {
          kind: 'pruned-only',
          beforeTokens: beforeEverything,
          afterTokens: measurement.totalTokens,
          prunedChars,
        })
      }
      return null
    }

    let lastResult = null
    for (let round = 1; round <= this.tide.maxRounds; round += 1) {
      measurement = measure()
      if (measurement.totalTokens < this.tide.triggerTokens) break
      const beforeTokens = measurement.totalTokens
      const range = selectRetainRange(
        session,
        measurement,
        this.tide.retainTokens,
        toolPairingBalancedBefore,
      )
      if (range === null) {
        this.writeLedger(session, {
          kind: 'no-safe-range',
          beforeTokens,
          prunedChars,
        })
        break
      }

      const result = await this.compactRegion(range.start, range.end, agent, signal)
      lastResult = result
      const afterTokens = measure().totalTokens
      const summaryData = session.eventAt(result.summarySeq)?.data
      let summaryChars = 0
      if (Array.isArray(result.summary)) {
        for (const block of result.summary) {
          if (block?.type === 'text' && typeof block.text === 'string') summaryChars += block.text.length
        }
      }
      this.writeLedger(session, {
        kind: 'compaction',
        round,
        trigger: 'pressure',
        beforeTokens,
        afterTokens,
        savedTokens: beforeTokens - afterTokens,
        threshold: this.tide.triggerTokens,
        retainTarget: this.tide.retainTokens,
        shadowedNodes: result.shadowedSeqs.length,
        shadowedTokenCount: result.shadowedTokenCount,
        summaryChars,
        summaryPreview: summaryPreview(result.summary),
        provider: summaryData?.provider ?? null,
        model: summaryData?.model ?? null,
        maxTokens: summaryData?.maxTokens ?? null,
        usage: summaryData?.usage ?? null,
        prunedChars,
        prePrune: this.tide.prePrune,
        compactionId: result.compactionId ?? null,
      })
      if (afterTokens < this.tide.triggerTokens) break
    }
    return lastResult
  }

  /**
   * Inherited compaction transaction calls this hook. On card turns, use our
   * structured ledger instruction and cap; otherwise return the stock result.
   */
  async summarize(input, agent, signal) {
    if (!this.tide.enabled || !detectCardPlay(agent.session).active) {
      return super.summarize(input, agent, signal)
    }
    return this.summarizeWithLedger(input, agent, signal)
  }

  async resolveLedgerTarget(agent) {
    const complete = (route) => (
      typeof route?.provider === 'string' && route.provider.length > 0
      && typeof route?.model === 'string' && route.model.length > 0
        ? { provider: route.provider, model: route.model }
        : undefined
    )
    if (typeof this.config.summarizationProvider === 'string' && this.config.summarizationProvider.length > 0) {
      return { provider: this.config.summarizationProvider, model: this.config.summarizationModel }
    }
    if (this.answeredRoute !== undefined) {
      try {
        const answered = (await this.answeredRoute).stateOf(agent.session)
        const route = complete(answered)
        if (route !== undefined) return route
      } catch {
        // fall through to the durable request route
      }
    }
    return complete(agent.session.requestHeader()?.config) ?? complete(agent.options)
  }

  /** Reuse the conversation prefix as a warm cache, appending only the ledger directive. */
  async summarizeWithLedger(input, agent, signal) {
    const target = await this.resolveLedgerTarget(agent)
    if (target === undefined) {
      throw new Error('no provider/model available for ledger summarization')
    }
    const assembler = new BlockAssembler()
    const messages = [
      ...input.messages,
      {
        role: 'user',
        content: [{ type: 'text', text: LEDGER_INSTRUCTION }],
      },
    ]
    const maxTokens = this.tide.maxSummaryTokens
    const options = {
      provider: target.provider,
      model: target.model,
      messages,
      toolHistory: agent.session.toolHistory(),
      ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
      maxTokens,
      sessionId: agent.session.id,
      purpose: 'compaction',
      ...(signal === undefined ? {} : { signal }),
    }
    for await (const chunk of this.ctx.llm.stream(options)) assembler.push(chunk)

    const finish = assembler.finish
    if (finish?.kind === 'error' || finish?.kind === 'aborted') {
      throw LlmError.fromFailure(finish.failure)
    }
    if (finish?.kind === 'max-tokens') {
      const error = new Error('xun-compaction: ledger summarization truncated at the token cap (incomplete ledger)')
      error.code = 'MAX_TOKENS'
      throw error
    }
    const rawOutput = assembler.blocks()
    if (contentHasImage(rawOutput)) {
      throw new LlmError('ledger summary cannot contain image output', 'UNSUPPORTED_CONTENT')
    }
    const summary = rawOutput.filter(block => block.type === 'text')
    if (!summary.some(block => block.text.trim().length > 0)) {
      throw new Error('ledger summarization produced no text summary content')
    }
    return {
      summary,
      rawOutput,
      llmStreamCall: true,
      provider: target.provider,
      model: target.model,
      maxTokens,
      ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
    }
  }
}
