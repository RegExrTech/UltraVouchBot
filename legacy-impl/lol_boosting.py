from collections import defaultdict
import datetime
import time
import traceback
from dateutil.relativedelta import relativedelta
import praw
from prawcore.exceptions import NotFound

subreddit_name = "lolboosting"
bot_username = "SuperVouchBot"
bot_password = ""
bot_client_id = ""
bot_client_secret = ""
bot_refresh_token = ""

NEW_USER_FLAIR = "NEW BOOSTER"
RED_FLAIR_TEMPLATE_ID = "07b72d5c-b266-11ed-bc49-ca2cccd57c28"
ORANGE_FLAIR_TEMPLATE_ID = "adbbb02a-b468-11ed-9e7a-66f6f4430880"
GREEN_FLAIR_TEMPLATE_ID = "18231e44-b266-11ed-b38b-2a1f447d4819"

config_wiki_name = "vouch_bot_config"
vouches_wiki_name = "vouchers/{}"

num_posts_to_check = 20
num_comments_to_check = 20

current_time = time.time()

reddit = praw.Reddit(
    client_id=bot_client_id,
    client_secret=bot_client_secret,
    user_agent="Swap Bot for " + subreddit_name + " v1.0 (by u/RegExr)",
    refresh_token=bot_refresh_token,
)
sub = reddit.subreddit(subreddit_name)

new_vouch_thread_message_text = (
    "Welcome to /r/lolboosting!\n\nThe link to your personal vouch thread is"
    " here - https://www.reddit.com/r/"
    + subreddit_name
    + "/comments/{} - Make sure it's included in **EVERY"
    " ADVERTISEMENT**.\n\nThe rules of the subreddit can found here:"
    " https://www.reddit.com/r/Lolboosting/wiki/submissionrules\n\nTo update"
    " your vouch post with your discord server address, discord username,"
    " company website, and additional information message me with [THIS"
    " LINK](https://www.reddit.com/message/compose/?to=u%2F"
    + bot_username
    + "&subject=Vouch%20Thread%20Update&message=**Booster%20Name%2FGroup%20Name%3A**%20%0A%0A**Discord%20Username%3A**%20%0A%0A**Discord%20Server%20URL%3A**%20%0A%0A**Skype%20Username%3A**%20%0A%0A**Website%3A**%20%0A%0A**Servers%3A**%20)"
    " and I'll get it updated.\n\nIf you have any questions you can always"
    " [message moderators"
    " here](https://www.reddit.com/message/compose/?to=/r/Lolboosting).\n\nHappy"
    " Boosting!"
)

kofi_text = (
    "\n\n---\n\n[^(Buy the developer a coffee)](https://kofi.regexr.tech) ^or"
    " [^(support this project monthly)](https://patreon.regexr.tech)"
)


class Config:

  def __init__(self):
    self.last_checked_post_time = 0
    self.last_checked_comment_time = 0
    self.usernames_to_info = defaultdict(
        lambda: {
            "vouch_count": 0,
            "vouch_id": "",
            "account_creation_date": 0.0,
            "flair": "",
        }
    )
    self.origional_content = ""


def get_flair_template(account_months, count):
  # Looks like threshold for color on vouches was red until 8 and orange until 16 green if greater than that.

  # If the user has been active for less than 3 months, the color is set to "red",
  # if the user has been active for less than 6 months, the color is set to "orange",
  # and if the user has been active for more than 6 months, the color is set to "green".

  flairs = [
      RED_FLAIR_TEMPLATE_ID,
      ORANGE_FLAIR_TEMPLATE_ID,
      GREEN_FLAIR_TEMPLATE_ID,
  ]
  if count < 8:
    count_num = 0
  elif count < 16:
    count_num = 1
  else:
    count_num = 2
  if account_months < 3:
    month_num = 0
  elif account_months < 6:
    month_num = 1
  else:
    month_num = 2
  return flairs[min([month_num, count_num])]


def get_wiki_page(subreddit, wiki_page_name):
  try:
    return subreddit.wiki[wiki_page_name]
  except:
    # Transient error
    return None


def get_wiki_page_content(page):
  try:
    return page.content_md
  except NotFound as e:
    try:
      create_wiki_page(page)
      return page.content_md
    except NotFound as e:
      # We likely don't have permissions, so just silently return
      return ""
  except:
    # Transient error
    return ""


def create_wiki_page(page):
  if page.name == config_wiki_name:
    update_wiki_config(page)
    listed = False
  else:
    update_vouchers_page(page)
    listed = True
  page.mod.update(listed=listed, permlevel=2)


def update_wiki_config(config_page, config=None):
  if config:
    last_checked_post_time, last_checked_comment_time, usernames_to_info = (
        config.last_checked_post_time,
        config.last_checked_comment_time,
        config.usernames_to_info,
    )
  else:
    last_checked_post_time, last_checked_comment_time, usernames_to_info = (
        0,
        0,
        None,
    )
  content = "last_checked_post_time:" + str(last_checked_post_time) + "\n\n"
  content += (
      "last_checked_comment_time:" + str(last_checked_comment_time) + "\n\n"
  )
  if usernames_to_info:
    for username, info in usernames_to_info.items():
      content += (
          username
          + ":"
          + str(info["vouch_count"])
          + ":"
          + info["vouch_id"]
          + ":"
          + str(info["account_creation_date"])
          + ":"
          + info["flair"]
          + "\n\n"
      )
  if not config or config.original_content.strip() != content.strip():
    config_page.edit(content=content)


def update_vouchers_page(page, content=""):
  page.edit(content=content)


def get_config(sub):
  config = Config()
  wiki_page = get_wiki_page(sub, config_wiki_name)
  if wiki_page is None:
    return
  wiki_content = get_wiki_page_content(wiki_page)
  config.original_content = wiki_content
  while "\r" in wiki_content:
    wiki_content = wiki_content.replace("\r", "")
  lines = wiki_content.split("\n\n")
  config.last_checked_post_time = float(lines[0].split(":")[1])
  config.last_checked_comment_time = float(lines[1].split(":")[1])
  if len(lines) <= 2:
    return config
  for line in lines[2:]:
    items = line.split(":")
    username = items[0]
    vouch_count = int(items[1])
    vouch_id = items[2]
    account_creation_date = float(items[3])
    flair = items[4]
    config.usernames_to_info[username] = {
        "vouch_count": vouch_count,
        "vouch_id": vouch_id,
        "account_creation_date": account_creation_date,
        "flair": flair,
    }
  return config


def make_vouch_thread(username, sub, config):
  vouch_thread = sub.submit(
      title="Vouch Thread for u/" + username,
      selftext="Please use this thread to vouch for u/" + username,
  )
  vouch_thread.disable_inbox_replies()
  vouch_thread.mod.approve()
  page = get_wiki_page(sub, vouches_wiki_name.format(username))
  if page is None:
    return vouch_thread.id
  # Makes a new wiki page if one doesn't already exist
  content = get_wiki_page_content(page)
  if content:
    vouchers_and_ids = content.split("\n\n")
    vouchers_to_ids = get_vouchers_to_ids_from_wiki_content(vouchers_and_ids)
    config.usernames_to_info[username]["vouch_count"] = len(vouchers_to_ids)
  return vouch_thread.id


def post_summary(post, author, config):
  voucher_page = get_wiki_page(sub, vouches_wiki_name.format(author))
  vouchers_and_ids = [
      x for x in get_wiki_page_content(voucher_page).strip().split("\n\n") if x
  ]
  total_count = len(vouchers_and_ids)
  if len(vouchers_and_ids) >= 5:
    vouchers_and_ids = vouchers_and_ids[-5:]
  vouchers_to_ids = get_vouchers_to_ids_from_wiki_content(vouchers_and_ids)
  content = "u/" + author + " has " + str(total_count) + " vouches.\n\n"
  if config.usernames_to_info[author]["vouch_id"]:
    content += (
        "View their vouch thread [here](https://redd.it/"
        + config.usernames_to_info[author]["vouch_id"]
        + ").\n\n"
    )
  vouch_text = ""
  for _, post_id in vouchers_to_ids.items():
    if not post_id:
      continue
    comment = reddit.comment(post_id)
    # Do a bunch of stuff to avoid bad comments
    try:
      comment.author
    except:
      continue
    if not comment or not comment.author:
      continue
    link = comment.permalink
    vouch_content = "u/" + comment.author.name + " - "
    if len(comment.body) > 80:
      vouch_content += comment.body[:80] + "..."
    else:
      vouch_content += comment.body
    while "\n" in vouch_content:
      vouch_content = vouch_content.replace("\n", "")
    vouch_text += "* [" + vouch_content + "](" + link + ")\n\n"
  if vouch_text:
    content += (
        "Below is a sample of their most recent vouches:\n\n" + vouch_text
    )
  return content.strip()


def get_parent_post(comment):
  parent_post = comment
  while parent_post.__class__.__name__ == "Comment":
    parent_post = parent_post.parent()
  return parent_post


def is_top_level(comment, parent_post):
  return comment.parent() == parent_post


def get_vouch_thread_username(post, config):
  for username, info in config.usernames_to_info.items():
    if post.id == info["vouch_id"]:
      return username
  return None


def get_vouchers_to_ids_from_wiki_content(vouchers_and_ids):
  vouchers_to_ids = {}
  for voucher_and_id in vouchers_and_ids[::-1]:
    if not voucher_and_id:
      continue
    if ":" not in voucher_and_id:
      voucher_and_id += ":"
    voucher = voucher_and_id.split(":")[0]
    post_id = voucher_and_id.split(":")[1]
    if not voucher or not post_id:
      print("Voucher " + str(voucher) + " or id " + str(post_id) + " is None.")
      continue
    vouchers_to_ids[voucher] = post_id
  return vouchers_to_ids


def get_flair_string(config, username):
  info = config.usernames_to_info[username]
  account_age_datetime = datetime.datetime.fromtimestamp(
      info["account_creation_date"]
  )
  current_datetime = datetime.datetime.fromtimestamp(current_time)
  delta = relativedelta(current_datetime, account_age_datetime)
  months = (delta.years * 12) + delta.months
  if months < 1:
    return NEW_USER_FLAIR, 0, 0
  if months < 12:
    timestring = str(months) + " months"
  else:
    if delta.months < 6:
      month_string = ""
    else:
      month_string = ".5"
    if delta.years == 1 and not month_string:
      timestring = "1 year"
    else:
      timestring = str(delta.years) + month_string + " years"
  if info["vouch_count"] == 1:
    flair_text = timestring + " - " + str(info["vouch_count"]) + " Vouch"
  else:
    flair_text = timestring + " - " + str(info["vouch_count"]) + " Vouches"
  return flair_text, info["vouch_count"], months


def update_flair(config, username):
  flair_string, vouch_count, months = get_flair_string(config, username)
  info = config.usernames_to_info[username]
  if info["flair"] == flair_string:
    return False
  info["flair"] = flair_string
  if flair_string == NEW_USER_FLAIR:
    flair_template_id = RED_FLAIR_TEMPLATE_ID
  else:
    flair_template_id = get_flair_template(months, vouch_count)
  # End early if the user is banned
  ban_note = "".join([str(ban) for ban in sub.banned(redditor=username)])
  if ban_note:
    return True
  try:
    sub.flair.set(
        username, text=flair_string, flair_template_id=flair_template_id
    )
  except:
    print(
        "Unable to set flair `"
        + flair_string
        + "` with template ID "
        + flair_template_id
        + " for u/"
        + username
        + ". Skipping..."
    )
  return True


def get_messages(reddit):
  messages = []
  to_mark_as_read = []
  try:
    for message in reddit.inbox.unread():
      to_mark_as_read.append(message)
      if message.was_comment:
        continue
      messages.append(message)
  except Exception as e:
    print(
        "Failed to get next message from unreads with error message "
        + str(e)
        + ". Ignoring all unread messages and will try again next time."
    )
  for message in to_mark_as_read:
    try:
      message.mark_read()
    except Exception as e:
      print(
          "Unable to mark message as read with error message "
          + str(e)
          + ". Leaving it as is."
      )
  return messages


def main():
  config = get_config(sub)
  if not config:
    print("Failed to get config from wiki page.")
    return
  # First in the list is the oldest post
  new_posts = [
      x
      for x in sub.new(limit=num_posts_to_check)
      if x.created_utc > config.last_checked_post_time
  ][::-1]
  new_comments = [
      x
      for x in sub.comments(limit=num_comments_to_check)
      if x.created_utc > config.last_checked_comment_time
  ][::-1]
  for post in new_posts:
    config.last_checked_post_time = post.created_utc
    # Only selling posts are allowed
    if "[selling]" not in post.title.lower():
      continue
    # Ignore removed posts
    if not post.is_robot_indexable:
      continue
    author = post.author.name.lower()
    # Make new vouch threads
    if (
        author not in config.usernames_to_info
        or not config.usernames_to_info[author]["vouch_id"]
    ):
      post_id = make_vouch_thread(author, sub, config)
      try:
        sub.message(
            subject="New Vouch Thread Created",
            message="A new vouch thread has been created for u/"
            + author
            + ". Please [view it here](https://redd.it/"
            + post_id
            + "). Thank you!",
        )
      except Exception as e:
        print(
            "Unable to send mod mail message after making new vouch thread"
            " for u/"
            + author
            + " with error "
            + str(e)
            + ". Thread can be found at https://redd.it/"
            + post_id
        )
      try:
        reddit.redditor(author).message(
            subject="A Vouch Thread Has Been Created For You!",
            message=new_vouch_thread_message_text.format(post_id) + kofi_text,
        )
      except Exception as e:
        print(
            "Unable to send private message after making new vouch thread"
            " for u/"
            + author
            + " with error "
            + str(e)
            + ". Thread can be found at https://redd.it/"
            + post_id
        )
      config.usernames_to_info[author]["vouch_id"] = post_id
      # Set creation time to when their vouch post was first made
      if not config.usernames_to_info[author]["account_creation_date"]:
        config.usernames_to_info[author][
            "account_creation_date"
        ] = post.created_utc
    # Make summary comment
    comment_text = post_summary(post, author, config)
    comment = post.reply(body=comment_text + kofi_text)
    comment.mod.distinguish(how="yes", sticky=True)
    comment.mod.lock()
  for comment in new_comments:
    try:
      comment.refresh()
    except:
      continue
    config.last_checked_comment_time = comment.created_utc
    parent_post = get_parent_post(comment)
    if not is_top_level(comment, parent_post):
      continue
    vouch_thread_username = get_vouch_thread_username(parent_post, config)
    commenter_username = comment.author.name.lower()
    if not vouch_thread_username:
      continue
    voucher_page = get_wiki_page(
        sub, vouches_wiki_name.format(vouch_thread_username)
    )
    vouchers_and_ids = get_wiki_page_content(voucher_page).split("\n\n")
    vouchers_to_ids = get_vouchers_to_ids_from_wiki_content(vouchers_and_ids)
    # Can't vouch more than once
    if commenter_username in vouchers_to_ids:
      continue
    # Can't vouch for yourself
    if commenter_username == vouch_thread_username:
      continue
    # Bots don't count
    if commenter_username == bot_username.lower():
      continue
    # Ignore removed comments
    if comment.banned_by:
      continue
    # Update Wiki page
    vouchers_to_ids[commenter_username] = comment.id
    update_vouchers_page(
        voucher_page,
        "\n\n".join([v + ":" + i for v, i in vouchers_to_ids.items()]),
    )
    config.usernames_to_info[vouch_thread_username]["vouch_count"] = len(
        vouchers_to_ids
    )
    comment.reply("Vouch counted!" + kofi_text)
    update_flair(config, vouch_thread_username)
  # Update user flairs for dates and such
  for user in list(config.usernames_to_info.keys()):
    update_flair(config, user)
  try:
    update_wiki_config(get_wiki_page(sub, config_wiki_name), config)
  except Exception as e:
    print(
        "Unable to update wiki page for "
        + config_wiki_name
        + " with error "
        + str(e)
    )
  # Update vouch threads with user-provided text
  for message in get_messages(reddit):
    if not message.author:
      continue
    author = message.author.name.lower()
    # Ignore folks who have been banned
    try:
      ban_note = "".join([ban.note for ban in sub.banned(redditor=author)])
    except Exception as e:
      print(
          "Unable to verify that u/"
          + author
          + " is not banned from the sub when processesing their request to"
          " change their vouch thread text. Skipping their request..."
      )
      continue
    if ban_note:
      print(
          "Banned user u/"
          + author
          + " attempted to update their vouch thread text with the following"
          " text:\n\n"
          + message.body
      )
      continue
    # Ignore folks who don't have a vouch thread
    if author not in config.usernames_to_info:
      continue
    vouch_id = config.usernames_to_info[author]["vouch_id"]
    if not vouch_id:
      try:
        message.reply(
            "Sorry, but you do not currently have a vouch thread. Please make a"
            " post to the sub and wait for your vouch thread to be created"
            " before attempting to update it. Thanks!"
        )
      except Exception as e:
        print("Unable to reply to u/" + author)
      continue
    try:
      vouch_thread = reddit.submission(id=vouch_id)
      text = vouch_thread.selftext
      text = text.split("\n\n---\n\n")[0]
      text = text + "\n\n---\n\n" + message.body
      vouch_thread.edit(body=text)
      updated = True
    except Exception as e:
      print("Unable to update vouch thread with error message " + str(e))
      updated = False
    if updated:
      try:
        message.reply(
            "I've successfully updated your post. Please [view it"
            " here](https://redd.it/"
            + vouch_id
            + "). Thank you!"
            + kofi_text
        )
      except Exception as e:
        print(
            "Unable to reply to u/"
            + author
            + " when updating their vouch thread with error "
            + str(e)
        )
      try:
        sub.message(
            subject="Vouch Thread Text Has Been Updated",
            message="Vouch thread text for u/"
            + author
            + " has been updated and [can be viewed here](https://redd.it/"
            + vouch_id
            + "). See the changed contents below:\n\n---\n\n"
            + message.body,
        )
      except Exception as e:
        print(
            "Unable to send mod mail after updating u/"
            + author
            + "'s vouch thread with error "
            + str(e)
        )


if __name__ == "__main__":
  try:
    main()
  except Exception as e:
    print(
        "["
        + str(time.time())
        + "] Main failed with error "
        + str(e)
        + " and stack trace\n\n"
        + traceback.format_exc()
    )

