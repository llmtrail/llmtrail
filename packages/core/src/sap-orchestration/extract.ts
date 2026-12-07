/**
 * Duck-typed readers for `@sap-ai-sdk/orchestration` objects (checked against v2.19.1).
 * The SDK is never imported. Every function tolerates unexpected shapes.
 *
 * Getters such as `OrchestrationStreamResponse.getTokenUsage()` throw while the stream is
 * open, so the raw `_data` is read instead.
 */
import type { GenAiMessage } from '../config.js'
import type { LlmCallResult } from '../llm-call.js'

type Any = any

function firstModule(modules: Any): Any {
  return Array.isArray(modules) ? modules[0] : modules
}

/** Requested model from the client's configuration (`OrchestrationClient#config`). */
export function requestModelOf(client: Any): string | undefined {
  try {
    let config = client?.config
    if (typeof config === 'string') config = JSON.parse(config) // JSON module config
    if (Array.isArray(config)) config = config[0] // fallback list: the first is requested
    const fromObject = config?.promptTemplating?.model?.name
    if (typeof fromObject === 'string') return fromObject
    // JSON module config: { modules: { prompt_templating: { model: { name } } } } (or modules[])
    const fromJson = firstModule(config?.modules)?.prompt_templating?.model?.name
    if (typeof fromJson === 'string') return fromJson
    // Config reference with override
    const fromRef = firstModule(config?.overrideConfig?.modules)?.prompt_templating?.model?.name
    if (typeof fromRef === 'string') return fromRef
  } catch {
    // ignore
  }
  return undefined
}

export interface Usage {
  inputTokens?: number
  outputTokens?: number
}

export function usageOf(usage: Any): Usage | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const input = usage.prompt_tokens
  const output = usage.completion_tokens
  const out: Usage = {}
  if (typeof input === 'number') out.inputTokens = input
  if (typeof output === 'number') out.outputTokens = output
  return out.inputTokens === undefined && out.outputTokens === undefined ? undefined : out
}

function finishReasons(choices: Any): string[] {
  if (!Array.isArray(choices)) return []
  return choices.map((c: Any) => c?.finish_reason).filter((r: unknown): r is string => typeof r === 'string' && r !== '')
}

/** Convert one OpenAI-style message (as used by the orchestration service) to GenAI parts. */
export function toGenAiMessage(m: Any, finishReason?: string): GenAiMessage | undefined {
  if (!m || typeof m !== 'object') return undefined
  const parts: GenAiMessage['parts'] = []
  const content = m.content
  if (typeof content === 'string') {
    if (m.role === 'tool') parts.push({ type: 'tool_call_response', id: m.tool_call_id, response: content })
    else if (content !== '') parts.push({ type: 'text', content })
  } else if (Array.isArray(content)) {
    for (const item of content) {
      if (item?.type === 'text') parts.push({ type: 'text', content: item.text })
      else if (item?.type === 'image_url') parts.push({ type: 'uri', modality: 'image', uri: item.image_url?.url })
      else if (item && typeof item === 'object') parts.push({ ...item, type: String(item.type ?? 'unknown') })
    }
  }
  if (Array.isArray(m.tool_calls)) {
    for (const tc of m.tool_calls) {
      parts.push({ type: 'tool_call', id: tc?.id, name: tc?.function?.name, arguments: tc?.function?.arguments })
    }
  }
  if (typeof m.refusal === 'string' && m.refusal) parts.push({ type: 'refusal', content: m.refusal })
  const msg: GenAiMessage = { role: String(m.role ?? 'unknown'), parts }
  if (finishReason) msg.finish_reason = finishReason
  return msg
}

function toGenAiMessages(list: Any): GenAiMessage[] | undefined {
  if (!Array.isArray(list)) return undefined
  return list.map(m => toGenAiMessage(m)).filter((m): m is GenAiMessage => !!m)
}

/**
 * Input messages. Prefers what the service reports as sent (`intermediate_results.templating`,
 * i.e. after templating); otherwise the request's history + messages.
 * Note: templating results are taken *before* the masking module, so they can contain
 * personal data even with data masking enabled. Use a redaction hook.
 */
export function inputMessagesOf(data: Any, request: Any): GenAiMessage[] | undefined {
  const templated = toGenAiMessages(data?.intermediate_results?.templating)
  if (templated?.length) return templated
  return toGenAiMessages([...(request?.messagesHistory ?? []), ...(request?.messages ?? [])])
}

export function outputMessagesOf(data: Any): GenAiMessage[] | undefined {
  const choices = data?.final_result?.choices
  if (!Array.isArray(choices)) return undefined
  return choices
    .map((c: Any) => toGenAiMessage(c?.message ?? { role: 'assistant', ...c?.delta }, c?.finish_reason))
    .filter((m): m is GenAiMessage => !!m)
}

/** Result of a non-streamed call from an `OrchestrationResponse`. */
export function resultOf(response: Any, request: Any): LlmCallResult {
  const data = response?._data ?? response?.rawResponse?.data
  const final = data?.final_result
  const usage = usageOf(final?.usage)
  return {
    responseModel: typeof final?.model === 'string' ? final.model : undefined,
    responseId: typeof final?.id === 'string' ? final.id : undefined,
    finishReasons: finishReasons(final?.choices),
    inputTokens: usage?.inputTokens,
    outputTokens: usage?.outputTokens,
    inputMessages: () => inputMessagesOf(data, request),
    outputMessages: () => outputMessagesOf(data),
  }
}

/** Accumulates what streamed chunks (`OrchestrationStreamChunkResponse`) actually reported. */
export class StreamObserver {
  private model?: string
  private id?: string
  private usage?: Usage
  private readonly reasons = new Map<number, string>()

  observe(chunk: Any): void {
    const final = chunk?._data?.final_result
    if (!final) return
    if (typeof final.model === 'string' && final.model) this.model = final.model
    if (typeof final.id === 'string' && final.id) this.id = final.id
    // Only usage that really arrived counts. The SDK's merged response fills 0 when absent.
    const u = usageOf(final.usage)
    if (u) this.usage = u
    if (Array.isArray(final.choices)) {
      for (const c of final.choices) {
        if (typeof c?.finish_reason === 'string' && c.finish_reason) this.reasons.set(c.index ?? 0, c.finish_reason)
      }
    }
  }

  result(response: Any, request: Any): LlmCallResult {
    const data = response?._data
    return {
      responseModel: this.model,
      responseId: this.id,
      finishReasons: [...this.reasons.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]),
      inputTokens: this.usage?.inputTokens,
      outputTokens: this.usage?.outputTokens,
      inputMessages: () => inputMessagesOf(data, request),
      outputMessages: () => outputMessagesOf(data),
    }
  }
}
