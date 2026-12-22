# UltraVouchBot developer guide

UltraVouchBot is `lol_boosting.py` rebuilt as a [Devvit Web](https://developers.reddit.com/docs) app using standard installation-scoped Redis (no global Redis, no external HTTP domains, and no runtime wiki writes).

## Layout

* `devvit.json` — Permissions (`redis`, `reddit`), triggers, scheduled tasks, mod menus, forms, and subreddit settings (replaces top-level constants and cron).
* `src/server/main.ts` — Express routes for every endpoint declared in `devvit.json` (replaces `main()`).
* `src/server/db/keys.ts`, `vouchDb.ts` — Installation-scoped Redis schema for boosters, vouch-thread reverse index, vouches, and queues (replaces `vouch_bot_config` and `vouchers/*` wiki pages).
* `src/server/core/posts.ts` — `[selling]` post handling, vouch thread creation, stickied/locked summary comments (`make_vouch_thread`, `post_summary`, `new_posts` loop).
* `src/server/core/vouches.ts` — Top-level vouch comment counting, duplicate prevention, vouch removal, booster lookup (`new_comments` loop).
* `src/server/core/flair.ts` — Calendar age delta, red/orange/green tier logic, banned check, template validation, periodic sweep (`get_flair_string`, `get_flair_template`, `update_flair`).
* `src/server/core/inbox.ts` — Per-minute unread inbox polling to edit vouch thread bodies (`get_messages`, bottom inbox loop).
* `src/server/core/wikiImport.ts` — Resumable one-time migration from `wiki/vouch_bot_config` and `wiki/vouchers/*` into Redis.
* `src/server/core/scheduler.ts` — Pending post/comment drainer, flair sweep drainer, wiki import stepper.
* `src/server/devvit/` — Thin adapters to `@devvit/web/server` (`reddit`, `redis`, `settings`, `context`).
* `src/server/__tests__/` — In-memory fakes and unit tests (`node --test`).

Business logic in `src/server/core/` and `src/server/db/` never imports `@devvit/web`, so the full test suite runs directly with Node.

## Redis key schema

All keys live in Devvit's default per-installation Redis namespace (`redis`, not `redis.global`):

* `v1:boosters` (Hash): `<username>` -> JSON `{ vouchId, createdAt, vouchCount, flair, flairTemplateId }`
* `v1:vouch_threads` (Hash): `<barePostId>` -> `<boosterUsername>` (O(1) lookup on `onCommentCreate`)
* `v1:vouches:<booster>` (Hash): `<voucherUsername>` -> `<bareCommentId>` (`hSetNX` guarantees one vouch per user)
* `v1:vouch_order:<booster>` (Sorted Set): `<voucherUsername>` -> epoch ms (or `1..N` for wiki imports so new vouches always sort first)
* `v1:pending:posts` (Sorted Set): `<barePostId>` -> due time ms (for `processingDelaySeconds` and retries)
* `v1:pending:comments` (Sorted Set): `<bareCommentId>` -> due time ms
* `v1:flair_sweep:queue` (Sorted Set): `<boosterUsername>` -> queued time ms (negative score = force update)
* `v1:done:post:<id>` (String, 30d TTL): idempotency marker so a `[selling]` post never gets two summary comments
* `v1:done:msg:<id>` (String, 30d TTL): idempotency marker so a PM never edits a thread twice
* `v1:lock:<name>` (String, TTL): distributed locks (`inbox`, `pending_queues`, `wiki_import`, `post:<id>`, `vouch_thread:<user>`)
* `v1:cache:flair_templates` (String, 10m TTL): cached subreddit user flair template IDs
* `v1:wiki_import:state` (String): JSON progress state for the one-time legacy wiki import
* `v1:wiki_import:pending` (Sorted Set): booster usernames whose `wiki/vouchers/<user>` page is still pending import

## Local setup, testing, and publishing

Copy the project to your local machine (`~/Desktop/Projects/UltraVouchBot`):

```bash
mkdir -p ~/Desktop/Projects/UltraVouchBot
ssh devonwassonct.c.googlers.com 'tar -C /google/src/cloud/devonwasson/convert_lolboosting_devvit/google3/experimental/users/devonwasson/UltraVouchBot -cf - .' | tar -xmf - -C ~/Desktop/Projects/UltraVouchBot
cd ~/Desktop/Projects/UltraVouchBot
npm install
npm run check
npm test
npm run build
```

Playtest on a small test subreddit (< 200 subscribers):

```bash
npm run login
npx devvit playtest r/<your_test_subreddit>
```

Upload and submit for Reddit App Review:

```bash
# 1. Upload the app version (creates/updates https://developers.reddit.com/apps/ultravouchbot):
npm run deploy

# 2a. Publish UNLISTED (recommended if only installing on r/lolboosting or subs you moderate):
npm run publish:unlisted

# 2b. Or publish PUBLICLY in the Reddit App Directory:
npm run launch
```

## Cutting over from `lol_boosting.py` on r/lolboosting

Because existing data lives on r/lolboosting's own wiki pages, no external hosting or `permissions.http` domain is needed:

1. Stop the `lol_boosting.py` cron/runner so both bots don't reply to the same posts/comments.
2. Install UltraVouchBot on r/lolboosting (once approved) and confirm the flair template IDs on the app's settings page match r/lolboosting's user flair templates.
3. Open **Mod Tools > UltraVouchBot: import from legacy wiki** and click **Start import**.
   * `wiki/vouch_bot_config` is imported immediately (all boosters and `v1:vouch_threads` mappings are active right away).
   * Each booster's `wiki/vouchers/<username>` page is imported in background batches (~20s chunks). You'll receive a PM when finished, and you can re-open the menu item anytime to check progress.
4. Once the completion PM arrives, spot-check a couple of boosters with **UltraVouchBot: look up a booster**. From that point on, Redis is the sole source of truth and the legacy wiki pages can be archived or left untouched.
