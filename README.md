# UltraVouchBot

UltraVouchBot manages personal vouch threads, counts vouches, posts vouch summaries on `[selling]` advertisements, and keeps booster flairs up to date on r/lolboosting.

This is the Devvit Web version of `lol_boosting.py`, run by u/RegExr. All booster records and vouches are stored in installation-scoped Redis (no wiki pages are written, no data is shared between subreddits, and no external HTTP requests are made).

## What the bot does

### `[selling]` posts

* When a user posts a thread with `[selling]` in the title (and it is not removed by AutoModerator or spam filters):
  * If they do not have a vouch thread yet, the bot submits `Vouch Thread for u/<username>`, approves it, sends modmail with the link, and sends the user a welcome private message with instructions for customizing their thread.
  * Posts a stickied, locked summary comment showing their total vouch count, a link to their vouch thread, and a sample of up to 5 recent vouches.
* If AutoModerator filters a `[selling]` post and a moderator later approves it, the bot handles it automatically.

### Vouch tracking

* Top-level comments on a booster's vouch thread count as vouches.
* Each user can vouch for a given booster once. Self-vouches, bot comments, replies, and removed comments are ignored.
* On each new vouch, the bot replies `"Vouch counted!"` and updates the booster's flair.

### Booster flairs

* Less than 1 month active: `NEW BOOSTER` (red template).
* 1–11 months active: `<N> months - <count> Vouch(es)`.
* 12+ months active: `1 year`, `1.5 years`, `2 years`, etc.
* Flair color tier advances only when **both** active time and vouch count meet the threshold:
  * **Red:** `< 3` months or `< 8` vouches
  * **Orange:** `>= 3` months and `>= 8` vouches
  * **Green:** `>= 6` months and `>= 16` vouches
* Every 6 hours the bot scans boosters in Redis and updates flairs for anyone whose active time crossed a new month boundary. Banned users are skipped.

### Updating a vouch thread by private message

* Boosters can private-message u/UltraVouchBot with their Discord, website, and server details (using the link from their welcome message).
* The bot replaces the section below `---` on their vouch thread, replies with the link, and sends modmail with the updated text. Banned users are ignored.

## Settings

Configured on the subreddit's Installed Apps settings page:

* **New booster flair text** (default `NEW BOOSTER`): Flair text shown during a booster's first month.
* **Red / Orange / Green flair template ID** (default: r/lolboosting IDs): User flair template IDs for each tier. Leave blank to use plain text.
* **Submission rules URL** (default: `https://www.reddit.com/r/Lolboosting/wiki/submissionrules`): Rules link included in the welcome PM. Leave blank to omit.
* **Processing delay (seconds)** (default `10`): Wait time before handling new `[selling]` posts or vouch comments so AutoModerator and spam filters can act first (`0` for immediate).

## Mod menu

* **UltraVouchBot: look up a booster** — view a booster's vouch thread, active-since date, vouch count, flair, and recent vouchers in Redis.
* **UltraVouchBot: refresh a user's flair** — recalculate and apply one booster's flair immediately.
* **UltraVouchBot: refresh everyone's flair** — queue flair recalculations for all tracked boosters in batches.
* **UltraVouchBot: remove a vouch** — remove a recorded vouch from a booster and recalculate their flair.
* **UltraVouchBot: import from legacy wiki** — one-time migration of `wiki/vouch_bot_config` and `wiki/vouchers/*` into Redis.
* **UltraVouchBot: process this post / comment** — available on individual posts and comments to handle one the bot missed.

## Privacy, permissions, and terms

* **Permissions used:** only Reddit API access (`reddit`) and installation-scoped Redis (`redis`). The app does not use global Redis, does not act as end users (`runAs: USER`), and makes no outbound HTTP requests.
* **Data stored:** per-subreddit booster records (username, vouch thread post ID, active-since timestamp, vouch count, current flair), public vouch comment references (voucher username and comment ID), and short-lived operational markers/queues.
* See the [Terms of Use](https://www.reddit.com/r/lolboosting/wiki/ultravouchbot/terms) and [Privacy Policy](https://www.reddit.com/r/lolboosting/wiki/ultravouchbot/privacy).

## Support

Message u/RegExr on Reddit, or send modmail to r/lolboosting.
