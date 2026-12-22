# UltraVouchBot privacy policy

*Last updated: December 22, 2026*

UltraVouchBot is an app on Reddit's Developer Platform run by u/RegExr ("we").
It manages booster vouch threads, counts vouches, and updates booster flairs on
subreddits where it is installed.

## What UltraVouchBot stores

All data is stored in installation-scoped Reddit Devvit Redis (isolated per
subreddit; nothing is shared across subreddits):

*   **Booster records:** Reddit username, vouch thread post ID, date their vouch
    thread was created, vouch count, and current flair text/template ID.
*   **Vouches:** for each booster, the Reddit usernames of users who vouched for
    them and the comment IDs of those public vouch comments.
*   **Short-lived operational data:** temporary queues, locks, cached flair
    template IDs, and expiring markers (`30` days) noting which posts and
    private messages were already processed. Private message bodies are only
    copied into the sender's own vouch thread post on Reddit when they request
    an update and are not stored in Redis.

UltraVouchBot does not collect email addresses, IP addresses, passwords, or
off-Reddit data.

## Who receives data

Only **Reddit**, because the app runs on and stores its state within Reddit's
Developer Platform. The app makes no external HTTP requests.

## Keeping and deleting data

Booster records and vouches are kept while the app is installed on a subreddit
to preserve community reputation history. Moderators can remove individual
vouches via the mod menu. For deletion requests or questions, message u/RegExr
on Reddit.
