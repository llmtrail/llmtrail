# Troubleshooting

Start with the plugin's debug log: `DEBUG=llmtrail cds-serve` (or `cds watch`). On startup you should see

```
[llmtrail] - instrumented @sap-ai-sdk/orchestration at /…/node_modules/@sap-ai-sdk/orchestration/dist/index.js
```

## No `chat …` spans at all

| Check | How |
|---|---|
| Is the plugin loaded? | The debug line above appears. If not: `@llmtrail/cap` must be in the **app's** `dependencies` (or `devDependencies` outside production), and its `dist/` must exist (build it when using the repo). |
| Was the SDK patched? | `auto-instrumentation skipped: <reason>` explains why: SDK not installed in the app, unexpected export, `autoInstrument: false`, `LLMTRAIL_DISABLED`. |
| Is there an OTel SDK? | Without `@cap-js/telemetry` (or another SDK) nothing is recorded by design. With `telemetry-to-console` you should see spans in the console. |
| Several copies of the SAP SDK? | `npm ls @sap-ai-sdk/orchestration`. Only the copy resolved from the app root is patched; use `instrument(client)` for clients from other copies. |
| Several copies of the OTel API? | `npm ls @opentelemetry/api`. A copy newer than the one that registered the SDK sees no provider. Deduplicate (`npm dedupe`) or align versions. |
| Is the call made through `@sap-ai-sdk/orchestration`? | `@sap-ai-sdk/foundation-models` clients are not instrumented yet. |

## Spans exist but are not children of the CAP request

- Calls made outside a request (startup, timers) have no CAP parent: expected.
- `@cap-js/telemetry` must register its context manager (it does with its default setup). A custom SDK
  setup without an AsyncLocalStorage context manager breaks all parent/child relations.
- LangChain handler spans: the model's own HTTP calls are siblings of the `chat` span, not children
  (callbacks cannot change the active context).

## `cap.tenant` missing

The tenant comes from `cds.context.tenant`, set by authentication. With mocked users, CAP keeps the
user's `tenant` only if `cds.requires.multitenancy` is enabled. Single-tenant apps have no tenant.

## `cap.service` / `cap.event` missing

They are set by an interceptor on **served** services. LLM calls made outside a served service's
handler (e.g. in `server.js`, a timer, `cds.spawn`) don't have them.

## No tokens or no cost

- No `gen_ai.usage.*`: the provider did not report usage. For streams, the SAP SDK requests usage by
  default (`stream_options.include_usage`); if you override `stream_options` or the model does not
  support it, no usage chunk arrives. llmtrail does not estimate tokens.
- No `llmtrail.cost`: the model (response model, then requested model) has no valid entry in `pricing`,
  or one of the token counts is missing. Keys match exactly or as a prefix followed by `- @ : . _ /`.

## Prometheus shows no llmtrail metrics ("0 series returned")

1. Is the app running and sending? In Grafana, check that `service_name` has your service.
2. Collector logs / self-metrics: `otelcol_exporter_send_failed_metric_points_total` growing means the
   backend rejects data.
3. Prometheus log `invalid temporality and type combination`: `@cap-js/telemetry` sends **delta**
   metrics by default; Prometheus only accepts cumulative. Configure the metrics exporter with
   `"config": { "temporalityPreference": 1 }`:

   ```json
   "telemetry": {
     "kind": "telemetry-to-otlp",
     "metrics": {
       "exporter": {
         "module": "@opentelemetry/exporter-metrics-otlp-proto",
         "class": "OTLPMetricExporter",
         "config": { "temporalityPreference": 1 }
       }
     }
   }
   ```

4. Metrics are exported periodically (`@cap-js/telemetry` default 60 s; the example uses 10 s). Wait.

In `grafana/otel-lgtm`, component logs are off by default; start the container with
`-e ENABLE_LOGS_PROMETHEUS=true -e ENABLE_LOGS_OTELCOL=true` to see them (`docker logs lgtm`).

## `telemetry-to-otlp` fails with "Cannot find module 'undefined'" or similar

`@cap-js/telemetry` derives the exporter module from `OTEL_EXPORTER_OTLP_PROTOCOL`; it only infers
`grpc` for port 4317. For `:4318` set `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf` and install
`@opentelemetry/exporter-trace-otlp-proto` and `@opentelemetry/exporter-metrics-otlp-proto`.

## A stream span never shows up

The span ends when the stream ends. If your code never iterates `response.stream` and never aborts the
request, the span stays open and is never exported. Consume or abort every stream.

## Message content is missing although `captureContent` is true

- The `redact` module could not be loaded (look for a warning): content is dropped on purpose.
- The redactor returned `null`/`undefined` or threw.
- `captureContent` is read at startup by the CAP plugin; restart after changing it, or call `configure()`.

## Tests

- `cds.test` hides logs under `node --test`: `CDS_TEST_SILENT=false`.
- `Cannot find module '@cap-js/cds-test'`: it is a dev dependency of `@llmtrail/cap`; run `npm install`.
- Tests import `dist/`: run `npm run build` first (`npm test` at the root does it).
