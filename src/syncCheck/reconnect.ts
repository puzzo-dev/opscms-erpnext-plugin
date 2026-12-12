/** Putting the ERPNext connections' status right (syncCheck/reconnect.ts). */

export type ErpConnectionStatus = 'connected' | 'disconnected' | 'untested'

/** One site's ERPNext connection as the reconnect reads it. */
export type ErpConnection = {
    id: number | string
    siteSlug: string
    status?: ErpConnectionStatus
}

/** What the reconnect did for one connection. */
export type ErpReconnectResult = {
    siteSlug: string
    before?: ErpConnectionStatus
    after: ErpConnectionStatus
    /** Whether the stored status was changed (it is only written when it differs from what the call showed). */
    changed: boolean
}

/** What the reconnect needs from outside, so it can be tried without a database or an ERPNext. */
export type ErpReconnectDeps = {
    /** Whether a call to the site's ERPNext, with the credentials the CMS holds for it (refreshing an expired login), is answered. */
    works: (siteSlug: string) => Promise<boolean>
    setStatus: (id: number | string, status: ErpConnectionStatus) => Promise<void>
    /** How many times a connection that does not answer is tried, and how long to wait between (ERPNext may still be starting after a deploy). */
    attempts?: number
    waitMs?: number
    sleep?: (ms: number) => Promise<void>
}


/**
 * Puts each site's ERPNext connection status right.
 *
 * A restart of the CMS (a deploy), and a call that is made at that moment (a login refresh, a sync pull) can fail, which marks the connection "disconnected". Nothing marked it
 * "connected" again once calls worked, so the admin kept saying "disconnected" for a connection that was fine. This asks each connection once more, with the credentials the CMS
 * holds (an expired login is refreshed on the way), and writes what it found, only when it differs from what is stored. A connection that does not answer is tried a few
 * times first, since ERPNext may still be starting.
 */
export async function reconnectErpnext(connections: ReadonlyArray<ErpConnection>, deps: ErpReconnectDeps): Promise<ErpReconnectResult[]> {
    const attempts = Math.max(1, deps.attempts ?? 3)
    const waitMs = deps.waitMs ?? 5000
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const results: ErpReconnectResult[] = []
    for (const connection of connections) {
        let answered = false
        for (let attempt = 1; attempt <= attempts && !answered; attempt++) {
            if (attempt > 1) await sleep(waitMs)
            answered = await deps.works(connection.siteSlug).catch(() => false)
        }
        const after: ErpConnectionStatus = answered ? 'connected' : 'disconnected'
        const changed = connection.status !== after
        if (changed) await deps.setStatus(connection.id, after)
        results.push({ siteSlug: connection.siteSlug, before: connection.status, after, changed })
    }
    return results
}
