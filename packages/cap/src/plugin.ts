/* eslint-disable @typescript-eslint/no-require-imports -- @sap/cds (peer) and the app redact module are loaded lazily with require, as CAP does */
import { join, isAbsolute } from 'node:path'
import { configure, type Redactor } from '@llmtrail/core'
import { capContextProvider, trackServices } from './cap-context.js'
import { isDisabled, toCoreOptions, type CapLlmtrailConfig } from './config.js'
import { patchOrchestration } from './patch.js'

let activation: Promise<void> | undefined

function loadRedactor(cds: any, ref: string, LOG: any): Redactor | undefined {
  try {
    const path = isAbsolute(ref) ? ref : join(cds.root, ref)
    const mod = require(path)
    const fn = typeof mod === 'function' ? mod : mod?.default ?? mod?.redact
    if (typeof fn === 'function') return fn
    LOG.warn(`redact module "${ref}" does not export a function; message content will not be captured`)
  } catch (e) {
    LOG.warn(`could not load redact module "${ref}"; message content will not be captured`, e)
  }
  // Fail closed: with captureContent on and a broken redactor, drop all content.
  return () => undefined
}

async function run(): Promise<void> {
  const cds = require('@sap/cds')
  const LOG = cds.log('llmtrail')
  if (isDisabled()) {
    LOG.debug('disabled via LLMTRAIL_DISABLED')
    return
  }
  const conf: CapLlmtrailConfig = cds.env.requires?.llmtrail ?? {}

  const options = toCoreOptions(conf)
  if (conf.captureContent && conf.redact) options.redact = loadRedactor(cds, conf.redact, LOG)
  options.contextProvider = capContextProvider(cds, {
    userHash: conf.userHash !== false,
    salt: conf.userHashSalt ?? process.env.LLMTRAIL_USER_HASH_SALT ?? '',
  })
  configure(options)
  trackServices(cds)
  if (conf.captureContent) LOG.warn('captureContent is on: prompts and completions are recorded in telemetry (personal data!)')

  if (conf.autoInstrument === false) {
    LOG.debug('autoInstrument is off; use instrument(client) or LlmtrailCallbackHandler')
    return
  }
  const result = await patchOrchestration(cds.root)
  if (result.patched) LOG.debug('instrumented @sap-ai-sdk/orchestration at', result.path)
  else LOG.debug('auto-instrumentation skipped:', result.reason)
}

/** Activate the plugin once. Never rejects: telemetry must not prevent the app from starting. */
export function activate(): Promise<void> {
  return (activation ??= run().catch(e => {
    try {
      require('@sap/cds').log('llmtrail').warn('activation failed; continuing without LLM telemetry', e)
    } catch {
      // ignore
    }
  }))
}
