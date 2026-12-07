import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configure, LlmCall, resetConfig } from '../dist/index.js'

// No OTel SDK registered in this process: the API is a no-op and nothing may fail.
test('works without any OpenTelemetry SDK', () => {
  resetConfig()
  configure({ captureContent: true, pricing: { m: { input: 1, output: 1 } } })
  const call = LlmCall.start({ requestModel: 'm', stream: true, inputMessages: () => [{ role: 'user', parts: [] }] })
  assert.equal(call.span.isRecording(), false)
  call.firstChunk()
  call.end({ inputTokens: 1, outputTokens: 2, finishReasons: ['stop'] })
  LlmCall.start({}).fail(new Error('x'))
  resetConfig()
})
