import { context, diag } from '@opentelemetry/api'
import { isInsideLlmCall, LlmCall, type LlmCallResult } from '../llm-call.js'
import { inputMessagesOf, requestModelOf, resultOf, StreamObserver } from './extract.js'

type Fn = (...args: any[]) => any

const WRAPPED = Symbol.for('llmtrail.wrapped')
const ORIGINAL = Symbol.for('llmtrail.original')
/** Set on globalThis while an OrchestrationClient prototype is patched. */
export const PATCHED_FLAG = Symbol.for('llmtrail.orchestration.patched')

function isWrapped(fn: unknown): boolean {
  return typeof fn === 'function' && (fn as any)[WRAPPED] === true
}

function mark(wrapper: Fn, original: Fn): Fn {
  Object.defineProperty(wrapper, WRAPPED, { value: true })
  Object.defineProperty(wrapper, ORIGINAL, { value: original })
  Object.defineProperty(wrapper, 'name', { value: original.name })
  Object.defineProperty(wrapper, 'length', { value: original.length })
  return wrapper
}

function safeStart(client: unknown, stream: boolean): LlmCall | undefined {
  try {
    return LlmCall.start({ requestModel: requestModelOf(client), stream })
  } catch (e) {
    diag.debug('llmtrail: could not start LLM span', e)
    return undefined
  }
}

function safeResult(fn: () => LlmCallResult): LlmCallResult {
  try {
    return fn()
  } catch {
    return {}
  }
}

/**
 * Wrap `OrchestrationClient#chatCompletion(request, requestConfig)`.
 * The original is called with the same `this` and arguments; its resolved value and its
 * rejection are passed through unchanged.
 */
export function wrapChatCompletion(original: Fn): Fn {
  if (isWrapped(original)) return original
  return mark(function chatCompletion(this: unknown, ...args: any[]) {
    if (isInsideLlmCall()) return original.apply(this, args)
    const call = safeStart(this, false)
    if (!call) return original.apply(this, args)
    let pending: unknown
    try {
      pending = context.with(call.context, () => original.apply(this, args))
    } catch (err) {
      call.fail(err)
      throw err
    }
    return Promise.resolve(pending).then(
      response => {
        call.end(safeResult(() => resultOf(response, args[0])))
        return response
      },
      err => {
        call.fail(err, { inputMessages: () => inputMessagesOf(undefined, args[0]) })
        throw err
      },
    )
  }, original)
}

/**
 * Wrap `OrchestrationClient#stream(request, signal, options, requestConfig)`.
 * The span stays open until the returned stream is fully consumed, fails, is abandoned
 * (`break`/`return()`), or is aborted.
 */
export function wrapStream(original: Fn): Fn {
  if (isWrapped(original)) return original
  return mark(function stream(this: unknown, ...args: any[]) {
    if (isInsideLlmCall()) return original.apply(this, args)
    const call = safeStart(this, true)
    if (!call) return original.apply(this, args)
    let pending: unknown
    try {
      pending = context.with(call.context, () => original.apply(this, args))
    } catch (err) {
      call.fail(err)
      throw err
    }
    return Promise.resolve(pending).then(
      response => {
        try {
          observeStream(response, call, args[0])
        } catch (e) {
          diag.debug('llmtrail: could not observe stream', e)
          call.end({})
        }
        return response
      },
      err => {
        call.fail(err)
        throw err
      },
    )
  }, original)
}

function abortError(signal: AbortSignal): unknown {
  const reason = signal.reason
  if (reason instanceof Error) return reason
  const e = new Error('The stream was aborted')
  e.name = 'AbortError'
  return e
}

function observeStream(response: any, call: LlmCall, request: unknown): void {
  const observer = new StreamObserver()
  const source = response?.stream
  if (!source || typeof source[Symbol.asyncIterator] !== 'function') {
    call.end({})
    return
  }

  const signal: AbortSignal | undefined = source.controller?.signal
  let started = false

  async function* observe(iterable: AsyncIterable<unknown>): AsyncGenerator<unknown> {
    started = true
    let failed = false
    let completed = false
    try {
      for await (const chunk of iterable) {
        try {
          call.firstChunk()
          observer.observe(chunk)
        } catch {
          // never let observation break the stream
        }
        yield chunk
      }
      completed = true
    } catch (err) {
      failed = true
      call.fail(err, safeResult(() => observer.result(response, request)))
      throw err
    } finally {
      if (!failed) {
        const result = safeResult(() => observer.result(response, request))
        // The SDK swallows the cancellation error when the request is aborted mid-stream
        // and simply ends the stream: report it as an error. A consumer that stops early
        // (break / return()) also makes the SDK abort, but that is a normal end.
        if (completed && signal?.aborted) call.fail(abortError(signal), result)
        else call.end(result)
      }
    }
  }

  // If the consumer never iterates, close the span when the request is aborted.
  signal?.addEventListener?.('abort', () => {
    if (!started) call.fail(abortError(signal))
  }, { once: true })

  if (typeof source._pipe === 'function') {
    // Keeps the OrchestrationStream type, so toContentStream() etc. keep working.
    response.stream = source._pipe((s: AsyncIterable<unknown>) => observe(s))
  } else {
    const iterate = source[Symbol.asyncIterator].bind(source)
    source[Symbol.asyncIterator] = () => observe({ [Symbol.asyncIterator]: iterate })[Symbol.asyncIterator]()
  }
}

/**
 * Instrument one client instance (explicit, stable API). Idempotent.
 * Works with any object that has `chatCompletion` and/or `stream` methods shaped like
 * `OrchestrationClient` from `@sap-ai-sdk/orchestration`.
 */
export function instrument<T extends object>(client: T): T {
  const c = client as any
  if (!c || typeof c !== 'object') return client
  for (const [name, wrap] of [['chatCompletion', wrapChatCompletion], ['stream', wrapStream]] as const) {
    const fn = c[name]
    if (typeof fn === 'function' && !isWrapped(fn)) {
      Object.defineProperty(c, name, { value: wrap(fn), configurable: true, writable: true, enumerable: false })
    }
  }
  return client
}

/**
 * Patch `OrchestrationClient.prototype` so every instance (also those created earlier
 * and those created internally by `@sap-ai-sdk/langchain`) is instrumented. Idempotent.
 * Returns true if the prototype is patched after the call.
 */
export function instrumentPrototype(proto: any): boolean {
  if (!proto || typeof proto.chatCompletion !== 'function') return false
  if (!isWrapped(proto.chatCompletion)) proto.chatCompletion = wrapChatCompletion(proto.chatCompletion)
  if (typeof proto.stream === 'function' && !isWrapped(proto.stream)) proto.stream = wrapStream(proto.stream)
  ;(globalThis as any)[PATCHED_FLAG] = true
  return true
}

/** Undo `instrumentPrototype`. */
export function uninstrumentPrototype(proto: any): void {
  if (!proto) return
  for (const name of ['chatCompletion', 'stream']) {
    const fn = proto[name]
    if (isWrapped(fn)) proto[name] = fn[ORIGINAL]
  }
  delete (globalThis as any)[PATCHED_FLAG]
}

export function isPrototypePatched(): boolean {
  return (globalThis as any)[PATCHED_FLAG] === true
}
