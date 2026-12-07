import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { instrumentPrototype, uninstrumentPrototype } from '@llmtrail/core'

const SDK = '@sap-ai-sdk/orchestration'

export type PatchResult = { patched: true; path: string } | { patched: false; reason: string }

async function load(root: string): Promise<{ mod: any; path: string } | { reason: string }> {
  let path: string
  try {
    // Resolve from the app, not from this package: the app's copy is the one it uses.
    path = createRequire(join(root, 'package.json')).resolve(SDK)
  } catch {
    return { reason: `${SDK} is not installed` }
  }
  // Same file URL → same ESM module instance as the app's `import` (or `require(esm)`).
  const mod = await import(pathToFileURL(path).href)
  return { mod, path }
}

/** Patch `OrchestrationClient.prototype` of the SDK copy resolved from `root`. Never throws. */
export async function patchOrchestration(root: string): Promise<PatchResult> {
  try {
    const loaded = await load(root)
    if ('reason' in loaded) return { patched: false, reason: loaded.reason }
    const Client = loaded.mod?.OrchestrationClient ?? loaded.mod?.default?.OrchestrationClient
    if (typeof Client !== 'function') return { patched: false, reason: 'OrchestrationClient export not found' }
    if (!instrumentPrototype(Client.prototype)) return { patched: false, reason: 'unexpected OrchestrationClient shape' }
    return { patched: true, path: loaded.path }
  } catch (e) {
    return { patched: false, reason: `failed to load ${SDK}: ${(e as Error)?.message ?? e}` }
  }
}

export async function unpatchOrchestration(root: string): Promise<void> {
  try {
    const loaded = await load(root)
    if ('mod' in loaded) uninstrumentPrototype(loaded.mod?.OrchestrationClient?.prototype)
  } catch {
    // ignore
  }
}
