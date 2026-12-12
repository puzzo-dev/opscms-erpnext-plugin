import type { Payload, PayloadRequest } from 'payload'

import { platform } from 'opscms-sdk'

/**
 * One row, locked while a write depends on a check of what was read. The platform opens the transaction and takes the lock (`locks.withRowLock`). A second
 * writer waits at the lock until the first one's transaction has ended, and then reads what the first one wrote.
 */

/** Whether the platform can lock a row in a transaction (an older platform, and a stand-in for the database, cannot). */
export const canLock = (payload: Payload): boolean =>
    typeof (payload.db as unknown as { beginTransaction?: unknown } | undefined)?.beginTransaction === 'function' && typeof platform().locks.withRowLock === 'function'

/** The table a collection's documents are kept in (Payload names it from the slug). */
export const tableOf = (collection: string): string => collection.replace(/-/g, '_')

/** Runs `fn` with the row locked, in a transaction that is committed when `fn` returns and undone if it throws. */
export function withRowLock<T>(payload: Payload, table: string, id: number | string, fn: (req: PayloadRequest) => Promise<T>): Promise<T> {
    const lock = platform().locks.withRowLock
    if (!lock) throw new Error('This platform cannot lock a row. Update the platform.')
    return lock(payload, table, id, fn)
}
