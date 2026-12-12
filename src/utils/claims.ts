import type { Payload } from 'payload'

import { platform } from 'opscms-sdk'

/**
 * A claim that knows who holds it (SDK 0.1.13). On a platform older than that the plain claim is used instead and nothing can be renewed: the token is a fixed
 * word, renewing says "still yours" and releasing gives the claim back by key.
 */
const UNOWNED = 'unowned'

export const claimOwned = async (payload: Payload, key: string, options: { ttlMs: number }): Promise<string | null> => {
    const locks = platform().locks
    if (locks.claimOwned) return locks.claimOwned(payload, key, options)
    return (await locks.claim(payload, key, options)) ? UNOWNED : null
}

export const renewOwned = async (payload: Payload, key: string, owner: string, ttlMs: number): Promise<boolean> => {
    const locks = platform().locks
    return locks.renewOwned ? locks.renewOwned(payload, key, owner, ttlMs) : true
}

export const releaseOwned = async (payload: Payload, key: string, owner: string): Promise<void> => {
    const locks = platform().locks
    if (locks.releaseOwned) return locks.releaseOwned(payload, key, owner)
    await locks.release(payload, key)
}
