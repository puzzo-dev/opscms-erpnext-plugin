import './support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { CollectionConfig } from 'payload'

import { companyCurrencyOf, withErpRules } from '../src/rules'

const collection = (slug: string) => ({ slug, fields: [] }) as unknown as CollectionConfig
const rulesOf = (slug: string) => withErpRules(collection(slug)).custom!.opscms as Record<string, any>

const connection = (extra: Record<string, unknown> = {}) => ({
    isActive: true,
    erpnextCompany: 'Avril',
    availableCompanies: [{ name: 'Avril', default_currency: 'NGN' }, { name: 'Other', default_currency: 'USD' }],
    ...extra,
})

describe('what the plugin says about its collections', () => {
    it('keeps all three closed to workflows, which is the platform\'s default', () => {
        for (const slug of ['erpnext-config', 'erpnext-sync-rules', 'erpnext-dead-letters']) assert.notEqual(rulesOf(slug).openToWorkflows, true, slug)
    })

    it('makes the connection and the rules settings, and leaves the dead letters out of a redesign', () => {
        assert.equal(rulesOf('erpnext-config').settings, true)
        assert.equal(rulesOf('erpnext-sync-rules').settings, true)
        assert.equal(rulesOf('erpnext-dead-letters').keptOnRedesign, false)
        assert.notEqual(rulesOf('erpnext-config').keptOnRedesign, false)
    })

    it('refuses a collection it has said nothing about', () => {
        assert.throws(() => withErpRules(collection('something-else')), /says nothing about its collection "something-else"/)
    })

    it('reads the currency of the company the connection is set to', () => {
        assert.equal(companyCurrencyOf(connection()), 'NGN')
        assert.equal(companyCurrencyOf(connection({ erpnextCompany: 'Other' })), 'USD')
        assert.equal(companyCurrencyOf(connection({ erpnextCompany: 'Unknown' })), '')
        assert.equal(companyCurrencyOf(connection({ isActive: false })), '')
        assert.equal(companyCurrencyOf(connection({ availableCompanies: undefined })), '')
        assert.equal(companyCurrencyOf(undefined), '')
    })

    it('refreshes a site\'s website only when the connection\'s currency changes, not when a token is renewed', () => {
        const when = rulesOf('erpnext-config').refreshesWebsiteWhen as (after: unknown, before: unknown) => boolean
        const base = connection({ oauthAccessToken: 'one' })
        assert.equal(when(connection({ oauthAccessToken: 'two' }), base), false, 'a renewed token')
        assert.equal(when(connection({ erpnextCompany: 'Other' }), base), true, 'another company')
        assert.equal(when(connection(), undefined), true, 'a connection made')
        assert.equal(when(undefined, connection()), true, 'a connection deleted')
        assert.equal(when(connection({ isActive: false }), base), true, 'switched off')
        assert.equal(when(connection({ isActive: false }), connection({ isActive: false, erpnextCompany: 'x' })), false, 'off and still off')
    })
})
