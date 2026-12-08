# cap-demo

A CAP app that calls SAP AI Core through `@sap-ai-sdk/orchestration`, with no telemetry code of its own:

- `@cap-js/telemetry` (kind `telemetry-to-otlp`) sets up the OpenTelemetry SDK and exports OTLP/HTTP.
- `@llmtrail/cap` adds a `chat {model}` span (plus GenAI metrics and cost) to every LLM call.

## Run

Prerequisite: something that receives OTLP/HTTP on `localhost:4318`. If you have nothing, the
quickest option is Grafana's all-in-one image (Collector + Tempo + Prometheus + Loki + Grafana):

```sh
docker run -d --name lgtm -p 3000:3000 -p 4317:4317 -p 4318:4318 grafana/otel-lgtm
# Grafana: http://localhost:3000   ·   remove with: docker rm -f lgtm
```

From the repository root:

```sh
npm install
npm run build
cd examples/cap-demo
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf   # required: not inferred for :4318
export OTEL_SERVICE_NAME=cap-demo
```

Then choose one of:

```sh
npm run start:mock    # local AI Core mock on :4005, no credentials
npm start             # real AI Core: set AICORE_SERVICE_KEY (or bind an aicore service)
```

Send requests with [requests.http](requests.http) or:

```sh
curl -u alice: -H 'content-type: application/json' \
  -d '{"question":"What is OpenTelemetry?","model":"gpt-4o"}' \
  http://localhost:4004/odata/v4/ask/ask
```

## What you should see

In Tempo, one trace per request:

```
POST                                    (HTTP server, @cap-js/telemetry)
└─ AskService - tx                      (CAP)
   └─ AskService - handle ask
      └─ chat gpt-4o                    (llmtrail: gen_ai.*, cap.*, llmtrail.cost)
         └─ post → POST                 (Cloud SDK + HTTP call to AI Core)
```

Find them in Grafana → Explore → Tempo with TraceQL:
`{ resource.service.name = "cap-demo" && name =~ "chat.*" }`

In Prometheus (checked with `grafana/otel-lgtm`):
`gen_ai_client_token_usage_{bucket,sum,count}`, `gen_ai_client_operation_duration_seconds_{bucket,sum,count}`,
`llmtrail_cost_total`. For example:

```promql
sum by (gen_ai_request_model, gen_ai_token_type) (rate(gen_ai_client_token_usage_sum[5m]))
sum by (gen_ai_request_model, llmtrail_cost_currency) (llmtrail_cost_total)
```

### Metric temporality

`@cap-js/telemetry` exports metrics with **delta** temporality by default (what Dynatrace expects).
Prometheus' OTLP receiver only accepts **cumulative** data and rejects delta histograms and counters
(`invalid temporality and type combination`), so this demo declares the metrics exporter explicitly
with `"temporalityPreference": 1` (cumulative) in `package.json`. Keep the default when exporting to
Dynatrace.

Model names returned by the mock end in `-mock` (e.g. `gpt-4o-mock`); cost is still computed because `gpt-4o` matches as a prefix.
