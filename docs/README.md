# llmtrail documentation

| Document | Read it when you want to… |
|---|---|
| [architecture.md](architecture.md) | understand the design: packages, the API-only rule, the lifecycle of an instrumented call, why prototype patching, global state. |
| [core.md](core.md) | use `@llmtrail/core` directly (any Node.js app), instrument clients by hand, write an adapter, or understand streaming, cost, content capture and redaction in detail. |
| [cap.md](cap.md) | add llmtrail to a CAP app: startup sequence, every configuration option, CAP context, BTP backends, production checklist. |
| [telemetry-reference.md](telemetry-reference.md) | know exactly which spans, attributes and metrics are emitted, their Prometheus names, and example PromQL / TraceQL queries. |
| [../examples/cap-demo/README.md](../examples/cap-demo/README.md) | run the demo end to end on your machine with a local Grafana stack, step by step. |
| [development.md](development.md) | build, test or extend the repository. |
| [troubleshooting.md](troubleshooting.md) | find out why spans or metrics don't show up. |

## Five-minute path

1. Read the root [README](../README.md).
2. Run [the demo](../examples/cap-demo/README.md) with `npm run start:mock` and the `grafana/otel-lgtm` container.
3. Read [cap.md › Quick start](cap.md) to add it to your own app.
