import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { connectAction, connectScreen } from '../../src/screens/connect'

const contextOf = (connection: Record<string, unknown> | null, document: { collection: string; id?: number } | undefined = { collection: 'erpnext-config', id: 3 }) =>
    ({ req: { payload: { findByID: async () => connection } }, user: { id: 1, role: 'admin' }, siteId: 7, document }) as never

const blocksOf = async (context: never) => ((await connectScreen(context)) as { blocks: Array<Record<string, any>> }).blocks

describe('the Connect panel', () => {
    it('asks for the document to be saved first when there is no saved connection', async () => {
        const blocks = await blocksOf(contextOf(null))
        assert.ok(blocks.some((block) => block.type === 'alert' && /Save the document first/.test(block.text)))
        assert.ok(!blocks.some((block) => block.type === 'input'))
    })

    it('asks for the ERPNext address before it asks for a login', async () => {
        const blocks = await blocksOf(contextOf({ id: 3 }))
        assert.ok(blocks.some((block) => /Set the ERPNext address/.test(block.text ?? '')))
        assert.ok(!blocks.some((block) => block.type === 'button'))
    })

    it('draws the username, a secret password and the button that sends both', async () => {
        const blocks = await blocksOf(contextOf({ id: 3, erpnextUrl: 'https://erp.example.com' }))
        assert.equal(blocks.find((block) => block.name === 'password')?.secret, true)
        const button = blocks.find((block) => block.type === 'button')!
        assert.deepEqual(button.sends, ['username', 'password'])
        assert.equal(button.action.action, 'connect')
        assert.equal(button.label, 'Log in and connect')
    })

    it('says it is connected, and offers Reconnect, for a connection that signed in through OAuth', async () => {
        const blocks = await blocksOf(contextOf({ id: 3, erpnextUrl: 'https://erp.example.com', authMethod: 'oauth' }))
        assert.ok(blocks.some((block) => block.type === 'alert' && block.tone === 'success'))
        assert.equal(blocks.find((block) => block.type === 'button')!.label, 'Reconnect')
    })

    it('refuses to connect with no saved connection, or with no username or password, in words the person can act on', async () => {
        await assert.rejects(connectAction(contextOf(null), {} as never), /Save the document first/)
        await assert.rejects(connectAction(contextOf({ id: 3, erpnextUrl: 'https://erp.example.com' }), { username: 'a@b.c' } as never), /Type the ERPNext username and password/)
    })

    it('shows nothing for a screen that is not on an ERPNext connection', async () => {
        const blocks = await blocksOf(contextOf({ id: 3 }, { collection: 'pages', id: 3 }))
        assert.ok(blocks.some((block) => /Save the document first/.test(block.text ?? '')))
    })
})
