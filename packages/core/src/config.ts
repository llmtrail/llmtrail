import type { Attributes } from '@opentelemetry/api'
import { GEN_AI_PROVIDER_NAME_VALUE_SAP_AI_CORE, SEMCONV_GENAI_0_1, SEMCONV_LEGACY, type SemconvProfile } from './semconv.js'

/** Price of a model, `input`/`output` are the price for `per` tokens. */
export interface ModelPrice {
  input: number
  output: number
  /** Number of tokens the prices refer to. Default 1 000 000. */
  per?: number
  /** ISO 4217 code. Default `USD`. */
  currency?: string
}

/** Model name (or name prefix) → price. */
export type PricingTable = Record<string, ModelPrice>

/** A message in the format of the GenAI conventions (`gen_ai.input.messages`). */
export interface GenAiMessage {
  role: string
  parts: Array<Record<string, unknown> & { type: string }>
  finish_reason?: string
  [key: string]: unknown
}

/**
 * Hook applied to messages before they are recorded.
 * Return the (possibly modified) messages, or `undefined`/`null` to drop them.
 */
export type Redactor = (messages: GenAiMessage[], kind: 'input' | 'output') => GenAiMessage[] | undefined | null

/**
 * Application context provided by a framework adapter.
 * `attributes` go on spans; `metricAttributes` go on metrics and MUST be low-cardinality.
 */
export interface AppContext {
  attributes?: Attributes
  metricAttributes?: Attributes
}
export type ContextProvider = () => AppContext | undefined

export interface LlmtrailOptions {
  /** Record `gen_ai.input.messages` / `gen_ai.output.messages`. Default `false`. */
  captureContent?: boolean
  /** Hook to redact message content. Only used when `captureContent` is true. */
  redact?: Redactor
  /** Prices per model, used for `llmtrail.cost`. */
  pricing?: PricingTable
  /** `gen_ai.provider.name`. Default `sap.ai_core`. */
  providerName?: string
  /** Which semantic-convention profile to use for metrics. Default `v1.41.0`. */
  semconv?: SemconvProfile
  /** Adds application context (tenant, service…) to spans and metrics. */
  contextProvider?: ContextProvider
}

export interface ResolvedConfig {
  captureContent: boolean
  redact?: Redactor
  pricing: PricingTable
  providerName: string
  semconv: SemconvProfile
  contextProvider?: ContextProvider
}

const DEFAULTS: ResolvedConfig = {
  captureContent: false,
  pricing: {},
  providerName: GEN_AI_PROVIDER_NAME_VALUE_SAP_AI_CORE,
  semconv: SEMCONV_LEGACY,
}

// Kept on globalThis so that two copies of @llmtrail/core in one process share one config.
const KEY = Symbol.for('llmtrail.config')
type Global = { [KEY]?: ResolvedConfig }

export function getConfig(): ResolvedConfig {
  return (globalThis as Global)[KEY] ?? DEFAULTS
}

/** Set global options. Options not given keep their current value. */
export function configure(options: LlmtrailOptions = {}): ResolvedConfig {
  const current = getConfig()
  const next: ResolvedConfig = { ...current }
  if (options.captureContent !== undefined) next.captureContent = options.captureContent === true
  if (options.redact !== undefined) next.redact = typeof options.redact === 'function' ? options.redact : undefined
  if (options.pricing !== undefined) next.pricing = { ...(options.pricing ?? {}) }
  if (options.providerName) next.providerName = String(options.providerName)
  if (options.semconv !== undefined) {
    next.semconv = options.semconv === SEMCONV_GENAI_0_1 ? SEMCONV_GENAI_0_1 : SEMCONV_LEGACY
  }
  if (options.contextProvider !== undefined) {
    next.contextProvider = typeof options.contextProvider === 'function' ? options.contextProvider : undefined
  }
  ;(globalThis as Global)[KEY] = next
  return next
}

/** Restore defaults (mainly for tests). */
export function resetConfig(): void {
  delete (globalThis as Global)[KEY]
}
