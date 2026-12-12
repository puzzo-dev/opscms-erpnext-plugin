import './support/installAtLoad'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { after, before, describe, it } from 'node:test'

import type { ERPNextSyncRule } from '../src/sync/transforms'
import type { ERPNextCredentials } from '../src/types'

import { conditionFromFilters, disableWebhooksAt, ensureLeadConversionWebhook, ensureWebhooks, leadWebhookName, leadWebhookUrl, filterFields, filtersAccept, jinjaLiteral, planWebhooks, rulesWithoutCondition, webhookJson, webhookName } from '../src/webhooks/webhooks'

const rule = (extra: Record<string, unknown> = {}) =>
    ({
        id: 1,
        doctype: 'Item',
        targetCollection: 'catalogue-items',
        field_mappings: [
            { erp_field: 'item_name', payload_field: 'title', isUpsertKey: true },
            { erp_field: 'standard_rate', payload_field: 'price' },
            { erp_field: 'variant_of', payload_field: 'category', transform: 'lookup' },
        ],
        ...extra,
    }) as unknown as ERPNextSyncRule

describe('turning a rule\'s filters into a webhook condition', () => {
    it('writes literals safely', () => {
        assert.equal(jinjaLiteral('Adun'), '"Adun"')
        assert.equal(jinjaLiteral('say "hi"\\'), '"say \\"hi\\"\\\\"')
        assert.equal(jinjaLiteral(0), '0')
        assert.equal(jinjaLiteral(true), 'True')
        assert.equal(jinjaLiteral(null), null)
        assert.equal(jinjaLiteral({}), null)
    })

    it('joins the filters it understands with "and"', () => {
        assert.deepEqual(conditionFromFilters([['item_group', '=', 'Adun'], ['has_variants', '=', 0]]), { condition: 'doc.item_group == "Adun" and doc.has_variants == 0', skipped: [] })
        assert.equal(conditionFromFilters([['disabled', '!=', 1]]).condition, 'doc.disabled != 1')
        // The other way filters are written: a plain object, or the same as text. It is not dropped (a dropped filter would send every record).
        assert.deepEqual(conditionFromFilters({ item_group: 'Adun', has_variants: 0 }), { condition: 'doc.item_group == "Adun" and doc.has_variants == 0', skipped: [] })
        assert.equal(conditionFromFilters('{"disabled":["!=",1]}').condition, 'doc.disabled != 1')
        assert.equal(conditionFromFilters([['item_group', 'in', ['A', 'B']]]).condition, 'doc.item_group in ["A", "B"]')
        assert.equal(conditionFromFilters([['variant_of', 'is', 'set']]).condition, 'doc.variant_of')
        assert.equal(conditionFromFilters([['variant_of', 'is', 'not set']]).condition, 'not doc.variant_of')
    })

    it('writes an ordering comparison so that an unset field is false instead of an error (None cannot be ordered against a value)', () => {
        assert.equal(conditionFromFilters([['modified', '>=', '2026-11-01']]).condition, '(doc.modified is not None and doc.modified >= "2026-11-01")')
        assert.equal(conditionFromFilters([['qty', '<', 5], ['item_group', '=', 'Adun']]).condition, '(doc.qty is not None and doc.qty < 5) and doc.item_group == "Adun"')
        assert.equal(conditionFromFilters([['qty', '=', 5]]).condition, 'doc.qty == 5', 'equality is unchanged')
    })

    it('reads filters written as text, and four-part filters that begin with the DocType', () => {
        assert.equal(conditionFromFilters('[["has_variants","=",0]]').condition, 'doc.has_variants == 0')
        assert.equal(conditionFromFilters([['Item', 'item_group', '=', 'Adun']]).condition, 'doc.item_group == "Adun"')
    })

    it('has no condition for no filters, and lists the filters it cannot express instead of guessing', () => {
        assert.deepEqual(conditionFromFilters(null), { condition: null, skipped: [] })
        // A rule saved again can come back with the list AND each filter keyed by position: that is the same list of filters, not an unreadable one.
        assert.deepEqual(
            conditionFromFilters({ 0: { 0: 'item_group', 1: '=', 2: 'Adun' }, 1: { 0: 'has_variants', 1: '=', 2: 0 } }),
            { condition: 'doc.item_group == "Adun" and doc.has_variants == 0', skipped: [] },
        )
        assert.equal(conditionFromFilters([{ 0: 'has_variants', 1: '=', 2: 0 }]).condition, 'doc.has_variants == 0')
        assert.deepEqual(conditionFromFilters([]), { condition: null, skipped: [] })
        const out = conditionFromFilters([['item_name', 'like', '%x%'], ['item_group', '=', 'Adun'], ['bad field; drop', '=', 1], ['x', '=', null]])
        assert.equal(out.condition, 'doc.item_group == "Adun"')
        assert.equal(out.skipped.length, 3)
        assert.deepEqual(conditionFromFilters('not json').condition, null)
    })
})

describe('the webhook body', () => {
    it('carries the receiver\'s event, doctype and the fields the rule uses, each written safely for JSON', () => {
        const body = webhookJson(rule(), 'on_update')
        assert.match(body, /"event": "on_update"/)
        assert.match(body, /"doctype": "Item"/)
        for (const field of ['name', 'item_name', 'standard_rate', 'variant_of']) assert.match(body, new RegExp(`"${field}": \\{\\{ doc\\.${field} \\| tojson \\}\\}`), field)
    })

    it('always carries ERPNext\'s status for a rule that moves a status, even when its mappings do not name the field', () => {
        const status = rule({ doctype: 'Sales Order', field_mappings: [{ erp_field: 'name', payload_field: 'erp_name', isUpsertKey: true }], statusField: 'status', statusMappings: [{ erpStatus: 'Completed', payloadStatus: 'fulfilled' }] } as never)
        assert.match(webhookJson(status, 'on_update'), /"status": \{\{ doc\.status \| tojson \}\}/)
        assert.doesNotMatch(webhookJson(rule({ field_mappings: [{ erp_field: 'name', payload_field: 'erp_name', isUpsertKey: true }] }), 'on_update'), /"status"/, 'a rule that moves no status does not ask for one')
    })

    it('never writes a field name that is not a plain name', () => {
        const body = webhookJson(rule({ field_mappings: [{ erp_field: 'item_name', payload_field: 'title', isUpsertKey: true }, { erp_field: 'x}}{{ evil', payload_field: 'y' }] }), 'on_trash')
        assert.doesNotMatch(body, /evil/)
    })
})

describe('what a site\'s rules need', () => {
    it('is a save and a delete for EACH rule, each with its own filters, its own label and its own id', () => {
        const plans = planWebhooks([rule({ id: 1, label: 'Adun', filters: [['item_group', '=', 'Adun']] }), rule({ id: 2, label: 'Everything', filters: null }), rule({ id: 3, label: 'Groups', doctype: 'Item Group' })])
        assert.deepEqual(plans.map((p) => `${p.ruleLabel}:${p.docevent}`), ['Adun:on_update', 'Adun:on_trash', 'Everything:on_update', 'Everything:on_trash', 'Groups:on_update', 'Groups:on_trash'])
        assert.equal(plans[0].condition, 'doc.item_group == "Adun"')
        assert.equal(plans[2].condition, null, 'a rule with no filters is not narrowed by another rule\'s')
        assert.deepEqual(plans.map((p) => p.ruleId), [1, 1, 2, 2, 3, 3])
        assert.equal(plans[4].doctype, 'Item Group')
    })

    it('is the same whatever order the rules come in, and for one rule on its own', () => {
        const a = rule({ id: 1, label: 'Adun', filters: [['item_group', '=', 'Adun']] })
        const b = rule({ id: 2, label: 'Everything', filters: null })
        const key = (p: ReturnType<typeof planWebhooks>) => p.map((x) => `${x.ruleId}|${x.docevent}|${x.condition}`).sort()
        assert.deepEqual(key(planWebhooks([a, b])), key(planWebhooks([b, a])))
        assert.deepEqual(key(planWebhooks([b])), ['2|on_trash|null', '2|on_update|null'])
    })

    it('adds the cancellation and the change after submit for a submittable DocType only (ERPNext refuses them on any other)', () => {
        const so = rule({ id: 4, label: 'Orders', doctype: 'Sales Order' })
        const item = rule({ id: 5, label: 'Items' })
        const plans = planWebhooks([so, item], new Set(['Sales Order']))
        assert.deepEqual(plans.filter((p) => p.ruleId === 4).map((p) => p.docevent), ['on_update', 'on_trash', 'on_cancel', 'on_update_after_submit'])
        assert.deepEqual(plans.filter((p) => p.ruleId === 5).map((p) => p.docevent), ['on_update', 'on_trash'])
        assert.match(plans.find((p) => p.docevent === 'on_cancel')!.json, /"event": "on_cancel"/)
    })

    it('makes no webhook for a rule with a filter ERPNext cannot apply, because the receiver would write what the rule excludes', () => {
        const odd = rule({ id: 6, label: 'Names like', filters: [['item_group', '=', 'Adun'], ['item_name', 'like', '%x%']] })
        const fine = rule({ id: 7, label: 'Plain', filters: [['item_group', '=', 'Adun']] })
        assert.deepEqual(planWebhooks([odd, fine]).map((p) => p.ruleId), [7, 7])
        assert.deepEqual(rulesWithoutCondition([odd, fine]).map((r) => [r.ruleId, r.skipped.length]), [[6, 1]])
    })
})

describe('the name and address of a rule\'s webhook', () => {
    it('names it for the site, the rule and the event', () => {
        assert.equal(webhookName('avril-beetails', 'Adun: variants', 'on_update', 3), 'OpsCMS avril-beetails: Adun: variants [rule 3] (when saved)')
        assert.equal(webhookName('avril-beetails', 'Adun: variants', 'on_trash', 3), 'OpsCMS avril-beetails: Adun: variants [rule 3] (when deleted)')
        assert.notEqual(webhookName('s', 'Same', 'on_update', 1), webhookName('s', 'Same', 'on_update', 2), 'two rules with one label do not share a webhook')
        assert.equal(webhookName('s', 'Orders', 'on_cancel', 3), 'OpsCMS s: Orders [rule 3] (when cancelled)')
        assert.equal(webhookName('s', 'Orders', 'on_update_after_submit', 3), 'OpsCMS s: Orders [rule 3] (when changed after submit)')
    })

    it('keeps the rule and the event whole when the label is long: only the label is cut', () => {
        const long = 'x'.repeat(300)
        const saved = webhookName('avril-beetails', long, 'on_update', 12)
        const deleted = webhookName('avril-beetails', long, 'on_trash', 12)
        const other = webhookName('avril-beetails', long, 'on_update', 13)
        for (const name of [saved, deleted, other]) assert.ok(name.length <= 140)
        assert.match(saved, /\[rule 12\] \(when saved\)$/)
        assert.match(deleted, /\[rule 12\] \(when deleted\)$/)
        assert.equal(new Set([saved, deleted, other]).size, 3, 'a different event or rule is a different name')
    })
})

describe('creating the webhooks in ERPNext', () => {
    let server: Server
    let creds: ERPNextCredentials
    let store: Array<Record<string, unknown> & { name: string }> = []
    let calls: string[] = []
    before(async () => {
        process.env.ERPNEXT_ALLOW_PRIVATE_URLS = 'true'
        server = createServer((request, response) => {
            const chunks: Buffer[] = []
            request.on('data', (c) => chunks.push(c))
            request.on('end', () => {
                const url = new URL(request.url ?? '/', 'http://localhost')
                calls.push(`${request.method} ${url.pathname}`)
                const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>) : {}
                response.setHeader('content-type', 'application/json')
                if (request.method === 'GET') {
                    const filters = JSON.parse(url.searchParams.get('filters') ?? '[]') as Array<[string, string, string]>
                    const rows = store.filter((w) => filters.every(([field, , value]) => w[field] === value)).map((w) => ({ name: w.name, enabled: w.enabled }))
                    return void response.end(JSON.stringify({ data: rows }))
                }
                if (request.method === 'POST') {
                    // Like the live ERPNext: a Webhook cannot be made without a name.
                    if (!body.name) return void response.writeHead(417).end(JSON.stringify({ exception: 'frappe.exceptions.ValidationError: Please set the document name' }))
                    const doc = { ...body } as Record<string, unknown> & { name: string }
                    store.push(doc)
                    return void response.writeHead(200).end(JSON.stringify({ data: doc }))
                }
                const name = decodeURIComponent(url.pathname.split('/').pop() ?? '')
                const at = store.findIndex((w) => w.name === name)
                if (at < 0) return void response.writeHead(404).end('{}')
                store[at] = { ...store[at], ...body }
                response.end(JSON.stringify({ data: store[at] }))
            })
        })
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        creds = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, apiKey: 'k', apiSecret: 's', authMethod: 'api_key' }
    })
    after(() => void server.close())

    it('creates each webhook once, signed, enabled and conditional, and updates it the second time', async () => {
        const plans = planWebhooks([rule({ id: 7, label: 'Adun', filters: [['item_group', '=', 'Adun']] })])
        const url = 'https://cms.example.test/api/erpnext-sync?site=shop'
        const first = await ensureWebhooks(creds, plans, url, 'a-secret')
        assert.deepEqual(first.map((r) => r.action), ['created', 'created'])
        assert.equal(store.length, 2)
        assert.equal(store[0].webhook_docevent, 'on_update')
        assert.equal(store[0].enable_security, 1)
        assert.equal(store[0].webhook_secret, 'a-secret')
        assert.equal(store[0].condition, 'doc.item_group == "Adun"')
        assert.equal(store[0].request_url, url)
        assert.equal(store[0].name, 'OpsCMS site: Adun [rule 7] (when saved)', 'named for what it is, so the ERPNext list explains itself')
        assert.equal(store[1].name, 'OpsCMS site: Adun [rule 7] (when deleted)')

        calls = []
        const second = await ensureWebhooks(creds, plans, url, 'a-secret')
        assert.deepEqual(second.map((r) => r.action), ['updated', 'updated'])
        assert.equal(store.length, 2, 'nothing is created twice')
        assert.ok(calls.some((c) => c.startsWith('PUT')))
    })

    it('brings an existing webhook up to the new address instead of trying to make it again', async () => {
        const plans = planWebhooks([rule({ id: 7, label: 'Adun', filters: null })])
        const moved = await ensureWebhooks(creds, plans, 'https://new-cms.example.test/api/erpnext-rule-sync?site=shop&rule=7', 's2', 'site')
        assert.deepEqual(moved.map((r) => r.action), ['updated', 'updated'])
        assert.equal(store.length, 2)
        assert.equal(store[0].request_url, 'https://new-cms.example.test/api/erpnext-rule-sync?site=shop&rule=7')
    })

    it('makes the webhook that tells the site a Lead became a customer, on Customer after insert, only for a Customer made from a Lead, and brings it up to date the second time', async () => {
        process.env.PAYLOAD_PUBLIC_SERVER_URL = 'https://cms.example.test/'
        store = []
        const first = await ensureLeadConversionWebhook(creds, 'avril', 'lead-secret')
        assert.equal(first.action, 'created')
        assert.equal(store.length, 1)
        assert.equal(store[0].name, leadWebhookName('avril'))
        assert.equal(store[0].webhook_doctype, 'Customer')
        assert.equal(store[0].webhook_docevent, 'after_insert')
        assert.equal(store[0].condition, 'doc.lead_name')
        assert.equal(store[0].request_url, 'https://cms.example.test/api/erpnext-sync?site=avril')
        assert.equal(store[0].request_url, leadWebhookUrl('avril'))
        assert.equal(store[0].webhook_secret, 'lead-secret')
        assert.match(String(store[0].webhook_json), /"lead_name": \{\{ doc\.lead_name \| tojson \}\}/)
        const second = await ensureLeadConversionWebhook(creds, 'avril', 'lead-secret-2')
        assert.equal(second.action, 'updated')
        assert.equal(store.length, 1, 'nothing is made twice')
        assert.equal(store[0].webhook_secret, 'lead-secret-2')
    })

    it('finds a lead webhook made earlier by hand, under another name, by the Customer and the site\'s address, and does not make a second', async () => {
        process.env.PAYLOAD_PUBLIC_SERVER_URL = 'https://cms.example.test'
        store = [{ name: 'Lead converted (hand made)', webhook_doctype: 'Customer', webhook_docevent: 'after_insert', request_url: 'https://cms.example.test/api/erpnext-sync?site=avril', enabled: 0 }]
        const out = await ensureLeadConversionWebhook(creds, 'avril', 'x')
        assert.equal(out.action, 'updated')
        assert.equal(store.length, 1)
        assert.equal(store[0].enabled, 1, 'it is switched on')
    })

    it('switches off, without deleting, the webhooks that carry an address (a rule that can no longer have them)', async () => {
        store = [
            { name: 'a', request_url: 'https://cms.example.test/api/erpnext-rule-sync?site=shop&rule=9', enabled: 1 },
            { name: 'b', request_url: 'https://cms.example.test/api/erpnext-rule-sync?site=shop&rule=9', enabled: 1 },
            { name: 'c', request_url: 'https://cms.example.test/api/erpnext-rule-sync?site=shop&rule=10', enabled: 1 },
        ]
        assert.equal(await disableWebhooksAt(creds, 'https://cms.example.test/api/erpnext-rule-sync?site=shop&rule=9'), 2)
        assert.deepEqual(store.map((w) => [w.name, w.enabled]), [['a', 0], ['b', 0], ['c', 1]], 'only that rule\'s are off, and none were deleted')
        assert.equal(await disableWebhooksAt(creds, 'https://cms.example.test/api/erpnext-rule-sync?site=shop&rule=9'), 0, 'already off: nothing more to do')
        store = []
    })

    it('reports a webhook that ERPNext refused, without stopping the others', async () => {
        const failing = createServer((request, response) => {
            if (request.method === 'GET') return void response.end(JSON.stringify({ data: [] }))
            response.writeHead(417).end(JSON.stringify({ exception: 'frappe.exceptions.ValidationError: nope' }))
        })
        await new Promise<void>((resolve) => failing.listen(0, '127.0.0.1', resolve))
        try {
            const out = await ensureWebhooks({ ...creds, url: `http://127.0.0.1:${(failing.address() as { port: number }).port}` }, planWebhooks([rule()]), 'https://cms.example.test/x', 's')
            assert.deepEqual(out.map((r) => r.action), ['failed', 'failed'])
            assert.match(out[0].error ?? '', /417/)
        } finally {
            failing.close()
        }
    })
})

describe('the filters applied again to a delivery', () => {
    it('asks a status-moving rule\'s webhook for the time and the fields its filters read, and no other rule for them', () => {
        const base = { doctype: 'Sales Order', targetCollection: 'orders', field_mappings: [{ erp_field: 'name', payload_field: 'erp_name', isUpsertKey: true }], filters: [['company', '=', 'Adun Ltd']] }
        const moving = webhookJson({ ...base, statusField: 'status', statusMappings: [{ erpStatus: 'Completed', payloadStatus: 'delivered' }] } as never, 'on_update_after_submit')
        assert.match(moving, /"modified": \{\{ doc\.modified \| tojson \}\}/)
        assert.match(moving, /"company": \{\{ doc\.company \| tojson \}\}/)
        assert.doesNotMatch(webhookJson(base as never, 'on_update'), /"modified"|"company"/)
        assert.deepEqual(filterFields([['company', '=', 'X'], ['bad field', '=', 1], ['docstatus', '=', 1]]), ['company', 'docstatus'])
    })

    it('judges each operator the way the webhook\'s condition does, and does not hold a missing field against a delivery', () => {
        assert.deepEqual(filtersAccept([['company', '=', 'A']], { company: 'A' }), { accepted: true })
        assert.equal(filtersAccept([['company', '=', 'A']], { company: 'B' }).accepted, false)
        assert.equal(filtersAccept([['company', '!=', 'A']], { company: 'A' }).accepted, false)
        assert.equal(filtersAccept([['has_variants', '=', 0]], { has_variants: 0 }).accepted, true)
        assert.equal(filtersAccept([['has_variants', '=', false]], { has_variants: 0 }).accepted, true, 'a checkbox is 0 or 1')
        assert.equal(filtersAccept([['grand_total', '>', 100]], { grand_total: 150 }).accepted, true)
        assert.equal(filtersAccept([['grand_total', '>', 100]], { grand_total: null }).accepted, false, 'unset is false for an ordering filter')
        assert.equal(filtersAccept([['delivery_date', '>=', '2026-11-01']], { delivery_date: '2026-10-31' }).accepted, false)
        assert.equal(filtersAccept([['status', 'in', ['A', 'B']]], { status: 'B' }).accepted, true)
        assert.equal(filtersAccept([['status', 'not in', ['A', 'B']]], { status: 'B' }).accepted, false)
        assert.equal(filtersAccept([['customer', 'is', 'set']], { customer: '' }).accepted, false)
        assert.equal(filtersAccept([['customer', 'is', 'not set']], { customer: '' }).accepted, true)
        assert.equal(filtersAccept([['company', '=', 'A']], {}).accepted, true)
        assert.equal(filtersAccept('not json', { company: 'B' }).accepted, false, 'a filter that cannot be read is not "no filter"')
        assert.equal(filtersAccept(undefined, { company: 'B' }).accepted, true)
        assert.equal(filtersAccept([], { company: 'B' }).accepted, true)
    })
})

describe('filters written in a form that is not a plain list', () => {
    it('reads a list written as an object keyed by position exactly as the list', () => {
        const list = [['company', '=', 'A'], ['docstatus', '=', 1]]
        assert.deepEqual(conditionFromFilters({ 0: list[0], 1: list[1] }), conditionFromFilters(list))
        assert.equal(filtersAccept({ 0: list[0], 1: list[1] }, { company: 'B', docstatus: 1 }).accepted, false)
        assert.equal(filtersAccept({ 0: list[0], 1: list[1] }, { company: 'A', docstatus: 1 }).accepted, true)
    })

    it('never drops an entry it cannot read: the webhook is refused for the rule, and a delivery is not accepted', () => {
        const odd = [['company', '=', 'A'], { company: 'A' }, ['x']]
        const built = conditionFromFilters(odd)
        assert.ok(built.skipped.length >= 2, JSON.stringify(built))
        assert.equal(filtersAccept(odd, { company: 'A' }).accepted, false)
        assert.equal(filtersAccept(5, { company: 'A' }).accepted, false)
    })
})

describe('a rule that only updates what exists (prices onto the items another rule made)', () => {
    const priceRule = { id: 9, label: 'Prices', doctype: 'Item Price', targetCollection: 'catalogue-items', filters: [['selling', '=', 1]], field_mappings: [{ erp_field: 'item_code', payload_field: 'erp_item_code', isUpsertKey: true }, { erp_field: 'price_list_rate', payload_field: 'price' }] }

    it('has a webhook for a save or a change and none for a deletion (it deletes nothing)', () => {
        const events = (rules: unknown[]) => planWebhooks(rules as never).map((p) => p.docevent)
        assert.deepEqual(events([{ ...priceRule, updateOnly: true }]), ['on_update'])
        assert.deepEqual(events([priceRule]), ['on_update', 'on_trash'], 'a rule that is not update-only keeps both')
    })

    it('carries the item and its price, so a change of price reaches the catalogue', () => {
        const [plan] = planWebhooks([{ ...priceRule, updateOnly: true }] as never)
        assert.match(plan!.json, /"item_code"/)
        assert.match(plan!.json, /"price_list_rate"/)
    })
})
