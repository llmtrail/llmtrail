/**
 * Every telemetry name emitted by llmtrail lives in this file.
 *
 * The OpenTelemetry GenAI semantic conventions are in **Development** status and
 * change between releases. Following the advice of `@opentelemetry/semantic-conventions`
 * for incubating conventions, names are copied here instead of being imported at runtime.
 *
 * Sources (checked 2026-12-07):
 *
 * - `SEMCONV_LEGACY` — OpenTelemetry semantic conventions **v1.41.0**
 *   (docs/gen-ai/gen-ai-spans.md and gen-ai-metrics.md). That is the last release in which
 *   the GenAI conventions were maintained in the main repository; from v1.42.0 on, the
 *   GenAI docs there say "Moved". These names are still exported by the JS package
 *   `@opentelemetry/semantic-conventions@1.45.0` (incubating entry point) and are what most
 *   backends and dashboards expect today. **Default.**
 *
 * - `SEMCONV_GENAI_0_1` — `open-telemetry/semantic-conventions-genai` **v0.1.0**
 *   (released 2026-11-21; docs/gen-ai/client-inference.md and gen-ai-token-metrics.md).
 *   The span attributes are the same; the client metrics were renamed.
 *   Opt-in with `semconv: 'genai-0.1'`.
 */

/** Version labels, also used as config values. */
export const SEMCONV_LEGACY = 'v1.41.0' as const
export const SEMCONV_GENAI_0_1 = 'genai-0.1' as const
export type SemconvProfile = typeof SEMCONV_LEGACY | typeof SEMCONV_GENAI_0_1

// ---------------------------------------------------------------------------
// Span attributes (identical in both profiles)
// ---------------------------------------------------------------------------

export const ATTR_GEN_AI_OPERATION_NAME = 'gen_ai.operation.name'
export const ATTR_GEN_AI_PROVIDER_NAME = 'gen_ai.provider.name'
export const ATTR_GEN_AI_REQUEST_MODEL = 'gen_ai.request.model'
export const ATTR_GEN_AI_REQUEST_STREAM = 'gen_ai.request.stream'
export const ATTR_GEN_AI_RESPONSE_MODEL = 'gen_ai.response.model'
export const ATTR_GEN_AI_RESPONSE_ID = 'gen_ai.response.id'
export const ATTR_GEN_AI_RESPONSE_FINISH_REASONS = 'gen_ai.response.finish_reasons'
export const ATTR_GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK = 'gen_ai.response.time_to_first_chunk'
export const ATTR_GEN_AI_USAGE_INPUT_TOKENS = 'gen_ai.usage.input_tokens'
export const ATTR_GEN_AI_USAGE_OUTPUT_TOKENS = 'gen_ai.usage.output_tokens'
/** Opt-In. Only recorded when `captureContent` is enabled. */
export const ATTR_GEN_AI_INPUT_MESSAGES = 'gen_ai.input.messages'
/** Opt-In. Only recorded when `captureContent` is enabled. */
export const ATTR_GEN_AI_OUTPUT_MESSAGES = 'gen_ai.output.messages'
/** Stable (general semantic conventions). */
export const ATTR_ERROR_TYPE = 'error.type'
export const ERROR_TYPE_VALUE_OTHER = '_OTHER'

/** `gen_ai.operation.name` well-known value. */
export const GEN_AI_OPERATION_NAME_VALUE_CHAT = 'chat'

/**
 * `gen_ai.provider.name`: the spec has no well-known value for SAP AI Core, so a
 * custom value is used, following the style of `aws.bedrock` / `azure.ai.openai`.
 */
export const GEN_AI_PROVIDER_NAME_VALUE_SAP_AI_CORE = 'sap.ai_core'

// ---------------------------------------------------------------------------
// Metrics — legacy profile (semconv v1.41.0)
// ---------------------------------------------------------------------------

/** Histogram, unit `{token}`, split by `gen_ai.token.type`. */
export const METRIC_GEN_AI_CLIENT_TOKEN_USAGE = 'gen_ai.client.token.usage'
/** Histogram, unit `s`. */
export const METRIC_GEN_AI_CLIENT_OPERATION_DURATION = 'gen_ai.client.operation.duration'
export const ATTR_GEN_AI_TOKEN_TYPE = 'gen_ai.token.type'
export const GEN_AI_TOKEN_TYPE_VALUE_INPUT = 'input'
export const GEN_AI_TOKEN_TYPE_VALUE_OUTPUT = 'output'

// ---------------------------------------------------------------------------
// Metrics — semantic-conventions-genai v0.1.0
// ---------------------------------------------------------------------------

/** Histogram, unit `s`. */
export const METRIC_GEN_AI_CLIENT_INFERENCE_DURATION = 'gen_ai.client.inference.duration'
/** Counter, unit `{token}`. */
export const METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS = 'gen_ai.client.inference.usage.input_tokens'
/** Counter, unit `{token}`. */
export const METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS = 'gen_ai.client.inference.usage.output_tokens'
/** Histogram, unit `{token}`. */
export const METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS = 'gen_ai.client.inference.operation.input_tokens'
/** Histogram, unit `{token}`. */
export const METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS = 'gen_ai.client.inference.operation.output_tokens'
/** Required on the usage counters. The SAP SDK does not report modality, hence `unknown`. */
export const ATTR_GEN_AI_TOKEN_MODALITY = 'gen_ai.token.modality'
export const GEN_AI_TOKEN_MODALITY_VALUE_UNKNOWN = 'unknown'

// ---------------------------------------------------------------------------
// Advisory histogram bucket boundaries (same values in both profiles)
// ---------------------------------------------------------------------------

export const TOKEN_BUCKETS = [
  1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864,
]
export const DURATION_BUCKETS = [
  0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92,
]

// ---------------------------------------------------------------------------
// llmtrail-specific names (not part of any OTel convention)
// ---------------------------------------------------------------------------

/** Span attribute (double) and counter metric. */
export const ATTR_LLMTRAIL_COST = 'llmtrail.cost'
export const ATTR_LLMTRAIL_COST_CURRENCY = 'llmtrail.cost.currency'
export const METRIC_LLMTRAIL_COST = 'llmtrail.cost'

// ---------------------------------------------------------------------------
// Application context (filled by framework adapters, e.g. @llmtrail/cap)
// ---------------------------------------------------------------------------

export const ATTR_CAP_TENANT = 'cap.tenant'
export const ATTR_CAP_SERVICE = 'cap.service'
export const ATTR_CAP_EVENT = 'cap.event'
/** Truncated SHA-256 of the user id. Spans only, never metrics. */
export const ATTR_CAP_USER_HASH = 'cap.user.hash'

/** Instrumentation scope name. */
export const INSTRUMENTATION_SCOPE = '@llmtrail/core'
