import type { CollectionAfterChangeHook } from 'payload'
import type { EmitSystemEventFn } from '../types'
import { EVENTS } from '../events'
import { platformEmit } from '../utils/automation'

/**
 * Monitors ERPNext connection status changes and emits system events.
 *
 * Built as a factory so a test can stand in for the platform's emitter. The plugin appends the hook (with the platform's emitter) to the erpnext-config
 * collection's afterChange. Without the plugin, no ERP connection monitoring exists.
 */
export function createConnectionMonitorHook(emitSystemEvent: EmitSystemEventFn): CollectionAfterChangeHook {
  return async ({ doc, previousDoc, req }) => {
    const newStatus = (doc as any).connectionStatus as string | undefined
    const prevStatus = previousDoc ? (previousDoc as any).connectionStatus as string | undefined : undefined

    // The row names its site by id unless the save was asked to fill it in, and an event with no site reaches only workflows that have none.
    const siteRef = (doc as any).site as { slug?: string } | string | number | null | undefined
    let siteSlug = typeof siteRef === 'object' && siteRef !== null ? siteRef.slug : undefined
    if (!siteSlug && siteRef != null && (newStatus === 'disconnected' || newStatus === 'connected')) {
      const siteId = typeof siteRef === 'object' ? (siteRef as { id?: string | number }).id : siteRef
      if (siteId != null) {
        const site = await req.payload.findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true, req }).catch(() => null)
        siteSlug = (site as { slug?: string } | null)?.slug
      }
    }

    // Connection lost
    if (newStatus === 'disconnected' && prevStatus !== 'disconnected') {
      emitSystemEvent(
        req.payload,
        EVENTS.CONNECTION_FAILED,
        { siteSlug, error: 'ERPNext connection status changed to disconnected', data: { erpnextUrl: (doc as any).erpnextUrl } },
        req,
      ).catch(() => { /* non-critical */ })
    }

    // Connection restored
    if (newStatus === 'connected' && prevStatus === 'disconnected') {
      emitSystemEvent(
        req.payload,
        EVENTS.CONNECTION_RESTORED,
        { siteSlug, data: { erpnextUrl: (doc as any).erpnextUrl } },
        req,
      ).catch(() => { /* non-critical */ })
    }

    return doc
  }
}

/** The hook, raising the platform's events. */
export const connectionMonitorHook: CollectionAfterChangeHook = createConnectionMonitorHook(platformEmit)
