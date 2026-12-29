# HinaCode relay service

A Cloudflare Worker at `relay.hinacode.app`. It links machines to Clerk accounts with a device-code flow and creates one Cloudflare named tunnel per linked machine. The machine runs `cloudflared` with the connector token it gets back. The service never carries a frame. The design is in `docs/features/2026-10-24-relay.md` and `docs/adr/0020-cloudflare-tunnel-as-the-relay.md`.

`src/app.ts` holds the handlers. `src/index.ts` wires them to Clerk (`src/clerk.ts`), `fetch` and the clock. `GET /link` serves the approval page from `src/page.ts`, with no build step. Its Deny button calls `DELETE /v1/links/:userCode`, which marks the link denied, so the machine's next claim gets 403 and stops waiting. `expiresAt` and `createdAt` are milliseconds since the epoch.

A linked machine publishes `{ hosts, port, key }` with `PUT /v1/host/pairing`: its addresses, its port and its X25519 public key, never a token. `GET /v1/machines` hands an account's devices every machine that published one and is shown, so they can add it without scanning and pin its key. The relay refuses a pairing that still carries a token, from a machine that runs an older HinaCode, so D1 holds nothing that grants access to a machine (`docs/features/2026-11-25-relay-e2ee.md`). The desktop's **Show on my devices** switch calls `PATCH /v1/hosts/:id` with `{ enabled }`; a hidden machine's pairing never leaves the relay, and its tunnel keeps running. The design is in `docs/features/2026-10-24-relay-machines.md`.

A signed-in device registers its X25519 public key with `PUT /v1/device/key`. A new sign-in on the same install that registers a key another device of the same account holds signs that earlier sign-in out, so a removed key cannot come back through a forgotten credential. Another account cannot take it. A linked machine reads its owner's keyed devices with `GET /v1/host/devices` and admits them without an approval code, and **Remove** on the machine calls `DELETE /v1/host/devices/:key`, which signs that device out of the relay. The design is in `docs/features/2026-12-03-relay-sign-in-admits-a-device.md`.

The web app at `code.hinacode.app` calls the owner routes from the browser, as a signed-in desktop does. `WEB_ORIGINS` lists the origins allowed to call `/v1/*` with CORS, separated by commas.

## One-time setup

1. Create the database with `pnpm exec wrangler d1 create hinacode-relay`. Put its id in `database_id` in `wrangler.jsonc`, then run `pnpm db:migrate`.
2. Pick a zone on Cloudflare for the tunnel hostnames. Set `TUNNEL_ZONE_NAME` to the zone's name and `TUNNEL_ZONE_ID` to its id. Production uses `hinacode.app`, so each machine is served at `<host id>.hinacode.app`; see [Tunnel hostnames](#tunnel-hostnames) for what that does and does not isolate.
3. Set `CLOUDFLARE_ACCOUNT_ID` to the account that owns the zone and the tunnels.
4. Create an API token with two permissions: Account, Cloudflare Tunnel, Edit, and Zone, DNS, Edit on the tunnel zone. Store it with `pnpm exec wrangler secret put CLOUDFLARE_API_TOKEN`.
5. Create a Clerk application with Google and GitHub sign-in. Store its keys with `pnpm exec wrangler secret put CLERK_PUBLISHABLE_KEY` and `pnpm exec wrangler secret put CLERK_SECRET_KEY`. A production instance needs its own Google and GitHub OAuth credentials and DNS records, both set in the Clerk dashboard.
6. Create the bucket for shared artifacts with `pnpm exec wrangler r2 bucket create hinacode-shares`. Set `SHARE_ORIGIN` to the origin of the second route in `wrangler.jsonc`.

The link page signs in through Clerk. The desktop and phone apps open `GET /sign-in`, which redirects back to them with a code they exchange, with their PKCE verifier, for a credential of their own (`docs/features/2026-11-06-sign-in-redirect.md`). The web app signs in with Clerk on its own page and trades the session for a credential with `POST /v1/devices`. D1 keeps only the credential's hash. **Sign out all devices** on the page ends every credential on the account.

The variables live in `vars` in `wrangler.jsonc`. The secrets never go in the config. `secrets.required` only names them, so `wrangler types` and `wrangler dev` know about them.

## Shared artifacts

A signed-in desktop publishes a static copy of an artifact with `PUT /v1/shares/:artifactId`, reads its link with `GET`, and revokes it with `DELETE`. One artifact of one account has at most one link, and publishing again replaces the files behind the same URL. The files live in R2 under `<share id>/<revision>/`, and D1 holds which revision is current, so a visitor sees the old copy or the new one, never a mix. Revoking deletes the row and the files, and publishing after that makes a new URL.

Anyone with `SHARE_ORIGIN/s/<share id>/` can open the copy. The id is 16 random bytes and is the only secret. The Worker serves shares only on `SHARE_ORIGIN` and serves nothing else there, so an artifact never runs on the host that serves sign-in. Every file goes out with `Content-Security-Policy: sandbox allow-scripts`: the page runs in an opaque origin, so it cannot read or set cookies for `.hinacode.app`, which the next section depends on.

The Worker adds the Open Graph and Twitter tags to the entry page when it serves it (`src/share-page.ts`), because crawlers run no JavaScript. That way a link published before the tags existed has them too. The upload may carry `cover`, a base64 JPEG of at most 512 KiB. It is stored next to the revision's files as `cover-<revision>.jpg`, so publishing again changes its URL and revoking deletes it, and the entry's R2 metadata names it. A missing or invalid cover never fails the upload: the page falls back to `https://hinacode.app/og.png`, which `site/public/og.png` deploys. An author's own absolute https `og:image` wins over both.

## Tunnel hostnames

Whoever links a machine controls every response served from its hostname. With the tunnels in `hinacode.app`, that hostname is a separate origin on the same site as `code.hinacode.app`, and `relay.hinacode.app`.

- The separate origin protects the product's pages. A machine's page cannot read their DOM or storage, and it cannot call the relay as the user: every relay route takes a bearer token, never a cookie (`src/clerk.ts`).
- Sharing the site protects nothing about cookies. A machine's page can set or overwrite cookies for `.hinacode.app`, so it can overwrite a sign-in cookie a product page sets there and sign the visitor out or break sign-in. Browsers also treat its requests to those hosts as same-site, so `SameSite` cookies do not stop them.
- Do not add a cookie-authenticated route on any `hinacode.app` host while tunnels share the zone. To close the gap, move `TUNNEL_ZONE_NAME` and `TUNNEL_ZONE_ID` to a separate registrable domain. Each machine moves to the new zone the next time it calls `PUT /v1/tunnel`. Its old CNAME stays in `hinacode.app` until someone deletes it.

## Local development

1. Copy `.env.example` at the repository root to `.env` and fill it in. Sign-in and linking work without a Cloudflare token. Creating a tunnel needs a real one.
2. Run `pnpm exec wrangler d1 migrations apply DB --local` once.
3. Run `pnpm dev`. The service listens on `http://localhost:8787`. Point HinaCode at it with `HINACODE_RELAY_URL=http://localhost:8787`.

`wrangler dev` hands the Worker every request under one host, so a local relay serves either the API or shared artifacts. To view a share locally, run a second `wrangler dev --local-upstream share.local --port 8788` with `--var SHARE_ORIGIN:http://share.local` against the same `--persist-to` directory.

`pnpm test` runs the handlers against real D1 in workerd, with a fake Cloudflare API and a fake session. `pnpm check` regenerates `worker-configuration.d.ts` and type-checks.

## Deploy

Run `pnpm db:migrate` when `migrations/` changed, then `pnpm deploy`. The first deploy with shares needs the `hinacode-shares` bucket from step 6 of the setup. Machines linked before Clerk belong to the user id `owner`. To keep them, sign in once and run `pnpm exec wrangler d1 execute DB --remote --command "UPDATE host SET user_id = '<clerk user id>' WHERE user_id = 'owner'"`. Then choose Login on each desktop and phone. `pnpm deploy:dry-run` builds the Worker without uploading it, as CI does.
