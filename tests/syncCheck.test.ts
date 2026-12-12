import './support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ERPNextSyncRule } from '../src/sync/transforms'
import type { ERPNextCredentials } from '../src/types'

import { keepCapabilities } from '../src/shopCapabilities'
import { ORDER_GRACE_MS, checkOrders, filterParts, healConnections, filtersSince, newestModified, ruleFingerprint, ruleSince } from '../src/syncCheck/check'

const creds: ERPNextCredentials = { url: 'https://erp.example.test', apiKey: 'k', apiSecret: 's', authMethod: 'api_key' }
const reply = (body: unknown, status = 200): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('the filters of a sync check', () => {
    it('pull everything the rule would, when there is no earlier check', () => {
        assert.equal(filtersSince(null, null), null)
        assert.equal(filtersSince(undefined, null), null)
        assert.deepEqual(filtersSince([['disabled', '=', 0]], null), [['disabled', '=', 0]])
    })

    it('add "changed since" to the rule\'s own filters, which are kept', () => {
        assert.deepEqual(filtersSince([['disabled', '=', 0]], '2026-11-15 10:00:00.123456'), [['disabled', '=', 0], ['modified', '>=', '2026-11-15 10:00:00.123456']])
        assert.deepEqual(filtersSince(null, '2026-11-15 10:00:00'), [['modified', '>=', '2026-11-15 10:00:00']])
    })

    it('read filters written as text, or as a field-to-value object', () => {
        assert.deepEqual(filtersSince('[["has_variants","=",0]]', '2026-11-15 10:00:00'), [['has_variants', '=', 0], ['modified', '>=', '2026-11-15 10:00:00']])
        assert.deepEqual(filtersSince({ disabled: 0, item_group: ['like', 'Cakes%'] }, '2026-11-15 10:00:00'), [['disabled', '=', 0], ['item_group', 'like', 'Cakes%'], ['modified', '>=', '2026-11-15 10:00:00']])
        assert.equal(filtersSince('', null), null)
    })

    it('leave filters that cannot be read exactly as they were written, rather than guess', () => {
        assert.equal(filtersSince('not json', '2026-11-15 10:00:00'), 'not json')
    })

    it('never change the stored rule', () => {
        const rule = { id: 1, doctype: 'Item', filters: [['disabled', '=', 0]] } as unknown as ERPNextSyncRule
        const narrowed = ruleSince(rule, '2026-11-15 10:00:00')
        assert.deepEqual(rule.filters, [['disabled', '=', 0]])
        assert.deepEqual(narrowed.filters, [['disabled', '=', 0], ['modified', '>=', '2026-11-15 10:00:00']])
        assert.equal(narrowed.doctype, 'Item')
    })
})

describe('filters that came back from the API with their positions as keys', () => {
    it('are read as the filters they are, so a rule is never taken for one with no filters', () => {
        assert.deepEqual(filterParts({ '0': 'item_group', '1': '=', '2': 'Adun' }), ['item_group', '=', 'Adun'])
        assert.deepEqual(filtersSince([{ '0': 'item_group', '1': '=', '2': 'Adun' }, { '0': 'has_variants', '1': '=', '2': 0 }], null), [['item_group', '=', 'Adun'], ['has_variants', '=', 0]])
        assert.equal(filterParts({ a: 1 }), null)
        assert.equal(filterParts('x'), null)
    })
})

describe('asking ERPNext for the newest change of a DocType', () => {
    it('returns the newest modified time, in ERPNext\'s own clock', async () => {
        assert.equal(await newestModified(creds, 'Item', reply({ data: [{ modified: '2026-11-15 09:59:01.5' }] })), '2026-11-15 09:59:01.5')
    })

    it('returns null for a DocType with no records', async () => {
        assert.equal(await newestModified(creds, 'Item', reply({ data: [] })), null)
        assert.equal(await newestModified(creds, 'Item', reply({})), null)
    })

    it('asks for one row, newest first, with the credentials', async () => {
        let seen: { url: string; auth: string } | null = null
        const spy = (async (url: string, init: RequestInit) => {
            seen = { url, auth: String((init.headers as Record<string, string>).Authorization) }
            return new Response(JSON.stringify({ data: [] }))
        }) as unknown as typeof fetch
        await newestModified(creds, 'Item Group', spy)
        assert.ok(seen)
        const { url, auth } = seen as { url: string; auth: string }
        assert.match(url, /^https:\/\/erp\.example\.test\/api\/resource\/Item%20Group\?/)
        assert.match(url, /limit_page_length=1/)
        assert.match(url, /order_by=modified\+desc/)
        assert.equal(auth, 'token k:s')
    })

    it('fails loudly when ERPNext does not answer properly, so the check records a failure', async () => {
        await assert.rejects(() => newestModified(creds, 'Item', reply({ message: 'no' }, 403)), /403/)
    })
})

describe('what a stored cursor belongs to', () => {
    const rule = (over: Record<string, unknown> = {}) => ({ doctype: 'Item', targetCollection: 'faqs', filters: [['item_group', '=', 'Adun']], ...over }) as unknown as ERPNextSyncRule

    it('is the same for the same DocType, filters and target, however the filters were written', () => {
        assert.equal(ruleFingerprint(rule()), ruleFingerprint(rule({ filters: JSON.stringify([['item_group', '=', 'Adun']]) })))
        assert.equal(ruleFingerprint(rule()), ruleFingerprint(rule({ field_mappings: [{ erp_field: 'a', payload_field: 'b' }], label: 'renamed' })), 'a rename or other mapping does not change what is pulled')
    })

    it('changes when the DocType, the filters or the target change', () => {
        const base = ruleFingerprint(rule())
        for (const over of [{ doctype: 'Item Group' }, { filters: [['item_group', '=', 'Other']] }, { filters: null }, { targetCollection: 'catalogue-items' }]) assert.notEqual(ruleFingerprint(rule(over)), base, JSON.stringify(over))
    })
})

describe('the check of orders that should have reached ERPNext', () => {
    const now = new Date('2026-12-08T12:00:00Z')
    const database = () => {
        const written: Array<Record<string, unknown>> = []
        const payload = { find: async () => ({ docs: [] }), create: async ({ data }: { data: Record<string, unknown> }) => void written.push(data) }
        return { payload: payload as never, written }
    }

    it('records what the shop counts, of the orders older than the grace period', async () => {
        const asked: string[] = []
        keepCapabilities({ capability: () => async (_payload: unknown, _site: unknown, before: string) => (asked.push(before), 2) } as never)
        try {
            const { payload, written } = database()
            assert.equal(await checkOrders(payload, 3, now), 2)
            assert.deepEqual(asked, [new Date(now.getTime() - ORDER_GRACE_MS).toISOString()])
            assert.equal(written[0].state, 'failed')
            assert.match(String(written[0].message), /^2 order\(s\)/)
        } finally {
            keepCapabilities(null)
        }
    })

    it('records nothing on a server with no shop', async () => {
        const { payload, written } = database()
        assert.equal(await checkOrders(payload, 3, now), 0)
        assert.deepEqual(written, [])
    })
})

describe('putting the connection status right in the check', () => {
    const configs = [
        { id: 1, site: 7, connectionStatus: 'disconnected' },
        { id: 2, site: 8, connectionStatus: 'connected' },
        { id: 3, site: 9, connectionStatus: 'untested' },
    ]
    const world = () => {
        const written: Array<Record<string, unknown>> = []
        const payload = {
            findByID: async ({ id }: { id: number }) => ({ slug: `site-${id}` }),
            update: async (args: Record<string, unknown>) => void written.push(args),
        }
        return { req: { payload } as never, written }
    }

    it('asks only the connections that are not marked connected, once, and writes only the good news', async () => {
        const { req, written } = world()
        const asked: string[] = []
        const changed = await healConnections(req, configs, async (slug) => (asked.push(slug), slug === 'site-7'))
        assert.deepEqual(asked.sort(), ['site-7', 'site-9'])
        assert.equal(changed, 2, 'both were changed in the answer: one is connected, the other is not')
        assert.deepEqual(written.map((w) => [w.id, (w.data as { connectionStatus: string }).connectionStatus]), [[1, 'connected']], 'a connection that did not answer is not written as disconnected here')
        assert.deepEqual((written[0].context as Record<string, unknown>).skipAutoFetch, true, 'the write does not start the company fetch')
    })

    it('leaves a connection that is marked connected alone', async () => {
        const { req, written } = world()
        const asked: string[] = []
        await healConnections(req, [configs[1]], async (slug) => (asked.push(slug), true))
        assert.deepEqual(asked, [])
        assert.deepEqual(written, [])
    })
})
