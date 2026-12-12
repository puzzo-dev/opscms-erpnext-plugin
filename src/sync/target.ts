import { platform } from 'opscms-sdk'
import type { Payload } from 'payload'

/**
 * Where an inbound sync may write. The platform decides (`platform().sync`): a sync writes with every access rule off, and a rule's target is typed in by a
 * site's admin, so a target that holds accounts, credentials or settings, belongs to no site, or is one of Payload's own is refused outright. Otherwise
 * "write into the users collection, set `role`" is a way to become a super-admin.
 */

/** Why the collection cannot be written, or null when it can. */
export function syncTargetProblem(payload: Payload, collection: unknown): string | null {
    if (typeof collection !== 'string' || !collection.trim()) return 'no target collection is named'
    return platform().sync.targetProblem(payload, collection.trim())
}

/** Why a rule's field mappings cannot be written into the collection (a field that says whose a row is, or one only the platform writes), or null. */
export const syncMappingProblem = (payload: Payload, collection: unknown, mappings: unknown): string | null => platform().sync.mappingProblem(payload, collection, mappings)

/** Whether the collection's own plugin says a sync may change its rows but never make one. */
export const syncUpdatesOnly = (payload: Payload, collection: string): boolean => platform().sync.updatesOnly(payload, collection)
