# cap-demo

A CAP app that calls SAP AI Core through `@sap-ai-sdk/orchestration`, with no telemetry code of its own:

- `@cap-js/telemetry` (kind `telemetry-to-otlp`) sets up the OpenTelemetry SDK and exports OTLP/HTTP.
- `@llmtrail/cap` adds a `chat {model}` span (plus GenAI metrics and cost) to every LLM call.

## Run

Prerequisite: an OpenTelemetry Collector listening on `localhost:4318` (OTLP/HTTP), for example forwarding traces to Tempo and metrics to Prometheus.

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

In Prometheus (names after the Collector's OTLP → Prometheus translation, which may add unit suffixes):
`gen_ai_client_token_usage`, `gen_ai_client_operation_duration_seconds`, `llmtrail_cost`.

Model names returned by the mock end in `-mock` (e.g. `gpt-4o-mock`); cost is still computed because `gpt-4o` matches as a prefix.
