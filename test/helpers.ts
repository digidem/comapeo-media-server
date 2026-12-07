import { Readable } from 'streamx'

import { IconNotFound, ProjectNotFound } from '../src/errors.ts'
import { createServer } from '../src/index.ts'
import type { MediaServerOptions, StoredBlob } from '../src/types.ts'

export const PROJECT_ID = 'yb6fj1bjdp3f61ca1tr8cxtbp5f3n9jdc1ptawjew8qu4rcy4chx'
export const DRIVE_ID =
	'0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
export const ICON_DOC_ID =
	'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210'

export const SVG = Buffer.from(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="red"/></svg>',
)

export const PNG_SIGNATURE = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
])

export const INTERNAL_ERROR_BODY = {
	status: 500,
	code: 'INTERNAL_SERVER_ERROR',
	message: 'Internal error',
}

export function blobUrl(path = 'photo/original/test.jpg') {
	return `http://localhost/blobs/${PROJECT_ID}/${DRIVE_ID}/${path}`
}

export function iconUrl(filename: string) {
	return `http://localhost/icons/${PROJECT_ID}/${ICON_DOC_ID}/${filename}`
}

export function pngSize(png: Uint8Array) {
	const header = Buffer.from(png)
	return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) }
}

/**
 * A stored blob, recording the streams `read()` returns. They are streamx
 * streams, as core's are: they behave differently from Node streams.
 * With `error`, every read fails before it yields any data.
 */
export function stubBlob(
	data: Buffer,
	{ mimeType, error }: { mimeType?: string; error?: Error } = {},
) {
	const streams: Readable[] = []
	const blob: StoredBlob = {
		size: data.length,
		mimeType,
		read({ start, length } = { start: 0, length: data.length }) {
			const stream = new Readable({
				read(cb) {
					if (error) return cb(error)
					this.push(data.subarray(start, start + length))
					this.push(null)
					cb(null)
				},
			})
			streams.push(stream)
			// streamx's types yield `unknown` from async iteration
			return stream as AsyncIterable<Uint8Array>
		},
	}
	return { blob, streams }
}

/** A blob that never ends, so only an abort or close can end its response */
export function endlessBlob() {
	const streams: Readable[] = []
	const blob: StoredBlob = {
		size: Number.MAX_SAFE_INTEGER,
		mimeType: 'video/mp4',
		read() {
			const stream = new Readable({
				read(cb) {
					this.push(Buffer.alloc(16 * 1024))
					cb(null)
				},
			})
			streams.push(stream)
			return stream as AsyncIterable<Uint8Array>
		},
	}
	return { blob, streams }
}

/** A server whose host has no projects, unless a callback is given */
export function stubServer(options: Partial<MediaServerOptions> = {}) {
	return createServer({
		getBlob: async () => {
			throw new ProjectNotFound()
		},
		getIcon: async () => {
			throw new IconNotFound()
		},
		...options,
	})
}

/** Listen on a random port, closing after the test, and return the origin */
export async function listen(
	t: { after(fn: () => Promise<void>): void },
	server: ReturnType<typeof createServer>,
) {
	const address = await server.listen()
	t.after(() => server.close())
	if (!('port' in address)) throw new Error('Expected a TCP address')
	return `http://${address.host}:${address.port}`
}

export function codeError(code: string, message = code) {
	return Object.assign(new Error(message), { code })
}

export async function errorBody(res: Response) {
	return (await res.json()) as { status: number; code: string; message: string }
}
