import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'

import { createServer } from '../src/index.ts'
import {
	blobUrl,
	endlessBlob,
	errorBody,
	iconUrl,
	listen,
	stubServer,
} from './helpers.ts'

const notCalled = async () => assert.fail('not called')

test('createServer validates options', () => {
	// @ts-expect-error - testing invalid options
	assert.throws(() => createServer(), /getBlob must be a function/)
	assert.throws(
		// @ts-expect-error - testing invalid options
		() => createServer({ getBlob: notCalled }),
		/getIcon must be a function/,
	)
	assert.throws(
		() =>
			createServer({
				getBlob: notCalled,
				getIcon: notCalled,
				// @ts-expect-error - testing invalid options
				onError: 'log',
			}),
		/onError must be a function/,
	)
})

test('unknown routes and methods are a 404 NOT_FOUND', async () => {
	const server = stubServer({ getBlob: notCalled, getIcon: notCalled })
	for (const request of [
		new Request('http://localhost/nope'),
		new Request('http://localhost/blobs'),
		new Request(blobUrl(), { method: 'POST' }),
		new Request(iconUrl('24.png'), { method: 'DELETE' }),
	]) {
		const res = await server.fetch(request)
		assert.equal(res.status, 404)
		assert.equal(res.headers.get('access-control-allow-origin'), '*')
		assert.deepEqual(await res.json(), {
			status: 404,
			code: 'NOT_FOUND',
			message: 'Not found',
		})
	}
})

test('CORS preflight', async () => {
	const res = await stubServer().fetch(
		new Request(blobUrl(), {
			method: 'OPTIONS',
			headers: {
				origin: 'http://example.com',
				'access-control-request-method': 'GET',
				'access-control-request-headers': 'range',
			},
		}),
	)
	assert.equal(res.status, 204)
	assert.equal(res.headers.get('access-control-allow-origin'), '*')
	assert.match(res.headers.get('access-control-allow-methods') ?? '', /GET/)
	assert.match(res.headers.get('access-control-allow-headers') ?? '', /Range/)
})

test('onError gets the error behind a 500', async () => {
	const hostError = new Error('secret host detail')
	const onError = mock.fn()
	const server = stubServer({
		getBlob: () => Promise.reject(hostError),
		onError,
	})
	const request = new Request(blobUrl())
	const res = await server.fetch(request)
	assert.equal(res.status, 500)
	assert.equal(onError.mock.callCount(), 1)
	assert.equal(onError.mock.calls[0]!.arguments[0], hostError)
	assert.equal(onError.mock.calls[0]!.arguments[1].url, request.url)
})

test('onError is not called for 4xx responses', async () => {
	const onError = mock.fn()
	const server = stubServer({ onError })
	for (const url of [blobUrl(), iconUrl('24.svg'), iconUrl('1.png')]) {
		const { status } = await server.fetch(new Request(url))
		assert(status >= 400 && status < 500, url)
	}
	assert.equal(onError.mock.callCount(), 0)
})

test('a throwing onError still sends the 500', async () => {
	const server = stubServer({
		getBlob: () => Promise.reject(new Error('host error')),
		onError: () => {
			throw new Error('logger broke')
		},
	})
	const res = await server.fetch(new Request(blobUrl()))
	assert.equal(res.status, 500)
	assert.equal((await errorBody(res)).code, 'INTERNAL_SERVER_ERROR')
})

test('listen on a TCP port, close, and listen again', async () => {
	const server = stubServer()
	for (let i = 0; i < 2; i++) {
		const address = await server.listen()
		assert('port' in address)
		assert.equal(address.host, '127.0.0.1')
		const url = `http://127.0.0.1:${address.port}/nope`
		const res = await fetch(url)
		assert.equal(res.status, 404)
		await res.arrayBuffer()
		await server.close()
		await assert.rejects(fetch(url))
	}
})

test('listen while listening or about to rejects', async () => {
	const server = stubServer()
	const first = server.listen()
	await assert.rejects(server.listen(), /already listening/)
	await first
	await assert.rejects(server.listen(), /already listening/)
	await server.close()
})

test('listen on a port in use rejects, and can be retried', async (t) => {
	const taken = new URL(await listen(t, stubServer()))
	const server = stubServer()
	await assert.rejects(server.listen({ port: Number(taken.port) }), {
		code: 'EADDRINUSE',
	})
	const origin = await listen(t, server)
	assert.equal((await fetch(`${origin}/nope`)).status, 404)
})

test('close while a failing listen is pending resolves', async (t) => {
	const taken = new URL(await listen(t, stubServer()))
	const server = stubServer()
	const failing = server.listen({ port: Number(taken.port) })
	await Promise.all([
		server.close(),
		assert.rejects(failing, { code: 'EADDRINUSE' }),
	])
})

test('listen while closing waits for the close', async (t) => {
	const server = stubServer()
	await server.listen()
	void server.close()
	const origin = await listen(t, server)
	assert.equal((await fetch(`${origin}/nope`)).status, 404)
})

test('close can be called before listening, twice at once, and again', async () => {
	const server = stubServer()
	await server.close()
	await server.listen()
	await Promise.all([server.close(), server.close()])
	await server.close()
})

test('close while listen is pending leaves the server closed', async () => {
	const server = stubServer()
	const listening = server.listen()
	await server.close()
	const address = await listening
	assert('port' in address)
	await assert.rejects(fetch(`http://127.0.0.1:${address.port}/nope`))
})

test('close ends responses that are still streaming', async () => {
	const server = stubServer({ getBlob: async () => endlessBlob().blob })
	const address = await server.listen()
	assert('port' in address)
	const res = await fetch(
		`http://127.0.0.1:${address.port}${new URL(blobUrl()).pathname}`,
	)
	const reader = res.body!.getReader()
	await reader.read()
	// Without destroying open connections, close() would wait for this forever
	await server.close()
	await (async () => {
		while (!(await reader.read()).done);
	})().catch(() => {})
})

test(
	'listen on a unix socket',
	{ skip: process.platform === 'win32' },
	async (t) => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'media-server-'))
		t.after(() => fs.rm(dir, { recursive: true, force: true }))
		const socketPath = path.join(dir, 'media.sock')
		const server = stubServer()
		assert.deepEqual(await server.listen({ path: socketPath }), {
			path: socketPath,
		})
		t.after(() => server.close())
		const status = await new Promise<number | undefined>((resolve, reject) => {
			http
				.get({ socketPath, path: '/nope' }, (res) => {
					res.resume()
					resolve(res.statusCode)
				})
				.on('error', reject)
		})
		assert.equal(status, 404)
	},
)
