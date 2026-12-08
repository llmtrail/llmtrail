# Architecture

This document explains how llmtrail is put together and why. For the API of each package see
[core.md](core.md) and [cap.md](cap.md); for the exact telemetry see
[telemetry-reference.md](telemetry-reference.md).

## Goal

Every LLM call an application makes should become one OpenTelemetry span plus a few metrics, with:

- the attributes of the OpenTelemetry GenAI semantic conventions (model, provider, tokens, finish
  reasons, errors), so any OTel-aware backend understands them;
- the application's context (for SAP CAP: tenant, service, event, pseudonymous user);
- an estimated cost.

It must work without changing application code, and it must never change what the application sees.

## Design principles

1. **API only, never the SDK.** llmtrail uses `@opentelemetry/api` exclusively (`trace.getTracer`,
   `metrics.getMeterProvider`, `context`). It never creates a `TracerProvider`, `MeterProvider`,
   exporter or processor. In a CAP app, `@cap-js/telemetry` owns the SDK, so llmtrail's data goes to
   whatever backend the app already exports to (SAP Cloud Logging, Dynatrace, any OTLP endpoint).
2. **No SDK, no effect.** Without a registered SDK the OTel API is a no-op: spans are non-recording,
   instruments discard measurements. llmtrail keeps working and costs almost nothing.
3. **Transparent.** Instrumented calls return the same value and reject with the same error object
   (same identity). Every piece of telemetry code is wrapped so that a failure inside llmtrail is
   logged through `diag.debug` and swallowed.
4. **Never invent data.** Token counts are recorded only when the provider reports them; cost only when
   the model has a price *and* both token counts are known.
5. **Low cardinality in metrics.** Metric attributes are limited to operation, provider, model, error
   type, tenant and service. User and event go only on spans.
6. **Privacy by default.** Message content is not recorded unless `captureContent` is enabled; the user
   id is never emitted in clear text.
7. **Strict package boundary.** `@llmtrail/core` must not depend on CAP or on the SAP AI SDK. Framework
   adapters (today: `@llmtrail/cap`) depend on core, never the other way round.

## Packages

```
                         ┌──────────────────────────────────────────────┐
  application code       │  new OrchestrationClient(...).chatCompletion │   (unchanged)
                         └───────────────────────┬──────────────────────┘
                                                 │ patched prototype
┌────────────────────────────────────────────────▼───────────────────────────────────────┐
│ @llmtrail/core                                                                          │
│                                                                                         │
│  sap-orchestration/instrument.ts   wraps chatCompletion / stream (duck typing)          │
│  sap-orchestration/extract.ts      reads model, usage, finish reasons, messages         │
│  langchain/handler.ts              LangChain callback handler (structural typing)       │
│            │                                                                            │
│            ▼                                                                            │
│  llm-call.ts  LlmCall  ── span (CLIENT) ──┐      config.ts  global options, ContextProvider
│                        ── metrics ───────┐│      cost.ts    price lookup, cost           │
│  instruments.ts  lazy meter/instruments  ││      semconv.ts every telemetry name         │
└──────────────────────────────────────────┼┼─────────────────────────────────────────────┘
                                           ││ @opentelemetry/api
┌──────────────────────────────────────────▼▼─────────────────────────────────────────────┐
│ OpenTelemetry SDK (registered by @cap-js/telemetry, or by you)  ──► exporter ──► backend │
└──────────────────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ @llmtrail/cap  (cds-plugin)                                                               │
│  plugin.ts       reads cds.requires.llmtrail, calls core.configure(), patches the SDK       │
│  cap-context.ts  ContextProvider: tenant/user from cds.context, service/event from an ALS  │
│  patch.ts        resolves @sap-ai-sdk/orchestration from cds.root, import(), patch         │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

| Package | Runtime dependencies | Peer dependencies |
|---|---|---|
| `@llmtrail/core` | none | `@opentelemetry/api` ^1.9 |
| `@llmtrail/cap` | none | `@llmtrail/core`, `@sap/cds` ≥ 9, `@sap-ai-sdk/orchestration` ^2 (optional) |

Peers instead of dependencies matter for OpenTelemetry: the API stores its global providers under a
versioned global symbol, and an API copy whose version is newer than the registered one refuses to use
it. Having llmtrail resolve the app's own `@opentelemetry/api` avoids a silent no-op.

The boundary is enforced twice: an ESLint `no-restricted-imports` rule on `packages/core/**`, and the
test `packages/core/test/boundary.test.mts`, which scans `dist/` for `require("@sap/cds…")`,
`@cap-js/…` and `@sap-ai-sdk/…`.

## Lifecycle of a call

Sequence for `client.chatCompletion(request)` in a CAP request, with `@cap-js/telemetry` active:

```
CAP HTTP request ─► @cap-js/telemetry server span ─► AskService - tx ─► AskService - handle ask
                                                                           │ (active context)
  patched chatCompletion(request)
    1. isInsideLlmCall()?  ── yes ─► call original, no span (prevents double spans)
    2. LlmCall.start({ requestModel, stream:false })
         - reads the global config (pricing, captureContent, contextProvider…)
         - asks the ContextProvider for span + metric attributes (cap.*)
         - tracer.startSpan('chat gpt-4o', CLIENT, parent = active context)
    3. context.with(call.context, () => original.apply(this, args))
         call.context = active context + chat span + IN_CALL flag
         └─► SAP SDK ─► Cloud SDK HTTP client ─► HTTP span (child of "chat gpt-4o")
    4a. resolves  ─► call.end(resultOf(response))  ─► return the same response object
    4b. rejects   ─► call.fail(err)                ─► rethrow the same error object
  LlmCall.end / fail (once):
    - span attributes (response model, id, finish reasons, usage, cost, content)
    - error: error.type, recordException, status ERROR
    - span.end()
    - metrics: duration, token usage, cost
```

For `client.stream(...)`, step 4a does not end the span. Instead, the returned
`OrchestrationStream` is replaced by one that observes every chunk; the span ends when that stream
ends. See [core.md › Streaming](core.md#streaming).

## Why prototype patching (and not loader hooks)

`@sap-ai-sdk/orchestration` is ESM-only (`"type": "module"`, exports with only a `default` condition)
and exports `OrchestrationClient` as a normal class, with `chatCompletion` and `stream` on its prototype.
ES module namespaces are immutable, but the class object they export is not: its prototype can be
modified.

So `@llmtrail/cap`:

1. resolves the package **from the application root** (`createRequire(cds.root + '/package.json')`),
   which gives the same file the app's own `import`/`require` resolves;
2. loads it with `import(fileURL)`. Node keeps one module instance per URL, shared between `import`
   and `require(esm)` (Node ≥ 22.12), so llmtrail gets *the same class object* the app uses;
3. replaces `OrchestrationClient.prototype.chatCompletion` and `.stream` with wrappers.

Methods are looked up on the prototype at call time, so instances created before the patch are covered
too, as are instances created inside other libraries (`@sap-ai-sdk/langchain` creates one per call).

The alternative, ESM loader hooks (`module.register`, `import-in-the-middle`, as used by
`@opentelemetry/instrumentation`), must be registered before the module is first imported, usually via
`node --import`, which a CAP plugin cannot guarantee. It is not used.

Limitation: if the dependency tree contains several copies of `@sap-ai-sdk/orchestration`, only the one
resolved from the app root is patched. `instrument(client)` covers the others.

## Global state

llmtrail keeps the little global state it needs on `globalThis` under `Symbol.for(...)` keys, so two
copies of `@llmtrail/core` in one process (e.g. one nested under `@llmtrail/cap`) still share it:

| Key | Holder | Content |
|---|---|---|
| `Symbol.for('llmtrail.config')` | `globalThis` | the resolved configuration |
| `Symbol.for('llmtrail.orchestration.patched')` | `globalThis` | `true` while an `OrchestrationClient` prototype is patched |
| `Symbol.for('llmtrail.wrapped')` | wrapper function | marks a function as an llmtrail wrapper (idempotency) |
| `Symbol.for('llmtrail.original')` | wrapper function | the wrapped original (used by `uninstrumentPrototype`) |
| `Symbol.for('llmtrail.cap.serving')` | `cds` | the `serving` listener is registered once |

The "inside an LLM call" marker is not global: it is an OTel context key
(`createContextKey('llmtrail.inside-llm-call')`), so it follows the async call chain.

## Semantic-convention versions

The GenAI conventions are in Development status and have moved repositories: from
`open-telemetry/semantic-conventions` (last release with the full GenAI docs: v1.41.0) to
`open-telemetry/semantic-conventions-genai` (v0.1.0). Span attributes are the same in both; the client
metrics were renamed. llmtrail emits the v1.41.0 metric names by default and the v0.1.0 names with
`semconv: 'genai-0.1'`. All names are in `packages/core/src/semconv.ts`, the only place to change when
the conventions change. Details in [telemetry-reference.md](telemetry-reference.md).
