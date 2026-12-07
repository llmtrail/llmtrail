import type { ModelPrice, PricingTable } from './config.js'

export interface Cost {
  amount: number
  currency: string
}

export interface TokenUsage {
  inputTokens?: number
  outputTokens?: number
}

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0

function validPrice(p: ModelPrice | undefined): p is ModelPrice {
  if (!p || typeof p !== 'object') return false
  if (!isNum(p.input) || !isNum(p.output)) return false
  if (p.per !== undefined && !(isNum(p.per) && p.per > 0)) return false
  return true
}

/**
 * Find the price of a model: exact match first, then the longest table key that is a
 * prefix of the model name followed by a separator (`gpt-4o` matches `gpt-4o-2024-08-06`).
 */
export function findPrice(pricing: PricingTable | undefined, model: string | undefined): ModelPrice | undefined {
  if (!pricing || !model) return undefined
  const exact = pricing[model]
  if (validPrice(exact)) return exact
  let best: string | undefined
  for (const key of Object.keys(pricing)) {
    if (model.length > key.length && model.startsWith(key) && /[-@:._/]/.test(model[key.length] ?? '')) {
      if (!best || key.length > best.length) best = key
    }
  }
  const p = best ? pricing[best] : undefined
  return validPrice(p) ? p : undefined
}

/**
 * Compute the cost of a call. Returns `undefined` (no cost is emitted) when the model has
 * no valid price or when the token counts are not both known: costs are never guessed.
 */
export function computeCost(
  pricing: PricingTable | undefined,
  models: Array<string | undefined>,
  usage: TokenUsage | undefined,
): Cost | undefined {
  if (!usage || !isNum(usage.inputTokens) || !isNum(usage.outputTokens)) return undefined
  let price: ModelPrice | undefined
  for (const m of models) {
    price = findPrice(pricing, m)
    if (price) break
  }
  if (!price) return undefined
  const per = price.per ?? 1_000_000
  const amount = (usage.inputTokens * price.input + usage.outputTokens * price.output) / per
  if (!Number.isFinite(amount)) return undefined
  return { amount, currency: price.currency || 'USD' }
}
