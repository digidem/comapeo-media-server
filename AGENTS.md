# AGENTS.md

`@comapeo/media-server` serves CoMapeo project blobs and category icons over HTTP, rendering icon SVGs to PNG. It is an unpublished prototype: core still serves both from its own Fastify plugins, and [#1](https://github.com/digidem/comapeo-media-server/issues/1) is the plan for moving the apps onto this package.

## Commands

- `npm test` runs the type check, ESLint, knip and the tests. Run it before committing; `npm run format` fixes formatting.
- `node --test test/<file>.test.ts` runs one test file.
- `npm run coverage` reports any line or branch the tests miss. Keep the lines and branches of `src/` fully covered.
- `npm run check:pkg` checks the packed tarball. Run it after changing `exports` or `files` in `package.json`, or `tsconfig.build.json`.
- `npm run fixtures:renders` regenerates `test/fixtures/renders/` after a change to rendering. Run it on macOS, which the committed renders come from.

## Rules

- Node runs `src/` and `test/` directly by stripping types, so write erasable TypeScript only (no enums, namespaces or parameter properties) and give relative imports their `.ts` extension. The build rewrites them to `.js`.
- ESM with named exports only.
- `src/urls.ts` is imported by browser and React Native code. It may import types, and nothing from Node.
- `src/` stays free of `@comapeo/core`, so hosts without core can use the server; the types core shares are declared structurally in `src/types.ts`. Only tests import core, and `test/e2e.test.ts` reaches into its internals until core exports accessors for them (step 1 of #1).
- Errors are custom-error-creator classes in `src/errors.ts`. Routes throw them, and `src/routes/root.ts` turns anything thrown into a `{ status, code, message }` response: an error with a 4xx or 5xx `status` and a `code` is passed through, and anything else is a generic 500 so host details stay out of responses.
- Route params arrive after the WHATWG URL parser has removed dot segments and before percent-decoding, which `withParams` does. Validate the decoded value.
- Test behaviour through `server.fetch()`, or over HTTP with `listen()` when the connection matters (aborts, close, sockets). Each behaviour has one test, in the file for its route; `test/helpers.ts` has the host stubs.
- The README documents the routes, options and error codes, and [docs/differences-from-core.md](./docs/differences-from-core.md) lists what differs from core's own blob and icon plugins. Update both with any change to a response.
- Every change that users of the package would notice gets a changeset (`npx changeset`). Leave `changeset version` to the release workflow.
- Commit and pull request titles follow Conventional Commits, with `!` for breaking changes.

## Settled decisions

These were weighed during the initial design. Reopen one deliberately, as its own change, and leave them alone in other changes.

- `@comapeo/resvg` is imported statically with no wasm fallback, so a missing binding fails at startup. A fallback around 200 times slower would hide packaging mistakes.
- No render cache. A render costs about 0.3ms and clients cache by URL. PNG responses carry `ETag: "<blobVersionId>-<width>"` and `Cache-Control: no-cache`, and a matching `If-None-Match` gets a 304 before any render. If a low-end phone ever shows renders matter, a cache keyed on blob version id and width wraps `renderPng` and nothing else.
- Icon sizes are density-independent pixels (8 to 128) with an optional `@1x`, `@1.5x`, `@2x`, `@3x` or `@4x`, matching MapLibre and React Native. `small`, `medium` and `large` are aliases for 16, 24 and 32. Those limits keep the rendered width to 512 at most, and the renderer caps the height at 512. The grammar rejects leading zeros and signs, which would only add URLs for the same image.
- Blob responses are cacheable for a year and `immutable`, with no `ETag`. Core writes each blob once under a random name, and error responses carry no caching headers, so a blob that has not synced yet is fetched again. A host whose blobs can change would need a version id on `StoredBlob` for an `ETag`.
- The PNG route asks the host for the SVG first. On `NO_VARIANTS_FOR_MIME_TYPE_ERROR` it serves the nearest stored PNG unscaled, for projects imported before core stored SVGs. `<text>` renders nothing because `@comapeo/resvg` has no text support; rejecting text belongs in comapeocat's writer and core's import.
