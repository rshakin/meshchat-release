# MeshChat user guide

**Note on the name:** this MeshChat, a web page for MeshCore radios, is not related to other projects called MeshChat,
such as Reticulum MeshChat.

- [What MeshChat does](#what-meshchat-does)
- [What you need](#what-you-need)
- [First setup](#first-setup)
- [Everyday use](#everyday-use)
- [Sign-in password](#sign-in-password)
- [Backup and restore](#backup-and-restore)
- [Limits](#limits)
- [License and credits](#license-and-credits)

## What MeshChat does

MeshChat is a web page for a [MeshCore](https://github.com/meshcore-dev/MeshCore) mesh radio. A small server stays
connected to the radio, keeps your messages and contacts, and shows them in any browser on your network.

- Channels and direct messages, with unread counts and mentions.
- Delivery marks on what you send.
- A list of the people and repeaters your radio has heard.
- Readings and an admin console for your repeaters.
- Radio settings, backups and an optional password.
- A phone layout.

Everything is stored on your server. The page loads nothing from other websites.

## What you need

- A radio with MeshCore **companion** firmware, reachable over your network or plugged into the server by USB.
- A computer that stays on and runs Docker.
- A web browser.

Close other programs and apps that connect to the same radio: MeshChat needs it to itself.

Installing is described in [Install with Docker](INSTALL-DOCKER.md).

## First setup

**MeshChat takes over the radio it connects to** and changes the channels and contacts stored on it. Read
[Before you connect a radio](INSTALL-DOCKER.md#before-you-connect-a-radio) first.

Open MeshChat in your browser (port 8000 unless you chose another). A new install shows a setup guide:

1. **Sign-in password** (recommended). You can skip it and switch it on later.
2. **Find your radio.**
   - *Network:* type the radio's address and port. Only addresses on a home or private network are accepted.
   - *USB:* pick the device from the list. The server must first be told to share the device with MeshChat (see the
     install instructions); until then the list is empty.
3. **Test connection.** This reads the radio's name and changes nothing.
4. **About you:** your repeater, words that count as a mention, how long things stay listed, and whether sending is
   allowed (it is, unless you untick it; adverts and repeater requests still work with it off).
5. **Save and connect.**

"Finish later" closes the guide. The same choices are under **Settings, Connection** and **Settings, Personal**.

MeshChat remembers which radio it uses. If a different radio answers, it is left alone until you accept it, and a
backup is made first. Changing the radio after the first setup needs the sign-in password to be on.

Check **Settings, Radio** before you send: your radio's name, and a region preset or frequency settings that match
your local mesh. Follow the radio rules where you live.

## Everyday use

### Messages
- Choose a channel or a person in the sidebar, type, and press Enter. Sending goes out over the radio.
- Messages are short. The counter shows the room left: 160 bytes for a direct message, a little less in a channel
  because your radio's name travels with the text.
- A channel message close to that room still sends, but the radio cannot report who repeated it. The counter says so
  while you type, and the sent message shows **repeats not shown**.
- **Sent** turns into **✓ Sent** when a repeat of your channel message is heard, with how many times. A direct message
  turns into **✓ Delivered** when the other side confirms it, with the number of hops when known.
- The scope button next to a channel's name shows the region scope the next message goes out with, and keeps it
  for every message after, on every device. Each region has its own colour and shape, the same everywhere
  (button, menu, message labels). When a message arrives in the channel with a region from your saved list, the
  button switches to it and says **auto**; hover it to see which message it came from. A scope you pick yourself
  wins until a newer message with a saved region arrives. Messages with no scope, or a region you have not
  saved, change nothing. "Channel setting" in the menu drops your pick and uses the channel's own setting again.
  A message sent with another scope than the channel setting shows its scope. Region names are case-sensitive.
- Save the region names you use under Settings, Radio, **Saved regions**. They are offered wherever you choose a
  scope, on every device. Removing one changes no channel and no past message.
- In a channel, type `@` to mention someone. Click a sender's name to block that name or key (unblock under
  Settings, Radio).
- Add a channel with the **+** next to Channels: a public hashtag channel, a private channel with a key, or an invite
  link. A channel's menu offers favorite, mute, hide, invite link and delete.
- Add a person with the **+** next to Direct messages, using their public key or a contact link.
- Older direct messages drop out of the sidebar after a few days; search still finds them.

### Mentions
Add your words under **Settings, Personal**. Messages from others that contain one are collected under Mentions until
you dismiss them. The bell button sets the alerts for this browser: a sound, a flashing tab title and, over https, a
desktop notification.

### Nodes
The Nodes page lists everyone your server knows, filtered by type and by when they were last heard. A node's details
show its route, with tools to discover a path, trace it, set a route yourself, copy a contact link, or show its
position on OpenStreetMap if it shares one.

### Repeaters
Add your repeater with the **+** next to My repeaters, with a guest or admin password if you want one. Saved passwords
are stored encrypted on the server and are not shown again. **Ask now** reads the repeater over the radio, the
Neighbours tab asks it who it hears, and the Console (admin login) sends it commands. Some commands change its
settings.

**Automatic readings** let MeshChat read repeaters by itself, so their pages build up a history. They are off until you
switch them on, under **Settings, Repeaters** (on a phone: Radio, My repeaters) or with **Read this repeater
automatically** on a repeater's page.

- Up to 8 repeaters. Each shows when it was last read.
- **How often** is one choice for all of them. The more repeaters, the longer the shortest choice, so that these stay at
  24 readings a day in total. The times are fixed hours of the day (UTC).
- **Also read repeaters with a known route every hour** adds hourly readings, outside that daily total, for repeaters
  that are not reached by flood.
- Every reading is a request over the radio. A repeater that does not answer is tried again next time. If one never
  answers, set its login on its page and press **Ask now** once.
- MeshChat keeps 30 days of readings.

### Contacts
The server keeps every contact; the radio holds only as many as it has room for (favorites, saved logins and people
you message come first). **Settings, Contacts** shows how full the radio is, exports and imports contact lists, and
removes contacts not heard for 180 days. A contact you delete stays deleted until you add it again.

### On a phone
Phones get their own layout with the tabs Chats, Unread and Radio. Swipe a chat to the left for more actions. Use
"Add to Home Screen" in the browser to open MeshChat like an app.

Your settings, favorites, read marks and hidden channels are kept on the server, so every browser and phone shows the
same. The sound and tab title choices belong to each browser.

### Phone alerts
A phone can show a notification for new messages while MeshChat is closed. It is off until you switch it on, on each
phone: **Radio, Phone alerts**.

What it needs:

- MeshChat on an **https address** that the phone trusts. Put your own reverse proxy with a certificate in front of it
  (see [Install with Docker](INSTALL-DOCKER.md)).
- On an iPhone: iOS 16.4 or newer, and MeshChat opened from its Home Screen icon (in Safari: Share, Add to Home Screen).
- Internet access for the server, to the phone maker's push service (Apple: `*.push.apple.com`).

Choose direct messages and messages that mention you (both on at first) and, if wanted, every channel message. Muted
channels and blocked senders never alert, hidden channels only for a mention, and one phone gets at most 20 alerts a
minute. **Send a test alert** shows whether they arrive.

The Home Screen icon shows a red number: the same one as on the **Unread** tab. While MeshChat is closed it changes only
when an alert arrives, so a message of a kind you did not choose is added with the next alert, and reading on another
device shows once you open MeshChat again. Muted and hidden channels and blocked senders are not counted. Where a phone
or browser has no such number, nothing changes.

An alert carries the sender and the message through that push service, encrypted so that only your phone can read it.
With a sign-in password on, only phones that are signed in get alerts: signing a phone out, or its sign-in running out,
stops them until you sign in on it again. **With sign-in off, anyone who can reach MeshChat can switch on alerts for
their own phone**; the screen shows how many devices have them.

## Sign-in password

**It is off on a new install: anyone who can reach MeshChat can then read and send messages and change the radio.**
Switch it on in the setup guide or under **Settings, Security**.

- One password for everyone, at least 8 characters. There are no separate user accounts.
- You get a **recovery code**, shown once. Keep it outside MeshChat. It sets a new password if you forget yours.
- A device stays signed in for 90 days, or until the browser closes if you untick that. Changing the password signs
  the other devices out.
- A summary with counts only (`/api/status`) stays readable without signing in, for dashboards.
- Lost both password and code: on the server, in the MeshChat folder, run
  `docker compose exec meshchat /app/.venv/bin/python -m app.reset_sign_in`. This switches sign-in off; messages and
  contacts stay.

MeshChat itself speaks plain http, so a password sent to it can be read on your network. **Do not put MeshChat on the
internet.** To reach it from outside, use a VPN. If you put an https proxy in front of it (not yet tested by this
project), let the proxy pass the `Host` header on.

## Backup and restore

A backup holds the database (messages, contacts, channels, settings) and the secret key. It does not hold the sign-in
password.

- Made every night after 3:00 server time, before every upgrade, before a restore, a change of radio or a clean-up of
  contacts, and whenever you press **Back up now** under **Settings, Contacts**.
- Kept for 7 days in `data/backups` on the server.

**Keep a copy on another machine**, because the backups sit on the same disk as the data. Mount a folder from another
machine on the server, give it to MeshChat as described in the
[install instructions](INSTALL-DOCKER.md#backup-and-restore), then switch on **Second copy** under Settings, Contacts.

**A backup contains your private key and your messages.** Keep the folder private, use one folder per install, and
never add a backup to a git repository or send it to anyone.

**Restore from the page:** Settings, Contacts, Restore a backup. MeshChat checks the backup, saves the current data,
restarts and puts the backup in place. Everything added since then disappears from MeshChat. On a new install, connect
the second-copy folder first; its backups then appear in the list.

**Restore without the page** is done on the server: see the
[install instructions](INSTALL-DOCKER.md#backup-and-restore).

Contact export is a separate file with names, keys and positions. It has no messages, passwords or private key.

## Limits

- One radio per MeshChat, over your network or USB. Bluetooth can only be set in the server settings and has not been
  tried.
- One shared password; no user accounts.
- Phone alerts and desktop notifications need https; on plain http you get the sound and the tab title.
- No built-in map.
- Automatic repeater readings: 8 repeaters at most, and no more often than once an hour.
- Room servers are listed and can be added, but there is no screen for using them. Sensors cannot be added.
- No bots, MQTT or webhooks. Rebooting or disconnecting the radio is not offered.
- MeshChat shows the messages it received; it cannot fetch older history from the mesh.
- The page is in English only.
- This is a young project (version 1.1.16). Keep backups.

## License and credits

MeshChat is under the MIT License: see [`LICENSE`](../LICENSE). Parts of it come from others, under their own terms:

- The server in `meshchat-backend/` is based on
  [Remote Terminal for MeshCore](https://github.com/jkingsman/Remote-Terminal-for-MeshCore) by Jack Kingsman, under
  the MIT License. See [`meshchat-backend/LICENSE.md`](../meshchat-backend/LICENSE.md). The radio region presets come
  from it too.
- The radio link uses the [meshcore](https://github.com/meshcore-dev/meshcore_py) Python library (MIT), for the
  [MeshCore](https://github.com/meshcore-dev/MeshCore) protocol.
- The packet decoder is based on [meshcore-decoder](https://github.com/michaelhart/meshcore-decoder) by Michael Hart
  (MIT).
- The server also uses FastAPI, Uvicorn, Pydantic Settings, aiosqlite, PyCryptodome, PyNaCl and argon2-cffi,
  each under its own license.

[`meshchat-backend/LICENSES.md`](../meshchat-backend/LICENSES.md) lists everything from others that ships with
MeshChat, with the license texts. The Docker image also holds Python and a Debian system, whose programs have their own
licenses (many are under the GNU GPL).

MeshChat is not an official MeshCore product, and is not related to other projects called MeshChat, such as Reticulum
MeshChat.
