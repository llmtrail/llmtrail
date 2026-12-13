# @llmtrail/core

Framework-independent part of [llmtrail](https://github.com/llmtrail/llmtrail/blob/main/README.md): OpenTelemetry spans and metrics for LLM
calls, following the GenAI semantic conventions, with cost estimation.

Only depends on `@opentelemetry/api` (peer, ^1.9). It never registers an SDK or exporter: register
one yourself (or let a framework do it, e.g. `@cap-js/telemetry`). Without one, all calls are no-ops.

For SAP CAP use [`@llmtrail/cap`](https://github.com/llmtrail/llmtrail/blob/main/packages/cap/README.md), which configures this package for you.

Full technical documentation: [docs/core.md](https://github.com/llmtrail/llmtrail/blob/main/docs/core.md) ·
[telemetry reference](https://github.com/llmtrail/llmtrail/blob/main/docs/telemetry-reference.md).

## Installation

```sh
npm add @llmtrail/core @opentelemetry/api
```

## Usage

```ts
import { configure, instrument, instrumentPrototype, LlmtrailCallbackHandler, LlmCall } from '@llmtrail/core'

configure({
  pricing: { 'gpt-4o': { input: 2.5, output: 10, per: 1_000_000, currency: 'USD' } },
  captureContent: false,
  redact: (messages, kind) => messages,               // optional
  contextProvider: () => ({                            // optional app context
    attributes: { 'cap.tenant': 't1' },                // spans
    metricAttributes: { 'cap.tenant': 't1' },          // metrics: low cardinality only!
  }),
})

// SAP Cloud SDK for AI (duck-typed, the SDK is not imported)
const client = instrument(new OrchestrationClient(config))
// or every instance: instrumentPrototype(OrchestrationClient.prototype)

// LangChain
await model.invoke(messages, { callbacks: [new LlmtrailCallbackHandler()] })

// Anything else
const call = LlmCall.start({ requestModel: 'my-model' })
try {
  const r = await context.with(call.context, () => myLlm(...))   // nests HTTP spans under it
  call.end({ responseModel: r.model, inputTokens: r.in, outputTokens: r.out, finishReasons: ['stop'] })
} catch (e) {
  call.fail(e)
  throw e
}
```

| Option | Default | Description |
|---|---|---|
| `captureContent` | `false` | Record `gen_ai.input.messages` / `gen_ai.output.messages` (JSON). |
| `redact` | — | `(messages, kind) => messages \| null \| undefined`; gets a copy; throwing drops the content. |
| `pricing` | `{}` | Model (or name prefix) → `{ input, output, per = 1e6, currency = 'USD' }`. |
| `providerName` | `sap.ai_core` | `gen_ai.provider.name`. |
| `semconv` | `v1.41.0` | Metric names profile: `v1.41.0` or `genai-0.1`. |
| `contextProvider` | — | Adds application attributes to spans and metrics. |

All names are defined in [`src/semconv.ts`](src/semconv.ts). What is emitted is described in the
[root README](https://github.com/llmtrail/llmtrail/blob/main/README.md#what-is-emitted).

## Guarantees

- Results and errors of the instrumented call are passed through unchanged; telemetry failures are
  swallowed (logged with `diag.debug`).
- Idempotent instrumentation; no double spans if a client is instrumented both per instance and per prototype.
- Token counts are only recorded when the provider reported them; cost is only recorded when the model
  has a price and both counts are known.
- Metric instruments are created lazily, because `metrics.getMeter()` has no proxy: a meter taken
  before the app registers its MeterProvider would stay a no-op.
