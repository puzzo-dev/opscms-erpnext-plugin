import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { EVENTS } from '../../src/events'
import { createConnectionMonitorHook } from '../../src/hooks/connectionMonitor'

const run = async (doc: Record<string, unknown>, previousDoc: Record<string, unknown> | undefined, sites: Record<string, { slug: string }> = { 7: { slug: 'avril' } }) => {
    const raised: Array<{ event: string; data: Record<string, unknown> }> = []
    const hook = createConnectionMonitorHook((async (_payload: unknown, event: string, data: Record<string, unknown>) => void raised.push({ event, data })) as never)
    const req = { payload: { findByID: async ({ id }: { id: number }) => sites[id] ?? null } }
    await (hook as unknown as (args: unknown) => Promise<unknown>)({ doc, previousDoc, req, operation: 'update', collection: {} })
    return raised
}

describe('the connection monitor', () => {
    it('reports a connection that stops working, with the site\'s slug, even when the row names the site by its id', async () => {
        const raised = await run({ connectionStatus: 'disconnected', site: 7, erpnextUrl: 'https://erp.example.com' }, { connectionStatus: 'connected' })
        assert.equal(raised.length, 1)
        assert.equal(raised[0]!.event, EVENTS.CONNECTION_FAILED)
        assert.equal(raised[0]!.data.siteSlug, 'avril')
    })

    it('uses the slug the row already carries when the site is filled in', async () => {
        const raised = await run({ connectionStatus: 'disconnected', site: { id: 7, slug: 'other' } }, { connectionStatus: 'connected' })
        assert.equal(raised[0]!.data.siteSlug, 'other')
    })

    it('reports a connection that works again', async () => {
        const raised = await run({ connectionStatus: 'connected', site: 7 }, { connectionStatus: 'disconnected' })
        assert.deepEqual(raised.map((entry) => entry.event), [EVENTS.CONNECTION_RESTORED])
        assert.equal(raised[0]!.data.siteSlug, 'avril')
    })

    it('says nothing when the status did not change, or the row is new and not disconnected', async () => {
        assert.equal((await run({ connectionStatus: 'disconnected', site: 7 }, { connectionStatus: 'disconnected' })).length, 0)
        assert.equal((await run({ connectionStatus: 'connected', site: 7 }, undefined)).length, 0)
    })
})
