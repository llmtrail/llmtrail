import { configure, type Redactor } from '@llmtrail/core'

export {
  configure,
  instrument,
  LlmtrailCallbackHandler,
  type LlmtrailOptions,
  type PricingTable,
  type Redactor,
  type GenAiMessage,
} from '@llmtrail/core'
export { activate } from './plugin.js'
export { patchOrchestration, unpatchOrchestration } from './patch.js'
export type { CapLlmtrailConfig } from './config.js'

/** Set the redaction hook from code (e.g. in server.js), instead of `cds.requires.llmtrail.redact`. */
export function setRedactor(fn: Redactor): void {
  configure({ redact: fn })
}
