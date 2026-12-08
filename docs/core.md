# @llmtrail/core — technical guide

`@llmtrail/core` turns LLM calls into OpenTelemetry spans and metrics. It is framework-independent: it
knows nothing about CAP, and it reads SAP AI SDK and LangChain objects by their shape, without importing
those libraries.

- Source: `packages/core/src`
- Output: CommonJS + type declarations in `packages/core/dist`
- Runtime dependencies: none. Peer: `@opentelemetry/api` ^1.9.
- Node.js ≥ 22.12

If you use SAP CAP, you normally don't call core directly: [`@llmtrail/cap`](cap.md) configures it.

## Contents

- [Installation and setup](#installation-and-setup)
- [Module map](#module-map)
- [Configuration (`configure`)](#configuration-configure)
- [`LlmCall`: the generic primitive](#llmcall-the-generic-primitive)
- [SAP Cloud SDK for AI: `instrument` and `instrumentPrototype`](#sap-cloud-sdk-for-ai-instrument-and-instrumentprototype)
- [Streaming](#streaming)
- [LangChain: `LlmtrailCallbackHandler`](#langchain-llmtrailcallbackhandler)
- [Cost](#cost)
- [Message content capture and redaction](#message-content-capture-and-redaction)
- [Metrics and the lazy meter](#metrics-and-the-lazy-meter)
- [Error handling guarantees](#error-handling-guarantees)
- [API reference](#api-reference)

## Installation and setup

```sh
npm add @llmtrail/core @opentelemetry/api
```

core does not register an SDK. Outside CAP, register one yourself before the first LLM call (tracing
works if you register it later, metrics need it before the first call or a later provider change; see
[the lazy meter](#metrics-and-the-lazy-meter)). A minimal Node setup:

```js
const { NodeSDK } = require('@opentelemetry/sdk-node')
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto')
const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-proto')
const { PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics')

new NodeSDK({
  traceExporter: new OTLPTraceExporter(),
  metricReader: new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() }),
}).start()

const { configure, instrument } = require('@llmtrail/core')
configure({ pricing: { 'gpt-4o': { input: 2.5, output: 10 } } })
```

Keep a single copy of `@opentelemetry/api` in the application (`npm ls @opentelemetry/api`): an API copy
newer than the one that registered the SDK ignores the registered providers.

## Module map

| File | Responsibility |
|---|---|
| `semconv.ts` | Every attribute, metric and value name, with the convention version they come from. Bucket boundaries. |
| `config.ts` | Option types, `configure()` / `getConfig()` / `resetConfig()`, global config on `globalThis`. |
| `cost.ts` | `findPrice()` (exact or prefix match), `computeCost()`. |
| `hash.ts` | `hashId(id, salt, length)`: truncated SHA-256. |
| `instruments.ts` | `getTracer()`; lazily created metric instruments for both semconv profiles. |
| `llm-call.ts` | `LlmCall` (span + metrics of one call), `errorType()`, `isInsideLlmCall()`. |
| `sap-orchestration/extract.ts` | Duck-typed readers for `@sap-ai-sdk/orchestration` objects; message conversion; `StreamObserver`. |
| `sap-orchestration/instrument.ts` | `wrapChatCompletion`, `wrapStream`, `instrument`, `instrumentPrototype`, `uninstrumentPrototype`, `isPrototypePatched`. |
| `langchain/handler.ts` | `LlmtrailCallbackHandler`. |
| `version.ts` | Package version, used as instrumentation scope version. |
| `index.ts` | Public exports. |

Instrumentation scope: name `@llmtrail/core`, version from `version.ts`.

## Configuration (`configure`)

```ts
configure(options?: LlmtrailOptions): ResolvedConfig
```

Merges `options` into the current global configuration and returns the result. Options you omit keep
their current value, so several callers can each set their part (the CAP plugin sets everything at
startup; `setRedactor()` later sets only `redact`).

| Option | Type | Default | Effect |
|---|---|---|---|
| `captureContent` | `boolean` | `false` | Record `gen_ai.input.messages` and `gen_ai.output.messages`. |
| `redact` | `(messages, kind) => messages \| null \| undefined` | — | Applied to a deep copy of the messages before recording. |
| `pricing` | `Record<string, ModelPrice>` | `{}` | Prices for `llmtrail.cost`. Replaces the previous table. |
| `providerName` | `string` | `'sap.ai_core'` | `gen_ai.provider.name`. |
| `semconv` | `'v1.41.0' \| 'genai-0.1'` | `'v1.41.0'` | Metric name profile. Unknown values fall back to `'v1.41.0'`. |
| `contextProvider` | `() => AppContext \| undefined` | — | Application attributes for spans and metrics. |

```ts
interface ModelPrice { input: number; output: number; per?: number /* 1_000_000 */; currency?: string /* 'USD' */ }
interface AppContext { attributes?: Attributes; metricAttributes?: Attributes }
```

The configuration is read **when a call starts** (`LlmCall.start`), so changes apply to the next call.
`getConfig()` returns the current configuration; `resetConfig()` restores the defaults (tests).

### The context provider

`contextProvider` is how a framework adapter adds its context. It is called once per LLM call, at start,
in the async context of the caller:

- `attributes` are added to the span;
- `metricAttributes` are added to every metric data point. **They must be low-cardinality**: every
  distinct combination creates a new time series. Never put user ids, request ids or free text there.

If the provider throws, the call is recorded without application context.

## `LlmCall`: the generic primitive

Use `LlmCall` to instrument any LLM client llmtrail has no wrapper for.

```ts
import { context } from '@opentelemetry/api'
import { LlmCall } from '@llmtrail/core'

async function ask(prompt: string) {
  const call = LlmCall.start({
    requestModel: 'my-model',
    inputMessages: () => [{ role: 'user', parts: [{ type: 'text', content: prompt }] }],
  })
  try {
    // Run the real call inside call.context so that HTTP spans become children of the LLM span.
    const r = await context.with(call.context, () => myClient.complete(prompt))
    call.end({
      responseModel: r.model,
      responseId: r.id,
      finishReasons: [r.finishReason],
      inputTokens: r.usage?.input,      // leave undefined if the provider did not report it
      outputTokens: r.usage?.output,
      outputMessages: () => [{ role: 'assistant', parts: [{ type: 'text', content: r.text }] }],
    })
    return r
  } catch (err) {
    call.fail(err)
    throw err
  }
}
```

### `LlmCall.start(start?: LlmCallStart): LlmCall`

| Field | Description |
|---|---|
| `operation` | `gen_ai.operation.name`, default `chat`. |
| `requestModel` | `gen_ai.request.model`; also used in the span name and as fallback for pricing. |
| `stream` | Sets `gen_ai.request.stream = true`. |
| `inputMessages` | Thunk returning input messages; only evaluated when `captureContent` is on. |
| `parent` | Parent context; default `context.active()`. |
| `providerName` | Overrides the configured provider for this call. |

It starts a span named `{operation} {requestModel}` (or just `{operation}`), kind `CLIENT`, with the
parent's span as parent. It never throws: if the tracer fails, a non-recording span is used.

### Members

| Member | Description |
|---|---|
| `span` | The OTel `Span`. You may add your own attributes. |
| `context` | Parent context + this span + the "inside an LLM call" marker. Run the real call in it. |
| `firstChunk()` | Marks the first streamed chunk (only the first call counts); yields `gen_ai.response.time_to_first_chunk`. |
| `end(result?)` | Successful end. |
| `fail(error, partial?)` | Failed end; `partial` may carry what is known (e.g. tokens received before the failure). |

`end` and `fail` are **idempotent and exclusive**: only the first of them has an effect. This is what
makes the streaming code safe when several end conditions race (stream end, abort, error).

`LlmCallResult` fields: `responseModel`, `responseId`, `finishReasons`, `inputTokens`, `outputTokens`,
`inputMessages` (used only if the start did not record input), `outputMessages`. Token counts must be
finite numbers ≥ 0, otherwise they are ignored.

### What `end`/`fail` record

1. Span attributes: response model and id, non-empty finish reasons, token counts that are present,
   time to first chunk, cost (if computable), messages (if enabled).
2. On failure: `error.type` (see below), `span.recordException(err)` if it is an `Error`, status
   `ERROR` with the error message.
3. `span.end()`.
4. Metrics (see [Metrics](#metrics-and-the-lazy-meter)).

### `error.type`

`errorType(err)` returns, in this order:

1. the HTTP status as a string, if `err.response.status`, `err.cause.response.status`, `err.status` or
   `err.statusCode` is a number ≥ 400 (the SAP SDK wraps Axios errors, so a rate limit yields `'429'`);
2. `err.name` (e.g. `TypeError`, `AbortError`);
3. the constructor name, if it is not `Object`;
4. `'_OTHER'`.

### `isInsideLlmCall(ctx?)`

True if the context (default: active) was created by `LlmCall.context`. The wrappers use it to avoid a
second span when an instrumented method calls another instrumented method, or when a client is
instrumented both per instance and per prototype.

## SAP Cloud SDK for AI: `instrument` and `instrumentPrototype`

Checked against `@sap-ai-sdk/orchestration` 2.19.1. The SDK is never imported; objects are read by
shape.

```ts
instrument<T extends object>(client: T): T            // one instance, idempotent
instrumentPrototype(proto: object): boolean           // every instance, idempotent
uninstrumentPrototype(proto: object): void
isPrototypePatched(): boolean
wrapChatCompletion(fn), wrapStream(fn)                // the raw wrappers
```

- `instrument(client)` defines own, non-enumerable `chatCompletion` / `stream` properties on the
  instance that wrap the inherited methods. It returns the same object.
- `instrumentPrototype(OrchestrationClient.prototype)` replaces the prototype methods, sets the global
  "patched" flag and returns `true`; it returns `false` if the object has no `chatCompletion` function.
- Wrapping is idempotent: a wrapper is marked with `Symbol.for('llmtrail.wrapped')` and is never wrapped
  again; `instrument()` on an instance whose prototype is already patched adds nothing.
- Wrappers keep the original's `name` and `length`.

### What is read from the SDK

| Data | Where |
|---|---|
| Requested model | `client.config`: `promptTemplating.model.name` (config object); first element for a fallback list; for a JSON string config, `modules.prompt_templating.model.name` (object or first of array); for a config reference, `overrideConfig.modules…` if present, otherwise unknown. |
| Response model, id | `response._data.final_result.model` / `.id` (falls back to `rawResponse.data`). With fallback configs this is the model that actually answered. |
| Finish reasons | `final_result.choices[].finish_reason` |
| Tokens | `final_result.usage.prompt_tokens` → input, `.completion_tokens` → output |
| Input messages (content capture) | `intermediate_results.templating` (the rendered prompt the service reports); otherwise `request.messagesHistory` + `request.messages` |
| Output messages | `final_result.choices[].message` |

Messages are converted to the GenAI "parts" format:

| SDK message | GenAI message |
|---|---|
| `{ role, content: 'text' }` | `{ role, parts: [{ type: 'text', content }] }` |
| `content: [{ type: 'text', text }]` | `{ type: 'text', content: text }` |
| `content: [{ type: 'image_url', image_url: { url } }]` | `{ type: 'uri', modality: 'image', uri }` |
| `tool_calls: [{ id, function: { name, arguments } }]` | `{ type: 'tool_call', id, name, arguments }` |
| `{ role: 'tool', tool_call_id, content }` | `{ type: 'tool_call_response', id, response }` |
| `refusal` | `{ type: 'refusal', content }` |
| choice `finish_reason` | `finish_reason` on the output message |

### `chatCompletion` wrapper

1. If already inside an llmtrail call → call the original, nothing else.
2. Start an `LlmCall` with the requested model. If that fails → call the original, nothing else.
3. Call the original inside `call.context`. A synchronous throw is recorded and rethrown.
4. On resolve: `call.end(result)`, then return **the same response object**.
5. On reject: `call.fail(err, { inputMessages from the request })`, then rethrow **the same error**.

The wrapper returns a new promise (from `.then`), resolving to the same value.

## Streaming

`OrchestrationClient.stream()` resolves to an `OrchestrationStreamResponse` whose `.stream` is an
`OrchestrationStream`. Two SDK behaviours drive the design:

- The response getters (`getTokenUsage()`, `getFinishReason()`…) **throw** while the stream is open.
  llmtrail never calls them; it reads chunk data.
- The SDK merges chunks into the response and fills `usage` with **zeros** when no chunk carried it.
  Reading the merged response would invent tokens. llmtrail only uses usage seen in a chunk
  (`chunk._data.final_result.usage`).

### Mechanism

After `stream()` resolves, the wrapper replaces `response.stream` with
`response.stream._pipe(observe)`. `_pipe` is the SDK's own (internal) way of chaining stream stages; the
result is still an `OrchestrationStream`, so `toContentStream()` and `for await` keep working. If `_pipe`
is missing (future SDK versions), the instance's `Symbol.asyncIterator` is wrapped instead.

`observe` is an async generator that, for every chunk: calls `call.firstChunk()`, records model, id,
usage and per-choice finish reasons in a `StreamObserver`, and yields the chunk unchanged.

### When the span ends

| Situation | Span result |
|---|---|
| Stream fully consumed | `end()` with usage/finish reasons from the chunks (no usage chunk → no token attributes, no cost). |
| Consumer stops early (`break`, `return()`) | `end()` without error. The SDK aborts its controller in this case; that is not treated as an error. |
| Error while iterating | `fail(err, partial)`; the error is rethrown to the consumer. |
| Request aborted (caller's `AbortSignal`) mid-stream | `fail(AbortError)`. The SDK swallows the cancellation and simply ends the stream; llmtrail detects it from `controller.signal.aborted` after a "completed" loop. |
| Aborted before anyone iterates | `fail(AbortError)` via an `abort` listener that is only active until iteration starts. |
| Never consumed and never aborted | **The span is never ended** (and never exported). Known limitation. |
| `stream()` itself rejects | `fail(err)`, rethrown. |

`gen_ai.response.time_to_first_chunk` is measured to the first chunk of any kind (the convention says
"first chunk with non-empty output"; the SDK's first chunk is almost always content).

## LangChain: `LlmtrailCallbackHandler`

```ts
import { LlmtrailCallbackHandler } from '@llmtrail/core'
await model.invoke(messages, { callbacks: [new LlmtrailCallbackHandler()] })
// or: model.withConfig({ callbacks: [new LlmtrailCallbackHandler()] })
```

`@langchain/core` is not imported. LangChain accepts plain objects as handlers: objects without a `name`
property are wrapped with `BaseCallbackHandler.fromMethods()`, which copies the object's **own**
properties. Therefore all handler methods are own properties assigned in the constructor, and the
handler sets `awaitHandlers = true` so callbacks run inline and see the caller's OTel context (in
background mode they would lose it).

| Callback | Action |
|---|---|
| `handleChatModelStart` / `handleLLMStart` | Start an `LlmCall`, keyed by `runId`. |
| `handleLLMNewToken` | `firstChunk()`. |
| `handleLLMEnd` | `end()` with model, id, finish reasons, tokens, output messages. |
| `handleLLMError` | `fail(err)`. |

Data sources: model from `metadata.ls_model_name`, else `invocation_params.model` / `model_name` /
`modelName` / `deployment_name`; provider from `metadata.ls_provider` if it is a well-known GenAI
provider value, else the configured provider; tokens from `message.usage_metadata`, else
`llmOutput.tokenUsage`; response model from `llmOutput.model`, `generationInfo.model_name` or
`response_metadata.model_name`.

**Deduplication.** `OrchestrationClient` from `@sap-ai-sdk/langchain` calls the orchestration client
internally, which is already instrumented when the prototype is patched. The handler therefore does
nothing for a run whose serialized model id ends in `OrchestrationClient` (or whose `ls_provider` is
`OrchestrationClient`) while `isPrototypePatched()` is true. Pass `{ ignoreDedupe: true }` to always
emit.

Limitations: the span cannot be made the active context of the model's internal work, so HTTP spans of
the model call are siblings, not children. `@sap-ai-sdk/langchain` reports zero tokens when the service
reports none; the handler cannot tell those zeros apart.

## Cost

```ts
findPrice(pricing, model): ModelPrice | undefined
computeCost(pricing, models: (string|undefined)[], usage: { inputTokens?, outputTokens? }): { amount, currency } | undefined
```

- Lookup: exact key first; otherwise the **longest** key that is a prefix of the model name and is
  followed by one of `- @ : . _ /` in the model name. `gpt-4o` matches `gpt-4o-2024-08-06`, and
  `gpt-4o-mini` wins over `gpt-4o` for `gpt-4o-mini-2024-07-18`; `gpt-4o` does not match `gpt-4omni`.
- A price is valid if `input` and `output` are finite numbers ≥ 0 and `per` (if given) is > 0.
- `LlmCall` tries the response model first, then the requested model.
- `amount = (inputTokens × input + outputTokens × output) / per`. Both token counts must be known.
- `currency` is any string, default `USD`. Use an ISO 4217 code, or a unit such as `CU` if you price in
  SAP AI Core capacity units. Metrics keep currencies apart through the `llmtrail.cost.currency`
  attribute, so don't add up different currencies in queries.

## Message content capture and redaction

Off by default. When `captureContent` is true:

1. The message thunk is evaluated (only then: no conversion cost when disabled).
2. If `redact` is set, it receives a `structuredClone` of the messages and `'input'` or `'output'`.
   It returns the messages to record, or `null`/`undefined` to record nothing.
3. If `redact` throws, nothing is recorded (fail closed) and a `diag.warn` is emitted.
4. The result is stored as a JSON string in `gen_ai.input.messages` / `gen_ai.output.messages`.

Format (GenAI conventions):

```json
[
  { "role": "system", "parts": [{ "type": "text", "content": "Answer briefly." }] },
  { "role": "user", "parts": [{ "type": "text", "content": "What is CAP?" }] }
]
```

Example redactor:

```js
configure({
  captureContent: true,
  redact: (messages) => messages.map(m => ({
    ...m,
    parts: m.parts.map(p => p.type === 'text'
      ? { ...p, content: String(p.content).replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>') }
      : p),
  })),
})
```

## Metrics and the lazy meter

`metrics.getMeter()` in `@opentelemetry/api` has no proxy (unlike `trace.getTracer()`): a meter taken
before an SDK registers its `MeterProvider` is a no-op forever. core cannot know when (or whether) the
application registers its SDK, so instruments are created **on first use**, and re-created whenever
`metrics.getMeterProvider()` returns a different object.

Recorded when an `LlmCall` ends, with the attributes `gen_ai.operation.name`, `gen_ai.provider.name`,
`gen_ai.request.model` (if known), `gen_ai.response.model` (if known) and the context provider's
`metricAttributes`:

| Profile `v1.41.0` (default) | Recorded |
|---|---|
| `gen_ai.client.operation.duration` (histogram, s) | always; plus `error.type` on failures |
| `gen_ai.client.token.usage` (histogram, {token}) | once with `gen_ai.token.type=input`, once with `output`, each only if known |
| `llmtrail.cost` (counter) | if a cost was computed; plus `llmtrail.cost.currency` |

| Profile `genai-0.1` | Recorded |
|---|---|
| `gen_ai.client.inference.duration` (histogram, s) | always; plus `error.type` on failures |
| `gen_ai.client.inference.usage.input_tokens` / `.output_tokens` (counters) | if known and > 0, with `gen_ai.token.modality=unknown` |
| `gen_ai.client.inference.operation.input_tokens` / `.output_tokens` (histograms) | if known (0 included) |
| `llmtrail.cost` (counter) | as above |

Histograms are created with the bucket boundaries recommended by the conventions (instrument advice).

## Error handling guarantees

- `LlmCall.start`, `end`, `fail`, `firstChunk` never throw.
- Every telemetry step (context provider, span attributes, content serialisation, cost, metrics) runs in
  its own `try/catch`; failures are logged with `diag.debug('llmtrail: … failed')`. To see them,
  register a diag logger: `diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG)`.
- Wrappers never change the arguments, `this`, the returned value or the thrown error of the original.
- If observing a stream fails, chunks are still passed through untouched.

## API reference

| Export | Kind |
|---|---|
| `configure`, `getConfig`, `resetConfig` | functions |
| `LlmCall`, `errorType`, `isInsideLlmCall` | class, functions |
| `instrument`, `instrumentPrototype`, `uninstrumentPrototype`, `isPrototypePatched`, `wrapChatCompletion`, `wrapStream` | functions |
| `requestModelOf`, `toGenAiMessage`, `usageOf`, `StreamObserver` | SAP SDK readers (advanced) |
| `LlmtrailCallbackHandler` | class |
| `computeCost`, `findPrice`, `hashId` | functions |
| `ATTR_*`, `METRIC_*`, `*_VALUE_*`, `TOKEN_BUCKETS`, `DURATION_BUCKETS`, `SEMCONV_LEGACY`, `SEMCONV_GENAI_0_1`, `INSTRUMENTATION_SCOPE` | constants (`semconv.ts`) |
| `VERSION` | constant |
| `LlmtrailOptions`, `ResolvedConfig`, `ModelPrice`, `PricingTable`, `GenAiMessage`, `Redactor`, `AppContext`, `ContextProvider`, `LlmCallStart`, `LlmCallResult`, `Cost`, `TokenUsage`, `LlmtrailCallbackHandlerOptions` | types |
