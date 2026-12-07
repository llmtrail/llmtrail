import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import nock from 'nock'
import cds from '@sap/cds'
import { metrics } from '@opentelemetry/api'
import { AICORE, ALICE, COMPLETION_PATH, completion, sse } from './fixtures.mts'

// App with @cap-js/telemetry (real SDK setup) and in-memory exporters: see test/app.
nock.disableNetConnect()
nock.enableNetConnect(/localhost|127\.0\.0\.1|\[::1\]/)
const { POST } = cds.test(join(import.meta.dirname, 'app'))

const exporter = () => (globalThis as any).__llmtrailSpans
const spans = (): any[] => exporter().getFinishedSpans()
const byName = (name: string) => {
  const s = spans().find(x => x.name === name)
  assert.ok(s, `span ${name} not found in ${spans().map(x => x.name)}`)
  return s
}
const parentOf = (s: any) => spans().find(x => x.spanContext().spanId === s.parentSpanContext?.spanId)

beforeEach(() => {
  exporter()?.reset()
  nock.cleanAll()
})
after(() => nock.cleanAll())

test('chat span hangs from the CAP request, the AI Core HTTP call hangs from it', async () => {
  nock(AICORE).post(COMPLETION_PATH).reply(200, completion)
  const { data } = await POST('/odata/v4/ask/ask', { question: 'hi' }, ALICE)
  assert.equal(data.value, 'Hola')

  const chat = byName('chat gpt-4o')
  assert.equal(chat.kind, 2 /* CLIENT */)
  assert.equal(parentOf(chat)?.name, 'AskService - handle ask')

  const outbound = spans().find(s => s.attributes['url.full'] === `${AICORE}${COMPLETION_PATH}`)
  assert.ok(outbound, 'HTTP client span to AI Core')
  let p = parentOf(outbound)
  while (p && p !== chat) p = parentOf(p)
  assert.equal(p, chat, 'AI Core call is a descendant of the chat span')
  assert.equal(chat.spanContext().traceId, outbound.spanContext().traceId)
})

test('GenAI, CAP and cost attributes', async () => {
  nock(AICORE).post(COMPLETION_PATH).reply(200, completion)
  await POST('/odata/v4/ask/ask', { question: 'hi' }, ALICE)
  const a = byName('chat gpt-4o').attributes
  assert.equal(a['gen_ai.operation.name'], 'chat')
  assert.equal(a['gen_ai.provider.name'], 'sap.ai_core')
  assert.equal(a['gen_ai.request.model'], 'gpt-4o')
  assert.equal(a['gen_ai.response.model'], 'gpt-4o-2024-08-06')
  assert.deepEqual(a['gen_ai.response.finish_reasons'], ['stop'])
  assert.equal(a['gen_ai.usage.input_tokens'], 1000)
  assert.equal(a['gen_ai.usage.output_tokens'], 100)
  assert.equal(a['cap.service'], 'AskService')
  assert.equal(a['cap.event'], 'ask')
  assert.match(String(a['cap.user.hash']), /^[0-9a-f]{16}$/)
  assert.equal(a['llmtrail.cost'], (1000 * 2.5 + 100 * 10) / 1e6)
  assert.equal(a['llmtrail.cost.currency'], 'USD')
  assert.equal(a['gen_ai.input.messages'], undefined, 'content not captured by default')
  assert.ok(!JSON.stringify(a).includes('alice'), 'user id never in clear')
})

test('streaming through the real SDK: span ends with the stream, usage from the last chunk', async () => {
  nock(AICORE).post(COMPLETION_PATH).reply(200, sse(true), { 'content-type': 'text/event-stream' })
  const { data } = await POST('/odata/v4/ask/askStream', { question: 'hi' }, ALICE)
  assert.equal(data.value, 'Hola')
  const a = byName('chat gpt-4o').attributes
  assert.equal(a['gen_ai.request.stream'], true)
  assert.equal(a['gen_ai.usage.input_tokens'], 8)
  assert.equal(a['gen_ai.usage.output_tokens'], 2)
  assert.deepEqual(a['gen_ai.response.finish_reasons'], ['stop'])
  assert.equal(typeof a['gen_ai.response.time_to_first_chunk'], 'number')
})

test('streaming without usage: no tokens and no cost (the SDK would report 0)', async () => {
  nock(AICORE).post(COMPLETION_PATH).reply(200, sse(false), { 'content-type': 'text/event-stream' })
  await POST('/odata/v4/ask/askStream', { question: 'hi' }, ALICE)
  const a = byName('chat gpt-4o').attributes
  assert.equal(a['gen_ai.usage.input_tokens'], undefined)
  assert.equal(a['gen_ai.usage.output_tokens'], undefined)
  assert.equal(a['llmtrail.cost'], undefined)
})

test('AI Core error: the CAP request fails as before, span has error.type', async () => {
  nock(AICORE).post(COMPLETION_PATH).reply(500, { error: { message: 'boom' } })
  await assert.rejects(POST('/odata/v4/ask/ask', { question: 'hi' }, ALICE), /500/)
  const chat = byName('chat gpt-4o')
  assert.equal(chat.status.code, 2 /* ERROR */)
  assert.equal(chat.attributes['error.type'], '500')
})

test('metrics reach the app MeterProvider, without user attributes', async () => {
  nock(AICORE).post(COMPLETION_PATH).reply(200, completion)
  await POST('/odata/v4/ask/ask', { question: 'hi' }, ALICE)
  await (metrics.getMeterProvider() as any).forceFlush()
  const rm = (globalThis as any).__llmtrailMetrics.getMetrics().at(-1)
  const all = rm.scopeMetrics.filter((s: any) => s.scope.name === '@llmtrail/core').flatMap((s: any) => s.metrics)
  const names = all.map((m: any) => m.descriptor.name)
  for (const n of ['gen_ai.client.token.usage', 'gen_ai.client.operation.duration', 'llmtrail.cost']) {
    assert.ok(names.includes(n), `${n} in ${names}`)
  }
  for (const m of all) {
    for (const dp of m.dataPoints) {
      assert.equal(dp.attributes['cap.service'], 'AskService')
      assert.equal(dp.attributes['cap.user.hash'], undefined)
      assert.equal(dp.attributes['cap.event'], undefined)
    }
  }
})
