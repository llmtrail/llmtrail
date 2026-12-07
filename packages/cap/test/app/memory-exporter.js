// In-memory exporters plugged into @cap-js/telemetry (cds.requires.telemetry.*.exporter).
const { InMemorySpanExporter } = require('@opentelemetry/sdk-trace-base')
const { InMemoryMetricExporter, AggregationTemporality } = require('@opentelemetry/sdk-metrics')

class MemorySpanExporter extends InMemorySpanExporter {
  constructor() {
    super()
    globalThis.__llmtrailSpans = this
  }
}

class MemoryMetricExporter extends InMemoryMetricExporter {
  constructor() {
    super(AggregationTemporality.CUMULATIVE)
    globalThis.__llmtrailMetrics = this
  }
}

module.exports = { MemorySpanExporter, MemoryMetricExporter }
