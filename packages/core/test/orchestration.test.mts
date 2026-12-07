import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { SpanStatusCode, trace } from '@opentelemetry/api'
import {
  configure,
  instrument,
  instrumentPrototype,
  isPrototypePatched,
  requestModelOf,
  resetConfig,
  uninstrumentPrototype,
} from '../dist/index.js'
import { setupOtel, type Otel } from './helpers.mts'
import { chunk, FakeClient } from './fake-orchestration.mts'

let otel: Otel
beforeEach(() => {
  resetConfig()
  otel = setupOtel()
})
afterEach(async () => {
  uninstrumentPrototype(FakeClient.prototype)
  await otel.shutdown()
  resetConfig()
})

const HTTP = 'POST /v2/inference/deployments/d/v2/completion'

test('requestModelOf handles object, fallback list, JSON string and config reference', () => {
  assert.equal(requestModelOf({ config: { promptTemplating: { model: { name: 'a' } } } }), 'a')
  assert.equal(requestModelOf({ config: [{ promptTemplating: { model: { name: 'b' } } }, { promptTemplating: { model: { name: 'c' } } }] }), 'b')
  assert.equal(requestModelOf({ config: JSON.stringify({ modules: { prompt_templating: { model: { name: 'd' } } } }) }), 'd')
  assert.equal(requestModelOf({ config: JSON.stringify({ modules: [{ prompt_templating: { model: { name: 'e' } } }] }) }), 'e')
  assert.equal(requestModelOf({ config: { id: 'cfg-ref' } }), undefined)
  assert.equal(requestModelOf({ config: '{not json' }), undefined)
  assert.equal(requestModelOf(null), undefined)
})

test('instrument(client): span with usage, finish reasons and nested HTTP span', async () => {
  configure({ pricing: { 'gpt-4o': { input: 2.5, output: 10 } } })
  const client = instrument(new FakeClient())
  const res = await trace.getTracer('cap').startActiveSpan('POST /odata/v4/ask', async parent => {
    const r = await client.chatCompletion({ messages: [{ role: 'user', content: 'Hello' }] })
    parent.end()
    return r
  })
  assert.equal(res.getContent(), 'Hi there')

  const chat = otel.span('chat gpt-4o')
  assert.equal(chat.parentSpanContext?.spanId, otel.span('POST /odata/v4/ask').spanContext().spanId)
  assert.equal(otel.span(HTTP).parentSpanContext?.spanId, chat.spanContext().spanId)
  assert.equal(chat.attributes['gen_ai.request.model'], 'gpt-4o')
  assert.equal(chat.attributes['gen_ai.response.model'], 'gpt-4o-2024-08-06')
  assert.equal(chat.attributes['gen_ai.response.id'], 'chatcmpl-1')
  assert.deepEqual(chat.attributes['gen_ai.response.finish_reasons'], ['stop'])
  assert.equal(chat.attributes['gen_ai.usage.input_tokens'], 11)
  assert.equal(chat.attributes['gen_ai.usage.output_tokens'], 3)
  assert.equal(chat.attributes['llmtrail.cost'], (11 * 2.5 + 3 * 10) / 1e6)
})

test('result object and error are passed through unchanged', async () => {
  const plain = new FakeClient()
  const client = instrument(new FakeClient())
  const a = await plain.chatCompletion()
  const b = await client.chatCompletion()
  assert.deepEqual(b._data, a._data)
  assert.ok(b instanceof a.constructor)

  const err = Object.assign(new Error('Request failed with status code 401'), { cause: { response: { status: 401 } } })
  client.fail = err
  await assert.rejects(client.chatCompletion(), e => e === err)
  const failed = otel.spans().filter(s => s.name === 'chat gpt-4o')[1]!
  assert.equal(failed.status.code, SpanStatusCode.ERROR)
  assert.equal(failed.attributes['error.type'], '401')
})

test('synchronous throw from the original is rethrown as is', () => {
  const err = new TypeError('sync')
  const client = instrument({ config: {}, chatCompletion() { throw err } })
  assert.throws(() => client.chatCompletion(), e => e === err)
  assert.equal(otel.spans()[0]!.attributes['error.type'], 'TypeError')
})

test('instrument is idempotent; prototype + instance does not produce double spans', async () => {
  const client = instrument(instrument(new FakeClient()))
  instrumentPrototype(FakeClient.prototype)
  instrumentPrototype(FakeClient.prototype)
  await client.chatCompletion()
  assert.equal(otel.spans().filter(s => s.name.startsWith('chat')).length, 1)
  assert.equal(client.calls, 1)
})

test('instrumentPrototype covers existing instances, can be undone', async () => {
  const early = new FakeClient()
  assert.equal(instrumentPrototype(FakeClient.prototype), true)
  assert.equal(isPrototypePatched(), true)
  await early.chatCompletion()
  assert.equal(otel.spans().filter(s => s.name === 'chat gpt-4o').length, 1)
  uninstrumentPrototype(FakeClient.prototype)
  assert.equal(isPrototypePatched(), false)
  await early.chatCompletion()
  assert.equal(otel.spans().filter(s => s.name === 'chat gpt-4o').length, 1)
  assert.equal(instrumentPrototype({}), false)
})

test('stream: span stays open until consumed; usage from the final chunk', async () => {
  const client = instrument(new FakeClient())
  client.streamPlan = {
    chunks: [
      chunk({ content: 'Hel' }),
      chunk({ content: 'lo' }),
      chunk({ finish: 'stop', usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } }),
    ],
  }
  const res = await client.stream({ messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(otel.spans().filter(s => s.name.startsWith('chat')).length, 0, 'not ended before consumption')
  let text = ''
  for await (const c of res.stream.toContentStream()) text += c
  assert.equal(text, 'Hello')

  const s = otel.span('chat gpt-4o')
  assert.equal(s.attributes['gen_ai.request.stream'], true)
  assert.equal(s.attributes['gen_ai.usage.input_tokens'], 7)
  assert.equal(s.attributes['gen_ai.usage.output_tokens'], 2)
  assert.deepEqual(s.attributes['gen_ai.response.finish_reasons'], ['stop'])
  assert.equal(s.attributes['gen_ai.response.model'], 'gpt-4o-2024-08-06')
  assert.equal(typeof s.attributes['gen_ai.response.time_to_first_chunk'], 'number')
  assert.equal(s.status.code, SpanStatusCode.UNSET)
  assert.equal(otel.span(HTTP).parentSpanContext?.spanId, s.spanContext().spanId)
})

test('stream without usage: no tokens are invented', async () => {
  const client = instrument(new FakeClient())
  client.streamPlan = { chunks: [chunk({ content: 'a' }), chunk({ finish: 'stop' })] }
  const res = await client.stream()
  for await (const _ of res.stream) { /* consume */ }
  const s = otel.span('chat gpt-4o')
  assert.equal(s.attributes['gen_ai.usage.input_tokens'], undefined)
  assert.equal(s.attributes['gen_ai.usage.output_tokens'], undefined)
  assert.deepEqual(await otel.metric('gen_ai.client.token.usage'), [])
})

test('stream: consumer stops early → span ends without error', async () => {
  const client = instrument(new FakeClient())
  client.streamPlan = { chunks: [chunk({ content: 'a' }), chunk({ content: 'b' }), chunk({ finish: 'stop' })] }
  const res = await client.stream()
  for await (const _ of res.stream) break
  const s = otel.span('chat gpt-4o')
  assert.equal(s.status.code, SpanStatusCode.UNSET)
  assert.equal(s.attributes['error.type'], undefined)
})

test('stream: error in the middle is recorded and rethrown', async () => {
  const client = instrument(new FakeClient())
  client.streamPlan = { chunks: [chunk({ content: 'a' }), chunk({ content: 'b' })], failAfter: 1 }
  const res = await client.stream()
  await assert.rejects(async () => {
    for await (const _ of res.stream) { /* consume */ }
  }, /SSE stream/)
  const s = otel.span('chat gpt-4o')
  assert.equal(s.status.code, SpanStatusCode.ERROR)
  assert.equal(s.attributes['error.type'], 'Error')
})

test('stream: aborted by the caller mid-stream → error, even though the SDK ends quietly', async () => {
  const client = instrument(new FakeClient())
  client.streamPlan = { chunks: [chunk({ content: 'a' }), chunk({ content: 'b' }), chunk({ content: 'c' })] }
  const ac = new AbortController()
  const res = await client.stream({}, ac.signal)
  for await (const _ of res.stream) ac.abort()
  const s = otel.span('chat gpt-4o')
  assert.equal(s.status.code, SpanStatusCode.ERROR)
  assert.equal(s.attributes['error.type'], 'AbortError')
})

test('stream: never consumed but aborted → span closed', async () => {
  const client = instrument(new FakeClient())
  const ac = new AbortController()
  await client.stream({}, ac.signal)
  ac.abort()
  assert.equal(otel.span('chat gpt-4o').status.code, SpanStatusCode.ERROR)
})

test('stream: rejection of stream() itself', async () => {
  const client = instrument(new FakeClient())
  client.fail = new Error('boom')
  await assert.rejects(client.stream(), /boom/)
  assert.equal(otel.span('chat gpt-4o').status.code, SpanStatusCode.ERROR)
})

test('captureContent: input from templating results, output from choices', async () => {
  configure({ captureContent: true })
  const client = instrument(new FakeClient())
  await client.chatCompletion({ messages: [{ role: 'user', content: 'Hello' }] })
  const s = otel.span('chat gpt-4o')
  assert.deepEqual(JSON.parse(String(s.attributes['gen_ai.input.messages'])), [
    { role: 'system', parts: [{ type: 'text', content: 'You are helpful' }] },
    { role: 'user', parts: [{ type: 'text', content: 'Hello' }] },
  ])
  assert.deepEqual(JSON.parse(String(s.attributes['gen_ai.output.messages'])), [
    { role: 'assistant', parts: [{ type: 'text', content: 'Hi there' }], finish_reason: 'stop' },
  ])
})

test('captureContent on failure: input from the request', async () => {
  configure({ captureContent: true })
  const client = instrument(new FakeClient())
  client.fail = new Error('x')
  await assert.rejects(client.chatCompletion({ messages: [{ role: 'user', content: 'Q?' }] }))
  const s = otel.span('chat gpt-4o')
  assert.deepEqual(JSON.parse(String(s.attributes['gen_ai.input.messages'])), [{ role: 'user', parts: [{ type: 'text', content: 'Q?' }] }])
})
