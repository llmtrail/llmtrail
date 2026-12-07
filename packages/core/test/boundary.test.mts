import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

test('@llmtrail/core never references CAP or the SAP AI SDK', () => {
  const dist = join(import.meta.dirname, '..', 'dist')
  const files = readdirSync(dist, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.js'))
  assert.ok(files.length > 0)
  for (const f of files) {
    const src = readFileSync(join(dist, f), 'utf8')
    for (const re of [/require\(["']@sap\/cds/, /require\(["']@cap-js\//, /require\(["']@sap-ai-sdk\//, /import\(["']@sap/]) {
      assert.doesNotMatch(src, re, `${f} must not depend on ${re}`)
    }
  }
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'))
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [])
  assert.deepEqual(Object.keys(pkg.peerDependencies), ['@opentelemetry/api'])
})
