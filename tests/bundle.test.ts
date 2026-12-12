import './support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { CollectionConfig, Field } from 'payload'

import bundle from '../src/bundle'
import { erpnextManifest } from '../src/manifest'
import { offerCapabilities } from '../src/offered'

/** The file the platform installs: what it registers fits what its fields ask for, and it says what it offers. */

const workflows = { slug: 'workflows', fields: [{ name: 'steps', type: 'blocks', blocks: [] }] } as unknown as CollectionConfig

/** Every widget of the fields, down through groups, arrays, tabs and blocks. */
const widgetsOf = (fields: Field[]): Array<Record<string, any>> =>
    (fields as Array<Record<string, any>>).flatMap((field) => [
        ...(field.admin?.custom?.widget ? [field.admin.custom.widget] : []),
        ...(field.fields ? widgetsOf(field.fields) : []),
        ...(field.tabs ?? []).flatMap((tab: { fields: Field[] }) => widgetsOf(tab.fields)),
        ...(field.blocks ?? []).flatMap((block: { fields: Field[] }) => widgetsOf(block.fields)),
    ])

describe('the ERPNext plugin as a bundle', () => {
    it('registers every screen and action its fields name, and every field of its collections has them', async () => {
        const made = await (await bundle.plugin({ capabilities: { provide: () => {}, provideForAnySite: () => {} } } as never))({ collections: [workflows] } as never)
        const screens = new Set((bundle.screens ?? []).map((screen) => screen.id))
        const actions = new Set((bundle.actions ?? []).map((action) => action.id))
        const widgets = (made.collections ?? []).flatMap((collection) => widgetsOf(collection.fields))
        assert.ok(widgets.length > 10, 'the sync rules, the connection and the step ask for pickers')
        for (const widget of widgets) {
            if (widget.widget === 'workflow-variable' || widget.widget === 'secret' || widget.widget === 'copy') continue
            assert.ok(widget.widget === 'screen' ? screens.has(widget.screen) : actions.has(widget.options.action), JSON.stringify(widget))
        }
        assert.ok(screens.has('connect') && actions.has('connect'), 'the connect screen and the button it draws')
        assert.ok(screens.has('webhooks') && actions.has('webhooks-setup') && actions.has('webhooks-refresh'), 'the webhook screen and its buttons')
    })

    it('gives every collection it adds its rules, and the step reaches the workflow form', async () => {
        const made = await (await bundle.plugin({ capabilities: { provide: () => {}, provideForAnySite: () => {} } } as never))({ collections: [workflows] } as never)
        const own = (made.collections ?? []).filter((collection) => collection.slug !== 'workflows')
        assert.deepEqual(own.map((collection) => collection.slug).sort(), ['erp-sync-checks', 'erpnext-config', 'erpnext-dead-letters', 'erpnext-sync-rules'])
        assert.ok(own.every((collection) => collection.custom?.opscms))
        const steps = (made.collections ?? []).find((collection) => collection.slug === 'workflows')!.fields[0] as unknown as { blocks: Array<{ slug: string }> }
        assert.deepEqual(steps.blocks.map((block) => block.slug), ['trigger_erp'])
    })

    it('says it provides exactly what it offers', () => {
        const offered: string[] = []
        offerCapabilities({ provide: (name: string) => offered.push(name), provideForAnySite: (name: string) => offered.push(name) } as never)
        assert.deepEqual(Object.keys(bundle.manifest.provides ?? {}).sort(), offered.sort())
    })

    it('names no outside host, because it calls only each site\'s own ERPNext, and carries the plugin\'s version', () => {
        assert.deepEqual(bundle.manifest.network, [])
        assert.equal(bundle.manifest.version, erpnextManifest.version)
        assert.equal(erpnextManifest.key, 'erpnext-sync')
        assert.deepEqual(erpnextManifest.legacyKeys, ['opscms-erpnext-plugin'])
    })

    it('lets only admins use the lists and the connect button', () => {
        for (const action of bundle.actions ?? []) assert.deepEqual(action.roles, ['super-admin', 'admin'], action.id)
        assert.equal((bundle.actions ?? []).find((action) => action.id === 'connect')!.rateLimitPerMinute, 5)
    })
})
