import { definePlugin } from 'opscms-sdk'
import type { CollectionConfig } from 'payload'

import { ERPNextConfig } from './collections/ERPNextConfig'
import { ERPNextDeadLetter } from './collections/ERPNextDeadLetter'
import { ERPNextSyncRules } from './collections/ERPNextSyncRules'
import { erpnextDocs } from './docs'
import { retryDeadLettersEndpoint } from './endpoints/retryDeadLetters'
import { linkErpnextCustomerEndpoint } from './endpoints/linkErpnextCustomer'
import { syncFromERPNextEndpoint } from './endpoints/syncFromERPNext'
import { erpnextEvents } from './events'
import { connectionMonitorHook } from './hooks/connectionMonitor'
import { erpnextManifest } from './manifest'
import { migration } from './migrations'
import { withErpRules } from './rules'
import { triggerErpStep } from './steps/triggerErp'

/** The connection with the monitor that reports when it stops working and when it works again. */
const withMonitor = (collection: CollectionConfig): CollectionConfig => ({
    ...collection,
    hooks: { ...collection.hooks, afterChange: [...(collection.hooks?.afterChange ?? []), connectionMonitorHook] },
})

/**
 * Opscloud Sync: a site's connection to its own ERPNext.
 *
 *  - `erpnext-config`: the connection, one per site. The keys are saved as the platform keeps secrets (under the site's own key). A site connects with an API
 *    key and secret, or by signing in once to ERPNext's OAuth (the Connect panel).
 *  - `erpnext-sync-rules`: how a record of ERPNext becomes a row of a collection. ERPNext sends its changes to `/api/erpnext-sync`.
 *  - `erpnext-dead-letters`: forwards to ERPNext that failed, kept to be tried again (`/api/retry-dead-letters`).
 *  - the workflow step "Trigger ERP Action": read, create, update and delete a document, or add a note to one.
 *
 * It is a package of its own (`opscms-erpnext-plugin`): it reaches the platform only through `opscms-sdk`, and it creates its tables when installed and
 * drops them when removed (`migrations.ts`). The platform and the shop ask for what it offers as capabilities (`erp.*`, `capabilities.ts`).
 */
export const erpnextPlugin = definePlugin({
    manifest: erpnextManifest,
    collections: [withMonitor(ERPNextConfig), ERPNextSyncRules, ERPNextDeadLetter].map(withErpRules),
    endpoints: [syncFromERPNextEndpoint, retryDeadLettersEndpoint, linkErpnextCustomerEndpoint],
    events: erpnextEvents,
    docs: erpnextDocs,
    workflowSteps: [triggerErpStep],
    migrations: [migration],
})

export { erpnextManifest } from './manifest'
