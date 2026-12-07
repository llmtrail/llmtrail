import type { LlmtrailOptions, PricingTable, SemconvProfile } from '@llmtrail/core'

/** Shape of `cds.requires.llmtrail`. */
export interface CapLlmtrailConfig {
  /** Patch `OrchestrationClient` from `@sap-ai-sdk/orchestration` at startup. Default true. */
  autoInstrument?: boolean
  /** Record message content (Opt-In, personal data!). Default false. */
  captureContent?: boolean
  /** Module path (relative to the app root) exporting a redaction function. */
  redact?: string
  pricing?: PricingTable
  providerName?: string
  /** `v1.41.0` (default) or `genai-0.1`. */
  semconv?: SemconvProfile
  /** Add `cap.user.hash` to spans. Default true. */
  userHash?: boolean
  /** Secret salt for `cap.user.hash`. Default: env LLMTRAIL_USER_HASH_SALT or none. */
  userHashSalt?: string
}

export function isDisabled(): boolean {
  const v = process.env.LLMTRAIL_DISABLED
  return !!v && v !== 'false' && v !== '0'
}

export function toCoreOptions(c: CapLlmtrailConfig): LlmtrailOptions {
  const o: LlmtrailOptions = {}
  if (c.captureContent !== undefined) o.captureContent = c.captureContent === true
  if (c.pricing && typeof c.pricing === 'object') o.pricing = c.pricing
  if (c.providerName) o.providerName = c.providerName
  if (c.semconv) o.semconv = c.semconv
  return o
}
