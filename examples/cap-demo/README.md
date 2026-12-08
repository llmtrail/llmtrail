# cap-demo

A CAP app that calls SAP AI Core through `@sap-ai-sdk/orchestration`, with **no telemetry code of its
own**:

- `@cap-js/telemetry` (kind `telemetry-to-otlp`) sets up the OpenTelemetry SDK and exports OTLP/HTTP.
- `@llmtrail/cap` adds a `chat {model}` span, GenAI metrics and cost to every LLM call.

It runs either against a **local AI Core mock** (no SAP account needed) or against **real AI Core**.

## Contents

| File | Purpose |
|---|---|
| `package.json` | Dependencies and the whole telemetry + llmtrail configuration (`cds.requires`). |
| `srv/ask-service.cds` | `AskService` with two actions: `ask` (one completion) and `askStream` (streamed). |
| `srv/ask-service.js` | Handlers. Plain `OrchestrationClient` usage, no llmtrail imports. |
| `server.js` | Starts the AI Core mock on CAP `bootstrap` when `AICORE_MOCK=true`. |
| `mock/aicore-mock.js` | ~60-line HTTP server imitating the orchestration endpoint, including SSE streaming. |
| `requests.http` | Ready-made requests (VS Code REST Client / IntelliJ HTTP client). |
| `.env.example` | Environment variables. |

## Prerequisites

- Node.js ≥ 22.12.
- Something that receives **OTLP/HTTP on `localhost:4318`** and lets you look at traces and metrics.
  If you have nothing, use Grafana's all-in-one image (OTel Collector + Tempo + Prometheus + Loki +
  Grafana, with datasources preconfigured):

  ```sh
  docker run -d --name lgtm -p 3000:3000 -p 4317:4317 -p 4318:4318 grafana/otel-lgtm
  ```

  Grafana is at http://localhost:3000 (anonymous admin access). The container keeps everything in
  memory; removing it deletes the data.

## Step by step

### 1. Build llmtrail

The example uses the workspace packages, so build them first (from the repository root):

```sh
npm install
npm run build
```

### 2. Environment

```sh
cd examples/cap-demo
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_SERVICE_NAME=cap-demo
```

- `OTEL_EXPORTER_OTLP_ENDPOINT`: read by the OTLP exporters; `/v1/traces` and `/v1/metrics` are appended.
- `OTEL_EXPORTER_OTLP_PROTOCOL`: **required**. `@cap-js/telemetry` picks the exporter package from the
  protocol and only infers `grpc` for port 4317. For 4318 it must be `http/protobuf`, which maps to
  `@opentelemetry/exporter-*-otlp-proto` (both are dependencies of this app).
- `OTEL_SERVICE_NAME`: the `service.name` resource attribute (otherwise the `package.json` name is used).

### 3. Start

**With the mock** (no credentials):

```sh
npm run start:mock
```

`AICORE_MOCK=true` makes `server.js` start the mock on port 4005 (`AICORE_MOCK_PORT` to change it), and
makes the service create its clients with an explicit destination and deployment:

```js
new OrchestrationClient(config, { deploymentId: 'mock' }, { url: 'http://localhost:4005' })
```

so the SDK skips OAuth and deployment lookup and posts to
`http://localhost:4005/v2/inference/deployments/mock/v2/completion`.

**With real AI Core:**

```sh
export AICORE_SERVICE_KEY='{"clientid":"…","clientsecret":"…","url":"…","serviceurls":{"AI_API_URL":"…"}}'
npm start
```

The SDK reads the service key (or a bound `aicore` service in Cloud Foundry), gets a token and finds
the orchestration deployment of your resource group. You need an orchestration deployment in AI Core,
and access to the models you request (`gpt-4o`, `gpt-4o-mini` by default).

In both cases the log should contain:

```
[telemetry] - …
[llmtrail] - instrumented @sap-ai-sdk/orchestration at …/dist/index.js     (with DEBUG=llmtrail)
[cds] - server listening on { url: 'http://localhost:4004' }
```

### 4. Send requests

Use [requests.http](requests.http), or curl (mocked users: `alice` has no password):

```sh
curl -u alice: -H 'content-type: application/json' \
  -d '{"question":"What is OpenTelemetry?","model":"gpt-4o"}' \
  http://localhost:4004/odata/v4/ask/ask

curl -u alice: -H 'content-type: application/json' \
  -d '{"question":"What is SAP CAP?"}' \
  http://localhost:4004/odata/v4/ask/askStream
```

For metrics worth looking at, send a few dozen:

```sh
for i in $(seq 30); do
  curl -s -u alice: -H 'content-type: application/json' \
    -d '{"question":"hi","model":"gpt-4o"}' http://localhost:4004/odata/v4/ask/ask > /dev/null
done
```

### 5. Look at the traces

Grafana → **Explore** → datasource **Tempo** → TraceQL:

```
{ resource.service.name = "cap-demo" && name =~ "chat.*" }
```

Each request is one trace:

```
POST                                    (HTTP server span, @cap-js/telemetry)
└─ AskService - tx                      (CAP)
   └─ AskService - handle ask
      └─ chat gpt-4o                    (llmtrail)
         └─ post → POST                 (Cloud SDK HTTP call to AI Core)
```

Open the `chat gpt-4o` span. Its attributes include:

| Attribute | Example value (mock) |
|---|---|
| `gen_ai.operation.name` | `chat` |
| `gen_ai.provider.name` | `sap.ai_core` |
| `gen_ai.request.model` | `gpt-4o` |
| `gen_ai.response.model` | `gpt-4o-mock` |
| `gen_ai.usage.input_tokens` / `output_tokens` | `42` / `6` |
| `gen_ai.response.finish_reasons` | `["stop"]` |
| `llmtrail.cost` / `llmtrail.cost.currency` | `0.000165` / `USD` |
| `cap.service` / `cap.event` | `AskService` / `ask` |
| `cap.user.hash` | 16 hex characters (hash of `alice`) |

The streamed action also has `gen_ai.request.stream = true` and
`gen_ai.response.time_to_first_chunk`.

### 6. Look at the metrics

Metrics are exported every 10 s (configured here; the default is 60 s). Grafana → **Explore** →
**Prometheus**:

```promql
# tokens per second by model and direction
sum by (gen_ai_request_model, gen_ai_token_type) (rate(gen_ai_client_token_usage_sum[5m]))

# p95 latency by model
histogram_quantile(0.95, sum by (le, gen_ai_request_model) (rate(gen_ai_client_operation_duration_seconds_bucket[5m])))

# accumulated cost
sum by (gen_ai_request_model, llmtrail_cost_currency) (llmtrail_cost_total)
```

More queries in [docs/telemetry-reference.md](../../docs/telemetry-reference.md).

### 7. Stop and clean up

`Ctrl+C` stops the app and the mock. `docker rm -f lgtm` removes the Grafana stack and its data.

## Configuration explained

```jsonc
"cds": { "requires": {
  "telemetry": {
    "kind": "telemetry-to-otlp",            // OTLP exporters, endpoint and protocol from OTEL_* env vars
    "metrics": {
      "exporter": {                         // declared explicitly only to set the temporality
        "module": "@opentelemetry/exporter-metrics-otlp-proto",
        "class": "OTLPMetricExporter",
        "config": { "temporalityPreference": 1 }   // 1 = CUMULATIVE, see below
      },
      "config": { "exportIntervalMillis": 10000, "exportTimeoutMillis": 5000 }
    }
  },
  "llmtrail": {
    "autoInstrument": true,                 // patch OrchestrationClient at startup (default)
    "captureContent": false,                // no prompts/answers in spans (default)
    "pricing": {                            // USD per 1M tokens, example values
      "gpt-4o":      { "input": 2.5,  "output": 10,  "per": 1000000, "currency": "USD" },
      "gpt-4o-mini": { "input": 0.15, "output": 0.6, "per": 1000000, "currency": "USD" }
    }
  }
}}
```

- **Temporality.** `@cap-js/telemetry` exports metrics as **delta** by default (what Dynatrace expects).
  Prometheus' OTLP receiver only accepts **cumulative** and rejects delta counters and histograms
  (`invalid temporality and type combination`), which shows up as "0 series returned". Keep the default
  when exporting to Dynatrace.
- **Pricing.** The prices are illustrative; use your contract's. The mock answers with model names
  ending in `-mock` (`gpt-4o-mock`); cost is still computed because `gpt-4o` matches as a prefix.
  Currency can be any string, e.g. `"CU"` for SAP capacity units.
- **Content capture.** Set `captureContent: true` to see `gen_ai.input.messages` and
  `gen_ai.output.messages` on the spans. Read [docs/cap.md](../../docs/cap.md) about redaction and
  GDPR before doing this outside a demo.

## Variations to try

| Try | Change | Expect |
|---|---|---|
| Errors | Against real AI Core, ask for a model that doesn't exist (`"model":"does-not-exist"`) | `chat` span with status ERROR and `error.type` (HTTP status); the action fails exactly as it would without llmtrail |
| Disable | `LLMTRAIL_DISABLED=true npm run start:mock` | Same app behaviour, no `chat` spans |
| No telemetry | Remove `@cap-js/telemetry` from `dependencies` | Same app behaviour, nothing exported |
| Console only | `"kind": "telemetry-to-console"` | Spans printed to the terminal |
| New metric names | `"semconv": "genai-0.1"` in `llmtrail` | `gen_ai_client_inference_*` metrics |
