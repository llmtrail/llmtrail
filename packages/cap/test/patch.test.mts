import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isPrototypePatched } from '@llmtrail/core'
import { patchOrchestration, unpatchOrchestration } from '../dist/patch.js'

const appRoot = join(import.meta.dirname, 'app')

test('patches the SDK copy resolved from the app root, idempotently, and the app sees it', async () => {
  const a = await patchOrchestration(appRoot)
  const b = await patchOrchestration(appRoot)
  assert.equal(a.patched, true)
  assert.equal(b.patched, true)
  const { OrchestrationClient } = await import('@sap-ai-sdk/orchestration')
  const fn: any = OrchestrationClient.prototype.chatCompletion
  assert.equal(fn[Symbol.for('llmtrail.wrapped')], true)
  assert.equal(fn[Symbol.for('llmtrail.original')][Symbol.for('llmtrail.wrapped')], undefined, 'wrapped once')
  assert.equal(isPrototypePatched(), true)
  await unpatchOrchestration(appRoot)
  assert.equal((OrchestrationClient.prototype.chatCompletion as any)[Symbol.for('llmtrail.wrapped')], undefined)
})

test('without the SDK installed it reports why and does not throw', async () => {
  const r = await patchOrchestration(tmpdir())
  assert.deepEqual(r, { patched: false, reason: '@sap-ai-sdk/orchestration is not installed' })
})
