import { VOCABULARY_VERSION, hostErrors } from 'opscms-sdk'
import type { ActionFn, Block, ScreenContext, ScreenDocument, ScreenFn } from 'opscms-sdk'
import type { CollectionSlug } from 'payload'

import { connectViaOAuth } from '../endpoints/erpnextOAuth'

/**
 * "Connect via OAuth", on the page of an ERPNext connection. The person logs in to ERPNext once, with a user that has the System Manager role. The username
 * and password are used for that one login and are never stored. The plugin then makes the OAuth Client in ERPNext and saves the tokens on the connection.
 * Typing an API key and secret in the fields above stays an equal way to connect: this only sets how the connection signs in.
 */

interface Connection {
    id: string | number
    authMethod?: string
    erpnextUrl?: string
}

const drawn = (blocks: Block[]): ScreenDocument => ({ vocabulary: VOCABULARY_VERSION, blocks })

/** The connection the screen sits in, read as the signed-in person. Null for one that is not saved yet. */
async function connectionOf(context: ScreenContext): Promise<Connection | null> {
    const { document, req, user } = context
    if (document?.collection !== 'erpnext-config' || document.id === undefined) return null
    return (await req.payload
        .findByID({ collection: 'erpnext-config' as unknown as CollectionSlug, id: document.id, depth: 0, user, overrideAccess: false, req })
        .catch(() => null)) as unknown as Connection | null
}

function blocksFor(connection: Connection | null): Block[] {
    const heading: Block = { type: 'heading', level: 3, text: 'Connect via OAuth' }
    if (!connection) return [heading, { type: 'alert', tone: 'info', text: 'Save the document first (with at least the ERPNext URL). Then you can connect.' }]
    const connected = connection.authMethod === 'oauth'
    return [
        heading,
        ...(connected
            ? [
                  { type: 'alert' as const, tone: 'success' as const, text: 'Connected through OAuth2. Calls use a bearer token, which is renewed before it ends.' },
                  { type: 'text' as const, muted: true, text: 'To connect again (for example after you change your ERPNext password), log in again below.' },
              ]
            : []),
        ...(connection.erpnextUrl
            ? [
                  { type: 'input' as const, id: 'username', name: 'username', label: 'ERPNext username', placeholder: 'you@example.com' },
                  { type: 'input' as const, id: 'password', name: 'password', label: 'ERPNext password', secret: true },
                  { type: 'button' as const, label: connected ? 'Reconnect' : 'Log in and connect', tone: 'primary' as const, action: { action: 'connect' }, sends: ['username', 'password'] },
                  { type: 'text' as const, muted: true, text: 'Needs a System Manager account. It is used once to set up the connection and is never stored.' },
              ]
            : [{ type: 'alert' as const, tone: 'info' as const, text: 'Set the ERPNext address above first.' }]),
    ]
}

export const connectScreen: ScreenFn = async (context) => drawn(blocksFor(await connectionOf(context)))

export const connectAction: ActionFn = async (context, input) => {
    const { req } = context
    const connection = await connectionOf(context)
    if (!connection) throw hostErrors().api('Save the document first.', 400, undefined, true)
    const username = typeof input.username === 'string' ? input.username.trim() : ''
    const password = typeof input.password === 'string' ? input.password : ''
    if (!username || !password) throw hostErrors().api('Type the ERPNext username and password.', 400, undefined, true)

    const result = await connectViaOAuth(req, { configId: connection.id, username, password })
    if (!result.ok) throw hostErrors().api(result.error, result.status < 500 ? result.status : 409, undefined, true)

    const after = await connectionOf(context)
    return {
        screen: drawn(blocksFor(after)),
        // The open form still holds how the connection signed in before: without this, saving it would put that back.
        saved: { authMethod: 'oauth', connectionStatus: 'connected' },
        message: { tone: 'success', text: 'Connected. The companies are being fetched. Reload the page in a few seconds to see them.' },
    }
}
