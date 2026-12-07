import assert from 'node:assert/strict'
import { describe, mock, test } from 'node:test'

import { BlobNotFound, ProjectNotFound } from '../src/errors.ts'
import type { StoredBlob } from '../src/types.ts'
import {
	blobUrl,
	codeError,
	DRIVE_ID,
	endlessBlob,
	errorBody,
	INTERNAL_ERROR_BODY,
	listen,
	PNG_SIGNATURE,
	PROJECT_ID,
	stubBlob,
	stubServer,
} from './helpers.ts'

const DATA = Buffer.from('0123456789abcdefghij')
const PNG_DATA = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(20)])

function serverWith(
	blob: StoredBlob = stubBlob(DATA, { mimeType: 'image/jpeg' }).blob,
) {
	return stubServer({ getBlob: async () => blob })
}

describe('params', () => {
	const invalid = {
		'invalid project id': `http://localhost/blobs/invalid/${DRIVE_ID}/photo/original/a.jpg`,
		'invalid drive id': `http://localhost/blobs/${PROJECT_ID}/invalid/photo/original/a.jpg`,
		'unknown type': blobUrl('document/original/a.jpg'),
		'unknown variant': blobUrl('photo/invalid/a.jpg'),
		'variant not valid for type': blobUrl('audio/thumbnail/a.mp3'),
		'name containing a slash': blobUrl(
			'photo/thumbnail/..%2F..%2Fvideo%2Foriginal%2Fa.mp4',
		),
		'name containing a backslash': blobUrl(
			'photo/thumbnail/..%5C..%5Cvideo%5Coriginal%5Ca.mp4',
		),
		'malformed URL encoding': blobUrl('photo/original/%E0%A4%A'),
	}
	for (const [name, url] of Object.entries(invalid)) {
		test(`${name} is a 400`, async () => {
			const getBlob = mock.fn(async () => stubBlob(DATA).blob)
			const res = await stubServer({ getBlob }).fetch(new Request(url))
			assert.equal(res.status, 400)
			const body = await errorBody(res)
			assert.equal(body.code, 'INVALID_REQUEST')
			assert.equal(body.status, 400)
			assert.equal(typeof body.message, 'string')
			assert.equal(getBlob.mock.callCount(), 0)
		})
	}

	test('every supported type and variant is served', async () => {
		for (const path of [
			'photo/original',
			'photo/preview',
			'photo/thumbnail',
			'audio/original',
			'video/original',
		]) {
			const res = await serverWith().fetch(new Request(blobUrl(`${path}/x`)))
			assert.equal(res.status, 200, path)
		}
	})
})

describe('host errors', () => {
	const passedThrough = {
		'ProjectNotFound is a 404 PROJECT_NOT_FOUND': [
			new ProjectNotFound(),
			404,
			'PROJECT_NOT_FOUND',
		],
		'BlobNotFound is a 404 BLOB_NOT_FOUND': [
			new BlobNotFound(),
			404,
			'BLOB_NOT_FOUND',
		],
		'other errors with a status and code are passed through': [
			Object.assign(codeError('NOT_FOUND_ERROR'), { status: 404 }),
			404,
			'NOT_FOUND_ERROR',
		],
	} as const
	for (const [name, [err, status, code]] of Object.entries(passedThrough)) {
		test(name, async () => {
			const server = stubServer({ getBlob: () => Promise.reject(err) })
			const res = await server.fetch(new Request(blobUrl()))
			assert.equal(res.status, status)
			assert.deepEqual(await res.json(), { status, code, message: err.message })
		})
	}

	test('anything else is a 500 without host details', async () => {
		for (const thrown of [
			codeError('EIO', 'secret host detail'),
			Object.assign(new Error('secret'), { status: 200, code: 'OK' }),
			'boom',
		]) {
			const server = stubServer({ getBlob: () => Promise.reject(thrown) })
			const res = await server.fetch(new Request(blobUrl()))
			assert.equal(res.status, 500)
			assert.equal(res.headers.get('access-control-allow-origin'), '*')
			assert.deepEqual(await res.json(), INTERNAL_ERROR_BODY)
		}
	})

	test('read() failing before any data is sent is an error response', async () => {
		for (const [error, status] of [
			[new BlobNotFound(), 404],
			[codeError('EIO'), 500],
		] as const) {
			const { blob, streams } = stubBlob(DATA, { error })
			const res = await serverWith(blob).fetch(new Request(blobUrl()))
			assert.equal(res.status, status)
			assert.equal(res.headers.get('cache-control'), null)
			assert(streams.every((s) => s.destroyed))
		}
	})

	const brokenReads = {
		'failing after data is sent': async function* () {
			yield DATA.subarray(0, 10)
			throw codeError('EIO')
		},
		'ending before the size of the blob': async function* () {},
	}
	for (const [name, read] of Object.entries(brokenReads)) {
		test(`read() ${name} breaks off the response and is reported`, async (t) => {
			const blob = { size: DATA.length, mimeType: 'image/jpeg', read }
			const onError = mock.fn()
			const server = stubServer({ getBlob: async () => blob, onError })
			const url = (await listen(t, server)) + new URL(blobUrl()).pathname
			await assert.rejects(async () => {
				const res = await fetch(url)
				await res.arrayBuffer()
			})
			assert.equal(onError.mock.callCount(), 1)
			const [err, request] = onError.mock.calls[0]!.arguments
			assert(err instanceof Error)
			assert.equal(request.url, url)
		})
	}
})

test('serves the blob', async () => {
	const res = await serverWith().fetch(new Request(blobUrl()))
	assert.equal(res.status, 200)
	assert.equal(res.headers.get('content-type'), 'image/jpeg')
	assert.equal(res.headers.get('content-length'), String(DATA.length))
	assert.equal(res.headers.get('accept-ranges'), 'bytes')
	assert.equal(res.headers.get('cache-control'), 'max-age=31536000, immutable')
	assert.equal(res.headers.get('access-control-allow-origin'), '*')
	assert.match(
		res.headers.get('access-control-expose-headers') ?? '',
		/Content-Range/,
	)
	assert.deepEqual(Buffer.from(await res.arrayBuffer()), DATA)
})

test('guesses a missing mime type from the first bytes', async () => {
	const res = await serverWith(stubBlob(PNG_DATA).blob).fetch(
		new Request(blobUrl()),
	)
	assert.equal(res.headers.get('content-type'), 'image/png')
	assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_DATA)
})

test('a missing mime type that cannot be guessed is application/octet-stream', async () => {
	for (const data of [DATA, Buffer.from('short')]) {
		const res = await serverWith(stubBlob(data).blob).fetch(
			new Request(blobUrl()),
		)
		assert.equal(res.headers.get('content-type'), 'application/octet-stream')
		assert.deepEqual(Buffer.from(await res.arrayBuffer()), data)
	}
})

// A regression here hangs rather than fails
test('an empty blob is an empty 200', { timeout: 5000 }, async () => {
	const cases = [
		[{ mimeType: 'image/jpeg' }, undefined, 'image/jpeg'],
		[{ mimeType: 'image/jpeg' }, 'bytes=0-1', 'image/jpeg'],
		[{}, undefined, 'application/octet-stream'],
	] as const
	for (const [options, range, contentType] of cases) {
		const { blob } = stubBlob(Buffer.alloc(0), options)
		const res = await serverWith(blob).fetch(
			new Request(blobUrl(), { headers: range ? { range } : {} }),
		)
		assert.equal(res.status, 200)
		assert.equal(res.headers.get('content-length'), '0')
		assert.equal(res.headers.get('content-type'), contentType)
		assert.equal((await res.arrayBuffer()).byteLength, 0)
	}
})

test('HEAD sends headers only and releases the read', async () => {
	const { blob, streams } = stubBlob(DATA, { mimeType: 'image/jpeg' })
	const res = await serverWith(blob).fetch(
		new Request(blobUrl(), { method: 'HEAD' }),
	)
	assert.equal(res.status, 200)
	assert.equal(res.headers.get('content-type'), 'image/jpeg')
	assert.equal(res.headers.get('content-length'), String(DATA.length))
	assert.equal(res.body, null)
	assert(streams.every((s) => s.destroyed))
})

describe('Range', () => {
	async function get(range: string, method = 'GET') {
		const res = await serverWith().fetch(
			new Request(blobUrl(), { method, headers: { range } }),
		)
		return { res, body: Buffer.from(await res.arrayBuffer()) }
	}

	const satisfiable = [
		// range, Content-Range, body
		['bytes=0-1', 'bytes 0-1/20', '01'],
		['bytes=5-9', 'bytes 5-9/20', '56789'],
		['bytes=15-', 'bytes 15-19/20', 'fghij'],
		['bytes=-3', 'bytes 17-19/20', 'hij'],
		['bytes=15-100', 'bytes 15-19/20', 'fghij'],
		['bytes=0-1, 1-2', 'bytes 0-2/20', '012'],
	] as const
	for (const [range, contentRange, expected] of satisfiable) {
		test(`${range} is a 206 with that part`, async () => {
			const { res, body } = await get(range)
			assert.equal(res.status, 206)
			assert.equal(res.headers.get('content-range'), contentRange)
			assert.equal(res.headers.get('content-length'), String(expected.length))
			assert.match(res.headers.get('cache-control') ?? '', /immutable/)
			assert.equal(body.toString(), expected)
		})
	}

	test('HEAD with a range', async () => {
		const { res, body } = await get('bytes=0-1', 'HEAD')
		assert.equal(res.status, 206)
		assert.equal(res.headers.get('content-range'), 'bytes 0-1/20')
		assert.equal(res.headers.get('content-length'), '2')
		assert.equal(body.length, 0)
	})

	test('a missing mime type is still guessed from the start of the blob', async () => {
		const res = await serverWith(stubBlob(PNG_DATA).blob).fetch(
			new Request(blobUrl(), { headers: { range: 'bytes=10-12' } }),
		)
		assert.equal(res.status, 206)
		assert.equal(res.headers.get('content-type'), 'image/png')
		assert.deepEqual(
			Buffer.from(await res.arrayBuffer()),
			PNG_DATA.subarray(10, 13),
		)
	})

	test('unsatisfiable range is a 416', async () => {
		const { res, body } = await get('bytes=100-200')
		assert.equal(res.status, 416)
		assert.equal(res.headers.get('content-range'), 'bytes */20')
		assert.equal(res.headers.get('content-length'), '0')
		assert.equal(res.headers.get('cache-control'), null)
		assert.equal(body.length, 0)
	})

	for (const [name, range] of [
		['a malformed range', 'pages=1-2'],
		['multiple ranges', 'bytes=0-1, 5-6'],
	] as const) {
		test(`${name} gets the whole blob`, async () => {
			const { res, body } = await get(range)
			assert.equal(res.status, 200)
			assert.equal(res.headers.get('content-range'), null)
			assert.deepEqual(body, DATA)
		})
	}
})

test('aborting a request releases the read and is not reported', async (t) => {
	const { blob, streams } = endlessBlob()
	const onError = mock.fn()
	const origin = await listen(
		t,
		stubServer({ getBlob: async () => blob, onError }),
	)

	const controller = new AbortController()
	const res = await fetch(origin + new URL(blobUrl()).pathname, {
		signal: controller.signal,
	})
	await res.body!.getReader().read()
	const [stream] = streams
	const closed = new Promise<void>((resolve) =>
		stream!.once('close', () => resolve()),
	)
	controller.abort()
	await closed
	assert(stream!.destroyed)
	assert.equal(onError.mock.callCount(), 0)
})
