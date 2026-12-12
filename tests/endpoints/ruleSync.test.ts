import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { PayloadRequest } from 'payload'

import { modifiedStamp, moveStatus } from '../../src/endpoints/ruleSync'

/** A payload whose `orders` collection has a field only the platform writes (payment_status) and ordinary ones. */
const request = (found: Array<Record<string, unknown>> = [{ id: 1, erp_name: 'SO-1', status: 'pending' }], extraFields: Array<Record<string, unknown>> = []) => {
    const updates: Array<Record<string, unknown>> = []
    const queries: unknown[] = []
    const payload = {
        collections: { orders: { config: { fields: [{ name: 'status' }, { name: 'erp_name' }, { name: 'payment_status', access: { update: () => false } }, { name: 'site' }, ...extraFields] } } },
        find: async (args: { where: unknown }) => { queries.push(args.where); return { docs: found } },
        update: async (args: { data: Record<string, unknown> }) => { updates.push(args.data); return {} },
    }
    return { req: { payload } as unknown as PayloadRequest, updates, queries }
}
const rule = (over: Record<string, unknown> = {}) => ({ doctype: 'Sales Order', targetCollection: 'orders', field_mappings: [{ erp_field: 'name', payload_field: 'erp_name', isUpsertKey: true }], statusField: 'status', statusMappings: [{ erpStatus: 'Completed', payloadStatus: 'delivered' }], ...over }) as never

describe('moving an order\'s status from ERPNext', () => {
    it('moves the status the rule names, and only that', async () => {
        const { req, updates } = request()
        const out = await moveStatus(req, rule(), 1, { name: 'SO-1', status: 'Completed' })
        assert.equal(out.action, 'updated')
        assert.deepEqual(updates, [{ status: 'delivered' }])
    })

    it('looks the document up within the site and by the rule\'s key, never by the key alone', async () => {
        const { req, queries } = request()
        await moveStatus(req, rule(), 7, { name: 'SO-1', status: 'Completed' })
        assert.deepEqual(queries, [{ and: [{ site: { equals: 7 } }, { erp_name: { equals: 'SO-1' } }] }])
    })

    it('skips, and writes nothing, for a document the CMS does not hold or a status the rule does not map', async () => {
        const none = request([])
        const unknown = await moveStatus(none.req, rule(), 1, { name: 'SO-9', status: 'Completed' })
        assert.equal(unknown.action, 'skipped')
        assert.match(String(unknown.reason), /does not hold/)
        assert.equal(none.updates.length, 0)
        const unmapped = request()
        const out = await moveStatus(unmapped.req, rule(), 1, { name: 'SO-1', status: 'On Hold' })
        assert.equal(out.action, 'skipped')
        assert.match(String(out.reason), /No status mapping for "On Hold"/)
        assert.equal(unmapped.updates.length, 0)
    })

    it('refuses a rule whose status or synced-at field is one only the platform writes, or one that says whose a document is', async () => {
        for (const over of [{ statusField: 'payment_status' }, { statusField: 'site' }, { syncedAtField: 'payment_status' }]) {
            const { req, updates } = request()
            const out = await moveStatus(req, rule(over), 1, { name: 'SO-1', status: 'Completed' })
            assert.equal(out.action, 'skipped', JSON.stringify(over))
            assert.equal(updates.length, 0, 'nothing was written')
        }
    })
})

describe('deliveries that arrive out of order, or that the rule no longer accepts', () => {
    const stamped = (erp_modified?: string) => request([{ id: 1, erp_name: 'SO-1', status: 'pending', ...(erp_modified ? { erp_modified } : {}) }], [{ name: 'erp_modified' }])

    it('reads ERPNext\'s time in one form, and nothing else as a time', () => {
        assert.equal(modifiedStamp('2026-11-16 12:34:56.789012'), '2026-11-16 12:34:56.789012')
        assert.equal(modifiedStamp('2026-11-16T12:34:56'), '2026-11-16 12:34:56')
        assert.equal(modifiedStamp('yesterday'), null)
        assert.equal(modifiedStamp(undefined), null)
    })

    it('applies a delivery and keeps its time, then refuses one that is older', async () => {
        const first = stamped('2026-11-16 10:00:00.000001')
        const out = await moveStatus(first.req, rule(), 1, { name: 'SO-1', status: 'Completed', modified: '2026-11-16 10:00:05.000000' })
        assert.equal(out.action, 'updated')
        assert.deepEqual(first.updates, [{ status: 'delivered', erp_modified: '2026-11-16 10:00:05.000000' }])
        const late = await moveStatus(stamped('2026-11-16 10:00:05.000000').req, rule(), 1, { name: 'SO-1', status: 'Completed', modified: '2026-11-16 10:00:01.000000' })
        assert.equal(late.action, 'skipped')
        assert.match(String(late.reason), /older than the one already applied/)
    })

    it('moves the time up even when the status is already right, so an older delivery after it cannot undo it', async () => {
        const w = request([{ id: 1, erp_name: 'SO-1', status: 'delivered', erp_modified: '2026-11-16 10:00:00' }], [{ name: 'erp_modified' }])
        const out = await moveStatus(w.req, rule(), 1, { name: 'SO-1', status: 'Completed', modified: '2026-11-16 11:00:00' })
        assert.equal(out.action, 'unchanged')
        assert.deepEqual(w.updates, [{ erp_modified: '2026-11-16 11:00:00' }])
    })

    it('applies a delivery with no time as it always was, and a collection with nowhere to keep it has no check', async () => {
        const none = stamped('2026-11-16 10:00:00')
        assert.equal((await moveStatus(none.req, rule(), 1, { name: 'SO-1', status: 'Completed' })).action, 'updated')
        assert.deepEqual(none.updates, [{ status: 'delivered' }])
        const bare = request([{ id: 1, erp_name: 'SO-1', status: 'pending', erp_modified: '2030-01-01 00:00:00' }])
        assert.equal((await moveStatus(bare.req, rule(), 1, { name: 'SO-1', status: 'Completed', modified: '2026-11-16 10:00:00' })).action, 'updated')
        assert.deepEqual(bare.updates, [{ status: 'delivered' }])
    })

    it('refuses a record the rule\'s filters no longer accept, and applies one they accept', async () => {
        const filtered = rule({ filters: [['company', '=', 'Adun Ltd'], ['docstatus', '=', 1]] })
        const no = request()
        const refused = await moveStatus(no.req, filtered, 1, { name: 'SO-1', status: 'Completed', company: 'Another Co', docstatus: 1 })
        assert.equal(refused.action, 'skipped')
        assert.match(String(refused.reason), /no longer accept/)
        assert.equal(no.updates.length, 0)
        const yes = request()
        assert.equal((await moveStatus(yes.req, filtered, 1, { name: 'SO-1', status: 'Completed', company: 'Adun Ltd', docstatus: 1 })).action, 'updated')
        const unknown = request()
        assert.equal((await moveStatus(unknown.req, filtered, 1, { name: 'SO-1', status: 'Completed' })).action, 'updated', 'a field the delivery does not carry cannot be judged')
    })
})

describe('a delivery written under the row lock', () => {
    it('reads the document again inside the lock, and judges the delivery against what it finds there', async () => {
        const order: string[] = []
        // The first read (before the lock) says the status is old; the read under the lock finds a newer delivery already applied.
        const payload = {
            db: { beginTransaction: () => undefined },
            collections: { orders: { config: { fields: [{ name: 'status' }, { name: 'erp_name' }, { name: 'erp_modified' }, { name: 'site' }] } } },
            find: async () => (order.push('find'), { docs: [{ id: 1, erp_name: 'SO-1', status: 'pending', erp_modified: '2026-11-16 09:00:00' }] }),
            findByID: async () => (order.push('findByID under lock'), { id: 1, erp_name: 'SO-1', status: 'delivered', erp_modified: '2026-11-16 12:00:00' }),
            update: async () => (order.push('update'), {}),
        }
        const out = await moveStatus({ payload } as unknown as PayloadRequest, rule(), 1, { name: 'SO-1', status: 'Completed', modified: '2026-11-16 10:00:00' })
        assert.equal(out.action, 'skipped')
        assert.match(String(out.reason), /older than the one already applied/)
        assert.deepEqual(order, ['find', 'findByID under lock'])
    })
})
