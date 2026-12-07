import {
  context as otelContext,
  createContextKey,
  diag,
  INVALID_SPAN_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Span,
} from '@opentelemetry/api'
import { getConfig, type GenAiMessage, type ResolvedConfig } from './config.js'
import { computeCost } from './cost.js'
import { getGenAi01Instruments, getLegacyInstruments, getTracer } from './instruments.js'
import {
  ATTR_ERROR_TYPE,
  ATTR_GEN_AI_INPUT_MESSAGES,
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_OUTPUT_MESSAGES,
  ATTR_GEN_AI_PROVIDER_NAME,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_REQUEST_STREAM,
  ATTR_GEN_AI_RESPONSE_FINISH_REASONS,
  ATTR_GEN_AI_RESPONSE_ID,
  ATTR_GEN_AI_RESPONSE_MODEL,
  ATTR_GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  ATTR_GEN_AI_TOKEN_MODALITY,
  ATTR_GEN_AI_TOKEN_TYPE,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_LLMTRAIL_COST,
  ATTR_LLMTRAIL_COST_CURRENCY,
  ERROR_TYPE_VALUE_OTHER,
  GEN_AI_OPERATION_NAME_VALUE_CHAT,
  GEN_AI_TOKEN_MODALITY_VALUE_UNKNOWN,
  GEN_AI_TOKEN_TYPE_VALUE_INPUT,
  GEN_AI_TOKEN_TYPE_VALUE_OUTPUT,
  SEMCONV_GENAI_0_1,
} from './semconv.js'

export interface LlmCallStart {
  /** `gen_ai.operation.name`. Default `chat`. */
  operation?: string
  requestModel?: string
  stream?: boolean
  /** Only called when `captureContent` is enabled. */
  inputMessages?: () => GenAiMessage[] | undefined
  /** Parent context. Default: the active context. */
  parent?: Context
  /** Overrides the global provider name. */
  providerName?: string
}

export interface LlmCallResult {
  responseModel?: string
  responseId?: string
  finishReasons?: string[]
  /** Only set when the provider reported it. Never guessed. */
  inputTokens?: number
  outputTokens?: number
  /**
   * Only called when `captureContent` is enabled. Used if the start did not set input
   * messages (e.g. when the rendered prompt is only known from the response).
   */
  inputMessages?: () => GenAiMessage[] | undefined
  /** Only called when `captureContent` is enabled. */
  outputMessages?: () => GenAiMessage[] | undefined
}

const IN_CALL = createContextKey('llmtrail.inside-llm-call')

/** True when the context is already inside an llmtrail LLM call (used to avoid double spans). */
export function isInsideLlmCall(ctx: Context = otelContext.active()): boolean {
  return ctx.getValue(IN_CALL) === true
}

/** Run `fn` and swallow (but log) any error: telemetry must never break the call. */
function safe<T>(what: string, fn: () => T): T | undefined {
  try {
    return fn()
  } catch (e) {
    diag.debug(`llmtrail: ${what} failed`, e)
    return undefined
  }
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0

/** `error.type`: HTTP status if the error carries one, else the error class name, else `_OTHER`. */
export function errorType(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as any
    const status = e.response?.status ?? e.cause?.response?.status ?? e.status ?? e.statusCode
    if (typeof status === 'number' && status >= 400) return String(status)
    if (typeof e.name === 'string' && e.name) return e.name
    const ctor = e.constructor?.name
    if (typeof ctor === 'string' && ctor && ctor !== 'Object') return ctor
  }
  return ERROR_TYPE_VALUE_OTHER
}

function serializeMessages(
  cfg: ResolvedConfig,
  kind: 'input' | 'output',
  get: (() => GenAiMessage[] | undefined) | undefined,
): string | undefined {
  if (!cfg.captureContent || !get) return undefined
  let messages = get()
  if (!messages || messages.length === 0) return undefined
  if (cfg.redact) {
    // A failing redactor must drop the content, never leak it unredacted.
    try {
      messages = cfg.redact(structuredClone(messages), kind) ?? undefined
    } catch (e) {
      diag.warn('llmtrail: redact hook threw, message content dropped', e)
      return undefined
    }
    if (!messages) return undefined
  }
  return JSON.stringify(messages)
}

/**
 * One LLM call: a CLIENT span plus the metrics recorded when it ends.
 * Every method is safe to call in any order and any number of times; none of them throws.
 */
export class LlmCall {
  readonly span: Span
  private readonly parent: Context
  private readonly cfg: ResolvedConfig
  private readonly startTime = performance.now()
  private readonly operation: string
  private readonly provider: string
  private readonly requestModel?: string
  private readonly ctxMetricAttributes: Attributes
  private firstChunkAt?: number
  private ended = false
  private hasInput = false

  private constructor(start: LlmCallStart) {
    this.cfg = getConfig()
    this.parent = start.parent ?? otelContext.active()
    this.operation = start.operation || GEN_AI_OPERATION_NAME_VALUE_CHAT
    this.provider = start.providerName || this.cfg.providerName
    this.requestModel = start.requestModel || undefined

    const app = safe('context provider', () => this.cfg.contextProvider?.()) ?? {}
    this.ctxMetricAttributes = { ...(app.metricAttributes ?? {}) }

    const attributes: Attributes = {
      ...(app.attributes ?? {}),
      [ATTR_GEN_AI_OPERATION_NAME]: this.operation,
      [ATTR_GEN_AI_PROVIDER_NAME]: this.provider,
    }
    if (this.requestModel) attributes[ATTR_GEN_AI_REQUEST_MODEL] = this.requestModel
    if (start.stream) attributes[ATTR_GEN_AI_REQUEST_STREAM] = true

    const name = this.requestModel ? `${this.operation} ${this.requestModel}` : this.operation
    this.span =
      safe('start span', () => getTracer().startSpan(name, { kind: SpanKind.CLIENT, attributes }, this.parent)) ??
      trace.wrapSpanContext(INVALID_SPAN_CONTEXT)

    safe('input messages', () => {
      const s = serializeMessages(this.cfg, 'input', start.inputMessages)
      if (s) {
        this.span.setAttribute(ATTR_GEN_AI_INPUT_MESSAGES, s)
        this.hasInput = true
      }
    })
  }

  /** Start a call. Never throws: on internal failure a non-recording span is used. */
  static start(start: LlmCallStart = {}): LlmCall {
    return new LlmCall(start)
  }

  /** Context with this span active: run the real call inside it so HTTP spans nest below. */
  get context(): Context {
    return trace.setSpan(this.parent, this.span).setValue(IN_CALL, true)
  }

  /** Mark the arrival of the first streamed chunk. */
  firstChunk(): void {
    if (this.firstChunkAt === undefined) this.firstChunkAt = performance.now()
  }

  end(result: LlmCallResult = {}): void {
    this.finish(result, undefined)
  }

  fail(error: unknown, partial: LlmCallResult = {}): void {
    this.finish(partial, error ?? new Error('unknown error'))
  }

  private finish(result: LlmCallResult, error: unknown): void {
    if (this.ended) return
    this.ended = true
    const durationS = (performance.now() - this.startTime) / 1000
    const span = this.span

    const responseModel = result.responseModel || undefined
    const input = isCount(result.inputTokens) ? result.inputTokens : undefined
    const output = isCount(result.outputTokens) ? result.outputTokens : undefined
    const errType = error !== undefined ? safe('error type', () => errorType(error)) ?? ERROR_TYPE_VALUE_OTHER : undefined
    const cost = safe('cost', () =>
      computeCost(this.cfg.pricing, [responseModel, this.requestModel], { inputTokens: input, outputTokens: output }),
    )

    safe('span attributes', () => {
      if (responseModel) span.setAttribute(ATTR_GEN_AI_RESPONSE_MODEL, responseModel)
      if (result.responseId) span.setAttribute(ATTR_GEN_AI_RESPONSE_ID, result.responseId)
      const reasons = (result.finishReasons ?? []).filter((r): r is string => typeof r === 'string' && r !== '')
      if (reasons.length) span.setAttribute(ATTR_GEN_AI_RESPONSE_FINISH_REASONS, reasons)
      if (input !== undefined) span.setAttribute(ATTR_GEN_AI_USAGE_INPUT_TOKENS, input)
      if (output !== undefined) span.setAttribute(ATTR_GEN_AI_USAGE_OUTPUT_TOKENS, output)
      if (this.firstChunkAt !== undefined) {
        span.setAttribute(ATTR_GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK, (this.firstChunkAt - this.startTime) / 1000)
      }
      if (cost) {
        span.setAttribute(ATTR_LLMTRAIL_COST, cost.amount)
        span.setAttribute(ATTR_LLMTRAIL_COST_CURRENCY, cost.currency)
      }
      if (!this.hasInput) {
        const inp = serializeMessages(this.cfg, 'input', result.inputMessages)
        if (inp) span.setAttribute(ATTR_GEN_AI_INPUT_MESSAGES, inp)
      }
      const out = serializeMessages(this.cfg, 'output', result.outputMessages)
      if (out) span.setAttribute(ATTR_GEN_AI_OUTPUT_MESSAGES, out)
    })

    if (error !== undefined) {
      safe('span error', () => {
        span.setAttribute(ATTR_ERROR_TYPE, errType!)
        if (error instanceof Error) span.recordException(error)
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) })
      })
    }
    safe('span end', () => span.end())

    safe('metrics', () => this.recordMetrics(durationS, responseModel, input, output, errType, cost))
  }

  private recordMetrics(
    durationS: number,
    responseModel: string | undefined,
    input: number | undefined,
    output: number | undefined,
    errType: string | undefined,
    cost: { amount: number; currency: string } | undefined,
  ): void {
    // Low cardinality only: never the user, the event or anything request-specific.
    const attrs: Attributes = {
      ...this.ctxMetricAttributes,
      [ATTR_GEN_AI_OPERATION_NAME]: this.operation,
      [ATTR_GEN_AI_PROVIDER_NAME]: this.provider,
    }
    if (this.requestModel) attrs[ATTR_GEN_AI_REQUEST_MODEL] = this.requestModel
    if (responseModel) attrs[ATTR_GEN_AI_RESPONSE_MODEL] = responseModel
    const durationAttrs = errType ? { ...attrs, [ATTR_ERROR_TYPE]: errType } : attrs

    if (this.cfg.semconv === SEMCONV_GENAI_0_1) {
      const i = getGenAi01Instruments()
      i.duration.record(durationS, durationAttrs)
      const tok = { ...attrs, [ATTR_GEN_AI_TOKEN_MODALITY]: GEN_AI_TOKEN_MODALITY_VALUE_UNKNOWN }
      // Counters: "each measurement MUST be a known, strictly positive" contribution.
      if (input) i.inputTokens.add(input, tok)
      if (output) i.outputTokens.add(output, tok)
      if (input !== undefined) i.operationInputTokens.record(input, attrs)
      if (output !== undefined) i.operationOutputTokens.record(output, attrs)
      if (cost) i.cost.add(cost.amount, { ...attrs, [ATTR_LLMTRAIL_COST_CURRENCY]: cost.currency })
    } else {
      const i = getLegacyInstruments()
      i.duration.record(durationS, durationAttrs)
      if (input !== undefined) i.tokenUsage.record(input, { ...attrs, [ATTR_GEN_AI_TOKEN_TYPE]: GEN_AI_TOKEN_TYPE_VALUE_INPUT })
      if (output !== undefined) i.tokenUsage.record(output, { ...attrs, [ATTR_GEN_AI_TOKEN_TYPE]: GEN_AI_TOKEN_TYPE_VALUE_OUTPUT })
      if (cost) i.cost.add(cost.amount, { ...attrs, [ATTR_LLMTRAIL_COST_CURRENCY]: cost.currency })
    }
  }
}
