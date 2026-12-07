import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { getBlobUrl, getIconUrl } from '../src/urls.ts'
import {
	DRIVE_ID,
	ICON_DOC_ID,
	PROJECT_ID,
	stubBlob,
	stubServer,
	SVG,
} from './helpers.ts'

const serverOrigin = 'http://127.0.0.1:1234'
const icons = `${serverOrigin}/icons/${PROJECT_ID}/${ICON_DOC_ID}`
const iconBase = { serverOrigin, projectId: PROJECT_ID, iconDocId: ICON_DOC_ID }

test('getBlobUrl', () => {
	const blobId = {
		driveId: DRIVE_ID,
		type: 'photo',
		variant: 'thumbnail',
		name: 'a b',
	} as const
	const expected = `${serverOrigin}/blobs/${PROJECT_ID}/${DRIVE_ID}/photo/thumbnail/a%20b`
	for (const origin of [serverOrigin, serverOrigin + '/']) {
		assert.equal(
			getBlobUrl({ serverOrigin: origin, projectId: PROJECT_ID, blobId }),
			expected,
		)
	}
})

test('getIconUrl with dp', () => {
	const cases = [
		[{ dp: 24 }, '24.png'],
		[{ dp: 24, density: 1 }, '24.png'],
		[{ dp: 24, density: 1.5 }, '24@1.5x.png'],
		[{ dp: 24, density: 3 }, '24@3x.png'],
		[{ dp: 24, density: 3, format: 'svg' }, '24.svg'],
	] as const
	for (const [params, filename] of cases) {
		assert.equal(getIconUrl({ ...iconBase, ...params }), `${icons}/${filename}`)
	}
})

test('getIconUrl with core icon options', () => {
	const cases = [
		[{ mimeType: 'image/png', size: 'small', pixelDensity: 1 }, 'small.png'],
		[{ mimeType: 'image/png', size: 'large', pixelDensity: 2 }, 'large@2x.png'],
		[{ mimeType: 'image/svg+xml', size: 'medium' }, 'medium.svg'],
	] as const
	for (const [mimeBasedOpts, filename] of cases) {
		assert.equal(
			getIconUrl({ ...iconBase, mimeBasedOpts }),
			`${icons}/${filename}`,
		)
	}
})

test('the server routes every URL getIconUrl builds', async () => {
	const server = stubServer({
		getIcon: async () => ({ blob: SVG, blobVersionId: 'v/0' }),
	})
	for (const density of [1, 1.5, 2, 3, 4] as const) {
		for (const dp of [8, 24, 128]) {
			for (const format of ['png', 'svg'] as const) {
				const url = getIconUrl({ ...iconBase, dp, density, format })
				const res = await server.fetch(new Request(url))
				assert.equal(res.status, 200, url)
			}
		}
	}
})

test('the host gets the blob id that getBlobUrl was given', async () => {
	const getBlob = mock.fn(async () => stubBlob(Buffer.from('data')).blob)
	const server = stubServer({ getBlob })
	const blobId = {
		driveId: DRIVE_ID,
		type: 'photo',
		variant: 'original',
		name: 'a b?#%é.jpg',
	} as const
	const url = getBlobUrl({ serverOrigin, projectId: PROJECT_ID, blobId })
	const res = await server.fetch(new Request(url))
	assert.equal(res.status, 200)
	assert.deepEqual(getBlob.mock.calls[0]!.arguments, [PROJECT_ID, blobId])
})
