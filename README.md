# Parcel

[Open Parcel](https://parcel-pin.fairgrouse256.chatgpt.site/) · Short link [tinyurl.com/parcelpin](https://tinyurl.com/parcelpin)

Share a file up to **5 GB** with a **six-digit PIN**. Anyone with the PIN can download the file for five days. Neither person needs an account.

## Try it

1. Choose **Send a file**, select a file, then choose **Upload and get PIN**.
2. Save the PIN before leaving the page. Give it privately to the recipient.
3. On the homepage, the recipient enters the PIN, selects **Unlock file**, then **Download file**.

An invite link is optional. It opens the right transfer and still asks for the PIN. The email draft leaves the PIN out so you can send it separately.

Use **My transfers** in the sending browser to delete a file early. Six digits can be guessed, so avoid sharing sensitive files. Parcel does not scan uploads for malware.

## How it works

Parcel uses React and TypeScript for the interface and a Cloudflare Worker for the file API. Cloudflare R2 holds file data and D1 stores transfer records.

- `app/page.tsx` handles selection, upload progress and sharing.
- `app/transfer.ts` splits each file into 8 MiB parts and retries interrupted parts.
- `app/invitation.tsx` handles PIN entry and native file downloads.
- `worker/transfers.ts` validates input, controls access, streams files and deletes expired records.
- `lib/transfer-limits.ts` contains the shared 5,000,000,000 byte limit and five-day lifetime.

## Storage and access

The homepage also accepts previously issued twelve-digit pickup PINs until their transfers expire. Older invite-only transfers still need the original link and PIN.

Guest transfers are tied to a random browser key in a Secure, HttpOnly, same-site cookie. The Worker stores only a keyed fingerprint in the owner field. A temporary in-memory key keeps uploads working if the browser blocks cookies. Clearing site data can remove access to transfer management. Guest uploads are rate-limited per network. The pickup PIN can never be used to manage or delete files.

Existing signed-in senders retain access to their own uploads through the hosting gateway’s verified identity header. Deploy behind a gateway that strips untrusted identity headers. No login is required.

- **PIN lookup** uses a salted PIN hash and a separate lookup value generated with `PICKUP_SECRET`. Keep the secret stable while transfers are active. A unique index prevents duplicate pickup PINs. If a PIN is already in use, the server generates another one.
- **Attempt limits** allow five failed homepage attempts per network address per 15 minutes. When the address is unavailable, a shared limit of 15 per minute applies. Each transfer also has a five-attempt limit in a 15-minute window.
- **Downloads** use a single-use ticket valid for up to five minutes. The server checks the file deadline again before streaming the attachment to the browser.

## Expiration

Access ends 120 hours after upload completion. Unfinished uploads expire after 24 hours. Requests to the home page and key API routes trigger a background sweep. The owner can run the Site's scheduled maintenance tool even when no one visits. The sweep deletes only expired R2 objects, abandoned multipart uploads, and their D1 records. Storage failures leave expired records for a later retry. Downloads already started and copies on recipients’ devices cannot be recalled.

## Scheduled maintenance

Use Parcel's connected tool `remove_expired_transfers` with no arguments. If the tool reports more expired records, repeat while progress is being made. Verify the result with `count_expired_transfers`. Both tools return counts only. If a tool is unavailable, POST an empty JSON object to `/api/cleanup` on the current published site and GET the same path to verify the count. This endpoint accepts no targets or deadlines. Every operation is limited to overdue transfers. A failed deletion should be retried on the next run. Do not change the site, publish a new version or access file contents as part of cleanup.

## Local checks

Use Node.js 24. The integration tests run against isolated D1 and R2 storage.

```sh
npm run install:ci
node --test tests/transfers.test.mjs
node node_modules/typescript/bin/tsc --noEmit
```

For the optional 5 GB transfer test, run `TEST_LARGE=1 node --test tests/transfers.test.mjs` with at least 6 GB of free disk space.

## Local preview

Copy `.env.example` to `.dev.vars` and set `PICKUP_SECRET` to a new random value for local use. The Vinext starter uses `npm run build` to emit the Worker configuration. Apply each migration in drizzle/ in order to the local database before previewing with `npm run dev`.

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0000_living_the_anarchist.sql
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0001_watery_norman_osborn.sql
```

The hosted build applies its migrations separately. Never commit storage data or credentials.
