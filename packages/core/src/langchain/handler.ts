/**
 * LangChain callback handler, typed structurally: @langchain/core is not imported.
 *
 * LangChain accepts plain objects as handlers (`BaseCallbackHandler.fromMethods`, which copies
 * the object's own properties), so methods are defined as own properties.
 *
 * Deduplication: `OrchestrationClient` from `@sap-ai-sdk/langchain` calls
 * `OrchestrationClient#chatCompletion` from `@sap-ai-sdk/orchestration` internally. When that
 * prototype is patched (auto-instrumentation), the call already gets a span, so this
 * handler does nothing for it.
 */
import type { GenAiMessage } from '../config.js'
import { LlmCall, type LlmCallResult } from '../llm-call.js'
import { isPrototypePatched } from '../sap-orchestration/instrument.js'

type Any = any

const WELL_KNOWN_PROVIDERS = new Set([
  'anthropic', 'aws.bedrock', 'azure.ai.inference', 'azure.ai.openai', 'cohere', 'deepseek', 'gcp.gemini',
  'gcp.gen_ai', 'gcp.vertex_ai', 'groq', 'ibm.watsonx.ai', 'mistral_ai', 'openai', 'perplexity', 'x_ai',
])

function isSapOrchestration(llm: Any, metadata: Any): boolean {
  const id: unknown = Array.isArray(llm?.id) ? llm.id[llm.id.length - 1] : undefined
  return id === 'OrchestrationClient' || metadata?.ls_provider === 'OrchestrationClient'
}

function roleOf(m: Any): string {
  const t = typeof m?.getType === 'function' ? m.getType() : typeof m?._getType === 'function' ? m._getType() : m?.role ?? m?.type
  switch (t) {
    case 'human': return 'user'
    case 'ai': return 'assistant'
    case 'generic': return String(m?.role ?? 'user')
    default: return String(t ?? 'unknown')
  }
}

function toMessage(m: Any, finishReason?: string): GenAiMessage {
  const parts: GenAiMessage['parts'] = []
  const role = roleOf(m)
  const content = m?.content
  if (role === 'tool') parts.push({ type: 'tool_call_response', id: m?.tool_call_id, response: content })
  else if (typeof content === 'string') { if (content) parts.push({ type: 'text', content }) }
  else if (Array.isArray(content)) {
    for (const c of content) {
      if (c?.type === 'text') parts.push({ type: 'text', content: c.text })
      else if (c && typeof c === 'object') parts.push({ ...c, type: String(c.type ?? 'unknown') })
    }
  }
  for (const tc of m?.tool_calls ?? []) parts.push({ type: 'tool_call', id: tc?.id, name: tc?.name, arguments: tc?.args })
  const msg: GenAiMessage = { role, parts }
  if (finishReason) msg.finish_reason = finishReason
  return msg
}

function num(n: unknown): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}

function resultOf(output: Any): LlmCallResult {
  const gens: Any[] = (output?.generations ?? []).flat()
  const first = gens[0]
  const msg = first?.message
  const usageMeta = msg?.usage_metadata
  const tokenUsage = output?.llmOutput?.tokenUsage ?? output?.llmOutput?.token_usage
  const finishReasons = gens
    .map(g => g?.generationInfo?.finish_reason ?? g?.message?.response_metadata?.finish_reason)
    .filter((r): r is string => typeof r === 'string' && r !== '')
  return {
    responseModel:
      output?.llmOutput?.model ?? output?.llmOutput?.model_name ?? first?.generationInfo?.model_name ??
      msg?.response_metadata?.model_name ?? msg?.response_metadata?.model,
    responseId: output?.llmOutput?.id ?? msg?.id,
    finishReasons,
    inputTokens: num(usageMeta?.input_tokens) ?? num(tokenUsage?.promptTokens) ?? num(tokenUsage?.prompt_tokens),
    outputTokens: num(usageMeta?.output_tokens) ?? num(tokenUsage?.completionTokens) ?? num(tokenUsage?.completion_tokens),
    outputMessages: () =>
      gens.map(g => (g?.message ? toMessage(g.message, g?.generationInfo?.finish_reason) : {
        role: 'assistant', parts: [{ type: 'text', content: g?.text ?? '' }],
      })),
  }
}

export interface LlmtrailCallbackHandlerOptions {
  /** Emit spans even for SAP orchestration models while auto-instrumentation is active. */
  ignoreDedupe?: boolean
}

/**
 * Usage: `model.invoke(messages, { callbacks: [new LlmtrailCallbackHandler()] })`.
 * The span is a child of the context active when the model starts. The model's HTTP
 * call is not nested under it (LangChain does not expose that context).
 */
export class LlmtrailCallbackHandler {
  /** Run handlers inline, so the OpenTelemetry context of the caller is preserved. */
  awaitHandlers = true
  raiseError = false
  handleChatModelStart: (llm: Any, messages: Any[][], runId: string, parentRunId?: string, extraParams?: Any, tags?: string[], metadata?: Any) => void
  handleLLMStart: (llm: Any, prompts: string[], runId: string, parentRunId?: string, extraParams?: Any, tags?: string[], metadata?: Any) => void
  handleLLMNewToken: (token: string, idx: Any, runId: string) => void
  handleLLMEnd: (output: Any, runId: string) => void
  handleLLMError: (err: unknown, runId: string) => void

  constructor(options: LlmtrailCallbackHandlerOptions = {}) {
    const runs = new Map<string, LlmCall>()

    const start = (llm: Any, runId: string, extraParams: Any, metadata: Any, stream: boolean, input: () => GenAiMessage[]) => {
      try {
        if (!options.ignoreDedupe && isPrototypePatched() && isSapOrchestration(llm, metadata)) return
        const inv = extraParams?.invocation_params ?? {}
        const model = metadata?.ls_model_name ?? inv.model ?? inv.model_name ?? inv.modelName ?? inv.deployment_name
        const lsProvider = metadata?.ls_provider
        runs.set(runId, LlmCall.start({
          requestModel: typeof model === 'string' ? model : undefined,
          stream: stream || inv.stream === true || inv.streaming === true,
          providerName: WELL_KNOWN_PROVIDERS.has(lsProvider) ? lsProvider : undefined,
          inputMessages: input,
        }))
      } catch {
        // never break the chain
      }
    }

    this.handleChatModelStart = (llm, messages, runId, _parentRunId, extraParams, _tags, metadata) =>
      start(llm, runId, extraParams, metadata, false, () => (messages?.[0] ?? []).map(m => toMessage(m)))
    this.handleLLMStart = (llm, prompts, runId, _parentRunId, extraParams, _tags, metadata) =>
      start(llm, runId, extraParams, metadata, false, () =>
        (prompts ?? []).map(p => ({ role: 'user', parts: [{ type: 'text', content: p }] })))
    this.handleLLMNewToken = (_token, _idx, runId) => {
      runs.get(runId)?.firstChunk()
    }
    this.handleLLMEnd = (output, runId) => {
      const call = runs.get(runId)
      if (!call) return
      runs.delete(runId)
      let result: LlmCallResult = {}
      try { result = resultOf(output) } catch { /* ignore */ }
      call.end(result)
    }
    this.handleLLMError = (err, runId) => {
      const call = runs.get(runId)
      if (!call) return
      runs.delete(runId)
      call.fail(err)
    }
  }
}
