import assert from 'node:assert/strict'
import { describe, mock, test } from 'node:test'

import { IconNotFound } from '../src/errors.ts'
import type { MediaServerOptions } from '../src/types.ts'
import {
	codeError,
	errorBody,
	ICON_DOC_ID,
	iconUrl,
	PNG_SIGNATURE,
	pngSize,
	PROJECT_ID,
	stubServer,
	SVG,
} from './helpers.ts'

const BLOB_VERSION_ID = 'abc123/0'
const STORED_PNG = Buffer.concat([PNG_SIGNATURE, Buffer.from('stored')])
const UNRENDERABLE = Buffer.from('not an svg')

type GetIcon = MediaServerOptions['getIcon']

function svgIcon(blob = SVG) {
	return mock.fn<GetIcon>(async (_project, _icon, query) => {
		assert.equal(query.mimeType, 'image/svg+xml')
		return { blob, blobVersionId: BLOB_VERSION_ID }
	})
}

// As core's IconApi throws it
function noVariantsError() {
	return Object.assign(codeError('NO_VARIANTS_FOR_MIME_TYPE_ERROR'), {
		status: 404,
	})
}

/** An icon imported before core stored SVGs: PNG variants only */
function pngOnlyIcon() {
	return mock.fn<GetIcon>(async (_project, _icon, query) => {
		if (query.mimeType === 'image/svg+xml') throw noVariantsError()
		return { blob: STORED_PNG, blobVersionId: 'png/1' }
	})
}

function get(getIcon: GetIcon, filename: string, init?: RequestInit) {
	return stubServer({ getIcon }).fetch(new Request(iconUrl(filename), init))
}

describe('params', () => {
	const invalidRequest = {
		'invalid project id': `http://localhost/icons/invalid/${ICON_DOC_ID}/24.png`,
		'invalid icon doc id': `http://localhost/icons/${PROJECT_ID}/invalid/24.png`,
		'unsupported extension': iconUrl('medium.jpg'),
		'no extension': iconUrl('medium'),
		'no size': iconUrl('.png'),
	}
	for (const [name, url] of Object.entries(invalidRequest)) {
		test(`${name} is a 400 INVALID_REQUEST`, async () => {
			const getIcon = svgIcon()
			const res = await stubServer({ getIcon }).fetch(new Request(url))
			assert.equal(res.status, 400)
			assert.equal((await errorBody(res)).code, 'INVALID_REQUEST')
			assert.equal(getIcon.mock.callCount(), 0)
		})
	}

	const invalidSizes = [
		'7',
		'129',
		'0',
		'024',
		'+24',
		'-24',
		'24.5',
		'1e2',
		'24@',
		'24@x',
		'24@0x',
		'24@2.5x',
		'24@5x',
		'24@01x',
		'24@1.50x',
		'24@2X',
		'24x',
		'@2x',
		'huge',
		'Small',
		'small@',
		' 24',
		'24 ',
	]
	for (const size of invalidSizes) {
		test(`size ${JSON.stringify(size)} is a 400 INVALID_ICON_SIZE`, async () => {
			for (const ext of ['png', 'svg']) {
				const getIcon = svgIcon()
				const res = await get(getIcon, `${encodeURIComponent(size)}.${ext}`)
				assert.equal(res.status, 400)
				const body = await errorBody(res)
				assert.equal(body.code, 'INVALID_ICON_SIZE')
				assert.equal(body.status, 400)
				assert.equal(getIcon.mock.callCount(), 0)
			}
		})
	}
})

describe('svg', () => {
	test('serves the stored svg whatever the size', async () => {
		for (const size of ['medium', '24@2x']) {
			const getIcon = svgIcon()
			const res = await get(getIcon, `${size}.svg`)
			assert.equal(res.status, 200)
			assert.equal(res.headers.get('content-type'), 'image/svg+xml')
			assert.equal(res.headers.get('content-length'), String(SVG.length))
			assert.equal(res.headers.get('etag'), `"${BLOB_VERSION_ID}"`)
			assert.equal(res.headers.get('cache-control'), 'no-cache')
			assert.deepEqual(Buffer.from(await res.arrayBuffer()), SVG)
			assert.deepEqual(getIcon.mock.calls[0]!.arguments, [
				PROJECT_ID,
				ICON_DOC_ID,
				{ mimeType: 'image/svg+xml' },
			])
		}
	})

	test('matching If-None-Match is a 304', async () => {
		const res = await get(svgIcon(), 'medium.svg', {
			headers: { 'if-none-match': `"${BLOB_VERSION_ID}"` },
		})
		assert.equal(res.status, 304)
		assert.equal(res.headers.get('etag'), `"${BLOB_VERSION_ID}"`)
		assert.equal(res.body, null)
	})

	test('an icon with only pngs is the host error, without a png lookup', async () => {
		const getIcon = pngOnlyIcon()
		const res = await get(getIcon, 'medium.svg')
		assert.equal(res.status, 404)
		assert.equal((await errorBody(res)).code, 'NO_VARIANTS_FOR_MIME_TYPE_ERROR')
		assert.equal(getIcon.mock.callCount(), 1)
	})
})

describe('png', () => {
	const widths = [
		['8', 8],
		['24', 24],
		['128', 128],
		['24@1x', 24],
		['24@1.5x', 36],
		['25@1.5x', 38],
		['24@2x', 48],
		['24@3x', 72],
		['24@4x', 96],
		['128@4x', 512],
		['small', 16],
		['medium', 24],
		['large', 32],
		['small@2x', 32],
		['medium@1.5x', 36],
		['large@3x', 96],
	] as const
	for (const [size, width] of widths) {
		test(`${size}.png renders ${width}px wide`, async () => {
			const res = await get(svgIcon(), `${size}.png`)
			assert.equal(res.status, 200)
			assert.equal(res.headers.get('content-type'), 'image/png')
			assert.equal(res.headers.get('etag'), `"${BLOB_VERSION_ID}-${width}"`)
			assert.equal(res.headers.get('cache-control'), 'no-cache')
			const png = Buffer.from(await res.arrayBuffer())
			assert.deepEqual(png.subarray(0, 8), PNG_SIGNATURE)
			assert.deepEqual(pngSize(png), { width, height: width })
			assert.equal(res.headers.get('content-length'), String(png.length))
		})
	}

	test('a tall svg is rendered no more than 512px high', async () => {
		const tall = Buffer.from(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 10000"><rect width="100" height="10000"/></svg>',
		)
		const res = await get(svgIcon(tall), '128@4x.png')
		assert.equal(res.status, 200)
		const { width, height } = pngSize(Buffer.from(await res.arrayBuffer()))
		assert.equal(height, 512)
		assert(width < 512)
	})

	test('matching If-None-Match is a 304 without rendering', async () => {
		for (const ifNoneMatch of [
			`"${BLOB_VERSION_ID}-48"`,
			`W/"${BLOB_VERSION_ID}-48"`,
			`"other", "${BLOB_VERSION_ID}-48"`,
			'*',
		]) {
			// A render of this would be a 500
			const res = await get(svgIcon(UNRENDERABLE), '24@2x.png', {
				headers: { 'if-none-match': ifNoneMatch },
			})
			assert.equal(res.status, 304, ifNoneMatch)
			assert.equal(res.headers.get('etag'), `"${BLOB_VERSION_ID}-48"`)
			assert.equal(res.headers.get('cache-control'), 'no-cache')
			assert.equal(res.body, null)
		}
	})

	test('If-None-Match for another width renders', async () => {
		const res = await get(svgIcon(), '24@2x.png', {
			headers: { 'if-none-match': `"${BLOB_VERSION_ID}-24"` },
		})
		assert.equal(res.status, 200)
		assert.equal(pngSize(new Uint8Array(await res.arrayBuffer())).width, 48)
	})

	test('an svg that cannot be rendered is a 500 RENDER_FAILED', async () => {
		const onError = mock.fn()
		const server = stubServer({ getIcon: svgIcon(UNRENDERABLE), onError })
		const res = await server.fetch(new Request(iconUrl('24.png')))
		assert.equal(res.status, 500)
		assert.deepEqual(await res.json(), {
			status: 500,
			code: 'RENDER_FAILED',
			message: 'Failed to render icon',
		})
		const [err] = onError.mock.calls[0]!.arguments
		assert.equal(err.code, 'RENDER_FAILED')
		assert(err.cause instanceof Error)
	})

	describe('without an svg variant', () => {
		test('serves the nearest stored png as it is', async () => {
			const res = await get(pngOnlyIcon(), '24.png')
			assert.equal(res.status, 200)
			assert.equal(res.headers.get('content-type'), 'image/png')
			assert.equal(res.headers.get('etag'), '"png/1"')
			assert.equal(res.headers.get('cache-control'), 'no-cache')
			assert.deepEqual(Buffer.from(await res.arrayBuffer()), STORED_PNG)
		})

		const nearest = [
			['8', 'small', 1],
			['20', 'small', 1],
			['21', 'medium', 1],
			['28', 'medium', 1],
			['29', 'large', 1],
			['128', 'large', 1],
			['24@1.5x', 'medium', 2],
			['24@2x', 'medium', 2],
			['24@3x', 'medium', 3],
			['24@4x', 'medium', 3],
		] as const
		for (const [requested, size, pixelDensity] of nearest) {
			test(`${requested}.png asks the host for ${size}@${pixelDensity}x`, async () => {
				const getIcon = pngOnlyIcon()
				await get(getIcon, `${requested}.png`)
				assert.deepEqual(
					getIcon.mock.calls.map((call) => call.arguments[2]),
					[
						{ mimeType: 'image/svg+xml' },
						{ mimeType: 'image/png', size, pixelDensity },
					],
				)
			})
		}

		test('matching If-None-Match is a 304', async () => {
			const res = await get(pngOnlyIcon(), '24.png', {
				headers: { 'if-none-match': '"png/1"' },
			})
			assert.equal(res.status, 304)
		})

		test('an icon with no png either is the host error', async () => {
			const res = await get(() => Promise.reject(noVariantsError()), '24.png')
			assert.equal(res.status, 404)
			assert.equal(
				(await errorBody(res)).code,
				'NO_VARIANTS_FOR_MIME_TYPE_ERROR',
			)
		})
	})
})

const headCases = [
	['a rendered png', svgIcon, '24@2x.png'],
	['an svg', svgIcon, '24.svg'],
	['a stored png', pngOnlyIcon, '24.png'],
] as const
for (const [name, icon, filename] of headCases) {
	test(`HEAD for ${name} sends the headers of a GET without a body`, async () => {
		const expected = await get(icon(), filename)
		const res = await get(icon(), filename, { method: 'HEAD' })
		assert.equal(res.status, 200)
		assert.deepEqual([...res.headers], [...expected.headers])
		assert(Number(res.headers.get('content-length')) > 0)
		assert.equal(res.body, null)
	})
}

test('a missing icon is a 404 ICON_NOT_FOUND, without a png lookup', async () => {
	for (const filename of ['24.svg', '24.png']) {
		const getIcon = mock.fn(() => Promise.reject(new IconNotFound()))
		const res = await get(getIcon, filename)
		assert.equal(res.status, 404)
		assert.equal((await errorBody(res)).code, 'ICON_NOT_FOUND')
		assert.equal(getIcon.mock.callCount(), 1)
	}
})
