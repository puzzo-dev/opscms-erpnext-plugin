import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { linkErpnextCustomerEndpoint } from '../../src/endpoints/linkErpnextCustomer'
import { keepCapabilities } from '../../src/shopCapabilities'

process.env.INTERNAL_API_SECRET = 'secret'

const request = (headers: Record<string, string>, body: unknown) =>
    ({
        headers: new Headers(headers),
        routeParams: { id: '41' },
        json: async () => body,
        payload: { logger: { error: () => {} } },
    }) as never

const call = (headers: Record<string, string>, body: unknown) => (linkErpnextCustomerEndpoint.handler as (req: never) => Promise<Response>)(request(headers, body))

afterEach(() => keepCapabilities(null))

describe('linking a customer to its ERPNext Customer', () => {
    it('refuses a caller that is not the platform\'s own server', async () => {
        assert.equal((await call({}, { erpnextCustomer: 'C-1' })).status, 403)
    })

    it('needs the ERPNext Customer id', async () => {
        assert.equal((await call({ 'x-internal-auth': 'secret' }, {})).status, 400)
    })

    it('answers 404 when no shop is installed to keep the link', async () => {
        const answer = await call({ 'x-internal-auth': 'secret' }, { erpnextCustomer: 'C-1' })
        assert.equal(answer.status, 404)
    })

    it('asks the shop to save the id, and writes nothing itself', async () => {
        const linked: unknown[][] = []
        keepCapabilities({ capability: (name: string) => (name === 'commerce.linkErpCustomer' ? async (...args: unknown[]) => void linked.push(args.slice(1)) : undefined) } as never)
        const answer = await call({ 'x-internal-auth': 'secret' }, { erpnextCustomer: 'C-1' })
        assert.equal(answer.status, 200)
        assert.deepEqual(linked, [['41', 'C-1']])
    })
})
