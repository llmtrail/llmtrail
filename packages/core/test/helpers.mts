import { context, metrics, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from '@opentelemetry/sdk-trace-base'
import { MeterProvider, MetricReader, type DataPoint, type Histogram } from '@opentelemetry/sdk-metrics'

class TestMetricReader extends MetricReader {
  protected override async onForceFlush(): Promise<void> {}
  protected override async onShutdown(): Promise<void> {}
}

export interface Otel {
  exporter: InMemorySpanExporter
  spans(): ReadableSpan[]
  span(name: string): ReadableSpan
  metric(name: string): Promise<DataPoint<number | Histogram>[]>
  shutdown(): Promise<void>
}

/** Register an in-memory tracer + meter provider as the global ones. */
export function setupOtel(): Otel {
  trace.disable()
  metrics.disable()
  context.disable()
  const contextManager = new AsyncLocalStorageContextManager().enable()
  context.setGlobalContextManager(contextManager)
  const exporter = new InMemorySpanExporter()
  const tracerProvider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] })
  trace.setGlobalTracerProvider(tracerProvider)
  const reader = new TestMetricReader()
  const meterProvider = new MeterProvider({ readers: [reader] })
  metrics.setGlobalMeterProvider(meterProvider)

  return {
    exporter,
    spans: () => exporter.getFinishedSpans(),
    span(name) {
      const s = exporter.getFinishedSpans().find(x => x.name === name)
      if (!s) throw new Error(`span "${name}" not found in [${exporter.getFinishedSpans().map(x => x.name).join(', ')}]`)
      return s
    },
    async metric(name) {
      const { resourceMetrics } = await reader.collect()
      for (const sm of resourceMetrics.scopeMetrics) {
        for (const m of sm.metrics) if (m.descriptor.name === name) return m.dataPoints as DataPoint<number | Histogram>[]
      }
      return []
    },
    async shutdown() {
      await tracerProvider.shutdown()
      await meterProvider.shutdown()
      trace.disable()
      metrics.disable()
      context.disable()
    },
  }
}
