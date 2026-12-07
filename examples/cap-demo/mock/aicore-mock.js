// Tiny stand-in for the SAP AI Core orchestration endpoint, for trying llmtrail locally.
const http = require('node:http')

const words = ['Telemetry', 'is', 'flowing', 'through', 'OpenTelemetry', 'now.']

function completion(model, prompt) {
  return {
    request_id: `mock-${Date.now()}`,
    intermediate_results: { templating: prompt },
    final_result: {
      id: `chatcmpl-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: `${model}-mock`,
      choices: [{ index: 0, message: { role: 'assistant', content: words.join(' ') }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 42, completion_tokens: words.length, total_tokens: 42 + words.length },
    },
  }
}

function start(port) {
  http
    .createServer((req, res) => {
      let raw = ''
      req.on('data', c => (raw += c))
      req.on('end', async () => {
        if (req.method !== 'POST' || !req.url.endsWith('/v2/completion')) {
          res.writeHead(404).end()
          return
        }
        const body = JSON.parse(raw || '{}')
        const tpl = body.config?.modules?.prompt_templating
        const model = tpl?.model?.name ?? 'gpt-4o-mini'
        const prompt = tpl?.prompt?.template ?? []
        await new Promise(r => setTimeout(r, 200 + Math.random() * 400))
        if (!body.config?.stream?.enabled) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(completion(model, prompt)))
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const [i, w] of words.entries()) {
          const last = i === words.length - 1
          const chunk = {
            request_id: 'mock-stream',
            final_result: {
              id: 'chatcmpl-stream',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: `${model}-mock`,
              choices: [{ index: 0, delta: { role: 'assistant', content: (i ? ' ' : '') + w }, finish_reason: last ? 'stop' : '' }],
              ...(last ? { usage: { prompt_tokens: 42, completion_tokens: words.length, total_tokens: 42 + words.length } } : {}),
            },
          }
          res.write(`data: ${JSON.stringify(chunk)}\n\n`)
          await new Promise(r => setTimeout(r, 80))
        }
        res.end('data: [DONE]\n\n')
      })
    })
    .listen(port, () => console.log(`[aicore-mock] - listening on http://localhost:${port}`))
}

module.exports = { start }
