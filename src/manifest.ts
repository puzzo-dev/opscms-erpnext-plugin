import { definePluginManifest } from 'opscms-sdk'

/**
 * What the platform shows of the plugin on its Plugins page. The key (`erpnext-sync`) and the name stay as sites know them. A site that has the plugin
 * under its earlier package name (`opscms-erpnext-plugin`) keeps its settings, because that name is a legacy key.
 */
export const erpnextManifest = definePluginManifest({
    key: 'erpnext-sync',
    name: 'Opscloud Sync',
    description: 'Connects a site to its ERPNext. It keeps the connection, syncs records from ERPNext into the site, and gives workflows a step that reads and writes ERPNext.',
    category: 'integrations',
    icon: 'icon.png',
    legacyKeys: ['opscms-erpnext-plugin'],
    releases: [
        {
            version: '3.0.1',
            date: '2026-12-29',
            notes: ['A filter saved on a sync rule is read the same way in a backfill and in the ten-minute check. Before, saving a rule with "Backfill on save" could stop with a 500 answer from ERPNext, and the rule stayed held.'],
        },
        {
            version: '3.0.0',
            date: '2026-12-12',
            notes: [
                'The plugin is installed from the Plugins page. It is no longer part of the platform, so an update does not need a deploy. It needs a platform that installs plugin bundles (opscms-sdk 0.2.0).',
                'The lists in the sync rules and in the workflow step (DocType, fields, customer group, company, collection) are drawn by the platform. The Connect panel is drawn by the platform too.',
                'The package no longer exports its functions. Other plugins and the platform ask for them as capabilities (erp.*).',
                'The plugin keeps the address check, the credential keys and the rate limit from the platform. It has no copy of them.',
                'Removed: the endpoints that proxied requests to ERPNext and the file upload endpoint. The platform already refused them. Refresh companies is no longer a separate action: the company list is read when you open the box.',
                'The plugin now creates the webhooks in ERPNext (a panel on the sync rule and on the connection), receives each rule\'s webhook (/api/erpnext-rule-sync), and runs the ten-minute check (the job erpSyncCheck and the list ERPNext Sync Checks). The platform did these before.',
                'The webhook panel on the connection also makes the webhook for a converted Lead. A converted Lead is reported to the platform, which reports it to the site\'s analytics, and the event erpnext.lead.converted is raised as before.',
                'A rule may only write where the platform allows a sync to write. The plugin checks it when the rule is saved and before it applies a delivery.',
                'A connection check now finds the site by its slug when the row names the site by its id. Before, a failed check on such a row was not reported.',
                'The event "ERPNext Sync Failed" is removed. The plugin never raised it.',
                'The plugin creates its tables when installed (migration erpnext-sync:20261212_100000_create_tables). A site that has them already keeps them.',
            ],
        },
        {
            version: '2.8.2',
            date: '2026-12-08',
            notes: ['A request made with an OAuth token no longer ends in 401 when ERPNext ended the token a moment before. A failed renewal is logged and the connection stays connected while the token is still valid.'],
        },
    ],
})
