import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import nock from 'nock'
import cds from '@sap/cds'
import { metrics, trace } from '@opentelemetry/api'
import { isPrototypePatched } from '@llmtrail/core'
import { AICORE, ALICE, COMPLETION_PATH, completion, sse } from './fixtures.mts'

// test/app-plain: same service, @llmtrail/cap with captureContent on, but no
// @cap-js/telemetry and no OpenTelemetry SDK anywhere: the API is a no-op.
nock.disableNetConnect()
nock.enableNetConnect(/localhost|127\.0\.0\.1|\[::1\]/)
const { POST } = cds.test(join(import.meta.dirname, 'app-plain'))

test('no OpenTelemetry SDK is registered', () => {
  const loaded = Object.keys(cds.env.plugins ?? {})
  assert.ok(loaded.includes('@llmtrail/cap'), `plugins: ${loaded}`)
  assert.ok(!loaded.includes('@cap-js/telemetry'), `plugins: ${loaded}`)
  assert.equal(trace.getTracer('x').startSpan('x').isRecording(), false)
  assert.equal(metrics.getMeterProvider().constructor.name, 'NoopMeterProvider')
})

test('the SDK is still patched, and calls behave exactly as without llmtrail', async () => {
  assert.equal(isPrototypePatched(), true)
  nock(AICORE).post(COMPLETION_PATH).reply(200, completion)
  const { data } = await POST('/odata/v4/ask/ask', { question: 'hi' }, ALICE)
  assert.equal(data.value, 'Hola')
})

test('streaming works', async () => {
  nock(AICORE).post(COMPLETION_PATH).reply(200, sse(false), { 'content-type': 'text/event-stream' })
  const { data } = await POST('/odata/v4/ask/askStream', { question: 'hi' }, ALICE)
  assert.equal(data.value, 'Hola')
})

test('errors propagate unchanged', async () => {
  nock(AICORE).post(COMPLETION_PATH).reply(500, { error: { message: 'boom' } })
  await assert.rejects(POST('/odata/v4/ask/ask', { question: 'hi' }, ALICE), /500/)
})
