import type { ErpFilter } from '../syncCheck/types'

/**
 * One filter as the list of its parts. A filter is [field, operator, value], but one written through the API can come back as an object whose
 * keys are the positions ({"0": "item_group", "1": "=", "2": "Adun"}); read as a list it would be dropped, and a rule whose filters were
 * dropped pulls every record of its DocType.
 */
export function filterParts(entry: unknown): unknown[] | null {
    if (Array.isArray(entry)) return entry
    if (entry && typeof entry === 'object') {
        const keys = Object.keys(entry as Record<string, unknown>)
        if (keys.length >= 3 && keys.every((k, i) => k === String(i))) return keys.map((k) => (entry as Record<string, unknown>)[k])
    }
    return null
}

/**
 * The rule's own filters (a list, or the same list as text, or a plain object of field → value) with "changed since `since`" added. The
 * result is what ERPNext takes as `filters`. With no `since` the rule's filters are returned as they are.
 */
export function filtersSince(existing: unknown, since: string | null): ErpFilter[] | string | null {
    const own: ErpFilter[] = []
    let parsed: unknown = existing
    if (typeof existing === 'string') {
        try {
            parsed = existing.trim() === '' ? null : JSON.parse(existing)
        } catch {
            // Not something this can add to: leave the rule's filters exactly as written rather than guess at them.
            return existing
        }
    }
    if (Array.isArray(parsed)) {
        for (const entry of parsed) {
            const parts = filterParts(entry)
            if (parts && parts.length >= 3) own.push(parts as ErpFilter)
        }
    } else if (parsed && typeof parsed === 'object') {
        for (const [field, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (Array.isArray(value)) own.push([field, String(value[0]), value[1]])
            else own.push([field, '=', value])
        }
    }
    if (since) own.push(['modified', '>=', since])
    return own.length > 0 ? own : null
}

