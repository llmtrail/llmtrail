# @llmtrail/cap

SAP CAP plugin that records every LLM call made with the SAP Cloud SDK for AI
(`@sap-ai-sdk/orchestration`) as OpenTelemetry spans and metrics, with CAP context
(tenant, service, event, hashed user) and estimated cost. No code changes needed.

llmtrail does **not** set up an OpenTelemetry SDK or exporter. It only uses
`@opentelemetry/api`; [`@cap-js/telemetry`](https://github.com/cap-js/telemetry) sets up
the SDK, so the data goes wherever your app already sends telemetry (SAP Cloud Logging,
Dynatrace, any OTLP endpoint). Without an SDK, everything is a no-op and the app works as before.

Full technical documentation: [docs/cap.md](https://github.com/llmtrail/llmtrail/blob/main/docs/cap.md) ·
[telemetry reference](https://github.com/llmtrail/llmtrail/blob/main/docs/telemetry-reference.md) · [troubleshooting](https://github.com/llmtrail/llmtrail/blob/main/docs/troubleshooting.md).

## Installation

```sh
npm add @llmtrail/cap @llmtrail/core @cap-js/telemetry
```

That's it: CAP loads the plugin (`cds-plugin.js`) at startup. The plugin is only loaded
when `@llmtrail/cap` is in your app's `dependencies` (or `devDependencies` in development).

Requirements: Node.js ≥ 22.12, `@sap/cds` ≥ 9, `@sap-ai-sdk/orchestration` 2.x (optional peer),
`@opentelemetry/api` ^1.9 (installed with `@cap-js/telemetry`; keep a single copy in the app).

## Configuration

`package.json` (or `.cdsrc.json`):

```json
"cds": {
  "requires": {
    "llmtrail": {
      "autoInstrument": true,
      "captureContent": false,
      "pricing": {
        "gpt-4o": { "input": 2.5, "output": 10, "per": 1000000, "currency": "USD" }
      }
    }
  }
}
```

| Option | Default | Description |
|---|---|---|
| `autoInstrument` | `true` | Patch `OrchestrationClient` at startup. |
| `captureContent` | `false` | Record prompts and completions (`gen_ai.input.messages` / `gen_ai.output.messages`). See the GDPR note. |
| `redact` | — | Path (relative to the app root) of a module exporting `(messages, kind) => messages \| null`. |
| `pricing` | `{}` | Price per model: `input`/`output` price per `per` tokens (default 1 000 000), `currency` (default `USD`). Keys also match versioned names (`gpt-4o` matches `gpt-4o-2024-08-06`). Unknown model → no cost. |
| `providerName` | `sap.ai_core` | Value of `gen_ai.provider.name`. |
| `semconv` | `v1.41.0` | Metric names: `v1.41.0` or `genai-0.1` (see the root README). |
| `userHash` | `true` | Add `cap.user.hash` to spans. |
| `userHashSalt` | env `LLMTRAIL_USER_HASH_SALT` | Secret salt for the user hash. |

Environment: `LLMTRAIL_DISABLED=true` turns the plugin off completely.

## How it works

- At startup, the plugin resolves `@sap-ai-sdk/orchestration` **from your app's root**, loads it with
  a dynamic `import()` (the same module instance your code gets, with `import` or with `require`) and
  wraps `OrchestrationClient.prototype.chatCompletion` and `.stream`. CAP waits for this before serving.
- The patch is idempotent, does not change results or errors, and also covers the
  `OrchestrationClient` of `@sap-ai-sdk/langchain`, which uses the orchestration client internally.
- `cap.tenant` and the user come from `cds.context`. `cds.context` is the root context of the
  request, not the `cds.Request` being handled, so the service and event are recorded by an `on('*')`
  interceptor prepended to every served service.
- Limitation: if your dependency tree has several copies of `@sap-ai-sdk/orchestration`, only the one
  resolved from the app root is patched. Use `instrument(client)` for the others.

## Explicit API

```js
const { instrument, LlmtrailCallbackHandler, setRedactor } = require('@llmtrail/cap')

const client = instrument(new OrchestrationClient(config)) // with autoInstrument: false

await chain.invoke(input, { callbacks: [new LlmtrailCallbackHandler()] }) // LangChain

setRedactor((messages, kind) => messages.map(m => ({ ...m, parts: m.parts.map(maskEmails) })))
```

The LangChain handler skips SAP `OrchestrationClient` runs while auto-instrumentation is on (they
already have a span), so you can register it everywhere without double counting.

## What is emitted

See the [root README](https://github.com/llmtrail/llmtrail/blob/main/README.md#what-is-emitted) for the full table. CAP-specific attributes:

| Attribute | Spans | Metrics | Source |
|---|---|---|---|
| `cap.tenant` | ✓ | ✓ | `cds.context.tenant` |
| `cap.service` | ✓ | ✓ | served service handling the request |
| `cap.event` | ✓ | — | event / action name |
| `cap.user.hash` | ✓ | — | first 16 hex chars of SHA-256(salt + `cds.context.user.id`); anonymous users are skipped |

## GDPR / personal data

- **`captureContent` is off by default and should stay off in production unless you have a legal basis.**
  Prompts and completions often contain personal data. When enabled, they are stored in your
  telemetry backend, with its retention and access rules.
- The orchestration service reports the prompt **before** data masking, so captured input may contain
  data that the masking module removes before it reaches the model. Use a `redact` hook.
- A redact hook that throws, or a `redact` module that cannot be loaded, drops the content instead of
  recording it unredacted.
- `cap.user.hash` is pseudonymous data, not anonymous: without a salt, common ids (e-mails) can be
  recovered by brute force. Set `userHashSalt`, or `userHash: false`.
