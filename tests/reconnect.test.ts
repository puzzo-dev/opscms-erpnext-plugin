import './support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { reconnectErpnext, type ErpConnection, type ErpConnectionStatus } from '../src/syncCheck/reconnect'

const written: Array<[number | string, ErpConnectionStatus]> = []
const deps = (answers: Record<string, boolean[]>) => {
    const calls: string[] = []
    return {
        calls,
        deps: {
            works: async (slug: string) => {
                calls.push(slug)
                const next = answers[slug]
                return next.length > 1 ? (next.shift() as boolean) : next[0]
            },
            setStatus: async (id: number | string, status: ErpConnectionStatus) => void written.push([id, status]),
            attempts: 3,
            sleep: async () => undefined,
        },
    }
}
const connection = (id: number, siteSlug: string, status: ErpConnectionStatus): ErpConnection => ({ id, siteSlug, status })

describe('putting the ERPNext connection status right', () => {
    it('marks a connection that answers as connected, and writes only what changed', async () => {
        written.length = 0
        const { deps: d } = deps({ a: [true], b: [true] })
        const results = await reconnectErpnext([connection(1, 'a', 'disconnected'), connection(2, 'b', 'connected')], d)
        assert.deepEqual(results.map((r) => [r.siteSlug, r.before, r.after, r.changed]), [['a', 'disconnected', 'connected', true], ['b', 'connected', 'connected', false]])
        assert.deepEqual(written, [[1, 'connected']], 'the one that was already right is not written again')
    })

    it('tries a connection that does not answer a few times, and takes the answer it finally gives', async () => {
        written.length = 0
        const { deps: d, calls } = deps({ a: [false, false, true] })
        const [result] = await reconnectErpnext([connection(1, 'a', 'disconnected')], d)
        assert.equal(result.after, 'connected')
        assert.equal(calls.length, 3)
    })

    it('marks one that never answers as disconnected, and stops asking after the last attempt', async () => {
        written.length = 0
        const { deps: d, calls } = deps({ a: [false] })
        const [result] = await reconnectErpnext([connection(1, 'a', 'connected')], d)
        assert.equal(result.after, 'disconnected')
        assert.equal(calls.length, 3)
        assert.deepEqual(written, [[1, 'disconnected']])
    })

    it('treats a call that throws as no answer, and goes on to the next connection', async () => {
        written.length = 0
        const d = { works: async (slug: string) => { if (slug === 'a') throw new Error('boom'); return true }, setStatus: async (id: number | string, status: ErpConnectionStatus) => void written.push([id, status]), attempts: 1, sleep: async () => undefined }
        const results = await reconnectErpnext([connection(1, 'a', 'connected'), connection(2, 'b', 'disconnected')], d)
        assert.deepEqual(results.map((r) => r.after), ['disconnected', 'connected'])
    })

    it('does not wait before the first attempt', async () => {
        const waits: number[] = []
        await reconnectErpnext([connection(1, 'a', 'connected')], { works: async () => true, setStatus: async () => undefined, sleep: async (ms) => void waits.push(ms) })
        assert.deepEqual(waits, [])
    })
})
