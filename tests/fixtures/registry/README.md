# Pretend registry

302 Studios has no client studio registered (no client's data in a public repo). A check that reads an
empty registry reads nothing, so until the first real `studios/<slug>.json` exists the validators and
tests read THIS registry: invented studios on `*.fixture.example.test`, no real name, key, email or
client content. Wiring: `scripts/studio.mjs` `registryRootOf` (validators), `tests/helpers/registry.ts` (tests).

- `studios/*.json`: seven pretend studios (host-accounts and client, one with Clipping, one host-first).
- `pins.json`: what validator `host-keys-host-only` pins for these pretend host studios.
- Never edit it to make a failing test pass; a real studio is added to `studios/`, not here.
