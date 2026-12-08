# Telemetry reference

Everything llmtrail emits. Names are defined in `packages/core/src/semconv.ts`.

## Conventions and versions

| Profile | Source | Used for |
|---|---|---|
| `v1.41.0` (default) | OpenTelemetry semantic conventions v1.41.0, GenAI docs (`docs/gen-ai/gen-ai-spans.md`, `gen-ai-metrics.md`). Last release in which the GenAI conventions lived in the main repository; the names are still exported by `@opentelemetry/semantic-conventions` 1.45.0 (incubating). | Span attributes and metrics |
| `genai-0.1` (opt-in) | `open-telemetry/semantic-conventions-genai` v0.1.0 (`client-inference.md`, `gen-ai-token-metrics.md`). | Metrics (span attributes are identical) |

Select with `semconv` in the configuration. Both are in **Development** status: names may change in
future releases.

Instrumentation scope: `@llmtrail/core` with the package version.

## Span

| Property | Value |
|---|---|
| Name | `{gen_ai.operation.name} {gen_ai.request.model}`, e.g. `chat gpt-4o`; `chat` if the model is unknown |
| Kind | `CLIENT` |
| Parent | the active span when the call starts (in CAP: the handler span created by `@cap-js/telemetry`) |
| Children | spans created while the call runs, e.g. the HTTP request to SAP AI Core |
| Status | `UNSET` on success; `ERROR` with the error message on failure |
| Events | `exception` (via `recordException`) on failure, if the error is an `Error` |
| End | when the call settles; for streams, when the stream ends (see [core › Streaming](core.md#streaming)) |

### Attributes

| Attribute | Type | Requirement in the spec | When llmtrail sets it |
|---|---|---|---|
| `gen_ai.operation.name` | string | Required | always: `chat` |
| `gen_ai.provider.name` | string | Required | always: `sap.ai_core` by default (no well-known value exists for SAP); LangChain handler: the model's `ls_provider` if it is a well-known value |
| `gen_ai.request.model` | string | Cond. required (if available) | when it can be read from the client configuration |
| `gen_ai.request.stream` | boolean | Cond. required | `true` for streamed calls; absent otherwise |
| `gen_ai.response.model` | string | Recommended | if the response carries it |
| `gen_ai.response.id` | string | Recommended | if the response carries it |
| `gen_ai.response.finish_reasons` | string[] | Recommended | non-empty finish reasons, one per choice |
| `gen_ai.response.time_to_first_chunk` | double (s) | Recommended (streams) | streamed calls: time from start to the first chunk |
| `gen_ai.usage.input_tokens` | int | Recommended | **only if the provider reported it** |
| `gen_ai.usage.output_tokens` | int | Recommended | **only if the provider reported it** |
| `error.type` | string | Cond. required (on error) | on failure: HTTP status (`429`, `500`…), else error name (`AbortError`, `TypeError`…), else `_OTHER` |
| `gen_ai.input.messages` | string (JSON) | Opt-in | only with `captureContent: true`, after redaction |
| `gen_ai.output.messages` | string (JSON) | Opt-in | only with `captureContent: true`, after redaction |
| `llmtrail.cost` | double | — (llmtrail) | when the model has a price and both token counts are known |
| `llmtrail.cost.currency` | string | — (llmtrail) | together with `llmtrail.cost` |
| `cap.tenant` | string | — (`@llmtrail/cap`) | when `cds.context.tenant` is set |
| `cap.service` | string | — (`@llmtrail/cap`) | when called from a served service's handler |
| `cap.event` | string | — (`@llmtrail/cap`) | idem; falls back to `cds.context.event` |
| `cap.user.hash` | string | — (`@llmtrail/cap`) | authenticated users, unless `userHash: false` |

Not emitted today (spec "recommended" or "conditionally required" attributes that are not available
from the SAP SDK without extra work): `server.address`, `server.port`, `gen_ai.request.temperature` and
other request parameters, `gen_ai.conversation.id`, cache and reasoning token counts.

## Metrics

### Common attributes

Every data point carries:

| Attribute | Notes |
|---|---|
| `gen_ai.operation.name` | `chat` |
| `gen_ai.provider.name` | |
| `gen_ai.request.model` | if known |
| `gen_ai.response.model` | if known |
| `cap.tenant`, `cap.service` | `@llmtrail/cap`, when known |

Never on metrics: `cap.user.hash`, `cap.event`, response ids, content. `error.type` is only on the
duration metric.

### Profile `v1.41.0` (default)

| Metric | Instrument | Unit | Extra attributes | Recorded |
|---|---|---|---|---|
| `gen_ai.client.operation.duration` | Histogram | `s` | `error.type` on failures | every call |
| `gen_ai.client.token.usage` | Histogram | `{token}` | `gen_ai.token.type` = `input` \| `output` | one point per known count |
| `llmtrail.cost` | Counter | — (see currency) | `llmtrail.cost.currency` | when a cost was computed |

### Profile `genai-0.1`

| Metric | Instrument | Unit | Extra attributes | Recorded |
|---|---|---|---|---|
| `gen_ai.client.inference.duration` | Histogram | `s` | `error.type` on failures | every call |
| `gen_ai.client.inference.usage.input_tokens` | Counter | `{token}` | `gen_ai.token.modality=unknown` | known and > 0 |
| `gen_ai.client.inference.usage.output_tokens` | Counter | `{token}` | `gen_ai.token.modality=unknown` | known and > 0 |
| `gen_ai.client.inference.operation.input_tokens` | Histogram | `{token}` | — | known (0 included) |
| `gen_ai.client.inference.operation.output_tokens` | Histogram | `{token}` | — | known (0 included) |
| `llmtrail.cost` | Counter | — | `llmtrail.cost.currency` | when a cost was computed |

`gen_ai.token.modality` is required by the spec; the SAP SDK does not report modality, hence `unknown`.

### Histogram buckets (advice)

- Durations: `0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92`
- Tokens: `1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864`

Percentiles computed from these buckets are interpolated: a p95 of "2.4 s" means "between 1.28 and 2.56 s".

### Names in Prometheus

Prometheus translates OTLP names (dots to underscores, unit suffixes, `_total` for counters). Checked
with `grafana/otel-lgtm` (Prometheus native OTLP receiver):

| OTLP | Prometheus |
|---|---|
| `gen_ai.client.operation.duration` | `gen_ai_client_operation_duration_seconds_{bucket,sum,count}` |
| `gen_ai.client.token.usage` | `gen_ai_client_token_usage_{bucket,sum,count}` |
| `llmtrail.cost` | `llmtrail_cost_total` |
| attribute `gen_ai.request.model` | label `gen_ai_request_model` (same pattern for all) |
| resource `service.name` | label `service_name` |

Other translation strategies (e.g. Prometheus with UTF-8 names enabled) keep the dots.

Useful queries:

```promql
# cost in the selected range, by model and currency
sum by (gen_ai_request_model, llmtrail_cost_currency) (increase(llmtrail_cost_total[$__range]))

# cost per tenant (multitenant apps)
sum by (cap_tenant, llmtrail_cost_currency) (increase(llmtrail_cost_total[1d]))

# tokens per second by model and direction
sum by (gen_ai_request_model, gen_ai_token_type) (rate(gen_ai_client_token_usage_sum[5m]))

# p95 latency by model
histogram_quantile(0.95, sum by (le, gen_ai_request_model) (rate(gen_ai_client_operation_duration_seconds_bucket[5m])))

# error ratio
sum(rate(gen_ai_client_operation_duration_seconds_count{error_type!=""}[5m]))
  / sum(rate(gen_ai_client_operation_duration_seconds_count[5m]))
```

### Traces (TraceQL, Tempo)

```
{ name =~ "chat.*" }                                              # all LLM calls
{ span.gen_ai.request.model = "gpt-4o" && duration > 2s }          # slow gpt-4o calls
{ span.error.type = "429" }                                       # rate-limited calls
{ span.cap.service = "SupportService" } | select(span.llmtrail.cost, span.gen_ai.usage.input_tokens)
```
