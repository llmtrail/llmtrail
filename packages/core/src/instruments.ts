import { metrics, trace, type Counter, type Histogram, type MeterProvider, type Tracer } from '@opentelemetry/api'
import {
  DURATION_BUCKETS,
  INSTRUMENTATION_SCOPE,
  METRIC_GEN_AI_CLIENT_INFERENCE_DURATION,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS,
  METRIC_GEN_AI_CLIENT_OPERATION_DURATION,
  METRIC_GEN_AI_CLIENT_TOKEN_USAGE,
  METRIC_LLMTRAIL_COST,
  TOKEN_BUCKETS,
} from './semconv.js'
import { VERSION } from './version.js'

export function getTracer(): Tracer {
  // The API returns a ProxyTracer, so this works whether the SDK is registered before or after.
  return trace.getTracer(INSTRUMENTATION_SCOPE, VERSION)
}

export interface LegacyInstruments {
  tokenUsage: Histogram
  duration: Histogram
  cost: Counter
}

export interface GenAi01Instruments {
  duration: Histogram
  inputTokens: Counter
  outputTokens: Counter
  operationInputTokens: Histogram
  operationOutputTokens: Histogram
  cost: Counter
}

let cachedProvider: MeterProvider | undefined
let legacy: LegacyInstruments | undefined
let genai01: GenAi01Instruments | undefined

/**
 * Unlike tracers, `metrics.getMeter()` has no proxy: a meter obtained before
 * `@cap-js/telemetry` registers its MeterProvider stays a no-op forever. Instruments are
 * therefore created on first use, and re-created if the global provider changes.
 */
function meter() {
  const provider = metrics.getMeterProvider()
  if (provider !== cachedProvider) {
    cachedProvider = provider
    legacy = undefined
    genai01 = undefined
  }
  return provider.getMeter(INSTRUMENTATION_SCOPE, VERSION)
}

export function getLegacyInstruments(): LegacyInstruments {
  const m = meter()
  return (legacy ??= {
    tokenUsage: m.createHistogram(METRIC_GEN_AI_CLIENT_TOKEN_USAGE, {
      description: 'Number of input and output tokens used.',
      unit: '{token}',
      advice: { explicitBucketBoundaries: TOKEN_BUCKETS },
    }),
    duration: m.createHistogram(METRIC_GEN_AI_CLIENT_OPERATION_DURATION, {
      description: 'GenAI operation duration.',
      unit: 's',
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }),
    cost: costCounter(m),
  })
}

export function getGenAi01Instruments(): GenAi01Instruments {
  const m = meter()
  return (genai01 ??= {
    duration: m.createHistogram(METRIC_GEN_AI_CLIENT_INFERENCE_DURATION, {
      description: 'GenAI client inference operation duration.',
      unit: 's',
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }),
    inputTokens: m.createCounter(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_INPUT_TOKENS, {
      description: 'The number of input (prompt) tokens used, including cached tokens.',
      unit: '{token}',
    }),
    outputTokens: m.createCounter(METRIC_GEN_AI_CLIENT_INFERENCE_USAGE_OUTPUT_TOKENS, {
      description: 'The number of output (completion) tokens used, including reasoning tokens.',
      unit: '{token}',
    }),
    operationInputTokens: m.createHistogram(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_INPUT_TOKENS, {
      description: 'The number of input (prompt) tokens used per inference operation.',
      unit: '{token}',
      advice: { explicitBucketBoundaries: TOKEN_BUCKETS },
    }),
    operationOutputTokens: m.createHistogram(METRIC_GEN_AI_CLIENT_INFERENCE_OPERATION_OUTPUT_TOKENS, {
      description: 'The number of output (completion) tokens used per inference operation.',
      unit: '{token}',
      advice: { explicitBucketBoundaries: TOKEN_BUCKETS },
    }),
    cost: costCounter(m),
  })
}

function costCounter(m: ReturnType<MeterProvider['getMeter']>): Counter {
  return m.createCounter(METRIC_LLMTRAIL_COST, {
    description: 'Estimated cost of LLM calls, in the currency given by llmtrail.cost.currency.',
  })
}
