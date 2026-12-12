import net from 'node:net'

import { platform } from 'opscms-sdk'

/**
 * Where the plugin may connect. The platform judges every address (a private network, a loopback or a link-local range is refused) and connects to it:
 * the plugin keeps only the one rule that is its own, the development switch for an ERPNext on the developer's own machine.
 */

/**
 * Lets a developer point the plugin at an ERPNext running on their own machine.
 *
 * Off unless `ERPNEXT_ALLOW_PRIVATE_URLS=true`, and never honoured when `NODE_ENV` is `production`, so it cannot be left on in a deployment by accident.
 * Even when on it opens very little: `localhost`, `*.localhost` and literal private addresses only (names are not resolved, so a public name cannot be
 * pointed inward), and never the link-local range that holds the cloud metadata address.
 */
export function privateErpUrlsAllowed(): boolean {
    return process.env.ERPNEXT_ALLOW_PRIVATE_URLS === 'true' && process.env.NODE_ENV !== 'production'
}

/** Whether an IPv4 address is in `169.254.0.0/16`, the range that holds the cloud metadata address. */
function isLinkLocalIpv4(address: string): boolean {
    const [a, b] = address.split('.').map(Number)
    return a === 169 && b === 254
}

function isDevelopmentErpHost(hostname: string): boolean {
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (host === 'localhost' || host.endsWith('.localhost')) return true
    if (net.isIPv4(host)) return !isLinkLocalIpv4(host)
    if (net.isIPv6(host)) return host === '::1'
    return false
}

/** Whether the ERPNext address may be used: a public host, or (development switch only) a local one. */
export async function isSafeErpHost(hostname: string): Promise<boolean> {
    if (privateErpUrlsAllowed() && isDevelopmentErpHost(hostname)) return true
    const bare = hostname.replace(/^\[|\]$/g, '')
    const host = net.isIPv6(bare) ? `[${bare}]` : bare
    try {
        await platform().network.assertSafePublicUrl(`https://${host}/`)
        return true
    } catch {
        return false
    }
}

/** The address with no trailing slash when it may be used, or `null`. Plain `http` is refused in production. */
export async function validateErpUrl(rawUrl: string): Promise<string | null> {
    let parsed: URL
    try {
        parsed = new URL(rawUrl)
    } catch {
        return null
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.protocol === 'http:' && process.env.NODE_ENV === 'production') return null
    if (!(await isSafeErpHost(parsed.hostname))) return null
    return rawUrl.replace(/\/+$/, '')
}

/**
 * The request every call to the ERPNext server is made with. The platform connects only to public addresses and judges the address at the moment of
 * connecting, so a name that was public when its address was checked cannot lead into the network afterwards. With the development switch on it is an
 * ordinary `fetch`.
 */
export const erpFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) => platform().network.pinnedFetch(privateErpUrlsAllowed)(input, init)) as typeof fetch
