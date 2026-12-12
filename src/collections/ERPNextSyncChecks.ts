import type { CollectionConfig } from 'payload'

import { access } from 'opscms-sdk'

/**
 * What the scheduled ERPNext check (jobs/erpSyncCheck.ts) found the last time it looked: one row per thing it checks, each overwritten by
 * the next check, so the table stays as small as the number of sync rules and never needs pruning.
 *
 *   key `rule:<id>`   one ERPNext sync rule. `cursor` is the newest `modified` ERPNext reported for the rule's DocType when the rule was last
 *                     pulled, in ERPNext's own clock, so no time-zone arithmetic is involved; the next check pulls only what changed since.
 *   the order check   (syncCheck/check.ts) the site's orders that were meant to reach ERPNext and have not, after a grace period.
 *
 * Written only by the check (through the Local API); read by the platform's admins, scoped to their own sites.
 */
export const ERPNextSyncChecks: CollectionConfig = {
    slug: 'erp-sync-checks',
    labels: { singular: 'ERPNext Sync Check', plural: 'ERPNext Sync Checks' },
    admin: {
        useAsTitle: 'label',
        defaultColumns: ['label', 'state', 'lastCheckAt', 'lastOkAt', 'message'],
        group: 'Opscloud Sync',
        description: 'What the ten-minute check of the ERPNext link found. Overwritten by every check.',
    },
    access: { read: access.siteScopedRead(), create: () => false, update: () => false, delete: () => false },
    fields: [
        { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
        { name: 'key', type: 'text', required: true, index: true, admin: { description: '`rule:<id>` for a sync rule, or the order check.' } },
        { name: 'label', type: 'text', admin: { description: 'What was checked, in words.' } },
        {
            name: 'state',
            type: 'select',
            required: true,
            defaultValue: 'ok',
            options: [
                { label: 'Up to date', value: 'ok' },
                { label: 'Needs attention', value: 'failed' },
                { label: 'Not checked', value: 'skipped' },
            ],
            index: true,
        },
        { name: 'message', type: 'textarea', admin: { description: 'The result in a sentence, or what went wrong.' } },
        { name: 'lastCheckAt', type: 'date', admin: { date: { pickerAppearance: 'dayAndTime' } } },
        { name: 'lastOkAt', type: 'date', admin: { date: { pickerAppearance: 'dayAndTime' }, description: 'The last time the check came back clean.' } },
        { name: 'cursor', type: 'text', admin: { readOnly: true, description: 'The newest change ERPNext had reported, in ERPNext\'s own clock.' } },
        { name: 'stats', type: 'json', admin: { description: 'Records pulled, created, updated and failed by the last pull.' } },
    ],
    indexes: [{ fields: ['site', 'key'], unique: true }],
    timestamps: true,
}
