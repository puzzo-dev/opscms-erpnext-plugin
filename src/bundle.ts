import { bundleFromPlugin } from 'opscms-sdk'

import { erpnextPlugin } from './index'
import { offerCapabilities } from './offered'
import { cmsCollectionFieldOptions, cmsCollectionOptions, erpCompanyOptions, erpCustomerGroupOptions, erpDocTypeFieldOptions, erpDocTypeOptions } from './options'
import { connectAction, connectScreen } from './screens/connect'
import { webhooksAction, webhooksScreen } from './screens/webhooks'
import { keepCapabilities } from './shopCapabilities'

const ADMINS: Array<'super-admin' | 'admin'> = ['super-admin', 'admin']

/** The file the platform installs (`dist/plugin.js`). */
export default bundleFromPlugin(erpnextPlugin, {
    manifest: {
        // The only addresses the plugin calls are each site's own ERPNext, so there is no host to name.
        network: [],
        provides: Object.fromEntries(
            [
                'connectionOn', 'companyCurrency', 'getCredentials', 'upsertRecord', 'deleteRecord', 'backfillRule', 'authHeaders', 'fetchFields', 'upsertKeyMapping',
                'verifyWebhookSignature',
            ].map((name) => [`erp.${name}`, 1]),
        ),
    },
    capabilities: (service) => {
        // Kept to ask the shop to save the ERPNext Customer id, when a shop is installed.
        keepCapabilities(service)
        offerCapabilities(service)
    },
    screens: [
        { id: 'connect', fn: connectScreen, roles: ADMINS },
        { id: 'webhooks', fn: webhooksScreen, roles: ADMINS },
    ],
    actions: [
        { id: 'connect', fn: connectAction, roles: ADMINS, rateLimitPerMinute: 5 },
        { id: 'webhooks-setup', fn: webhooksAction, roles: ADMINS },
        { id: 'webhooks-refresh', fn: webhooksAction, roles: ADMINS },
        { id: 'erp-doctypes', fn: erpDocTypeOptions, roles: ADMINS },
        { id: 'erp-doctype-fields', fn: erpDocTypeFieldOptions, roles: ADMINS },
        { id: 'erp-customer-groups', fn: erpCustomerGroupOptions, roles: ADMINS },
        { id: 'erp-companies', fn: erpCompanyOptions, roles: ADMINS },
        { id: 'cms-collections', fn: cmsCollectionOptions, roles: ADMINS },
        { id: 'cms-collection-fields', fn: cmsCollectionFieldOptions, roles: ADMINS },
    ],
})
