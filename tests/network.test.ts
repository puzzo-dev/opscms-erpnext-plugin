import './support/installAtLoad'
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { addressesAsked } from './support/fakePlatform'
import { isSafeErpHost, privateErpUrlsAllowed, validateErpUrl } from '../src/utils/network'

const env = process.env as Record<string, string | undefined>
const saved = { switch: process.env.ERPNEXT_ALLOW_PRIVATE_URLS, env: process.env.NODE_ENV }
const restore = (name: 'ERPNEXT_ALLOW_PRIVATE_URLS' | 'NODE_ENV', value: string | undefined) => (value === undefined ? delete env[name] : (env[name] = value))
afterEach(() => {
    restore('ERPNEXT_ALLOW_PRIVATE_URLS', saved.switch)
    restore('NODE_ENV', saved.env)
})

describe('where the plugin may connect', () => {
    it('leaves the judging of an address to the platform', async () => {
        addressesAsked.length = 0
        assert.equal(await isSafeErpHost('erp.example.com'), true)
        assert.deepEqual(addressesAsked, ['https://erp.example.com/'])
        assert.equal(await isSafeErpHost('192.168.1.5'), false)
        assert.equal(await isSafeErpHost('[::1]'), false)
    })

    it('opens a local address only with the development switch on', async () => {
        delete process.env.ERPNEXT_ALLOW_PRIVATE_URLS
        assert.equal(await isSafeErpHost('localhost'), false)
        process.env.ERPNEXT_ALLOW_PRIVATE_URLS = 'true'
        assert.equal(await isSafeErpHost('localhost'), true)
        assert.equal(await isSafeErpHost('frappe.localhost'), true)
        assert.equal(await isSafeErpHost('10.0.0.4'), true)
    })

    it('never opens the range that holds the cloud metadata address, even with the switch on', async () => {
        process.env.ERPNEXT_ALLOW_PRIVATE_URLS = 'true'
        assert.equal(await isSafeErpHost('169.254.169.254'), false)
    })

    it('ignores the switch in production', async () => {
        process.env.ERPNEXT_ALLOW_PRIVATE_URLS = 'true'
        env.NODE_ENV = 'production'
        assert.equal(privateErpUrlsAllowed(), false)
        assert.equal(await isSafeErpHost('localhost'), false)
    })

    it('gives an address back with no trailing slash, and refuses a bad one, plain http in production, and other schemes', async () => {
        assert.equal(await validateErpUrl('https://erp.example.com///'), 'https://erp.example.com')
        assert.equal(await validateErpUrl('not a url'), null)
        assert.equal(await validateErpUrl('ftp://erp.example.com'), null)
        assert.equal(await validateErpUrl('http://erp.example.com'), 'http://erp.example.com')
        env.NODE_ENV = 'production'
        assert.equal(await validateErpUrl('http://erp.example.com'), null)
    })
})
