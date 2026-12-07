import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hashId } from '@llmtrail/core'
import { capContextProvider } from '../dist/cap-context.js'

const fakeCds = (context: any) => ({ context })

test('tenant on spans and metrics; user only hashed and only on spans', () => {
  const provider = capContextProvider(fakeCds({ tenant: 't1', user: { id: 'alice@example.com' }, event: 'ask' }), { userHash: true, salt: '' })
  const ctx = provider()!
  assert.equal(ctx.attributes!['cap.tenant'], 't1')
  assert.equal(ctx.metricAttributes!['cap.tenant'], 't1')
  assert.equal(ctx.attributes!['cap.user.hash'], hashId('alice@example.com'))
  assert.equal(ctx.attributes!['cap.event'], 'ask', 'falls back to cds.context.event')
  assert.equal(ctx.metricAttributes!['cap.user.hash'], undefined)
  assert.equal(ctx.metricAttributes!['cap.event'], undefined)
  assert.ok(!JSON.stringify(ctx).includes('alice'))
})

test('salt changes the hash; userHash:false omits it; anonymous users are not hashed', () => {
  const user = { id: 'alice' }
  const salted = capContextProvider(fakeCds({ user }), { userHash: true, salt: 's3cret' })()!
  assert.equal(salted.attributes!['cap.user.hash'], hashId('alice', 's3cret'))
  assert.notEqual(salted.attributes!['cap.user.hash'], hashId('alice'))
  assert.equal(capContextProvider(fakeCds({ user }), { userHash: false, salt: '' })()!.attributes!['cap.user.hash'], undefined)
  const anon = capContextProvider(fakeCds({ user: { id: 'anonymous', _is_anonymous: true } }), { userHash: true, salt: '' })()!
  assert.equal(anon.attributes!['cap.user.hash'], undefined)
})

test('outside a CAP request: empty context', () => {
  const ctx = capContextProvider(fakeCds(undefined), { userHash: true, salt: '' })()!
  assert.deepEqual(ctx, { attributes: {}, metricAttributes: {} })
})
