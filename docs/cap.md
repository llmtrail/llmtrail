# @llmtrail/cap — technical guide

`@llmtrail/cap` is a CAP plugin. Added to a CAP Node.js app, it instruments every LLM call made through
`@sap-ai-sdk/orchestration` (including the ones `@sap-ai-sdk/langchain` makes) without code changes,
and adds CAP context to the telemetry. It uses [`@llmtrail/core`](core.md) for everything that is not
CAP-specific.

- Source: `packages/cap/src`, entry `packages/cap/cds-plugin.js`
- Peers: `@llmtrail/core`, `@sap/cds` ≥ 9, `@sap-ai-sdk/orchestration` ^2 (optional)
- Node.js ≥ 22.12 (needed for `require()` of the ESM-only SAP AI SDK)

## Contents

- [Quick start](#quick-start)
- [What happens at startup](#what-happens-at-startup)
- [Configuration](#configuration)
- [CAP context](#cap-context)
- [How the SDK is patched](#how-the-sdk-is-patched)
- [Explicit API](#explicit-api)
- [Running locally](#running-locally)
- [Running on SAP BTP](#running-on-sap-btp)
- [Logging and diagnostics](#logging-and-diagnostics)
- [Limitations](#limitations)

## Quick start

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

Start the app as usual (`cds watch`, `cds-serve`). With the default `@cap-js/telemetry` kind
(`telemetry-to-console`), spans are printed to the console; LLM calls show up as `chat <model>`.

## What happens at startup

```
cds-serve / cds watch
 └─ cds.plugins
     ├─ fetch: every dependency of the app's package.json (and devDependencies when
     │         NODE_ENV ≠ production) that has a "<pkg>/cds-plugin" file
     ├─ load prioritized plugins first: @cap-js/telemetry  ─► registers the OTel SDK
     └─ load the rest: @llmtrail/cap/cds-plugin.js
          module.exports = require('./dist/plugin.js').activate()   ◄── a Promise; CAP awaits it
             activate()  (memoized: runs once per process, never rejects)
               1. LLMTRAIL_DISABLED=true?  ─► stop
               2. conf = cds.env.requires.llmtrail
               3. core.configure({ captureContent, pricing, providerName, semconv,
                                   redact (module, only if captureContent),
                                   contextProvider: capContextProvider(cds, …) })
               4. trackServices(cds): on every 'serving' event, prepend an on('*') interceptor
               5. captureContent? ─► log a warning
               6. autoInstrument !== false ─► patchOrchestration(cds.root)
 └─ models are loaded, services served   (the SDK is patched before the first request)
```

Notes:

- The plugin is only loaded if `@llmtrail/cap` is a (dev)dependency **of the app**; a transitive
  dependency is not enough.
- CAP awaits the exported promise. With a CommonJS app, CAP `require`s the plugin and the promise is
  adopted by its async loader; with an ESM app (`"type": "module"`) it is imported and its `default`
  awaited. Both paths were checked against `@sap/cds` 10.2.2 (`lib/plugins.js`).
- The plugin also runs in other `cds` commands that load plugins (e.g. builds). It only configures core
  and patches a class in memory, so this is harmless.

## Configuration

`cds.requires.llmtrail`, from `package.json`, `.cdsrc.json`, profiles or `CDS_CONFIG`. The plugin's own
`package.json` provides the defaults `autoInstrument: true`, `captureContent: false`.

| Option | Type | Default | Description |
|---|---|---|---|
| `autoInstrument` | boolean | `true` | Patch `OrchestrationClient` at startup. With `false`, use `instrument(client)`. |
| `captureContent` | boolean | `false` | Record prompts and completions. See [privacy](#privacy). |
| `redact` | string | — | Path, relative to the app root (or absolute), of a CommonJS module exporting `(messages, kind) => messages \| null`, as `module.exports`, `default` or `redact`. Only loaded when `captureContent` is true. |
| `pricing` | object | `{}` | `{ "<model or prefix>": { input, output, per?, currency? } }`. See [core › Cost](core.md#cost). |
| `providerName` | string | `sap.ai_core` | `gen_ai.provider.name`. |
| `semconv` | `v1.41.0` \| `genai-0.1` | `v1.41.0` | Metric names. See [telemetry-reference.md](telemetry-reference.md). |
| `userHash` | boolean | `true` | Add `cap.user.hash` to spans. |
| `userHashSalt` | string | env `LLMTRAIL_USER_HASH_SALT`, else empty | Secret prefix for the user hash. |

| Environment variable | Effect |
|---|---|
| `LLMTRAIL_DISABLED=true` (or any value except `false`/`0`) | The plugin does nothing: no configuration, no patch, no context handler. |
| `LLMTRAIL_USER_HASH_SALT` | Salt for `cap.user.hash`, if `userHashSalt` is not configured. |

Profiles work as for any CAP configuration:

```json
"llmtrail": {
  "pricing": { "gpt-4o": { "input": 2.5, "output": 10 } },
  "[development]": { "captureContent": true, "redact": "./srv/redact.js" }
}
```

Configuration is read once at startup. To change options at runtime, call `configure()` (re-exported).

### Redaction module

```js
// srv/redact.js
module.exports = (messages, kind) =>
  messages.map(m => ({
    ...m,
    parts: m.parts.map(p => (p.type === 'text' ? { ...p, content: maskPersonalData(p.content) } : p)),
  }))
```

If the module cannot be loaded (wrong path, ESM-only module, no function exported), the plugin logs a
warning and installs a redactor that drops all content: with `captureContent` on, a broken redactor
never results in unredacted content. A redactor that throws at runtime also drops the content.

## CAP context

| Attribute | Spans | Metrics | Source |
|---|---|---|---|
| `cap.tenant` | ✓ | ✓ | `cds.context.tenant` |
| `cap.service` | ✓ | ✓ | name of the served service whose handler is running |
| `cap.event` | ✓ | — | event of that service call (`READ`, `classify`…); falls back to `cds.context.event` |
| `cap.user.hash` | ✓ | — | first 16 hex characters of SHA-256(`salt` + `cds.context.user.id`) |

### Why service and event do not come from `cds.context`

`cds.context` is the root `EventContext` of the request: it carries tenant, user, locale and correlation
id, but not the `cds.Request` of the handler currently running (which may be a nested call to another
service). The plugin therefore registers, for every served service, an interceptor that runs before all
other `on` handlers:

```js
cds.on('serving', srv => srv.prepend(() =>
  srv.on('*', (req, next) => als.run({ service: srv.name, event: req.event }, next))))
```

`als` is an `AsyncLocalStorage` private to the plugin. Every LLM call made while that handler (or
anything it awaits) runs sees the innermost served service. Calls made outside a served service's
handlers (startup code, timers, `cds.spawn` jobs) have no `cap.service`/`cap.event`.

The interceptor only calls `next()` inside `als.run()`; it does not change the request, the result or
errors.

### Tenant

`cds.context.tenant` is set by CAP authentication: from the token (`zid`) with XSUAA/IAS, or from the
mocked user's `tenant` **only if multitenancy is enabled** (`cds.requires.multitenancy`); without it, CAP
removes `tenant` from mocked users. A single-tenant app has no `cap.tenant`.

### User

`cds.context.user.id` is hashed; anonymous users (`_is_anonymous`, or id `anonymous`) are skipped. The
hash allows correlating calls of the same user across spans without storing the id. It is pseudonymous:
without a secret salt, ids from a small or guessable set (e-mail addresses) can be recovered by brute
force. Set a salt in production, or `userHash: false`.

## How the SDK is patched

`patchOrchestration(cds.root)` (in `src/patch.ts`):

1. `createRequire(join(cds.root, 'package.json')).resolve('@sap-ai-sdk/orchestration')`. Resolving from
   the app root gives the copy the app uses. The package's export map has only a `default` condition,
   which CommonJS resolution accepts. If it cannot be resolved → `{ patched: false, reason: '… is not installed' }`.
2. `await import(pathToFileURL(path).href)`. Node keeps one instance per module URL, shared by `import`
   and by `require(esm)`, so this is the same module (and class) the app gets.
3. `instrumentPrototype(OrchestrationClient.prototype)` from core: wraps `chatCompletion` and `stream`.
4. Any failure is caught and reported as `{ patched: false, reason }`; startup continues.

The patch is idempotent and reversible (`unpatchOrchestration(root)`). Because the prototype is patched,
all clients are covered: those created before the patch, inside libraries (`@sap-ai-sdk/langchain`
creates a client per call) and in any CAP service. See
[architecture.md › Why prototype patching](architecture.md#why-prototype-patching-and-not-loader-hooks)
for the reasoning and alternatives.

## Explicit API

```js
const {
  configure,                 // core.configure: change options at runtime
  instrument,                // instrument one client (autoInstrument: false, or another SDK copy)
  LlmtrailCallbackHandler,   // LangChain handler (deduplicated against the auto patch)
  setRedactor,               // set the redaction hook from code
  activate,                  // the plugin's activation (already run by CAP)
  patchOrchestration, unpatchOrchestration,
} = require('@llmtrail/cap')
```

```js
// srv/server.js — redactor defined in code instead of `cds.requires.llmtrail.redact`
const cds = require('@sap/cds')
const { setRedactor } = require('@llmtrail/cap')
setRedactor((messages) => messages.map(stripEmails))
module.exports = cds.server
```

## Running locally

| Goal | Telemetry setup |
|---|---|
| See spans in the terminal | `@cap-js/telemetry` default kind `telemetry-to-console`. Nothing else to install. |
| Full UI (traces + metrics) | `docker run -d --name lgtm -p 3000:3000 -p 4317:4317 -p 4318:4318 grafana/otel-lgtm`, then `kind: telemetry-to-otlp` with the OTLP env vars and cumulative metrics, as in [the example](../examples/cap-demo/README.md). |
| No AI Core credentials | Point the SDK at a mock with a destination: `new OrchestrationClient(config, { deploymentId: 'x' }, { url: 'http://localhost:4005' })` — see `examples/cap-demo/mock/`. |

## Running on SAP BTP

llmtrail needs nothing BTP-specific: choose the backend in `@cap-js/telemetry` and bind it.

| Backend | `cds.requires.telemetry.kind` | Extra dependencies | Binding |
|---|---|---|---|
| SAP Cloud Logging | `to-cloud-logging` | `@grpc/grpc-js`, `@opentelemetry/exporter-trace-otlp-grpc`, `@opentelemetry/exporter-metrics-otlp-grpc` | Cloud Logging instance created with `{"ingest_otlp": {"enabled": true}}` |
| Dynatrace | `to-dynatrace` | `@opentelemetry/exporter-trace-otlp-proto`, `@opentelemetry/exporter-metrics-otlp-proto` | Dynatrace service with a token with `openTelemetryTrace.ingest` and `metrics.ingest` scopes |
| Any OTLP endpoint (Grafana Cloud, own Collector…) | `to-otlp` | `@opentelemetry/exporter-*-otlp-proto` (or `-grpc`/`-http`) | `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_HEADERS` |

Example `mta.yaml` excerpt for SAP Cloud Logging:

```yaml
modules:
  - name: my-app-srv
    type: nodejs
    path: gen/srv
    # LLMTRAIL_USER_HASH_SALT: set it outside the mta.yaml (it is a secret), e.g.
    #   cf set-env my-app-srv LLMTRAIL_USER_HASH_SALT "<random value>"  (then restage)
    #   or inject it from your CI/CD secret store at deploy time
    requires:
      - name: my-cloud-logging
      - name: my-aicore            # SAP AI Core binding used by @sap-ai-sdk
resources:
  - name: my-cloud-logging
    type: org.cloudfoundry.managed-service
    parameters:
      service: cloud-logging
      service-plan: standard
      config:
        ingest_otlp:
          enabled: true
```

**Metric temporality.** `@cap-js/telemetry` exports metrics with **delta** temporality unless the
exporter config says otherwise. Dynatrace expects delta. Prometheus-based backends (Prometheus, Mimir,
Grafana's OTLP endpoint in many setups) reject delta histograms and counters with
`invalid temporality and type combination`. For those, declare the metrics exporter with
`"config": { "temporalityPreference": 1 }` (cumulative), or convert in an OTel Collector
(`deltatocumulative` processor).

Production checklist:

- `captureContent` off (default); if you need it, only with a `redact` module and a legal basis.
- `LLMTRAIL_USER_HASH_SALT` set from a secret, or `userHash: false`.
- A price table matching how you are billed (SAP AI Core generative AI hub bills in capacity units).
- One `@opentelemetry/api` in the deployed `node_modules` (`npm ls @opentelemetry/api`).

## Logging and diagnostics

The plugin logs through `cds.log('llmtrail')`:

| Level | Messages |
|---|---|
| debug | `instrumented @sap-ai-sdk/orchestration at <path>`, `auto-instrumentation skipped: <reason>`, `disabled via LLMTRAIL_DISABLED`, `autoInstrument is off …` |
| warn | `captureContent is on …`, redact module problems, activation failure |

Enable debug with `DEBUG=llmtrail` or `"cds": { "log": { "levels": { "llmtrail": "debug" } } }`.
Telemetry-internal failures in core go to the OTel diag logger (see [core › guarantees](core.md#error-handling-guarantees)).
More in [troubleshooting.md](troubleshooting.md).

## Limitations

- Only `@sap-ai-sdk/orchestration` is patched automatically (`chatCompletion`, `stream`).
  `@sap-ai-sdk/foundation-models` clients and `OrchestrationEmbeddingClient` are not instrumented yet.
- Only the SDK copy resolved from `cds.root` is patched.
- A stream that is never consumed and never aborted leaves its span open (it is never exported).
- `cap.tenant` requires multitenancy or real tokens carrying a tenant.

## Privacy

- Message content is not recorded unless `captureContent` is true.
- With SAP AI Core data masking, the prompt reported by the service (`intermediate_results.templating`)
  is the one **before** masking: captured input can contain data the model never saw.
- The user id is never emitted; see [User](#user) for the hash's limits.
- Metrics never carry user, event or content.
