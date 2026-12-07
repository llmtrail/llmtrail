/**
 * Minimal doubles reproducing the shapes of @sap-ai-sdk/orchestration 2.19.1
 * (OrchestrationClient, OrchestrationResponse, OrchestrationStream with _pipe, SseStream abort
 * behaviour). The real SDK is exercised in the @llmtrail/cap integration tests.
 */
import { trace } from '@opentelemetry/api'

export const completion = (over: Record<string, any> = {}) => ({
  request_id: 'req-1',
  intermediate_results: {
    templating: [
      { role: 'system', content: 'You are helpful' },
      { role: 'user', content: 'Hello' },
    ],
  },
  final_result: {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'gpt-4o-2024-08-06',
    choices: [{ index: 0, message: { role: 'assistant', content: 'Hi there' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 },
    ...over,
  },
})

export class FakeResponse {
  _data: any
  rawResponse: any
  constructor(data: any) {
    this._data = data
    this.rawResponse = { data }
  }
  getContent() {
    return this._data.final_result.choices[0].message.content
  }
}

export class FakeStream {
  controller: AbortController
  private iterate: () => AsyncIterator<any>
  constructor(iterate: () => AsyncIterator<any>, controller: AbortController) {
    this.iterate = iterate
    this.controller = controller
  }
  [Symbol.asyncIterator]() {
    return this.iterate()
  }
  _pipe(fn: (s: any) => AsyncIterator<any>) {
    return new FakeStream(() => fn(this), this.controller)
  }
  toContentStream() {
    const content = async function* (source: AsyncIterable<any>) {
      for await (const c of source) if (c._data.final_result?.choices?.[0]?.delta?.content) yield c._data.final_result.choices[0].delta.content
    }
    return new FakeStream(() => content(this), this.controller)
  }
}

export interface StreamPlan {
  chunks: any[]
  failAfter?: number
}

/** Like SseStream: aborts the controller when not fully consumed; swallows CanceledError. */
function sse(plan: StreamPlan, controller: AbortController, response: any) {
  return async function* () {
    let done = false
    try {
      for (let i = 0; i < plan.chunks.length; i++) {
        if (controller.signal.aborted) return // CanceledError swallowed by the SDK
        if (plan.failAfter === i) throw new Error('Error while iterating over SSE stream.')
        const data = plan.chunks[i]
        // like mergeStreamResponse + OrchestrationStreamChunkResponse
        response._data.final_result = { ...response._data.final_result, ...data.final_result }
        yield { _data: data }
        await new Promise(r => setImmediate(r))
      }
      done = true
    } finally {
      if (!done) controller.abort()
      else response._openStream = false
    }
  }
}

export class FakeClient {
  config: any
  calls = 0
  fail?: any
  streamPlan: StreamPlan = { chunks: [] }
  constructor(config: any = { promptTemplating: { model: { name: 'gpt-4o' }, prompt: { template: [] } } }) {
    this.config = config
  }
  async chatCompletion(_request?: any, _requestConfig?: any) {
    this.calls++
    // emulate the HTTP client span created by @cap-js/telemetry's http instrumentation
    trace.getTracer('http').startSpan('POST /v2/inference/deployments/d/v2/completion').end()
    if (this.fail) throw this.fail
    return new FakeResponse(completion())
  }
  async stream(_request?: any, signal?: AbortSignal) {
    this.calls++
    trace.getTracer('http').startSpan('POST /v2/inference/deployments/d/v2/completion').end()
    if (this.fail) throw this.fail
    const controller = new AbortController()
    signal?.addEventListener('abort', () => controller.abort())
    const response: any = { _openStream: true, _data: {} }
    response.stream = new FakeStream(sse(this.streamPlan, controller, response), controller)
    return response
  }
}

export const chunk = (o: { content?: string; finish?: string; usage?: any; model?: string }) => ({
  request_id: 'req-1',
  final_result: {
    id: 'chatcmpl-s',
    model: o.model ?? 'gpt-4o-2024-08-06',
    choices: [{ index: 0, delta: { role: 'assistant', content: o.content ?? '' }, finish_reason: o.finish ?? '' }],
    ...(o.usage ? { usage: o.usage } : {}),
  },
})
