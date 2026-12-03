# Toss

Throw photos and files between your own devices. Open Toss on a phone, tablet
or computer, connect them once, then flick a print toward a device and it lands
on that screen. Nothing to install, and everything is end-to-end encrypted.

## Features

- **Flick to send.** Picked files become prints in your hand. Flick one toward
  a device, or drag it onto the device, and it flies into that device's screen.
  The device you point at lights up before you let go. Tap a device to send your
  whole hand, or drop files from your computer straight onto a device.
- **Whole hand, full quality.** One flick sends every picked file, one after
  another. Files travel byte for byte: photos and videos are never re-compressed.
- **Paper ball.** Tap the ball button and play catch across your screens with
  any number of devices. Swipe through the ball to hit it: it keeps your speed
  and angle, a curved swipe puts spin on it so it bends, and it bounces off the
  walls. It flies to the device you aimed at, or to a random other player, and
  comes out of your device on their screen. On a phone you can also swing the
  phone to hit it (twist your wrist for spin). Drop it off the bottom and
  whoever threw it to you scores; first to 11 wins. Your best rally is
  remembered.
- **Android share menu.** Tap "Add to share menu" (or install Toss from
  Chrome's menu). Then share photos, files or links from any app, pick Toss,
  and they're in your hand ready to throw. Shared items stay on the phone until
  the app opens, and are cleared right after.
- **Throw with your phone.** Hold a print and swing the phone toward the other
  device, like throwing a card. (iPhone asks for motion access once.)
- **Live hands.** When someone lifts a print on another device, you see it
  peeking out of that device on your screen, and your screen glows when it's
  aimed at you.
- **Notes and links.** Paste text or a link, or write a note: it becomes a
  yellow note print you can throw. The receiver can copy it or open the link.
- **A real table.** Received prints can be moved around, thrown on to another
  device, or flicked off the edge to remove them. Clear the whole table at once.
- **Feel.** Soft paper sounds and phone vibration on throws and landings, with
  a mute button. Transfer speed shows under the device while sending.
- **Prints that arrive.** Incoming prints shoot out of the sender's screen and
  slide to a stop, developing from grey to sharp as the bytes arrive. Tap one to
  view it full size, then save it to the gallery (phones) or Downloads (computers).
- **Any file, any size up to 4 GB.** Photos and videos get real-shape previews.
  Other files show their type.
- **Works on old and new devices.** Android Chrome 64+, iOS/iPadOS 13+, and
  current desktop browsers. Weak devices switch to a lighter rendering mode
  automatically. Light and dark themes follow the system setting.
- **Link previews.** Sharing the site in WhatsApp, Telegram, iMessage, X or
  Slack shows a picture card with the title and description.
- **Two ways to connect.** Scan the QR code with the other device's camera, or
  type a 6-digit code that the first device must approve.
- **Fast when possible, reliable always.** Devices talk directly over WebRTC
  when the network allows it, and fall back to an encrypted relay through the
  server when it doesn't. Lost chunks are re-sent automatically.

## How it works

A group of devices shares a random 256-bit secret. It travels only in the
part of the invite link after `#`, which browsers never send to servers, or
inside an encrypted ECDH handover when you join by code. Every message and
file chunk is sealed with AES-256-GCM on the device. The server only sees an
opaque group id and encrypted bytes, and stores nothing.

## Project layout

```
server/        Node server: static files, security headers, WebSocket relay
  main.ts      entry point
  config.ts    environment settings
  http.ts      static files, link-preview tags, /health and /config
  relay.ts     rooms, join codes, frame forwarding, abuse limits
  limits.ts    rate and connection limiters
shared/        wire protocol shared by server and browser
web/           the browser app (Vite)
  public/sw.js      service worker: receives Android share-menu shares
  src/crypto.ts     group secrets, AES-GCM, ECDH code handover
  src/link.ts       WebSocket to the relay with reconnects
  src/direct.ts     WebRTC data channels
  src/transfer.ts   chunked, flow-controlled transfers
  src/session.ts    devices in the group and their messages
  src/game.ts       paper-ball game messages and their validation
  src/device.ts     device name, kind and saved group
  src/ui/           desk, prints, devices, invite, viewer, sound, phone swing,
                    and court.ts (the game: ball physics, hits and score)
test/          node:test suites for the relay, transfers, crypto, config, HTTP and ball physics
```

## Setup

Requires Node.js 24 or newer.

```bash
npm install
npm run dev        # app on http://localhost:5190, relay on :8790
```

To try two devices locally, open the app in two browser tabs.

## Configuration

Copy `.env.example` to `.env`. All settings are optional locally.

| Variable | Purpose |
| --- | --- |
| `PORT` | Port to listen on (default 8790) |
| `ORIGIN` | Allowed page origin(s) for WebSocket connections, comma separated |
| `TRUST_PROXY` | Number of reverse proxies in front of the server |
| `ICE_SERVERS` | JSON array of STUN/TURN servers for direct links |

The app needs HTTPS outside `localhost`, because browsers only allow the
encryption APIs on secure pages.

## Deploy on Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/MaXiMo000/toss)

Or by hand:

1. Push this repository to GitHub.
2. In Render, choose **New → Blueprint** and pick the repository. `render.yaml`
   creates a Docker web service with a health check.
3. Open the service URL. Set `ORIGIN` if you add a custom domain.

The relay keeps its state in memory, so run a single instance. On Render's
free plan the service sleeps when idle, so the first visit after a quiet spell
takes a little longer to load; a paid instance stays awake.

## Tests

```bash
npm test           # relay, transfer engine, crypto, config, HTTP and game
npm run typecheck
```

## License

MIT. See [LICENSE](LICENSE).
