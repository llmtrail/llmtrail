const cds = require('@sap/cds')

// Plain CommonJS app code, as in most CAP projects: the ESM-only SDK is loaded with require(esm).
const { OrchestrationClient } = require('@sap-ai-sdk/orchestration')

// No credentials: a destination with a fixed URL and a fixed deployment id. The HTTP calls
// are intercepted by nock in the tests.
const client = () =>
  new OrchestrationClient(
    { promptTemplating: { model: { name: 'gpt-4o' } } },
    { deploymentId: 'd-test' },
    { url: 'http://aicore.mock', authentication: 'NoAuthentication' },
  )

module.exports = class AskService extends cds.ApplicationService {
  init() {
    this.on('ask', async req => {
      const res = await client().chatCompletion({ messages: [{ role: 'user', content: req.data.question }] })
      return res.getContent()
    })
    this.on('askStream', async req => {
      const res = await client().stream({ messages: [{ role: 'user', content: req.data.question }] })
      let text = ''
      for await (const chunk of res.stream.toContentStream()) text += chunk
      return text
    })
    return super.init()
  }
}
