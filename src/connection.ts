import type { CollectionSlug, Payload, PayloadRequest } from 'payload'

import type { ERPNextCredentials } from './types'
import { decryptCredential } from './utils/credentials'
import { isSafeErpHost } from './utils/network'
import { refreshOAuthToken } from './endpoints/erpnextOAuth'

/**
 * A site's ERPNext connection, as the rest of the plugin reads it: the address and the keys, or the OAuth token (renewed shortly before it ends).
 * Credentials are resolved from the site's `erpnext-config` row, never from another site's.
 */

/**
 * In-flight OAuth-refresh de-duplication, keyed by configId. Every proxy/sync
 * request calls getCredentials() independently, with no shared state — if two
 * requests for the same site arrive at (or after) token expiry, each would
 * otherwise call refreshOAuthToken() with the SAME stored refresh_token. If
 * Frappe rotates refresh tokens on use (standard OAuth2 practice), the loser
 * of that race gets an invalid refresh token and the DB write ordering could
 * leave a corrupted/stale token persisted, requiring a full manual reconnect.
 * Concurrent callers now await the one in-flight refresh instead of each
 * issuing their own.
 */
const inFlightRefreshes = new Map<string, Promise<{ accessToken: string; expiresAt: string } | null>>()

/**
 * How long before its end an OAuth token is renewed. ERPNext ends a token at an exact moment, a request sent just before that moment can
 * arrive after it, and the two servers' clocks need not agree. Renewing does not end the token in use: ERPNext keeps both until each one's
 * own end.
 */
const RENEW_BEFORE_MS = 5 * 60_000

/** Best-effort — a failure here must never block the caller from getting its (null) credentials result. */
async function markDisconnected(
    payload: Payload,
    configId: string | number,
): Promise<void> {
    try {
        await payload.update({
            collection: 'erpnext-config' as unknown as CollectionSlug,
            id: configId,
            data: { connectionStatus: 'disconnected' } as any,
            overrideAccess: true,
            context: { skipAutoFetch: true },
        })
    } catch (err) {
        payload.logger.warn(`[ERPNext] Failed to mark config ${configId} disconnected: ${err}`)
    }
}

/**
 * Resolve ERPNext credentials from the erpnext-config collection.
 * Looks up by site slug or site ID.
 */
export async function getCredentials(
    payload: Payload,
    siteSlug?: string | null,
    req?: PayloadRequest,
): Promise<ERPNextCredentials | null> {
    const findConfig = async (where: Parameters<typeof payload.find>[0]['where']) => {
        return payload.find({
            collection: 'erpnext-config' as unknown as CollectionSlug,
            where,
            limit: 1,
            depth: 0,
            overrideAccess: true,
            context: { preventMasking: true },
        })
    }

    const isMasked = (v: string) => v.includes('\u2022')

    const validateUrl = async (url: string): Promise<boolean> => {
        let parsed: URL
        try {
            parsed = new URL(url)
        } catch {
            return false
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
        if (parsed.protocol === 'http:' && process.env.NODE_ENV === 'production') {
            payload.logger.error('[ERPNext] Refusing to use non-HTTPS ERPNext URL in production')
            return false
        }
        // SSRF guard: erpnextUrl is admin-gated (see ERPNextConfig.ts) but a
        // multi-tenant site admin is not necessarily trusted with server-
        // infrastructure access — refuse loopback/link-local/private targets.
        if (!(await isSafeErpHost(parsed.hostname))) {
            payload.logger.error(`[ERPNext] Refusing to use private/internal ERPNext URL: ${parsed.hostname}`)
            return false
        }
        return true
    }

    /**
     * Build API-key credentials from a config document (authMethod: 'api_key', the default).
     * If masking leaked through (Payload bug), we log and fail closed instead of
     * falling back to raw SQL — raw SQL bypasses access control and breaks on schema changes.
     */
    const buildApiKeyCreds = async (
        cfg: Record<string, unknown>,
    ): Promise<ERPNextCredentials | null> => {
        const url = (cfg.erpnextUrl as string)?.replace(/\/+$/, '')
        const rawKey = cfg.apiKey as string
        const rawSecret = cfg.apiSecret as string
        const company = (cfg.erpnextCompany as string) || undefined
        const autoInjectCompany = cfg.autoInjectCompany !== false

        if (!url || !rawKey || !rawSecret) return null
        if (!(await validateUrl(url))) return null
        if (isMasked(rawKey) || isMasked(rawSecret)) {
            // The user-stripping approach should prevent this, but if masking still
            // leaks through for any reason, fail closed rather than using masked creds.
            payload.logger.error(
                `[ERPNext] Credential masking leaked through for config ${cfg.id}. ` +
                `This indicates a Payload framework bug. Failing closed — do NOT fall back to raw SQL.`,
            )
            return null
        }
        // Safety net: if the value came back still encrypted (enc: prefix), decrypt it here.
        // This can happen if decryptAfterRead was bypassed entirely.
        const apiKey = rawKey.startsWith('enc:') ? decryptCredential(rawKey) : rawKey
        const apiSecret = rawSecret.startsWith('enc:') ? decryptCredential(rawSecret) : rawSecret
        if (!apiKey || !apiSecret || isMasked(apiKey) || isMasked(apiSecret)) return null
        return { url, apiKey, apiSecret, authMethod: 'api_key', company, autoInjectCompany }
    }

    /**
     * Build OAuth credentials from a config document (authMethod: 'oauth', set by the
     * ERPNext OAuth2 Connect flow — see endpoints/erpnextOAuth.ts). Renews the
     * access token with the stored refresh token before it ends, so callers
     * never need to know it was about to. A renewal that fails while the token
     * still has time left keeps that token and is tried again by the next call.
     */
    const buildOAuthCreds = async (
        cfg: Record<string, unknown>,
    ): Promise<ERPNextCredentials | null> => {
        const url = (cfg.erpnextUrl as string)?.replace(/\/+$/, '')
        const company = (cfg.erpnextCompany as string) || undefined
        const autoInjectCompany = cfg.autoInjectCompany !== false
        if (!url || !(await validateUrl(url))) return null

        const rawToken = cfg.oauthAccessToken as string | undefined
        const expiresAt = cfg.oauthExpiresAt as string | undefined
        if (!rawToken) return null
        if (isMasked(rawToken)) {
            payload.logger.error(`[ERPNext] OAuth token masking leaked through for config ${cfg.id}. Failing closed.`)
            return null
        }
        let accessToken = rawToken.startsWith('enc:') ? decryptCredential(rawToken) : rawToken

        const endsAt = expiresAt ? new Date(expiresAt).getTime() : Number.POSITIVE_INFINITY
        const hasEnded = () => endsAt <= Date.now()
        if (endsAt - Date.now() <= RENEW_BEFORE_MS) {
            const rawRefreshToken = cfg.oauthRefreshToken as string | undefined
            const rawClientId = cfg.oauthClientId as string | undefined
            const rawClientSecret = cfg.oauthClientSecret as string | undefined
            const clientSecret = rawClientSecret?.startsWith('enc:') ? decryptCredential(rawClientSecret) : rawClientSecret
            const refreshToken = rawRefreshToken?.startsWith('enc:') ? decryptCredential(rawRefreshToken) : rawRefreshToken
            const configKey = String(cfg.id)

            let refreshed: { accessToken: string; expiresAt: string } | null = null
            if (refreshToken && rawClientId && clientSecret) {
                // Serialize concurrent refresh attempts for the same config —
                // see inFlightRefreshes' comment above.
                let refreshPromise = inFlightRefreshes.get(configKey)
                if (!refreshPromise) {
                    refreshPromise = refreshOAuthToken(payload, cfg.id as string | number, url, rawClientId, clientSecret, refreshToken)
                        .finally(() => inFlightRefreshes.delete(configKey))
                    inFlightRefreshes.set(configKey, refreshPromise)
                }
                refreshed = await refreshPromise
            } else {
                payload.logger.warn(`[ERPNext] The OAuth token of config ${cfg.id} cannot be renewed: no refresh token or client credentials are stored. Connect the site to ERPNext again.`)
            }

            if (refreshed) {
                accessToken = refreshed.accessToken
            } else if (hasEnded()) {
                // Previously nothing ever marked a dead OAuth connection as
                // disconnected — autoFetchFromERPNext (the only other code
                // that re-tests connectionStatus) explicitly skips re-testing
                // once already connected, so the admin UI showed "Connected"
                // indefinitely after the real token had died.
                await markDisconnected(payload, cfg.id as string | number)
                return null
            } else {
                payload.logger.warn(`[ERPNext] The OAuth token of config ${cfg.id} was not renewed. It is used until it ends at ${expiresAt}, and the next request tries again.`)
            }
        }

        if (!accessToken || isMasked(accessToken)) return null
        return { url, oauthAccessToken: accessToken, authMethod: 'oauth', company, autoInjectCompany }
    }

    // Try collection-based config first.
    // Each site/tenant has its own ERPNext instance; we NEVER fall back to
    // another site's config because that would leak data across tenants.
    if (siteSlug) {
        const sites = await payload.find({
            collection: 'sites',
            where: { slug: { equals: siteSlug } },
            limit: 1,
            depth: 0,
            overrideAccess: true,
        })

        if (sites.totalDocs > 0) {
            const siteId = sites.docs[0].id
            const configs = await findConfig({
                site: { equals: siteId },
                isActive: { equals: true },
            })

            if (configs.totalDocs > 0) {
                const cfg = configs.docs[0] as unknown as Record<string, unknown>
                const creds = cfg.authMethod === 'oauth'
                    ? await buildOAuthCreds(cfg)
                    : await buildApiKeyCreds(cfg)
                if (creds) return creds
            }
        }
    }

    return null
}

export function authHeaders(creds: ERPNextCredentials) {
    return {
        'Content-Type': 'application/json',
        Authorization: creds.authMethod === 'oauth'
            ? `Bearer ${creds.oauthAccessToken}`
            : `token ${creds.apiKey}:${creds.apiSecret}`,
    }
}
