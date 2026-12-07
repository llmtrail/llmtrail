const cds = require('@sap/cds')
const { OrchestrationClient } = require('@sap-ai-sdk/orchestration')

// Note: no llmtrail code here. @llmtrail/cap instruments OrchestrationClient automatically.

function client(model = 'gpt-4o-mini') {
  const config = {
    promptTemplating: {
      model: { name: model },
      prompt: { template: [{ role: 'system', content: 'Answer in one short sentence.' }] },
    },
  }
  if (process.env.AICORE_MOCK === 'true') {
    // Local mock of AI Core (see server.js): no credentials needed.
    return new OrchestrationClient(config, { deploymentId: 'mock' }, { url: `http://localhost:${process.env.AICORE_MOCK_PORT || 4005}` })
  }
  return new OrchestrationClient(config) // uses AICORE_SERVICE_KEY / the bound aicore service
}

module.exports = class AskService extends cds.ApplicationService {
  init() {
    this.on('ask', async req => {
      const { question, model } = req.data
      const res = await client(model ?? undefined).chatCompletion({ messages: [{ role: 'user', content: question }] })
      return res.getContent()
    })

    this.on('askStream', async req => {
      const { question, model } = req.data
      const res = await client(model ?? undefined).stream({ messages: [{ role: 'user', content: question }] })
      let text = ''
      for await (const chunk of res.stream.toContentStream()) text += chunk
      return text
    })

    return super.init()
  }
}
