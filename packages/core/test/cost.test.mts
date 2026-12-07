import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeCost, findPrice } from '../dist/index.js'

const pricing = {
  'gpt-4o': { input: 2.5, output: 10, per: 1_000_000, currency: 'USD' },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'anthropic--claude-4-sonnet': { input: 3, output: 15, per: 1000, currency: 'EUR' },
  broken: { input: -1, output: 1 } as any,
}

test('exact match with default per and currency', () => {
  assert.deepEqual(computeCost(pricing, ['gpt-4o-mini'], { inputTokens: 1_000_000, outputTokens: 1_000_000 }), {
    amount: 0.75,
    currency: 'USD',
  })
})

test('custom per and currency', () => {
  const c = computeCost(pricing, ['anthropic--claude-4-sonnet'], { inputTokens: 1000, outputTokens: 2000 })
  assert.deepEqual(c, { amount: 33, currency: 'EUR' })
})

test('versioned model name matches the longest prefix', () => {
  assert.equal(findPrice(pricing, 'gpt-4o-2024-08-06'), pricing['gpt-4o'])
  assert.equal(findPrice(pricing, 'gpt-4o-mini-2024-07-18'), pricing['gpt-4o-mini'])
  assert.equal(findPrice(pricing, 'gpt-4omni'), undefined, 'prefix must end at a separator')
})

test('first model in the list with a price wins (response model, then request model)', () => {
  const c = computeCost(pricing, ['unknown-model', 'gpt-4o'], { inputTokens: 100, outputTokens: 10 })
  assert.ok(c)
  assert.equal(c.amount, (100 * 2.5 + 10 * 10) / 1_000_000)
})

test('no cost when model is unknown, price invalid or tokens missing', () => {
  assert.equal(computeCost(pricing, ['llama'], { inputTokens: 1, outputTokens: 1 }), undefined)
  assert.equal(computeCost(pricing, ['broken'], { inputTokens: 1, outputTokens: 1 }), undefined)
  assert.equal(computeCost(pricing, ['gpt-4o'], { inputTokens: 1 }), undefined)
  assert.equal(computeCost(pricing, ['gpt-4o'], undefined), undefined)
  assert.equal(computeCost(undefined, ['gpt-4o'], { inputTokens: 1, outputTokens: 1 }), undefined)
  assert.equal(computeCost(pricing, [undefined], { inputTokens: 1, outputTokens: 1 }), undefined)
})
