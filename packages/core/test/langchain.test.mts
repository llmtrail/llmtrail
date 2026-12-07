import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { SpanStatusCode, trace } from '@opentelemetry/api'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages'
import type { ChatResult } from '@langchain/core/outputs'
import {
  configure,
  instrumentPrototype,
  LlmtrailCallbackHandler,
  resetConfig,
  uninstrumentPrototype,
} from '../dist/index.js'
import { setupOtel, type Otel } from './helpers.mts'
import { FakeClient } from './fake-orchestration.mts'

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

class ChatFake extends BaseChatModel {
  fail?: Error
  usage = true
  _llmType() { return 'fake' }
  override getLsParams(options: any) {
    return { ...super.getLsParams(options), ls_provider: 'openai', ls_model_name: 'gpt-4o-mini' }
  }
  async _generate(): Promise<ChatResult> {
    if (this.fail) throw this.fail
    const message = new AIMessage({
      content: 'pong',
      ...(this.usage ? { usage_metadata: { input_tokens: 5, output_tokens: 1, total_tokens: 6 } } : {}),
      response_metadata: { model_name: 'gpt-4o-mini-2024-07-18' },
    })
    return { generations: [{ text: 'pong', message, generationInfo: { finish_reason: 'stop' } }] }
  }
}

// Same class name as the model of @sap-ai-sdk/langchain, which calls the orchestration client inside.
class OrchestrationClient extends BaseChatModel {
  client = new FakeClient()
  _llmType() { return 'orchestration' }
  async _generate(): Promise<ChatResult> {
    const res = await this.client.chatCompletion({})
    const message = new AIMessage({ content: res.getContent() })
    return { generations: [{ text: message.content as string, message }] }
  }
}

test('handler creates a chat span with usage and model', async () => {
  configure({ captureContent: true })
  const model = new ChatFake({})
  await trace.getTracer('app').startActiveSpan('request', async parent => {
    await model.invoke([new SystemMessage('be brief'), new HumanMessage('ping')], { callbacks: [new LlmtrailCallbackHandler()] })
    parent.end()
  })
  const s = otel.span('chat gpt-4o-mini')
  assert.equal(s.parentSpanContext?.spanId, otel.span('request').spanContext().spanId)
  assert.equal(s.attributes['gen_ai.provider.name'], 'openai')
  assert.equal(s.attributes['gen_ai.response.model'], 'gpt-4o-mini-2024-07-18')
  assert.equal(s.attributes['gen_ai.usage.input_tokens'], 5)
  assert.equal(s.attributes['gen_ai.usage.output_tokens'], 1)
  assert.deepEqual(s.attributes['gen_ai.response.finish_reasons'], ['stop'])
  assert.deepEqual(JSON.parse(String(s.attributes['gen_ai.input.messages'])), [
    { role: 'system', parts: [{ type: 'text', content: 'be brief' }] },
    { role: 'user', parts: [{ type: 'text', content: 'ping' }] },
  ])
})

test('handler records errors and does not swallow them', async () => {
  const model = new ChatFake({})
  model.fail = new TypeError('kaputt')
  await assert.rejects(model.invoke('x', { callbacks: [new LlmtrailCallbackHandler()] }), /kaputt/)
  const s = otel.span('chat gpt-4o-mini')
  assert.equal(s.status.code, SpanStatusCode.ERROR)
  assert.equal(s.attributes['error.type'], 'TypeError')
})

test('dedupe: no extra span for SAP OrchestrationClient while the prototype is patched', async () => {
  instrumentPrototype(FakeClient.prototype)
  await new OrchestrationClient({}).invoke('hi', { callbacks: [new LlmtrailCallbackHandler()] })
  const chats = otel.spans().filter(s => s.name.startsWith('chat'))
  assert.deepEqual(chats.map(s => s.name), ['chat gpt-4o'], 'only the span from the patched SDK')
})

test('without auto-instrumentation the handler covers SAP OrchestrationClient', async () => {
  await new OrchestrationClient({}).invoke('hi', { callbacks: [new LlmtrailCallbackHandler()] })
  const chats = otel.spans().filter(s => s.name.startsWith('chat'))
  assert.equal(chats.length, 1)
  assert.equal(chats[0]!.attributes['gen_ai.provider.name'], 'sap.ai_core')
})
