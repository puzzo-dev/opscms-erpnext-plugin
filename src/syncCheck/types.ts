/** The ERPNext sync check: what the scheduled job takes and gives back, and the shapes its helpers pass around. */

/** The outcome of one check of one thing (a sync rule, or a site's orders). */
export type ErpSyncCheckState = 'ok' | 'failed' | 'skipped'

export type ErpSyncCheckTask = {
    input: Record<string, never>
    output: { rules: number; ok: number; failed: number; skipped: number; staleOrders: number }
}

/** What one run found, added up across every site. */
export type ErpSyncCheckTotals = ErpSyncCheckTask['output']

/** The stored record of the last check of one thing, as the check reads it back. */
export type ErpSyncCheckRow = {
    id: number | string
    cursor?: string | null
    lastOkAt?: string | null
    lastCheckAt?: string | null
    /** What the last check wrote down about its pull; `held` is the number of records a first pull was held back from. */
    stats?: { held?: number; heldAt?: string; fingerprint?: string } | null
}

/** What a check writes down about the thing it checked. */
export type ErpSyncCheckResult = {
    state: ErpSyncCheckState
    message: string
    /** The newest `modified` ERPNext reported, in ERPNext's own clock. Stored only when the pull succeeded. */
    cursor?: string | null
    stats?: Record<string, unknown> | null
}

/** One ERPNext list filter in the form Frappe takes it: [field, operator, value]. */
export type ErpFilter = [string, string, unknown]
