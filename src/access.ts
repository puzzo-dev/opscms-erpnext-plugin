import type { Field, FieldAccess, Where } from 'payload'

import { platform, tenancy } from 'opscms-sdk'

/**
 * Who may use the plugin's collections and which sites and organizations a row may name. The rules are the platform's: the plugin asks for them when a request
 * arrives (`access` of `opscms-sdk`), and only the two fields below are its own.
 */

/** Field access for the address and the keys of a connection: admins of a site and the platform owner only, never an editor. */
export const adminOrAboveField: FieldAccess = ({ req }) => ['super-admin', 'admin'].includes((req?.user as { role?: string } | null | undefined)?.role ?? '')

/** The sites a person may pick on a form: an editor their own, an organization's admin the organization's, the platform owner every one (or the form's organization's). */
export function ownerSiteFilter(user: unknown, organizationOnForm: unknown): boolean | Where {
    const account = user as (Record<string, unknown> & { role?: string }) | undefined
    const formOrg = organizationOnForm && typeof organizationOnForm === 'object' ? (organizationOnForm as { id?: string | number }).id : organizationOnForm
    if (!account || account.role === 'super-admin') {
        if (typeof formOrg === 'string' || typeof formOrg === 'number') return { organization: { equals: formOrg } }
        return true
    }
    const ownSite = platform().access.userSiteId(account)
    if (ownSite != null) return { id: { equals: ownSite } }
    const orgId = platform().access.userOrgId(account)
    if (orgId == null) return false
    return { organization: { equals: orgId } }
}

/** The `site` of a row: the person's own whatever they submitted (the platform owner picks), with the sites they may pick on the form. */
export function siteField(description: string): Field {
    return {
        name: 'site',
        type: 'relationship',
        relationTo: 'sites',
        required: true,
        filterOptions: ({ user, data }) => ownerSiteFilter(user, (data as { organization?: unknown } | undefined)?.organization),
        hooks: { beforeValidate: [tenancy.pinSite] },
        admin: { description, width: '70%' },
    }
}

/** The `organization` of a row: the person's own, whatever they submitted (the platform owner picks). */
export function organizationField(): Field {
    return {
        name: 'organization',
        type: 'relationship',
        relationTo: 'organizations',
        required: true,
        admin: { description: 'The organization this belongs to' },
        hooks: { beforeValidate: [({ req, value }) => tenancy.pinOrganization({ req, value })] },
    }
}
