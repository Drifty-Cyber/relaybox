# Relaybox

Relaybox receives webhooks from Stripe, Paystack and GitHub, checks they are genuine, saves them, and passes them on to your own servers, trying again if your server is down.

## Contents

1. [What is a webhook?](#what-is-a-webhook)
2. [What problem Relaybox solves](#what-problem-relaybox-solves)
3. [What you can do with it](#what-you-can-do-with-it)
4. [How it works: the life of one event](#how-it-works-the-life-of-one-event)
5. [Words you will meet](#words-you-will-meet)
6. [What you need first](#what-you-need-first)
7. [Run it on your computer](#run-it-on-your-computer)
8. [Try it](#try-it)
9. [For your receiver: checking a delivery](#for-your-receiver-checking-a-delivery)
10. [Settings](#settings)
11. [Commands](#commands)
12. [Tests](#tests)
13. [What is in each folder](#what-is-in-each-folder)
14. [The API](#the-api)
15. [Security](#security)
16. [Putting it online](#putting-it-online)
17. [Troubleshooting](#troubleshooting)
18. [What it does not do yet](#what-it-does-not-do-yet)
19. [Licence](#licence)

## What is a webhook?

Programs often need to tell each other that something happened.

Imagine you sell things online and a payment company takes the money for you. How does your shop learn that a customer paid? It could ask the payment company every few seconds, "Has anyone paid yet?". That is wasteful and slow.

A **webhook** turns this around. You give the payment company a web address that belongs to you. When a payment happens, the company sends a message to that address. It is like leaving your phone number with a shop so they can call you when your parcel arrives, instead of you calling them all day.

Technically, a webhook is an ordinary web request (an HTTP `POST`) sent by one program to another. The message inside is usually text in a format called JSON, for example:

```json
{ "id": "evt_demo_1", "type": "charge.succeeded" }
```

The company sending it is called the **provider**. Each such message is called an **event**.

## What problem Relaybox solves

Webhooks can go wrong in quiet ways:

- Your server is restarting at the moment the message arrives, so it is lost or delayed.
- The same message arrives twice, and you ship the order twice.
- A stranger sends a fake "payment succeeded" message to your address.
- You fix a bug and want the old messages sent to you again.

Relaybox stands in the middle, like a careful mailroom. The provider delivers to Relaybox. The mailroom checks the sender's seal, writes the letter into a register, signs the receipt, and only then carries a copy to your desk. If you are out, it comes back later.

## What you can do with it

- Create a **source** for Stripe, Paystack or GitHub. Each source gets its own secret web address.
- Add up to 20 **destinations** per source: the addresses where you want the messages sent.
- Send each destination only some event types, for example `invoice.paid` or `invoice.*`.
- Browse every event received, with its full text and the headers Relaybox keeps.
- See every delivery attempt: time, result, status code and the start of the reply.
- **Replay** an event, which means sending it again.
- Retry a delivery that gave up (a **dead letter**).
- Pause a destination, change its signing secret, or reset it after failures.
- Do all of this in the web dashboard or through a JSON API.

![The events list in the dashboard, with made-up data](public/screenshots/events-desktop.png)

## How it works: the life of one event

Relaybox is a single Next.js app. The dashboard, the API, the receiving address and the delivery code are all in it. Its memory is a PostgreSQL database.

```mermaid
flowchart TD
    P[Provider: Stripe, Paystack or GitHub] -->|POST /api/ingest/token| V{Signature genuine?}
    V -->|No| R[401, counted, body not stored]
    V -->|Yes| S[(Save event and pending deliveries)]
    S --> A[Reply 200 to the provider]
    A --> D[Try each delivery at once]
    D -->|2xx reply| OK[delivered]
    D -->|Failure| W[pending, wait, try again later]
    W -->|Pump picks it up| D
    D -->|No attempts left| X[dead letter]
    X -->|You press Retry| D
```

### 1. Received

The provider sends its message to your source's address, which ends in `/api/ingest/` plus a random 40 character token. Relaybox first applies rate limits, then reads the message. The limit on size is 1 MiB (about one million bytes).

### 2. Checked

The provider and you share a **signing secret**. The provider uses it to calculate a fingerprint of the message and sends that fingerprint along. Relaybox calculates the same fingerprint over the exact bytes received. If they differ, the message is fake or damaged.

| Provider | Header checked | How |
|---|---|---|
| Stripe | `Stripe-Signature` | HMAC-SHA256 of the timestamp and body. The timestamp must be within 300 seconds of now |
| Paystack | `x-paystack-signature` | HMAC-SHA512 of the body |
| GitHub | `X-Hub-Signature-256` | HMAC-SHA256 of the body |

A failed check gets a `401` reply. Relaybox counts it (the "Rejected" column) and stores nothing from the message.

### 3. Stored, then acknowledged

In one database transaction (all or nothing), Relaybox saves the event and creates one `pending` delivery for each enabled destination that wants this event type. Only after that does it reply `200`:

```json
{ "received": true, "event_id": "...", "duplicate": false }
```

So if the provider was told "got it", the event really is saved.

If the same event arrives again, the reply says `"duplicate": true` and nothing new is created. How "the same" is decided:

- **Stripe:** the event's `id`.
- **GitHub:** the `X-GitHub-Delivery` header.
- **Paystack:** it sends no event ID, so only an identical copy, byte for byte, counts as the same.

### 4. Delivered

Right after replying, the same running app tries the new deliveries. For each one it:

1. Takes a **lease**, a temporary "this one is mine" note, so two workers do not send it at the same moment.
2. Waits its turn if the destination is paused, failing repeatedly, or over its per-minute limit. Waiting does not use up an attempt.
3. Checks the destination address is safe to call (see [Security](#security)).
4. Sends a `POST` with the original body and Relaybox's own signature.
5. Writes down the result.

Any `2xx` reply means success. Anything else is a failure, including redirects, which are not followed. A destination has 10 seconds to answer by default.

### 5. Retried

A failed delivery goes back to `pending`. Each wait is a random number of seconds, up to a ceiling that doubles every time (10, 20, 40 and so on, at most one hour). The randomness stops many retries landing at the same instant.

After 5 failures in a row the destination's **circuit** opens: Relaybox stops calling it for 30 seconds. It then tries a single delivery. If that works, normal sending resumes. If not, the pause doubles, up to 30 minutes.

### 6. Who does the retrying?

The retry is only a row in the database with a "not before" time. Something has to come and look. That something is called the **pump**, an address (`POST /api/internal/pump`) that finds everything due and sends it. It also picks up deliveries whose worker died half way.

| Where | First attempt | Retries |
|---|---|---|
| Your computer (`npm run dev`) | The dev server itself, right after the event arrives | **Nothing runs on a timer.** You call the pump by hand |
| Hosted, default setup | The app itself, right after the event arrives | A GitHub Actions schedule calls the pump every 15 minutes |
| Hosted, Supabase alternative | Same | Supabase Cron calls the pump every minute |

There is no separate worker program and no queue server to start.

### 7. Dead letters, retry and replay

A delivery gets 8 attempts by default. When all fail it becomes `dead` and appears under **Dead letters**.

- **Retry** gives that one dead delivery a fresh set of attempts.
- **Replay** creates new deliveries for a stored event, to the destinations you tick. Each replay request carries an `Idempotency-Key`, so a double click does not send it twice.

## Words you will meet

| Word | Meaning |
|---|---|
| API | A way for programs to talk to an app, using web addresses |
| JSON | A simple text format for data |
| Endpoint | One web address that accepts requests |
| Header | A label sent along with a request, such as a signature |
| Provider | Who sends the webhook: Stripe, Paystack or GitHub |
| Source | Your setup in Relaybox for one provider |
| Destination | Where Relaybox forwards events |
| Receiver | The program at a destination that accepts deliveries |
| Signature, HMAC | A fingerprint made from a message and a shared secret. HMAC is the usual method |
| Idempotent | Safe to do twice: the second time changes nothing |
| Database, PostgreSQL | Where the data is kept. PostgreSQL (or "Postgres") is the database program |
| Migration | A script that creates or changes database tables |
| Schema | A named folder of tables inside a database |
| Environment variable | A setting given to a program from outside its code |
| Terminal | A window where you type commands. On Windows, use PowerShell |

## What you need first

| Tool | Why | Check it is installed | Version |
|---|---|---|---|
| Git | To download the code | `git --version` | Any recent one |
| Node.js (includes npm) | Runs the app and installs its parts | `node -v` and `npm -v` | 24 (used by CI and the Dockerfile) |
| PostgreSQL | The database | See below | 15 or later (CI uses 17) |

Get them from [git-scm.com](https://git-scm.com/downloads), [nodejs.org](https://nodejs.org/) and [postgresql.org/download](https://www.postgresql.org/download/).

When the PostgreSQL installer asks you to choose a password for the `postgres` user, **write it down**. Keep the default port, `5432`.

To check PostgreSQL is running on Windows:

```powershell
Get-Service postgresql*
```

You should see a service whose status is `Running`. Close and reopen PowerShell after installing anything, so it can find the new programs.

## Run it on your computer

All commands go in PowerShell. You will use **up to three terminal windows**:

- **Terminal A** runs the app. Leave it open.
- **Terminal B** runs a small test receiver. Leave it open.
- **Terminal C** is for sending test messages.

### 1. Download the code (Terminal A)

```powershell
git clone https://github.com/Drifty-Cyber/relaybox.git
```

This copies the project into a new folder called `relaybox`. If Git asks you to sign in, use an account that has access.

### 2. Go into the folder

```powershell
cd relaybox
```

Every later command is run from this folder.

### 3. Install the parts the app needs

```powershell
npm install
```

This downloads the libraries into `node_modules`. It takes a little while and ends with a summary of added packages.

### 4. Create the database

```powershell
& "C:\Program Files\PostgreSQL\17\bin\createdb.exe" -h 127.0.0.1 -U postgres relaybox_next
```

This creates an empty database named `relaybox_next`. Change `17` if you installed another version. Type your postgres password when asked. No message means it worked.

On macOS or Linux: `createdb -h 127.0.0.1 -U postgres relaybox_next`

### 5. Create your settings file

```powershell
Copy-Item .env.example .env.local
```

`.env.local` holds your private settings. Git ignores it, so it is not uploaded.

On macOS or Linux: `cp .env.example .env.local`

### 6. Make two secrets

The first one encrypts the signing secrets stored in the database:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

The second one is the password for the pump:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Each prints one line of random characters. You will copy them into the file in the next step.

### 7. Fill in the settings file

```powershell
notepad .env.local
```

Change these lines, then save and close:

```
DATABASE_URL=postgres://postgres:YOUR_PASSWORD@127.0.0.1:5432/relaybox_next
RELAYBOX_ENCRYPTION_KEY=PASTE_THE_FIRST_SECRET
RELAYBOX_CRON_SECRET=PASTE_THE_SECOND_SECRET
RELAYBOX_ALLOW_HTTP=true
RELAYBOX_SSRF_ALLOW_PRIVATE=true
```

- Replace `YOUR_PASSWORD` with your postgres password. If it contains symbols such as `@`, `#`, `/` or `:`, they must be URL encoded (`@` becomes `%40`, `#` becomes `%23`).
- The last two lines let Relaybox send to a receiver on your own computer. Production ignores them.

Leave the other lines as they are.

### 8. Create the tables

```powershell
npm run db:migrate
```

This reads `.env.local` and builds the tables. You should see:

```
applied 0001_init.sql
schema "relaybox" is up to date
```

### 9. Start the app

```powershell
npm run dev
```

Leave this running. Open <http://localhost:3101> in your browser. You should see the Relaybox landing page. Press `Ctrl+C` in the terminal when you want to stop it.

There is no demo data to load. You create your own in the next section.

## Try it

This tour creates a source, sends it a signed message and watches it arrive.

### 1. Make an account

Open <http://localhost:3101/register>. Enter a name, any email address in a valid shape (no email is sent), and a password of at least 10 characters.

### 2. Create a source

On the **Sources** page fill in:

- Name: `Demo`
- Provider: `stripe`
- Signing secret: `whsec_local_demo_secret` (a made-up value for this tour only)

Press **Create source**. Copy its **Ingest URL**.

### 3. Add a destination

Click the source name. Under **New destination** enter:

- Name: `My receiver`
- URL: `http://127.0.0.1:8443/hook`

Press **Create destination**. A signing secret starting with `rbx_` appears. **Copy it now.** It is shown only once.

### 4. Start the test receiver (Terminal B)

Open a new PowerShell window, go into the `relaybox` folder, and run this with your copied secret:

```powershell
$env:RELAYBOX_SECRET = "PASTE_THE_rbx_SECRET"
node scripts/receiver.mjs
```

You should see `receiver listening on http://127.0.0.1:8443`. This pretends to be your own server.

On macOS or Linux: `RELAYBOX_SECRET=PASTE_THE_rbx_SECRET node scripts/receiver.mjs`

### 5. Send a signed event (Terminal C)

Here you play the part of Stripe. Open another PowerShell window. Paste your ingest URL into the first line, then run the whole block:

```powershell
$url = "PASTE_THE_INGEST_URL"
$body = '{"id":"evt_demo_1","type":"charge.succeeded"}'
$time = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$hmac = New-Object System.Security.Cryptography.HMACSHA256
$hmac.Key = [Text.Encoding]::UTF8.GetBytes("whsec_local_demo_secret")
$hash = $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("$time.$body"))
$sig = [BitConverter]::ToString($hash).Replace("-", "").ToLower()
Invoke-RestMethod -Method Post -Uri $url -ContentType "application/json" -Headers @{ "Stripe-Signature" = "t=$time,v1=$sig" } -Body $body
```

You should see:

- Terminal C: `received` is `True`, `duplicate` is `False`.
- Terminal B: a line containing `"signature_valid":true`.
- The dashboard, under **Events**: your event with `delivered 1`.

On macOS or Linux:

```bash
URL=PASTE_THE_INGEST_URL
BODY='{"id":"evt_demo_1","type":"charge.succeeded"}'
T=$(date +%s)
SIG=$(printf '%s' "$T.$BODY" | openssl dgst -sha256 -hmac whsec_local_demo_secret | sed 's/^.* //')
curl -X POST "$URL" -H 'Content-Type: application/json' -H "Stripe-Signature: t=$T,v1=$SIG" --data-binary "$BODY"
```

### 6. See duplicate protection

Run the same block again. This time `duplicate` is `True` and the receiver logs nothing new.

### 7. Replay it

Open the event under **Events**, leave your destination ticked and press **Replay event**. The receiver logs another line, with `"kind":"replay"`.

### 8. Watch a failure become a dead letter

1. Add a second destination with URL `http://127.0.0.1:8443/hook?fail`, and set **Max attempts** to `2`. Copy its secret.
2. In Terminal B press `Ctrl+C`, then start the receiver with both secrets, separated by a comma:

   ```powershell
   $env:RELAYBOX_SECRET = "FIRST_rbx_SECRET,SECOND_rbx_SECRET"
   node scripts/receiver.mjs
   ```

3. In Terminal C change `evt_demo_1` to `evt_demo_2` in the `$body` line, and run the block again. The `?fail` destination answers with error 500, so its delivery stays `pending`.
4. Wait about 15 seconds, then run the pump yourself, using your cron secret from `.env.local`:

   ```powershell
   Invoke-RestMethod -Method Post -Uri http://localhost:3101/api/internal/pump -Headers @{ Authorization = "Bearer PASTE_YOUR_CRON_SECRET" }
   ```

   On macOS or Linux: `curl -X POST http://localhost:3101/api/internal/pump -H "Authorization: Bearer PASTE_YOUR_CRON_SECRET"`

5. Open **Dead letters**. The delivery is there. Press **Retry** to give it another chance.

## For your receiver: checking a delivery

Your receiver should not trust a message just because it arrived. Relaybox signs every delivery with that destination's secret.

```
Relaybox-Signature: t=<unix time>,v1=<hex HMAC-SHA256 of "{t}.{raw body}">
```

Do this, in order:

1. Read the **raw body**, before any JSON parsing. Re-formatting it changes the fingerprint.
2. Split the header into `t` and `v1`.
3. Calculate HMAC-SHA256 of `t`, a dot, and the raw body, using your destination secret.
4. Compare with `v1` using a **constant time** comparison (one that takes the same time whether it matches or not).
5. Reject if `t` is too old. 300 seconds is typical.
6. Remember the `Idempotency-Key` and ignore a repeat. It stays the same across retries and replays.
7. Reply with a `2xx` quickly.

[scripts/receiver.mjs](scripts/receiver.mjs) is a working example of steps 1 to 5 and 7. It is for local testing only.

Headers on every delivery:

| Header | Contents |
|---|---|
| `Content-Type` | Copied from the original request, else `application/json` |
| `Relaybox-Signature` | The signature described above |
| `Relaybox-Event-Id`, `Idempotency-Key` | The event's ID in Relaybox |
| `Relaybox-Delivery-Id` | This delivery's ID |
| `Relaybox-Attempt` | Attempt number |
| `Relaybox-Delivery-Kind` | `initial` or `replay` |
| `Relaybox-Event-Type`, `Relaybox-Provider` | For example `charge.succeeded`, `stripe` |

The provider's own signature header is not forwarded.

## Settings

Settings live in `.env.local`. [.env.example](.env.example) lists them with comments. Restart the app after changing them.

| Name | What it is | Needed? | Example or default | How to get it |
|---|---|---|---|---|
| `DATABASE_URL` | Where the database is | Required | `postgres://postgres:YOUR_PASSWORD@127.0.0.1:5432/relaybox_next` | Your Postgres install or host |
| `DATABASE_URL_MIGRATIONS` | A different address used only by migrations | Optional | Empty means use `DATABASE_URL` | Your host's direct (non-pooled) address |
| `RELAYBOX_ENCRYPTION_KEY` | Encrypts stored signing secrets. Lose it and they cannot be read | Required | 32 random bytes, base64 | Command in step 6 |
| `RELAYBOX_CRON_SECRET` | Password for the pump and re-encrypt addresses, at least 32 characters | Required for the pump | None | Command in step 6 |
| `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS` | Old keys, comma separated, during a key change | Optional | Empty | Your earlier key |
| `RELAYBOX_APP_URL` | The app's public address, used to build ingest URLs | Required when hosted | `http://localhost:3101` | Your deployment |
| `RELAYBOX_DB_SCHEMA` | Schema holding the tables. Not `public` | Optional | `relaybox` | Choose it |
| `RELAYBOX_DB_POOL_MAX` | Database connections per app instance | Optional | `3` | Leave it |
| `RELAYBOX_DB_SSL` | `disable` turns encryption off for a local database only | Optional | Empty | Leave empty |
| `RELAYBOX_TRUST_PROXY` | Believe the visitor address sent by the host. Use `true` on Vercel. When `false`, per-IP limits are skipped | Optional | `false` | Depends on your host |
| `RELAYBOX_SESSION_DAYS` | How long a login token lasts. The dashboard cookie lasts 7 days whatever this says | Optional | `7` | Choose it |
| `RELAYBOX_ALLOW_HTTP` | Allow `http://` destinations. Ignored in production | Optional | `false` | `true` for local testing |
| `RELAYBOX_SSRF_ALLOW_PRIVATE` | Allow destinations on private addresses. Ignored in production | Optional | `false` | `true` for local testing |
| `RELAYBOX_ALLOWED_PORTS` | Ports destinations may use | Optional | `80,443,8080,8443` | Choose it |
| `RELAYBOX_INGEST_MAX_BYTES` | Largest incoming webhook, in bytes | Optional | `1048576` | Choose it |
| `RELAYBOX_INGEST_PER_TOKEN` | Webhooks per minute per source | Optional | `600` | Choose it |
| `RELAYBOX_INGEST_PER_IP` | Webhooks per minute per sender address | Optional | `1200` | Choose it |
| `RELAYBOX_STRIPE_TOLERANCE` | Allowed age in seconds of a Stripe signature | Optional | `300` | Leave it |
| `RELAYBOX_PUMP_BATCH` | Deliveries the pump picks per round | Optional | `50` | Choose it |
| `RELAYBOX_PUMP_BUDGET_MS` | Longest one pump run may work, in milliseconds | Optional | `240000` | Keep under your host's time limit |
| `RELAYBOX_TEST_DATABASE_URL` | Database for tests, name ending `_test`. Set it in the terminal, not in `.env.local` | Optional | `postgres://postgres@127.0.0.1:5432/relaybox_next_test` | See [Tests](#tests) |

The receiver script has two settings of its own, typed in its terminal: `RELAYBOX_SECRET` (destination secrets) and `PORT` (default `8443`).

Delivery defaults (8 attempts, 10 second timeout, 120 per minute, backoff, circuit) are in [src/server/config.ts](src/server/config.ts). Attempts (1 to 20), rate (1 to 6000 per minute) and timeout (1 to 30 seconds) can be set per destination.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the app for development on port 3101 |
| `npm run build` | Builds the production version |
| `npm start` | Runs the built version on port 3101. Production rules apply: destinations must be public `https://` |
| `npm run db:migrate` | Creates or updates the database tables, using the SQL in `db/migrations` |
| `npm test` | Runs the tests once |
| `npm run lint` | Looks for likely mistakes in the code |
| `npm run typecheck` | Checks the TypeScript types |

## Tests

The tests use a real PostgreSQL database. They create one called `relaybox_next_test` and rebuild their own tables in it. They refuse any database whose name does not end in `_test`.

The default address has no password. If yours needs one, set it in the terminal first:

```powershell
$env:RELAYBOX_TEST_DATABASE_URL = "postgres://postgres:YOUR_PASSWORD@127.0.0.1:5432/relaybox_next_test"
npm test
```

On macOS or Linux: `RELAYBOX_TEST_DATABASE_URL=postgres://postgres:YOUR_PASSWORD@127.0.0.1:5432/relaybox_next_test npm test`

Other checks:

```powershell
npm run lint
npm run typecheck
npm run build
npm audit
```

What the tests cover:

| Problem | How it is handled | Tests (under `src/server/`) |
|---|---|---|
| Fake webhooks | Provider signatures over the raw bytes, compared in constant time | `ingest/verifiers.test.ts` |
| Lost or doubled events | Saved before the reply, one row per event even when 10 copies arrive together | `ingest/ingest.test.ts` |
| Crashes while sending | Leases: only the current holder may record a result, and expired leases are recovered | `delivery/engine.test.ts`, `delivery/pump.test.ts` |
| Unsafe destination addresses | The checks listed under [Security](#security) | `delivery/url-guard.test.ts`, `delivery/real-http.test.ts` |
| Overloading a receiver | Rate limit and circuit breaker, deferrals use no attempts | `delivery/backpressure.test.ts`, `delivery/pump.test.ts` |
| Double replays | One replay per `Idempotency-Key`, even for simultaneous requests | `events.test.ts` |
| Stored secrets | Encrypted, with key rotation | `foundation.test.ts`, `sources.test.ts`, `destinations.test.ts` |
| Accounts and ownership | Password hashing, limits, other people's data refused | `auth.test.ts` |
| Database isolation and connections | Own schema, row level security, verified encryption to remote hosts | `foundation.test.ts`, `connection.test.ts` |

## What is in each folder

```
src/app/             pages: landing (/), login, dashboard (/sources, /events, /dead-letters)
src/app/api/         web addresses: ingest (webhooks in), v1 (JSON API), internal (pump, re-encrypt)
src/components/      pieces of the dashboard and landing page
src/lib/             helpers the pages use
src/server/          the real logic: accounts, sources, destinations, replay
src/server/ingest/   checking and storing incoming webhooks
src/server/delivery/ sending, retries, circuit breaker, address safety checks
src/test/            test setup
db/migrations/       SQL that creates the tables
db/supabase/         optional pump schedule for Supabase
scripts/             migrate.mjs and the test receiver
docs/                design decisions (adr/), API reference, deploy guides
public/screenshots/  pictures of the dashboard (made-up data)
.github/workflows/   checks on every change (ci.yml) and the pump schedule (pump.yml)
Dockerfile           optional container image
```

Built with Next.js 16, React 19, TypeScript, postgres.js, PostgreSQL, Tailwind CSS and Vitest. The first version was a Laravel API with a separate dashboard. Commit `8e0f444` is the last one that contains it. Some notes in [PLAN.md](PLAN.md) and [docs/adr](docs/adr) still describe that older design.

## The API

The full list is in [docs/api.md](docs/api.md). In short:

| Area | Addresses |
|---|---|
| Accounts | `POST /api/v1/auth/register`, `/api/v1/auth/login`, `/api/v1/auth/logout`, `GET /api/v1/me` |
| Sources | `/api/v1/sources`, including changing a source's signing secret and rotating its token |
| Destinations | `/api/v1/sources/{id}/destinations`, `/api/v1/destinations/{id}` |
| Events | `GET /api/v1/events`, `POST /api/v1/events/{id}/replay` |
| Deliveries | `GET /api/v1/deliveries`, `POST /api/v1/deliveries/{id}/retry` |
| Public | `POST /api/ingest/{token}` |
| Internal | `POST /api/internal/pump`, `POST /api/internal/reencrypt` |

The `/api/v1` addresses need an `Authorization: Bearer <token>` header, except register and login, which return the token. The internal addresses take the cron secret the same way. Ingest relies on the provider's signature instead.

## Security

How it protects people:

- **Genuine events only.** Provider signatures are checked before anything is saved.
- **Passwords** are stored as scrypt hashes, never as text.
- **Sessions.** The database stores only a hash of each login token. The dashboard keeps the token in a cookie that page scripts cannot read.
- **Ownership.** You cannot read or change another user's sources, destinations, events or deliveries.
- **Limits.** Login, registration, ingest, replay and API calls are rate limited. Counters live in the database, so they hold across server instances.
- **Secrets at rest.** Provider and destination signing secrets are encrypted with AES-256-GCM.
- **No attacking your own network (SSRF).** In production, destinations must use `https`, an allowed port, no username or password in the address, and resolve only to public addresses. This is checked again on each attempt, the connection goes to the exact address checked, and redirects are not followed.
- **Browser protections.** A Content Security Policy and other safety headers are set.
- **Database.** Tables sit in their own schema with row level security, and remote connections verify the server's certificate.

Known risks still open:

- **GitHub replays.** GitHub signs only the body, not the delivery ID header. A captured request can be resent with a new `X-GitHub-Delivery` and be stored as a new event.
- **Paystack retries with different bytes** (even a changed timestamp) are treated as new events. This avoids losing a real update. Make your receiver idempotent on the business record too, for example the payment reference and status.
- **At least once, not exactly once.** If the app dies after your receiver said yes but before the result was saved, it sends again. Use `Idempotency-Key`.
- **Event bodies and stored headers are not encrypted** by the app in the database. They may contain personal data.
- **Nothing is deleted on a schedule** apart from expired sessions and rate limit counters. Events, attempts and replay records are kept.
- **Open sign-up.** Anyone who can reach the app can register. There is no email verification or password reset.
- **Registration reveals** whether an email is already taken.
- **Per-IP limits are skipped** unless `RELAYBOX_TRUST_PROXY=true`. Per-account and per-source limits still apply.
- **Login limits can be abused** to briefly block a real owner by guessing against their email.
- **Simultaneous workers** are tested within one process, not across several separate servers.

## Putting it online

The repository supports this setup, described step by step in [docs/deploy-vercel-neon.md](docs/deploy-vercel-neon.md):

- **Vercel** runs the app.
- **Neon** provides the Postgres database. Use its pooled address for the app and its direct address for migrations.
- **GitHub Actions** runs the pump every 15 minutes. Add a repository secret `RELAYBOX_CRON_SECRET` and a repository variable `RELAYBOX_APP_URL`. Until both exist, the job does nothing.

The repository contains no link to a live copy, so treat hosting as something you set up yourself.

Things to expect on free tiers:

- Neon suspends the database after 5 idle minutes. The first request afterwards is a second or two slower.
- Retries can be about 15 minutes late, or later if GitHub delays the run. A delivery that keeps failing reaches the dead letters after about 2 hours.
- Scheduled workflows only run from the default branch. GitHub switches them off in public repositories after 60 days without activity.
- Vercel refuses request bodies over 4.5 MB. Relaybox's own limit is 1 MiB.

Other options in the repository: [docs/deploy-vercel-supabase.md](docs/deploy-vercel-supabase.md) (Supabase, pump every minute) and the [Dockerfile](Dockerfile). The container listens on port 3000, needs the settings above, and does not run migrations or the pump by itself.

**Changing the encryption key:** put the new key in `RELAYBOX_ENCRYPTION_KEY` and the old one in `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS`, restart or redeploy, call `POST /api/internal/reencrypt` with the cron secret, then remove the old key.

## Troubleshooting

| Problem | Why | Fix |
|---|---|---|
| PowerShell says running scripts is disabled when you type `npm` | Windows blocks the `npm.ps1` script | Type `npm.cmd` instead of `npm` |
| `DATABASE_URL is not set` | No setting found | Check `.env.local` exists in the project folder, then restart |
| `password authentication failed for user "postgres"` | Wrong password in `DATABASE_URL` | Fix it, URL encoding any symbols |
| `database "relaybox_next" does not exist` | Step 4 was skipped | Create the database |
| `ECONNREFUSED` on port 5432 | PostgreSQL is not running | Start the service |
| `relation "relaybox..." does not exist` | Tables not created | `npm run db:migrate` |
| `RELAYBOX_ENCRYPTION_KEY is not set` or `Encryption keys must be 32 bytes` | Missing or wrong key | Make one with step 6 |
| `No key available for this ciphertext` | The key changed after secrets were saved | Put the old key in `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS` |
| Port 3101 already in use | Another copy is running | Stop it first |
| Webhook gets `401 Invalid signature.` | Wrong signing secret, changed body, or a Stripe time more than 300 seconds off | Check the secret and your computer's clock. The app's terminal shows `ingest.rejected` with the reason |
| Webhook gets `404` | Wrong or rotated ingest URL | Copy the current one |
| Webhook gets `413` | Body over the size limit | Send less, or raise `RELAYBOX_INGEST_MAX_BYTES` |
| Webhook gets `422 Payload must be UTF-8 text.` | Body is not plain text | Send UTF-8 |
| `Only https is allowed.` | The local testing setting is off, or you used `npm start` | Set `RELAYBOX_ALLOW_HTTP=true` and use `npm run dev` |
| `Host resolves to a private or reserved address.` | Destination is on a private network | For local testing set `RELAYBOX_SSRF_ALLOW_PRIVATE=true` |
| `Port is not allowed.` | Port not on the list | Use an allowed port or change `RELAYBOX_ALLOWED_PORTS` |
| A retry never happens locally | Nothing calls the pump for you | Call the pump (see [Try it](#try-it)) |
| Pump replies `401` | Wrong secret, or shorter than 32 characters | Use the value from `.env.local` |
| Delivery shows `Rate limited`, `Circuit open` or `Destination disabled` | It is waiting on purpose | Wait then call the pump, reset the circuit, or enable the destination |
| Receiver logs `"signature_valid":false` | It has the wrong `rbx_` secret | Restart it with the right one |
| `Too Many Attempts.` | A rate limit was hit | Wait a minute (registration limits last an hour) |
| `Only dead deliveries can be retried.` | The delivery is not dead | Nothing to do |
| Tests fail to connect | The test database address needs your password | Set `RELAYBOX_TEST_DATABASE_URL` |

## What it does not do yet

- Providers other than Stripe, Paystack and GitHub.
- Changing a destination's URL or a source's signing secret in the dashboard (the API can).
- Changing the message before forwarding it.
- Teams or shared accounts.
- Deleting old events automatically.
- Alerts when deliveries die.
- Browser tests of the dashboard pages.

Limits per account: 50 sources, and 20 destinations per source. Deleting a source also deletes its destinations, events and delivery history, even though the confirmation box mentions only the destinations.

## Licence

The repository has no licence file, so no permission to reuse the code is granted by default.
