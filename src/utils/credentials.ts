import type { Payload } from 'payload'

import { platform } from 'opscms-sdk'

/**
 * How the plugin keeps a site's ERPNext keys and OAuth tokens: the platform encrypts them under the key of the site they belong to, and reads back
 * both what it wrote and the form the plugin used before the platform did it (one key for every site). The plugin never sees a key.
 */

/** The stored text for a credential that belongs to this site. */
export function encryptCredentialForSite(payload: Payload, site: unknown, plaintext: string): Promise<string> {
    return platform().secrets.encrypt(payload, site, plaintext)
}

/** A credential back from what was stored. A value that was never encrypted comes back as it is. */
export function decryptCredential(stored: string): string {
    return platform().secrets.decrypt(stored)
}
