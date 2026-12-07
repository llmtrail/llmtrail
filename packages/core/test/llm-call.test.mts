import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import { configure, LlmCall, resetConfig, errorType } from '../dist/index.js'
import { setupOtel, type Otel } from './helpers.mts'

let otel: Otel
beforeEach(() => {
  resetConfig()
  otel = setupOtel()
})
afterEach(async () => {
  await otel.shutdown()
  resetConfig()
})

test('span name, kind and GenAI attributes', () => {
  const call = LlmCall.start({ requestModel: 'gpt-4o' })
  call.end({
    responseModel: 'gpt-4o-2024-08-06',
    responseId: 'chatcmpl-1',
    finishReasons: ['stop'],
    inputTokens: 12,
    outputTokens: 34,
  })
  const s = otel.span('chat gpt-4o')
  assert.equal(s.kind, SpanKind.CLIENT)
  assert.deepEqual(s.attributes, {
    'gen_ai.operation.name': 'chat',
    'gen_ai.provider.name': 'sap.ai_core',
    'gen_ai.request.model': 'gpt-4o',
    'gen_ai.response.model': 'gpt-4o-2024-08-06',
    'gen_ai.response.id': 'chatcmpl-1',
    'gen_ai.response.finish_reasons': ['stop'],
    'gen_ai.usage.input_tokens': 12,
    'gen_ai.usage.output_tokens': 34,
  })
  assert.equal(s.status.code, SpanStatusCode.UNSET)
})

test('unknown model: span named after the operation, no model attribute', () => {
  LlmCall.start({}).end()
  const s = otel.span('chat')
  assert.equal(s.attributes['gen_ai.request.model'], undefined)
  assert.equal(s.attributes['gen_ai.usage.input_tokens'], undefined)
})

test('span is a child of the active span; context() makes it the parent of inner spans', async () => {
  const tracer = trace.getTracer('test')
  await tracer.startActiveSpan('POST /odata/v4/ask', async parent => {
    const call = LlmCall.start({ requestModel: 'gpt-4o' })
    await context.with(call.context, async () => {
      tracer.startSpan('POST /v2/inference').end()
    })
    call.end()
    parent.end()
  })
  const parent = otel.span('POST /odata/v4/ask')
  const chat = otel.span('chat gpt-4o')
  const http = otel.span('POST /v2/inference')
  assert.equal(chat.parentSpanContext?.spanId, parent.spanContext().spanId)
  assert.equal(http.parentSpanContext?.spanId, chat.spanContext().spanId)
  assert.equal(chat.spanContext().traceId, parent.spanContext().traceId)
})

test('errors: error.type, exception event and status', () => {
  const err = Object.assign(new Error('Request failed with status code 429'), {
    cause: { response: { status: 429 } },
  })
  LlmCall.start({ requestModel: 'gpt-4o' }).fail(err)
  const s = otel.span('chat gpt-4o')
  assert.equal(s.attributes['error.type'], '429')
  assert.equal(s.status.code, SpanStatusCode.ERROR)
  assert.equal(s.status.message, 'Request failed with status code 429')
  assert.equal(s.events[0]?.name, 'exception')
})

test('errorType falls back to the error name and to _OTHER', () => {
  assert.equal(errorType(new TypeError('x')), 'TypeError')
  assert.equal(errorType(Object.assign(new Error('x'), { name: 'AbortError' })), 'AbortError')
  assert.equal(errorType('boom'), '_OTHER')
  assert.equal(errorType(undefined), '_OTHER')
})

test('end() is idempotent and fail() after end() does nothing', () => {
  const call = LlmCall.start({ requestModel: 'm' })
  call.end({ inputTokens: 1, outputTokens: 1 })
  call.end({ inputTokens: 5, outputTokens: 5 })
  call.fail(new Error('late'))
  assert.equal(otel.spans().length, 1)
  assert.equal(otel.spans()[0]!.attributes['gen_ai.usage.input_tokens'], 1)
  assert.equal(otel.spans()[0]!.status.code, SpanStatusCode.UNSET)
})

test('cost on span and as counter, only for priced models', async () => {
  configure({ pricing: { 'gpt-4o': { input: 2.5, output: 10, per: 1_000_000, currency: 'USD' } } })
  LlmCall.start({ requestModel: 'gpt-4o' }).end({ responseModel: 'gpt-4o-2024-08-06', inputTokens: 1000, outputTokens: 100 })
  LlmCall.start({ requestModel: 'mistral-large' }).end({ inputTokens: 1000, outputTokens: 100 })
  const priced = otel.span('chat gpt-4o')
  assert.equal(priced.attributes['llmtrail.cost'], (1000 * 2.5 + 100 * 10) / 1_000_000)
  assert.equal(priced.attributes['llmtrail.cost.currency'], 'USD')
  assert.equal(otel.span('chat mistral-large').attributes['llmtrail.cost'], undefined)

  const points = await otel.metric('llmtrail.cost')
  assert.equal(points.length, 1)
  assert.equal(points[0]!.value, 0.0035)
  assert.equal(points[0]!.attributes['llmtrail.cost.currency'], 'USD')
})

test('legacy metrics: token usage split by gen_ai.token.type, duration in seconds', async () => {
  LlmCall.start({ requestModel: 'gpt-4o' }).end({ responseModel: 'gpt-4o', inputTokens: 10, outputTokens: 20 })
  const tokens = await otel.metric('gen_ai.client.token.usage')
  const byType = Object.fromEntries(tokens.map(p => [p.attributes['gen_ai.token.type'], (p.value as any).sum]))
  assert.deepEqual(byType, { input: 10, output: 20 })

  const duration = await otel.metric('gen_ai.client.operation.duration')
  assert.equal(duration.length, 1)
  const h = duration[0]!.value as any
  assert.equal(h.count, 1)
  assert.ok(h.sum >= 0 && h.sum < 5, 'duration is in seconds')
  assert.deepEqual(duration[0]!.attributes, {
    'gen_ai.operation.name': 'chat',
    'gen_ai.provider.name': 'sap.ai_core',
    'gen_ai.request.model': 'gpt-4o',
    'gen_ai.response.model': 'gpt-4o',
  })
})

test('no token metrics when the provider did not report usage', async () => {
  LlmCall.start({ requestModel: 'gpt-4o' }).end({})
  assert.deepEqual(await otel.metric('gen_ai.client.token.usage'), [])
  assert.equal((await otel.metric('gen_ai.client.operation.duration')).length, 1)
})

test('failed call: duration carries error.type', async () => {
  LlmCall.start({ requestModel: 'gpt-4o' }).fail(new TypeError('x'))
  const [p] = await otel.metric('gen_ai.client.operation.duration')
  assert.equal(p!.attributes['error.type'], 'TypeError')
})

test('genai-0.1 profile: renamed metrics', async () => {
  configure({ semconv: 'genai-0.1' })
  LlmCall.start({ requestModel: 'gpt-4o' }).end({ inputTokens: 10, outputTokens: 0 })
  assert.equal((await otel.metric('gen_ai.client.inference.duration')).length, 1)
  assert.deepEqual(await otel.metric('gen_ai.client.operation.duration'), [])
  assert.deepEqual(await otel.metric('gen_ai.client.token.usage'), [])
  const input = await otel.metric('gen_ai.client.inference.usage.input_tokens')
  assert.equal(input[0]!.value, 10)
  assert.equal(input[0]!.attributes['gen_ai.token.modality'], 'unknown')
  assert.deepEqual(await otel.metric('gen_ai.client.inference.usage.output_tokens'), [], 'counters only get positive values')
  const opOut = await otel.metric('gen_ai.client.inference.operation.output_tokens')
  assert.equal((opOut[0]!.value as any).sum, 0)
})

test('context provider: span gets all attributes, metrics only the low-cardinality ones', async () => {
  configure({
    contextProvider: () => ({
      attributes: { 'cap.tenant': 't1', 'cap.service': 'AskService', 'cap.event': 'ask', 'cap.user.hash': 'abc' },
      metricAttributes: { 'cap.tenant': 't1', 'cap.service': 'AskService' },
    }),
  })
  LlmCall.start({ requestModel: 'gpt-4o' }).end({ inputTokens: 1, outputTokens: 1 })
  const s = otel.span('chat gpt-4o')
  assert.equal(s.attributes['cap.user.hash'], 'abc')
  assert.equal(s.attributes['cap.event'], 'ask')
  for (const name of ['gen_ai.client.token.usage', 'gen_ai.client.operation.duration']) {
    for (const p of await otel.metric(name)) {
      assert.equal(p.attributes['cap.tenant'], 't1')
      assert.equal(p.attributes['cap.user.hash'], undefined)
      assert.equal(p.attributes['cap.event'], undefined)
    }
  }
})

test('a throwing context provider does not break the call', () => {
  configure({ contextProvider: () => { throw new Error('nope') } })
  LlmCall.start({ requestModel: 'gpt-4o' }).end()
  assert.equal(otel.spans().length, 1)
})

test('content is not captured by default', () => {
  LlmCall.start({ requestModel: 'm', inputMessages: () => [{ role: 'user', parts: [{ type: 'text', content: 'hi' }] }] }).end({
    outputMessages: () => [{ role: 'assistant', parts: [{ type: 'text', content: 'yo' }] }],
  })
  const s = otel.span('chat m')
  assert.equal(s.attributes['gen_ai.input.messages'], undefined)
  assert.equal(s.attributes['gen_ai.output.messages'], undefined)
})

test('captureContent with redaction hook', () => {
  configure({
    captureContent: true,
    redact: (messages, kind) =>
      kind === 'output'
        ? null
        : messages.map(m => ({ ...m, parts: m.parts.map(p => ({ ...p, content: String(p.content).replace(/\d/g, '#') })) })),
  })
  const input = [{ role: 'user', parts: [{ type: 'text', content: 'my IBAN is 1234' }] }]
  LlmCall.start({ requestModel: 'm', inputMessages: () => input }).end({
    outputMessages: () => [{ role: 'assistant', parts: [{ type: 'text', content: 'ok' }] }],
  })
  const s = otel.span('chat m')
  assert.deepEqual(JSON.parse(String(s.attributes['gen_ai.input.messages'])), [
    { role: 'user', parts: [{ type: 'text', content: 'my IBAN is ####' }] },
  ])
  assert.equal(s.attributes['gen_ai.output.messages'], undefined, 'redactor returned null → dropped')
  assert.equal(input[0]!.parts[0]!.content, 'my IBAN is 1234', 'redactor gets a copy')
})

test('a throwing redactor drops content instead of leaking it', () => {
  configure({ captureContent: true, redact: () => { throw new Error('bad') } })
  LlmCall.start({ requestModel: 'm', inputMessages: () => [{ role: 'user', parts: [{ type: 'text', content: 'secret' }] }] }).end()
  assert.equal(otel.span('chat m').attributes['gen_ai.input.messages'], undefined)
})

test('time to first chunk for streams', () => {
  const call = LlmCall.start({ requestModel: 'm', stream: true })
  call.firstChunk()
  call.end()
  const s = otel.span('chat m')
  assert.equal(s.attributes['gen_ai.request.stream'], true)
  assert.equal(typeof s.attributes['gen_ai.response.time_to_first_chunk'], 'number')
})
