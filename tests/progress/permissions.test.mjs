// @ts-check

import { beforeEach, describe, expect, test } from 'bun:test'

const { hasHostAccess, requestHosts, scriptId, stopCollection, syncRegistrations } = await import('../../modules/permissions.js')

/** @type {any} */
let chrome

/**
 * @param {object} [options]
 */
function installChrome (options = {}) {
    const state = {
        granted: options.granted ?? [],
        requestResult: options.requestResult ?? true,
        registered: options.registered ?? [],
        contains: [],
        unregistered: [],
        messages: [],
        requests: [],
    }

    chrome = {
        runtime: { id: 'ext-id' },
        permissions: {
            async contains (query) {
                state.contains.push(query)
                return state.granted.some(origin => query.origins.includes(origin))
            },
            async getAll () {
                return { origins: [...state.granted] }
            },
            async request (query) {
                state.requests.push(query)
                if (state.requestResult) state.granted.push(...query.origins)
                return state.requestResult
            },
        },
        scripting: {
            async getRegisteredContentScripts () {
                return state.registered.map(id => ({ id }))
            },
            async registerContentScripts (scripts) {
                for (const script of scripts) state.registered.push(script.id)
            },
            async unregisterContentScripts (query) {
                state.unregistered.push(...query.ids)
                state.registered = state.registered.filter(id => !query.ids.includes(id))
            },
        },
        tabs: {
            async query () {
                return [{ id: 3 }, { id: 4 }]
            },
            async sendMessage (tabId, message) {
                state.messages.push({ tabId, message })
            },
        },
    }
    globalThis.chrome = chrome
    return state
}

beforeEach(() => {
    installChrome()
})

describe('hasHostAccess', () => {
    test('asks Chrome about the exact origin of the page', async () => {
        const state = installChrome({ granted: ['https://example.com/*'] })

        expect(await hasHostAccess('https://example.com/a/b')).toBe(true)
        expect(await hasHostAccess('https://other.example/a')).toBe(false)
        expect(await hasHostAccess('chrome://settings')).toBe(false)
        expect(state.contains[0].origins).toEqual(['https://example.com/*'])
    })
})

describe('requestHosts', () => {
    test('requests normalized patterns and registers the granted domains', async () => {
        const state = installChrome()

        const result = await requestHosts(['https://example.com/some/page'])

        expect(result.granted).toBe(true)
        expect(state.requests[0].origins).toEqual(['https://example.com/*'])
        expect(state.registered).toContain(scriptId('https://example.com'))
    })

    test('a refused request registers nothing', async () => {
        const state = installChrome({ requestResult: false })

        const result = await requestHosts(['https://example.com'])

        expect(result.granted).toBe(false)
        expect(state.registered).toEqual([])
    })
})

describe('syncRegistrations', () => {
    test('registers granted domains and removes a revoked one', async () => {
        const state = installChrome({
            granted: ['https://a.example/*', 'https://b.example/*'],
            registered: ['rl-progress-oldstyle'],
        })

        const result = await syncRegistrations()

        expect(result.registered).toContain(scriptId('https://a.example'))
        expect(result.registered).toContain(scriptId('https://b.example'))
        expect(state.registered).not.toContain('rl-progress-oldstyle')
        expect(result.removed).toEqual(['rl-progress-oldstyle'])
    })
})

describe('stopCollection', () => {
    test('unregisters the script and tells open tabs to stop', async () => {
        const id = scriptId('https://a.example')
        const state = installChrome({ registered: [id] })

        const result = await stopCollection('https://a.example')

        expect(result.stopped).toBe(true)
        expect(state.unregistered).toContain(id)
        expect(state.messages.length).toBe(2)
        expect(state.messages[0].message.type).toBe('progress:stop')
        expect(state.messages[0].message.payload.origin).toBe('https://a.example')
    })
})
