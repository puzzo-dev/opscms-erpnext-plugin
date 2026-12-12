import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

import { getCredentials } from '../../src/connection.js'

/**
 * ERPNext ends an OAuth token at an exact moment. A token used up to that moment is refused with a 401, so it is renewed while it still
 * has time left; and a renewal that fails must say why, without cutting off a token that still works.
 */

const MINUTE = 60_000

type Update = { data: Record<string, unknown> }

let config: Record<string, unknown>
let updates: Update[]
let logged: string[]
let tokenRequests: number[]
let answer: () => Response

const payload = {
    find: async ({ collection }: { collection: string }) =>
        collection === 'sites' ? { totalDocs: 1, docs: [{ id: 7 }] } : { totalDocs: 1, docs: [config] },
    update: async (args: Update) => { updates.push(args); return {} },
    logger: { error: (m: string) => logged.push(m), warn: (m: string) => logged.push(m), info: () => {} },
} as never

const endingIn = (ms: number): void => {
    config = {
        id: 3,
        authMethod: 'oauth',
        erpnextUrl: 'http://localhost:8000',
        oauthAccessToken: 'old-token',
        oauthRefreshToken: 'refresh-secret',
        oauthClientId: 'client',
        oauthClientSecret: 'client-secret',
        oauthExpiresAt: new Date(Date.now() + ms).toISOString(),
    }
}

const renewed = () => new Response(JSON.stringify({ access_token: 'new-token', expires_in: 3600 }), { status: 200 })
const refused = () => new Response('{"error": "invalid_grant", "sent": "refresh-secret"}', { status: 400 })

const tokenUsed = async (): Promise<string | undefined> => (await getCredentials(payload, 'avril'))?.oauthAccessToken
const statusesWritten = () => updates.map((u) => u.data.connectionStatus)

const realFetch = globalThis.fetch
const realSwitch = process.env.ERPNEXT_ALLOW_PRIVATE_URLS

before(() => {
    // Lets the connection point at localhost, and makes erpFetch an ordinary fetch that can be stood in for.
    process.env.ERPNEXT_ALLOW_PRIVATE_URLS = 'true'
    globalThis.fetch = (async () => {
        tokenRequests.push(Date.now())
        await new Promise((resolve) => setTimeout(resolve, 40))
        return answer()
    }) as typeof fetch
})

after(() => {
    globalThis.fetch = realFetch
    if (realSwitch === undefined) delete process.env.ERPNEXT_ALLOW_PRIVATE_URLS
    else process.env.ERPNEXT_ALLOW_PRIVATE_URLS = realSwitch
})

beforeEach(() => {
    updates = []
    logged = []
    tokenRequests = []
    answer = renewed
})

describe('an OAuth token that is about to end', () => {
    it('is used as it is while it has more than five minutes left', async () => {
        endingIn(30 * MINUTE)
        assert.equal(await tokenUsed(), 'old-token')
        assert.equal(tokenRequests.length, 0)
    })

    it('is renewed in its last five minutes, and the connection reads connected', async () => {
        endingIn(2 * MINUTE)
        assert.equal(await tokenUsed(), 'new-token')
        assert.deepEqual(statusesWritten(), ['connected'])
    })

    it('has its end counted from when it was asked for, not from when the answer came', async () => {
        endingIn(-MINUTE)
        await tokenUsed()
        const ends = new Date(String(updates[0].data.oauthExpiresAt)).getTime()
        assert.ok(ends - 3600_000 <= tokenRequests[0], `${ends - 3600_000 - tokenRequests[0]} ms after the request`)
    })

    it('is renewed once when two requests find it at the same time', async () => {
        endingIn(MINUTE)
        assert.deepEqual(await Promise.all([tokenUsed(), tokenUsed()]), ['new-token', 'new-token'])
        assert.equal(tokenRequests.length, 1)
    })
})

describe('a renewal that does not work', () => {
    it('keeps the token that still works, and says what ERPNext answered without the secrets', async () => {
        answer = refused
        endingIn(2 * MINUTE)
        assert.equal(await tokenUsed(), 'old-token')
        assert.deepEqual(updates, [], 'the connection is not marked disconnected')
        assert.match(logged.join('\n'), /HTTP 400 .*invalid_grant/)
        assert.doesNotMatch(logged.join('\n'), /refresh-secret|client-secret/)
    })

    it('marks the connection disconnected once the token has ended', async () => {
        answer = refused
        endingIn(-MINUTE)
        assert.equal(await tokenUsed(), undefined)
        assert.deepEqual(statusesWritten(), ['disconnected'])
    })

    it('says so when ERPNext answers without a token', async () => {
        answer = () => new Response('{}', { status: 200 })
        endingIn(-MINUTE)
        assert.equal(await tokenUsed(), undefined)
        assert.match(logged.join('\n'), /without an access token/)
    })

    it('says the site must connect again when nothing is stored to renew with', async () => {
        endingIn(2 * MINUTE)
        delete config.oauthRefreshToken
        assert.equal(await tokenUsed(), 'old-token')
        assert.match(logged.join('\n'), /Connect the site to ERPNext again/)
        assert.deepEqual(updates, [])
    })
})
