import { AsyncLocalStorage } from 'node:async_hooks'
import type { AppContext } from '@llmtrail/core'
import { ATTR_CAP_EVENT, ATTR_CAP_SERVICE, ATTR_CAP_TENANT, ATTR_CAP_USER_HASH, hashId } from '@llmtrail/core'

type Cds = any

interface Current {
  service: string
  event?: string
}

/**
 * `cds.context` is the root EventContext of the request (tenant, user…), not the
 * `cds.Request` being handled, so it does not reliably tell which service and event are
 * running. A prepended `on('*')` interceptor on every served service records them.
 */
const current = new AsyncLocalStorage<Current>()

const REGISTERED = Symbol.for('llmtrail.cap.serving')

export function trackServices(cds: Cds): void {
  if (cds[REGISTERED]) return
  cds[REGISTERED] = true
  cds.on('serving', (srv: Cds) => {
    try {
      srv.prepend(() => {
        srv.on('*', function llmtrailContext(req: Cds, next: () => unknown) {
          return current.run({ service: srv.name, event: req?.event }, next)
        })
      })
    } catch (e) {
      cds.log('llmtrail').debug('could not register context handler for', srv?.name, e)
    }
  })
}

export interface CapContextOptions {
  userHash: boolean
  salt: string
}

export function capContextProvider(cds: Cds, opts: CapContextOptions): () => AppContext | undefined {
  return () => {
    const ctx = cds.context
    const cur = current.getStore()
    const tenant: unknown = ctx?.tenant
    const service = cur?.service
    const event: unknown = cur?.event ?? ctx?.event

    const attributes: Record<string, string> = {}
    const metricAttributes: Record<string, string> = {}
    if (typeof tenant === 'string' && tenant) attributes[ATTR_CAP_TENANT] = metricAttributes[ATTR_CAP_TENANT] = tenant
    if (service) attributes[ATTR_CAP_SERVICE] = metricAttributes[ATTR_CAP_SERVICE] = service
    if (typeof event === 'string' && event) attributes[ATTR_CAP_EVENT] = event
    if (opts.userHash) {
      const user = ctx?.user
      const id: unknown = user?.id
      if (typeof id === 'string' && id && !user?._is_anonymous && id !== 'anonymous') {
        attributes[ATTR_CAP_USER_HASH] = hashId(id, opts.salt)
      }
    }
    return { attributes, metricAttributes }
  }
}
