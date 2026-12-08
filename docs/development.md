# Development

How the repository is organised, built and tested, and how to extend it.

## Requirements

- Node.js ≥ 22.12 (developed on 26). Tests rely on Node's built-in TypeScript type stripping.
- npm ≥ 10 (workspaces). pnpm is not required.
- Docker, optional, for the local Grafana stack.

## Layout

```
llmtrail/
├─ package.json            npm workspaces: packages/core, packages/cap, examples/*
├─ tsconfig.base.json      strict TS, module/moduleResolution NodeNext, target ES2022
├─ eslint.config.mjs       typescript-eslint; no-restricted-imports keeps core free of CAP / SAP SDK
├─ docs/                   this documentation
├─ packages/
│  ├─ core/
│  │  ├─ src/              see docs/core.md › Module map
│  │  └─ test/             *.test.mts + helpers.mts + fake-orchestration.mts
│  └─ cap/
│     ├─ cds-plugin.js     CAP entry point (plain JS, requires dist/)
│     ├─ src/              plugin.ts, cap-context.ts, patch.ts, config.ts, index.ts
│     └─ test/
│        ├─ app/           CAP test app with @cap-js/telemetry + in-memory exporters
│        ├─ app-plain/     same service, no @cap-js/telemetry (no OTel SDK)
│        └─ *.test.mts
└─ examples/cap-demo/      runnable demo (OTLP to localhost:4318, optional AI Core mock)
```

## Commands

| Command (repo root) | What it does |
|---|---|
| `npm install` | Installs all workspaces; `@llmtrail/core` is linked into `cap` and the example. |
| `npm run build` | `tsc` for core, then cap (`dist/`, with `.d.ts` and source maps). |
| `npm run lint` | ESLint on the whole repo. |
| `npm test` | Build, then the test suites of core and cap. |
| `npm run clean` | Removes `packages/*/dist`. |
| `npm test -w @llmtrail/core` | One package's tests (needs a prior build). |
| `node --test packages/core/test/cost.test.mts` | One test file (from the package directory paths). |

## Build

Both packages compile to **CommonJS** (`"type": "commonjs"`): CAP apps are mostly CommonJS, and
`cds-plugin.js` must be `require`-able. `module: NodeNext` keeps `import()` as a real dynamic import in
the output, which `patch.ts` needs to load the ESM-only SAP SDK.

`dist/` is not committed. `cds-plugin.js` requires `./dist/plugin.js`, so `@llmtrail/cap` must be built
before an app can load it (the published package contains `dist/`).

## Tests

All tests use `node:test` and `node:assert/strict`, written as `*.test.mts` and run with Node's type
stripping (no ts-node, vitest or jest). `.mts` is needed because the packages are CommonJS and Node does
not detect ESM syntax in `.ts` files there. Tests import the **built** code (`../dist/index.js`), so they
test what is published.

`node --test` runs each file in its own process. That matters: some tests need a process *without* an
OTel SDK, or a single `cds.test` server per process.

### core (`packages/core/test`)

| File | Covers |
|---|---|
| `helpers.mts` | `setupOtel()`: registers `BasicTracerProvider` + `InMemorySpanExporter`, a `MeterProvider` with a pull `MetricReader`, and the AsyncLocalStorage context manager; helpers to find spans and metric points. |
| `fake-orchestration.mts` | Doubles that reproduce the shapes of `@sap-ai-sdk/orchestration` 2.19.1: client, response, `OrchestrationStream` with `_pipe`, SSE behaviour (abort when not fully consumed, swallowed cancellation). |
| `cost.test.mts` | Price lookup and cost computation. |
| `llm-call.test.mts` | Span name/kind/attributes, parent/child, errors, idempotent end, cost, both metric profiles, context provider cardinality, content capture and redaction. |
| `orchestration.test.mts` | `requestModelOf`, `instrument`, `instrumentPrototype`, pass-through of results/errors, idempotency, every stream ending. |
| `langchain.test.mts` | The callback handler with real `@langchain/core` models, and deduplication. |
| `noop.test.mts` | Everything works without an OTel SDK. |
| `boundary.test.mts` | `dist/` has no CAP / SAP SDK imports; core has no runtime dependencies. |

### cap (`packages/cap/test`, run with `--test-concurrency=1`)

| File | Covers |
|---|---|
| `cap-context.test.mts` | Context provider: tenant, hashed user, salt, anonymous users, metric attributes. |
| `patch.test.mts` | Patching the SDK resolved from an app root; idempotency; missing SDK. |
| `integration.test.mts` | `cds.test` on `test/app` with the **real** `@sap-ai-sdk/orchestration` and `@cap-js/telemetry`, AI Core mocked with **nock** at the HTTP level: span hierarchy (CAP handler → chat → HTTP), attributes, cost, streaming with and without usage, AI Core errors, metrics through the app's `MeterProvider`. |
| `no-otel-sdk.test.mts` | `cds.test` on `test/app-plain` (no `@cap-js/telemetry`): the app behaves the same, including streams and errors. |

How the integration test gets telemetry out of `@cap-js/telemetry`: `test/app/package.json` configures
its exporters as `{ "module": "./memory-exporter.js", "class": "MemorySpanExporter" }` (resolved from
the app root). Those classes extend the SDK's in-memory exporters and expose themselves on
`globalThis`, where the test reads them. Metrics are flushed with `metrics.getMeterProvider().forceFlush()`.

The test app's service is plain CommonJS and loads the SDK with `require('@sap-ai-sdk/orchestration')`
(`require(esm)`), proving that the patch reaches CommonJS apps.

No credentials are needed: the SDK gets a destination `{ url: 'http://aicore.mock' }` and a fixed
`deploymentId`, so no OAuth or deployment lookup happens.

`cds.test` silences console output in `node --test`; run with `CDS_TEST_SILENT=false` to see CAP logs.

nock 15 note: use static reply bodies (`.reply(200, body)`); reply functions receive a fetch-style
request in this version.

## Extending

### Instrumenting another client

Use `LlmCall` (see [core.md](core.md#llmcall-the-generic-primitive)). For a reusable adapter in core:

1. Add duck-typed readers in a new folder (`src/<sdk>/extract.ts`): never import the SDK.
2. Wrap the methods like `sap-orchestration/instrument.ts`: check `isInsideLlmCall()`, start an
   `LlmCall`, run the original in `call.context`, pass results and errors through unchanged.
3. Add doubles that reproduce the real SDK shapes (read the installed package, don't guess) and tests
   for success, errors, idempotency and, if relevant, streaming.
4. Export it from `src/index.ts`.

### Adding attributes or metrics

1. Add the name to `semconv.ts`, with the convention version it comes from.
2. Set it in `llm-call.ts` (span) or `recordMetrics` (metrics). Metric attributes must stay
   low-cardinality.
3. Update [telemetry-reference.md](telemetry-reference.md).

### Another framework adapter

Create `packages/<framework>` depending on core. It must: call `configure()` with a `contextProvider`
for its context, and patch or wrap the SDK in its startup hook. Keep framework imports out of core.

## Release checklist (not automated yet)

- Version in `packages/*/package.json` **and** `packages/core/src/version.ts`.
- `npm run clean && npm run build && npm run lint && npm test`.
- `npm pack --dry-run` in each package: only `dist`, `README.md`, `LICENSE` (+ `cds-plugin.js` for cap).
- Publish core before cap.
