export const AICORE = 'http://aicore.mock'
export const COMPLETION_PATH = '/v2/inference/deployments/d-test/v2/completion'
export const ALICE = { auth: { username: 'alice', password: '' } }

export const completion = {
  request_id: 'req-1',
  intermediate_results: { templating: [{ role: 'user', content: 'hi' }] },
  final_result: {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'gpt-4o-2024-08-06',
    choices: [{ index: 0, message: { role: 'assistant', content: 'Hola' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 },
  },
}

const chunk = (content: string, finish = '', usage?: object) => ({
  request_id: 'req-2',
  final_result: {
    id: 'chatcmpl-2',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'gpt-4o-2024-08-06',
    choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  },
})

/** Server-sent events body as returned by the orchestration service. */
export function sse(withUsage: boolean): string {
  const events = [
    chunk('Ho'),
    chunk('la'),
    chunk('', 'stop', withUsage ? { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } : undefined),
  ]
  return events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n'
}
