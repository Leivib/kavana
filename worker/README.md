# Kavana backend (the server)

This folder is the small server that keeps your davening history in the cloud. It runs on
Cloudflare (free plan is enough). The app on your phone sends each pen recording here; the
server works out the lines, marks and drifts, and keeps everything so it can be re-checked
later when the settings get better.

You only do this setup once. There are two ways:

* **Way A – from GitHub, no computer needed** (works from your phone's browser). Every time new
  code reaches the `main` branch, GitHub puts it online by itself.
* **Way B – from a computer** with Node.js installed, typing a few commands.

Both start with steps 1 and 2.

---

## Step 1. Make a Cloudflare account

1. Go to **https://dash.cloudflare.com/sign-up**.
2. Type your email and a password, tap **Sign up**, then open the email Cloudflare sends and tap
   the link to confirm it.
3. You don't need to add a website or a domain. If it asks, skip that.

## Step 2. Make an API token (a key that lets GitHub put things on your Cloudflare)

1. In Cloudflare, tap your **profile icon** (top right) → **My Profile** → **API Tokens**
   (or go straight to **https://dash.cloudflare.com/profile/api-tokens**).
2. Tap **Create Token**.
3. Scroll to the bottom and next to **Create Custom Token** tap **Get started**.
4. **Token name:** `kavana deploy`.
5. Under **Permissions** add these four rows (tap **+ Add more** for each new row). In each row
   pick **Account** in the first box, then the name, then the level:
   | first box | second box | third box |
   |---|---|---|
   | Account | Workers Scripts | Edit |
   | Account | D1 | Edit |
   | Account | Cloudflare Pages | Edit |
   | Account | Account Settings | Read |
6. Under **Account Resources** leave **Include – All accounts** (or pick your account).
7. Tap **Continue to summary**, then **Create Token**.
8. **Copy the token now** and keep it somewhere safe (a password manager). Cloudflare shows it
   only once. This is your `CLOUDFLARE_API_TOKEN`.
9. **Pick your workers.dev address (once).** In the left menu tap **Workers & Pages**. If
   Cloudflare asks you to choose a **workers.dev subdomain**, type a short name (for example
   your initials plus "kavana") and tap **Set up**. Your server will live at
   `https://kavana-server.<that-name>.workers.dev`. Without this, the first deploy fails.
10. Find your **Account ID**: go to **https://dash.cloudflare.com**, tap **Workers & Pages** in the
   left menu. On the right side it says **Account ID** with a copy button. Copy it. This is your
   `CLOUDFLARE_ACCOUNT_ID`.

---

## Way A – automatic from GitHub

### Step 3A. Make the database

1. In Cloudflare, left menu → **Storage & Databases** → **D1 SQL Database** → **Create**.
2. **Name:** `kavana` (exactly that). Tap **Create**.
3. On the database page, copy the **Database ID** (a long code like `3f2a…`). This is your
   `D1_DATABASE_ID`.

(You don't need to create the tables yourself; GitHub does that on every deploy, safely.)

### Step 4A. Pick your personal key (Set your personal key)

Make up a long password-like key, at least 24 letters and numbers, for example from a password
manager's generator. This is your `KAVANA_KEY`. The app sends it with every request; anyone
without it is turned away. You'll type the same key into the app's **Settings** later.

### Step 5A. Put the secrets into GitHub

1. Open your **kavana** repository on **github.com**.
2. Tap **Settings** (on a phone: the **…** menu, then **Settings**) → in the left menu
   **Secrets and variables** → **Actions**.
3. Tap **New repository secret** and add each of these (name exactly as written, value is what
   you copied):
   | Name | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | the token from step 2.8 |
   | `CLOUDFLARE_ACCOUNT_ID` | the Account ID from step 2.10 |
   | `D1_DATABASE_ID` | the Database ID from step 3A |
   | `KAVANA_KEY` | your personal key from step 4A |
4. To deploy right away: tap **Actions** (top of the repo) → **Test and deploy** → **Run workflow**
   → **Run workflow**. After that it runs by itself on every change to `main`.
5. When it finishes with a green tick, your server is at
   `https://kavana-server.<your-subdomain>.workers.dev` and the app at `https://kavana.pages.dev`
   (Cloudflare shows the exact addresses under **Workers & Pages**).

If the token secrets are missing, the workflow still runs the tests and simply skips the
deploy, with a note saying so. The web app and the server are deployed by separate jobs, so a
problem with one never holds up the other.

---

## Way B – from a computer

You need **Node.js 20 or newer** (https://nodejs.org → the "LTS" download). Then open a terminal
in the project folder.

### Step 3B. Log Wrangler (Cloudflare's tool) in with your token

```
cd worker
```
Windows PowerShell:
```
$env:CLOUDFLARE_API_TOKEN = "paste-the-token"
$env:CLOUDFLARE_ACCOUNT_ID = "paste-the-account-id"
```
Mac / Linux:
```
export CLOUDFLARE_API_TOKEN="paste-the-token"
export CLOUDFLARE_ACCOUNT_ID="paste-the-account-id"
```

### Step 4B. Make the database

```
npx wrangler d1 create kavana-v2
```
It prints a block with `database_id = "…"`. Open `worker/wrangler.toml` and replace
`REPLACE_WITH_D1_ID` with that id. Save.

### Step 5B. Create the tables

```
npx wrangler d1 execute kavana-v2 --remote --file=schema.sql
```
(Safe to run again any time; it never deletes anything.)

### Step 6B. Set your personal key (Set your personal key)

```
npx wrangler secret put KAVANA_KEY
```
It asks for the value: paste your long key (see step 4A) and press Enter.

### Step 7B. Put it online

```
npx wrangler deploy
```
It prints your server address, like `https://kavana-server.<your-subdomain>.workers.dev`.

### Check it works

Open `https://kavana-server.<your-subdomain>.workers.dev/api/health` in a browser. You should see
`"ok":true` and `"keySet":true`. Then in the Kavana app open **Settings**, paste the server
address and your key.

---

## What the server does (plain English)

* **Upload from the pen** (`POST /api/ingest`): every recording is saved exactly as it came off
  the pen first. Then the shared logic (`core/process.js`) fixes the time if the pen's clock
  was reset, joins recordings less than 10 minutes apart into one davening (also with ones
  uploaded earlier), skips anything under 2 minutes (the raw data is still kept), finds line
  returns, marks and drifts with your current settings, guesses where in davening each mark
  was, and works out the scores. Uploading the same recording twice never makes a duplicate.
  If working one out fails, the raw data is kept with the reason, and the next upload tries
  again. A recording cut short by a battery bump still counts (its length comes from the data).
* **Time unknown**: if the pen lost its clock and restarted before syncing, the session is kept
  with no date or time (never a made-up one). Pick the tefillah in the app and the marks are
  placed for it.
* **Re-check everything** (`POST /api/reprocess`): runs all saved raw recordings again with the
  current settings. It works in pages; the app keeps calling with `offset` = the returned
  `nextOffset` until it is `null`. Your choices (tefillah, "don't count", feeling, confirmed
  marks, check-ins) are kept.
* **Old app history** (`POST /api/import/csv`): reads the old app's Export CSV (columns like
  date_et, tefillah, start_time, end_time, duration_min, concentration; times are New York
  time). It keeps the date, time, length and tefillah, and turns "concentration" (1-5) into
  "How did it feel" (1-5). The old app's other numbers came from badly guessed settings, so
  they are stored aside and never shown or scored. Importing the same file twice adds nothing.
* **Confirming a mark** (`PATCH /api/marks/:id`) re-learns your personal timeline from all
  confirmed marks and saves it, so the next guesses improve.
* **Your own counts for tuning**: `PATCH /api/sessions/:id` with
  `{"label": {"minutes": 35, "marks": 2, "lines": 120, "where": "around Ashrei"}}`, and
  `GET /api/labeled` hands every labeled session with its raw pen data to the tuning tools.
* **Battery**: every sync records the pen's battery and free space; `/api/state` returns
  `pen.last` and `pen.batteryLog` (last 90 syncs) so the app can show the real drain rate.

Full list of addresses: `docs/SPEC.md` section 6. Extra ones: `GET /api/health` (no key
needed) and `GET /api/raw/<session id or raw log id>` (the raw pen data, for the tuning tools).

`GET /api/state?since=<ms>` returns only what changed since that time (`serverNowMs` in each
answer is the value to send next time). For each session it returns, the marks list is
complete, and `removedSessionIds` lists sessions that were merged into another one.

## Running the tests

From the project folder:
```
node --test worker/test/
```
The tests use a copy of the database in memory (Node's built-in SQLite), with the real
`schema.sql`, so no Cloudflare account is needed.

## Who this affects and what can go wrong

* **Who uses it:** one person (the owner), from the Kavana web app and Android app. Nobody else
  has the key.
* **What it holds:** davening times, scores, marks, saved words, the 3 check-in answers, and the
  raw pen recordings. No names, no contacts, no location.
* **What can go wrong:**
  * A bug in merging or re-processing could join or split sessions wrongly. The raw pen data
    is always kept, so a fix plus **Re-check everything** repairs it.
  * Deleting a session in the app only hides it (`deleted = 1`). When re-processing leaves a
    session with no recordings, it is hidden the same way, with its marks and check-in kept.
  * When two sessions join into one, the earlier one's id is kept. Your choices from both are
    combined (feeling and picked tefillah from the earlier one if set, else the later one;
    "don't count" if either had it; one check-in, the earlier one's if both had one). The
    later session's id is reported in `removedSessionIds`.
  * Unconfirmed marks are worked out again on every re-check. Confirmed marks are kept even
    if detection no longer finds them.
  * If the key leaks, anyone with it can read and change this data. Change it with
    `npx wrangler secret put KAVANA_KEY` (or the GitHub secret + a redeploy) and update the app.
  * Cloudflare's free plan allows 10 ms of computing per request. Very long uploads or
    re-processing could hit that; re-processing already works in small pages (10 recordings by default, at most 50).
