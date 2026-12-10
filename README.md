# MeshChat

A calm, messenger-style web page for a [MeshCore](https://github.com/meshcore-dev/MeshCore) mesh radio. A small server
stays connected to your radio, keeps your messages and contacts, and shows them in any browser on your network.

**Note on the name:** MeshChat is not related to other projects called MeshChat, such as Reticulum MeshChat.

- Channels and direct messages, with unread counts, mentions and delivery marks.
- Region scopes: pick one per channel, keep your own list of regions, and see which scope a message used.
- The people and repeaters your radio has heard, with route tools.
- Readings (on request or automatic) and an admin console for your repeaters.
- Radio settings, nightly backups, restore from the page and an optional password.
- A phone layout, with phone alerts over https.

Everything is stored on your own server.

This is version 1.1.16.

## Screenshots

All names and messages shown here are made up.

### On a computer

**Chats and channels**, with delivery marks and what is known about the channel:

![A channel with messages, delivery marks and channel details](docs/screenshots/desktop-chat.png)

**Nodes** your radio has heard:

![The list of repeaters and people, with when they were heard and their route](docs/screenshots/desktop-nodes.png)

**Repeater readings:**

![Battery, temperature, noise floor and traffic of a repeater over seven days](docs/screenshots/desktop-repeater.png)

**Settings**, here the automatic repeater readings:

![Choosing which repeaters are read automatically and how often](docs/screenshots/desktop-settings.png)

### On an iPhone

<p>
  <img src="docs/screenshots/iphone-chats.png" width="240" alt="The list of channels and direct messages on an iPhone">
  <img src="docs/screenshots/iphone-chat.png" width="240" alt="A channel on an iPhone">
  <img src="docs/screenshots/iphone-repeater.png" width="240" alt="Repeater readings on an iPhone">
  <img src="docs/screenshots/iphone-radio.png" width="240" alt="The radio and its settings on an iPhone">
</p>

## What you need

- A radio with MeshCore **companion** firmware, reachable over your network or by USB.
- A computer that stays on and runs Docker.

## Get started

1. [Install with Docker](docs/INSTALL-DOCKER.md).
2. Open MeshChat in your browser and follow the setup guide.
3. Read the [user guide](docs/USER-GUIDE.md), including
   [backup and restore](docs/USER-GUIDE.md#backup-and-restore) and the [limits](docs/USER-GUIDE.md#limits).

**Before you start:** the password is off until you switch it on, and MeshChat speaks plain http. Use it on a network
you trust and do not put it on the internet.

## License and credits

MeshChat is under the [MIT License](LICENSE). The server is based on
[Remote Terminal for MeshCore](https://github.com/jkingsman/Remote-Terminal-for-MeshCore) by Jack Kingsman, whose
[MIT License and copyright notice](meshchat-backend/LICENSE.md) apply to that code. Further credits are in the
[user guide](docs/USER-GUIDE.md#license-and-credits), and everything else that ships with MeshChat is in the
[third-party license list](meshchat-backend/LICENSES.md).

MeshChat is not an official MeshCore product.

## Open items

- https built in (until then, put a reverse proxy in front).
- A map of nodes.
