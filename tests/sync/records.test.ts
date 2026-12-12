import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { deleteErpRecord, mapErpRecord, upsertErpRecord, type ERPNextSyncRule } from '../../src/sync/runSyncRule'

/**
 * Inbound ERPNext → Payload sync materialises catalogue items, leads and other records from the ERP. Two guarantees:
 *   1. mapping is purely rule-driven (field_mappings + constant_values), and
 *   2. upsert is idempotent: syncing the same ERP record again updates the existing document and never creates a duplicate.
 */

const baseRule: ERPNextSyncRule = {
    id: 'rule-1',
    site: 6,
    doctype: 'Item',
    targetCollection: 'catalogue-items',
    field_mappings: [
        // The upsert key is a normal mapping row, flagged.
        { erp_field: 'item_code', payload_field: 'erp_item_code', isUpsertKey: true },
        { erp_field: 'item_name', payload_field: 'title' },
        { erp_field: 'standard_rate', payload_field: 'price' },
    ],
    isActive: true,
}

function makeReq(opts: { existing?: { id: string | number } | null; siteOrg?: unknown } = {}) {
    const existing = opts.existing ?? null
    const payload = {
        // The sync judges the target from its own configuration (a collection of a site, not an auth one).
        collections: { 'catalogue-items': { config: { fields: [{ type: 'relationship', name: 'site', relationTo: 'sites' }] } } },
        find: mock.fn(async (_args: unknown) => (existing ? { totalDocs: 1, docs: [existing] } : { totalDocs: 0, docs: [] })),
        findByID: mock.fn(async (_args: unknown) => (opts.siteOrg !== undefined ? { organization: opts.siteOrg } : {})),
        create: mock.fn(async (_args: unknown) => ({ id: 'created-1' })),
        update: mock.fn(async (_args: unknown) => ({ id: 'updated-1' })),
        delete: mock.fn(async (_args: unknown) => ({ id: 'deleted-1' })),
    }
    return { req: { payload } as never, payload }
}

const argOf = (fn: { mock: { calls: Array<{ arguments: unknown[] }> } }, call = 0) => fn.mock.calls[call].arguments[0] as Record<string, any>

describe('mapErpRecord', () => {
    it('maps declared field_mappings from ERP field names to Payload field names', async () => {
        const out = await mapErpRecord(makeReq().req, baseRule, { item_code: 'SKU-1', item_name: 'Widget', standard_rate: 1500 }, 6)
        assert.equal(out.title, 'Widget')
        assert.equal(out.price, 1500)
    })

    it('always persists the upsert key so future syncs can re-find the document', async () => {
        const out = await mapErpRecord(makeReq().req, baseRule, { item_code: 'SKU-1', item_name: 'Widget' }, 6)
        assert.equal(out.erp_item_code, 'SKU-1')
    })

    it('applies constant_values last (they win over mappings) and coerces all-digit constants to numbers', async () => {
        const rule: ERPNextSyncRule = {
            ...baseRule,
            constant_values: [
                { payload_field: 'category', value: 'general' },
                { payload_field: 'title', value: 'Forced Title' },
                { payload_field: 'site', value: '6' },
            ],
        }
        const out = await mapErpRecord(makeReq().req, rule, { item_code: 'SKU-1', item_name: 'Widget' }, 6)
        assert.equal(out.category, 'general')
        assert.equal(out.title, 'Forced Title', 'the constant overrides the mapped item_name')
        assert.equal(out.site, 6, 'an all-digit constant is a number for relationship fields')
    })

    it('ignores blank and undefined constant values', async () => {
        const rule: ERPNextSyncRule = {
            ...baseRule,
            constant_values: [
                { payload_field: 'category', value: '' },
                { payload_field: 'note', value: null },
                { payload_field: 'x', value: undefined },
            ] as never,
        }
        const out = await mapErpRecord(makeReq().req, rule, { item_code: 'SKU-1' }, 6)
        assert.equal('category' in out, false)
        assert.equal('note' in out, false)
        assert.equal('x' in out, false)
    })
})

describe('upsertErpRecord', () => {
    it('skips records missing the upsert key', async () => {
        const { req, payload } = makeReq()
        const result = await upsertErpRecord(req, baseRule, { item_name: 'No Code' }, 6, undefined, () => {})
        assert.equal(result.action, 'skipped')
        assert.equal(payload.create.mock.callCount(), 0)
        assert.equal(payload.update.mock.callCount(), 0)
    })

    it('creates when no document exists, injecting site and organization and publishing', async () => {
        const { req, payload } = makeReq({ existing: null, siteOrg: 'org-9' })
        const result = await upsertErpRecord(req, baseRule, { item_code: 'SKU-1', item_name: 'Widget', standard_rate: 1500 }, 6)

        assert.equal(result.action, 'created')
        assert.equal(payload.update.mock.callCount(), 0)
        assert.equal(payload.create.mock.callCount(), 1)
        const created = argOf(payload.create)
        assert.equal(created.collection, 'catalogue-items')
        assert.equal(created.data.title, 'Widget')
        assert.equal(created.data.erp_item_code, 'SKU-1')
        assert.equal(created.data.site, 6)
        assert.equal(created.data.organization, 'org-9')
        assert.equal(created.data.status, 'published', 'the ERP is the source of truth: synced records go live at once')
    })

    it('updates the existing document instead of creating a duplicate (idempotent re-sync)', async () => {
        const { req, payload } = makeReq({ existing: { id: 'existing-42' } })
        const result = await upsertErpRecord(req, baseRule, { item_code: 'SKU-1', item_name: 'Widget v2' }, 6)

        assert.equal(result.action, 'updated')
        assert.equal(result.id, 'existing-42')
        assert.equal(payload.create.mock.callCount(), 0)
        assert.equal(payload.update.mock.callCount(), 1)
        const updated = argOf(payload.update)
        assert.equal(updated.id, 'existing-42')
        assert.equal(updated.data.title, 'Widget v2')
        assert.equal(updated.data.status, 'published')
    })

    it('looks the document up by the upsert key and the site together, so two sites with the same code do not collide', async () => {
        const { req, payload } = makeReq({ existing: null })
        await upsertErpRecord(req, baseRule, { item_code: 'SKU-1', item_name: 'Widget' }, 6)

        assert.equal(payload.find.mock.callCount(), 1)
        const found = argOf(payload.find)
        assert.equal(found.limit, 1)
        assert.deepEqual(found.where, { and: [{ erp_item_code: { equals: 'SKU-1' } }, { site: { equals: 6 } }] })
    })
})

describe('deleteErpRecord', () => {
    it('skips when the record has no upsert key', async () => {
        const { req, payload } = makeReq()
        const result = await deleteErpRecord(req, baseRule, {}, 6)
        assert.equal(result.action, 'skipped')
        assert.equal(payload.delete.mock.callCount(), 0)
    })

    it('skips when no matching document exists', async () => {
        const { req, payload } = makeReq({ existing: null })
        const result = await deleteErpRecord(req, baseRule, { item_code: 'SKU-1' }, 6)
        assert.equal(result.action, 'skipped')
        assert.equal(payload.delete.mock.callCount(), 0)
    })

    it('deletes the matching document', async () => {
        const { req, payload } = makeReq({ existing: { id: 'existing-42' } })
        const result = await deleteErpRecord(req, baseRule, { item_code: 'SKU-1' }, 6)
        assert.equal(result.action, 'deleted')
        assert.equal(payload.delete.mock.callCount(), 1)
        assert.equal(argOf(payload.delete).id, 'existing-42')
    })
})
