import { cors, Router, type IRequestStrict } from 'itty-router'

import { NotFound } from '../errors.ts'
import { errorResponse } from '../lib/error-response.ts'
import type { MediaServerOptions } from '../types.ts'
import { BLOB_ROUTE, blobHandler, withBlobParams } from './blobs.ts'
import { ICON_ROUTE, iconHandler, withIconParams } from './icons.ts'

const EXPOSE_HEADERS = 'Content-Range, Content-Length, Accept-Ranges, ETag'

const { preflight } = cors({
	origin: '*',
	allowMethods: ['GET', 'HEAD', 'OPTIONS'],
	allowHeaders: ['Range', 'If-None-Match'],
})

// itty-router's corsify does not expose headers on the actual response
function corsify(response: Response) {
	response.headers.set('access-control-allow-origin', '*')
	response.headers.set('access-control-expose-headers', EXPOSE_HEADERS)
}

export function RootRouter(options: MediaServerOptions) {
	const blob = blobHandler(options)
	const icon = iconHandler(options)

	return Router<IRequestStrict>({
		before: [preflight],
		catch: (err, request) => {
			const response = errorResponse(err)
			if (response.status >= 500) options.onError?.(err, request)
			return response
		},
		finally: [(response) => response ?? errorResponse(new NotFound()), corsify],
	})
		.get(BLOB_ROUTE, withBlobParams, blob)
		.head(BLOB_ROUTE, withBlobParams, blob)
		.get(ICON_ROUTE, withIconParams, icon)
		.head(ICON_ROUTE, withIconParams, icon)
}
