import './support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { offerCapabilities } from '../src/offered'
import { API_KEY_CONFIG, payloadWith, useStubbedErpnext } from './support/erpStub'

useStubbedErpnext()

const offered = new Map<string, (...args: never[]) => unknown>()
offerCapabilities({ provide: (name: string, fn: never) => offered.set(name, fn), provideForAnySite: (name: string, fn: never) => offered.set(name, fn) } as never)
const ask = (name: string, ...args: unknown[]) => (offered.get(name) as (...inner: unknown[]) => Promise<unknown>)(...args)

const withCompanies = { ...API_KEY_CONFIG, availableCompanies: [{ name: 'Avril', default_currency: 'NGN' }] }

describe('what the plugin offers', () => {
    it('says whether a site has a connection switched on', async () => {
        assert.equal(await ask('erp.connectionOn', payloadWith(API_KEY_CONFIG).payload, 7), true)
        assert.equal(await ask('erp.connectionOn', payloadWith(null).payload, 7), false)
    })

    it('gives the connected company and its currency, or nothing when ERPNext has not said', async () => {
        assert.deepEqual(await ask('erp.companyCurrency', payloadWith(withCompanies).payload, 7), { company: 'Avril', currency: 'NGN' })
        assert.equal(await ask('erp.companyCurrency', payloadWith(API_KEY_CONFIG).payload, 7), null)
        assert.equal(await ask('erp.companyCurrency', payloadWith(null).payload, 7), null)
    })

    it('hands out the credentials of the site\'s connection, with the secrets readable', async () => {
        const credentials = (await ask('erp.getCredentials', payloadWith(API_KEY_CONFIG).payload, 'avril')) as { url: string; apiKey: string; company: string }
        assert.deepEqual([credentials.url, credentials.apiKey, credentials.company], ['http://localhost:8000', 'key', 'Avril'])
    })
})
