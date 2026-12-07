const cds = require('@sap/cds')

if (process.env.AICORE_MOCK === 'true') {
  cds.on('bootstrap', () => require('./mock/aicore-mock').start(Number(process.env.AICORE_MOCK_PORT || 4005)))
}

module.exports = cds.server
