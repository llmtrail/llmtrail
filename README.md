# llmtrail

OpenTelemetry instrumentation for LLM calls, with application context and cost.

llmtrail records each LLM call as an OpenTelemetry span (`chat gpt-4o`) and metrics, using the
[GenAI semantic conventions](https://github.com/open-telemetry/semantic-conventions-genai), plus the
context of your application (tenant, service, event, pseudonymous user) and an estimated cost.

It does **not** set up an OpenTelemetry SDK or exporter: it only uses `@opentelemetry/api`. The data
goes wherever your app's existing telemetry setup sends it. Without an SDK, it does nothing and breaks nothing.

| Package | What it is |
|---|---|
| [`@llmtrail/core`](packages/core) | Framework-independent: semantic conventions, spans, metrics, cost; wrappers for the SAP Cloud SDK for AI and a LangChain callback handler. Depends only on `@opentelemetry/api`. |
| [`@llmtrail/cap`](packages/cap) | SAP CAP plugin: zero-code instrumentation of `@sap-ai-sdk/orchestration`, CAP context from `cds.context`, configuration in `cds.requires.llmtrail`. Use it with `@cap-js/telemetry`. |

## Quick start (SAP CAP)

```sh
npm add @llmtrail/cap @llmtrail/core @cap-js/telemetry
```

```json
"cds": {
  "requires": {
    "llmtrail": {
      "pricing": { "gpt-4o": { "input": 2.5, "output": 10, "per": 1000000, "currency": "USD" } }
    }
  }
}
```

Every `OrchestrationClient` call now produces a span under the CAP request span, and the HTTP call to
AI Core appears under it. See [`examples/cap-demo`](examples/cap-demo) for an app that exports to an
OTLP Collector on `localhost:4318`, and [`packages/cap`](packages/cap/README.md) for all options.

## What is emitted

### Span

Name `chat {gen_ai.request.model}` (or `chat` if the model is unknown), kind `CLIENT`, child of the
active span. For streams, the span ends when the stream ends (fully read, stopped early, failed or aborted).

| Attribute | Type | When |
|---|---|---|
| `gen_ai.operation.name` | string | always: `chat` |
| `gen_ai.provider.name` | string | always: `sap.ai_core` (configurable; the spec has no SAP value) |
| `gen_ai.request.model` | string | if known from the client configuration |
| `gen_ai.request.stream` | boolean | streamed calls |
| `gen_ai.response.model` | string | if returned |
| `gen_ai.response.id` | string | if returned |
| `gen_ai.response.finish_reasons` | string[] | if returned |
| `gen_ai.response.time_to_first_chunk` | double (s) | streamed calls |
| `gen_ai.usage.input_tokens` | int | only if the provider reported it |
| `gen_ai.usage.output_tokens` | int | only if the provider reported it |
| `error.type` | string | on failure: HTTP status, else error name, else `_OTHER` |
| `gen_ai.input.messages` | string (JSON) | only with `captureContent: true` |
| `gen_ai.output.messages` | string (JSON) | only with `captureContent: true` |
| `llmtrail.cost` | double | if the model has a price and both token counts are known |
| `llmtrail.cost.currency` | string | with `llmtrail.cost` |
| `cap.tenant`, `cap.service`, `cap.event`, `cap.user.hash` | string | `@llmtrail/cap`, when available |

Failed calls also get status `ERROR` and an `exception` event.

### Metrics

Metric attributes are limited to low-cardinality values: `gen_ai.operation.name`,
`gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `error.type` (duration only),
`cap.tenant` and `cap.service`. **Never the user or the event.**

Default profile (`semconv: "v1.41.0"`):

| Metric | Instrument | Unit | Extra attributes |
|---|---|---|---|
| `gen_ai.client.token.usage` | Histogram | `{token}` | `gen_ai.token.type` = `input` \| `output` |
| `gen_ai.client.operation.duration` | Histogram | `s` | `error.type` on failure |
| `llmtrail.cost` | Counter | (currency) | `llmtrail.cost.currency` |

Opt-in profile (`semconv: "genai-0.1"`), following semantic-conventions-genai v0.1.0:

| Metric | Instrument | Unit |
|---|---|---|
| `gen_ai.client.inference.duration` | Histogram | `s` |
| `gen_ai.client.inference.usage.input_tokens` / `.output_tokens` | Counter | `{token}` (with `gen_ai.token.modality` = `unknown`) |
| `gen_ai.client.inference.operation.input_tokens` / `.output_tokens` | Histogram | `{token}` |
| `llmtrail.cost` | Counter | (currency) |

Histograms use the bucket boundaries recommended by the conventions.

### Semantic convention versions

The GenAI conventions are in **Development** status. They moved from the main
`semantic-conventions` repository (the last release with the full GenAI docs there is v1.41.0) to
[`semantic-conventions-genai`](https://github.com/open-telemetry/semantic-conventions-genai) (v0.1.0),
which renamed the client metrics. Span attributes are the same in both. llmtrail defaults to the
v1.41.0 metric names, which current backends and dashboards use, and offers the new ones as an opt-in.
All names are in [`packages/core/src/semconv.ts`](packages/core/src/semconv.ts).

## Privacy and GDPR

- Message content is **not** recorded by default. `captureContent: true` puts prompts and completions,
  which often contain personal data, into your telemetry backend. Only enable it with a legal basis,
  appropriate retention and access control, and a `redact` hook.
- With SAP AI Core data masking, the prompt reported by the service is the one **before** masking.
- The user id is never emitted in clear text: `cap.user.hash` is a truncated SHA-256. That is
  pseudonymisation, not anonymisation: configure a secret salt (`userHashSalt`) or turn it off.
- Metrics never carry user-level attributes.

## Documentation

Detailed technical documentation is in [docs/](docs/README.md): [architecture](docs/architecture.md),
[core](docs/core.md), [CAP plugin](docs/cap.md), [telemetry reference](docs/telemetry-reference.md),
[development](docs/development.md), [troubleshooting](docs/troubleshooting.md), and a step-by-step
guide to the [example](examples/cap-demo/README.md).

## Development

```sh
npm install
npm run build
npm run lint
npm test        # builds, then runs node:test suites of both packages
```

Tests use `node --test` with Node's built-in TypeScript type stripping (`*.test.mts`).
The CAP integration tests run the real `@sap-ai-sdk/orchestration` and `@cap-js/telemetry` with
in-memory exporters; AI Core is mocked at the HTTP level with nock, no credentials needed.

## License

[Apache-2.0](LICENSE)
