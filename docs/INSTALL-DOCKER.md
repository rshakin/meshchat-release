# Install MeshChat with Docker

One container serves the web page and talks to your MeshCore radio. You set the radio up in the page.

This MeshChat is not related to other projects called MeshChat, such as Reticulum MeshChat.

These instructions are for MeshChat version 1.1.16. **Settings → Status and actions** shows the version you run.

## What you need
- A 64-bit Linux computer that stays on. ARM boards, such as a Raspberry Pi, are untested.
- Docker Engine with the Compose plugin (`docker compose version` shows version 2 or newer), and `git`.
- About 2 GB of free disk, and internet access while the image is built.
- A radio with MeshCore **companion** firmware, connected by USB cable to this computer, or reachable on your home network.

If `docker` answers "permission denied", put `sudo` in front of the `docker` commands below.

## Before you connect a radio
MeshChat takes over the radio it connects to:

- It sets the radio's clock.
- It copies the contacts and channels to the server, then **clears the channel slots on the radio** and, once it has made a backup, **removes contacts from the radio**. The radio keeps only what MeshChat needs there (favorites, saved repeater logins, people you have direct messages with). MeshChat keeps the full list.
- Another app used with the radio afterwards may find channels and contacts missing. If you may go back, note your channel names and keys, and export your contacts, first.
- Only one program can use the radio at a time. Close phone and desktop apps that are connected to it.

**There is no password until you set one.** Anyone who can reach the page can read your messages and send over your radio. Set a password during setup, and do not open MeshChat to the internet.

## Install
Replace `<repository-url>` with the address you got MeshChat from.

```
git clone <repository-url> meshchat-src
mkdir meshchat
cp meshchat-src/deploy/docker/compose*.yaml meshchat/
cp meshchat-src/deploy/docker/env.example meshchat/.env
cd meshchat
```

Open `.env` and set your time zone (`TZ`). Change `MESHCHAT_PORT` if port 8000 is taken. For a USB radio, also do the next section. Then:

```
docker compose up -d --build
docker compose ps
```

The first build can take a few minutes. When the status shows `healthy`, open `http://<server-address>:8000`.

Run all later `docker compose` commands in this `meshchat` folder. Your data is in `meshchat/data`.

## USB radio
Plug the radio in and find its fixed name:

```
ls -l /dev/serial/by-id/
```

In `.env`, remove the `#` from these two lines and put your radio's name in:

```
COMPOSE_FILE=compose.yaml:compose.usb.yaml
MESHCHAT_USB_DEVICE=/dev/serial/by-id/usb-YOUR_RADIO
```

Run `docker compose up -d`. In the page the radio is listed as `ttyUSB0`, whatever it is called on the server.

The radio has to be plugged in when the container starts. After unplugging it, run `docker compose up -d --force-recreate`. Docker Desktop on macOS or Windows generally cannot pass a USB device into a container; use Linux.

## Network radio
Nothing to change in any file. Have the radio's address and port ready (usually `5000`), and give the radio a fixed address in your router. The page accepts only addresses on your own network.

## Set it up in the page
A new install opens a setup guide. The user guide describes it under [First setup](USER-GUIDE.md#first-setup).

## Ports and addresses
| Port | Use |
|---|---|
| `8000` on the server (`MESHCHAT_PORT`) | The page, its data and live updates |
| `5000` on a network radio | MeshChat connects out to it; nothing to open on the server |

For https, put your own reverse proxy in front. It must pass on WebSockets and the `Host` header (or send `X-Forwarded-Host`).

[Phone alerts](USER-GUIDE.md#phone-alerts) need that https address, and the server must be able to reach the phone
maker's push service on the internet. If a test alert is refused with `BadJwtToken`, add
`MESHCORE_VAPID_SUBJECT: "mailto:you@example.com"` (an address of your own) under `environment` in the compose file.

## Backup and restore
What a backup holds, when one is made and how to restore it in the page are in the user guide under [Backup and restore](USER-GUIDE.md#backup-and-restore). This part is what you do on the server.

The backups are in `data/backups`, on the same disk as the data. Keep a copy somewhere else, in either of two ways.

**Second copy, automatic.** Mount a folder from another machine on this computer, then set these in `.env`:

```
COMPOSE_FILE=compose.yaml:compose.backup-copy.yaml
MESHCHAT_BACKUP_COPY=/mnt/YOUR_SHARE/meshchat
```

With a USB radio the first line is `COMPOSE_FILE=compose.yaml:compose.usb.yaml:compose.backup-copy.yaml`. Run `docker compose up -d`, then switch on **Settings → Contacts → Second copy**.

**Whole install, by hand.** This also keeps your sign-in and settings:

```
docker compose stop
sudo tar -czf ../meshchat-copy.tar.gz data .env compose*.yaml
docker compose start
```

To move to a new computer, follow **Install** up to `cd meshchat`, run `sudo tar -xzf <path>/meshchat-copy.tar.gz`, check `.env`, then `docker compose up -d --build`.

**Restore when the page does not open:**

```
docker compose stop
docker compose run --rm meshchat ls data/backups
docker compose run --rm meshchat /app/.venv/bin/python tools/restore_backup.py data/backups/<folder> data/meshcore.db
docker compose up -d
```

## Update
Note which source you have now (it is your way back), then fetch and rebuild:

```
git -C ../meshchat-src rev-parse --short HEAD
git -C ../meshchat-src switch main
git -C ../meshchat-src pull
cp ../meshchat-src/deploy/docker/compose*.yaml .
docker compose up -d --build
docker compose ps
```

MeshChat makes a backup before the new version touches the database. Reload open browser tabs.

## Going back
An update can change the database, so go back to the old version **and** the backup made before the update. Messages and changes since the update are lost.

```
docker compose stop
docker compose run --rm meshchat sh -c 'grep -l before-upgrade data/backups/*/backup.json'
```

The last line names the newest backup made before an update. Use its folder name below, and what you noted before the update:

```
git -C ../meshchat-src checkout <noted-version>
cp ../meshchat-src/deploy/docker/compose*.yaml .
docker compose build
docker compose run --rm meshchat /app/.venv/bin/python tools/restore_backup.py data/backups/<folder> data/meshcore.db
docker compose up -d
```

## Common problems
Start with `docker compose ps` and `docker compose logs --tail 50`. Logs can hold names and keys: read them through before sharing.

| Problem | What to do |
|---|---|
| `set MESHCHAT_SOURCE in .env` | Run the command in the `meshchat` folder, and check that `.env` is there |
| `port is already allocated` | Set another `MESHCHAT_PORT` in `.env`, then `docker compose up -d` |
| Container does not start: `error gathering device information` | The USB radio is missing or its name in `.env` is wrong |
| `confusing device mapping`: the radio's name contains `:` | Use the device the name points to, for example `/dev/ttyACM0` (it can change when you replug) |
| `bind source path does not exist` | The second copy folder in `.env` is missing: mount or create it |
| No USB device in the page | Check the two USB lines in `.env`, then `docker compose up -d` and "Look again" |
| "No radio answered" | Power and cable or address; companion firmware; no other program connected to the radio |
| "Use the radio's address on your own network" | Public addresses and the server's own `127.0.0.1` are refused |
| The setup guide does not appear | Use **Settings → Connection** |
| "To change the radio, switch sign-in on" | **Settings → Security**, then change it |
| "A different radio answered" | MeshChat has not touched it. Check it is the one you mean, then accept it on **Settings → Connection** |
| No message box | **Settings → Personal → Allow sending messages** |
| "Requests from other websites are not allowed" | Fix the proxy's `Host` header, or set `MESHCHAT_ALLOWED_ORIGINS` in `.env` |
| Forgot the password | See [Sign-in password](USER-GUIDE.md#sign-in-password) |
| Not starting: no backup could be made before an update | Free some disk space, check that `data` can be written, start again |

## Remove
`docker compose down` removes the container; `data` stays until you delete it.
