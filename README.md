# NodePhone

A desktop SIP softphone for RFC 3261 servers, IP-PBXs, and SIP trunks. It registers one or more accounts and places or receives calls with Chromium's WebRTC media engine.

## Stack

- Electron, Vite, React, and TypeScript
- Tailwind CSS and Lucide
- [sip.js](https://github.com/onsip/SIP.js) for SIP over WebSocket
- A local UDP, TCP, and TLS bridge in `electron/sip-transport-bridge.ts` for registrars that are not WebSocket servers
- Electron `safeStorage` for SIP and TURN passwords
- `electron-store` for accounts (without passwords), contacts, call history, and audio preferences

The renderer is isolated: `contextIsolation` is on, `nodeIntegration` is off, and the preload script exposes `window.sipDesktop`.

## Scripts

```bash
npm install
npm run dev
npm run typecheck
npm run lint
npm test
npm run build
npm run preview
```

`preview` launches the production build. On a machine without a display, run it under `xvfb-run`.

## Accounts

Each account has a display name, SIP username, optional authorization ID, domain, optional outbound proxy, transport, expiry, STUN servers, and optional TURN servers.

Transports:

- `WSS` and `WS` connect sip.js directly to the WebSocket URL.
- `UDP` (5060), `TCP` (5060), and `TLS` (5061) start a loopback WebSocket. The main process rewrites Via and Contact, then forwards the message to the trunk. Responses are mapped back so sip.js can match the transaction.

Passwords are encrypted with `safeStorage` and kept out of the settings file. If Linux has no secret service, Electron's `basic_text` backend is used. That store is still ciphertext, not the password itself, and the settings screen says so.

## Calls

Outbound calls support early media (`183 Session Progress`) by attaching the remote audio stream before `200 OK`. In a call you can mute, hold and resume (`re-INVITE` with `a=sendonly` / `a=sendrecv`), send DTMF (RFC 4733, then SIP INFO), and transfer blind or attended (`REFER`, with `Replaces` for attended).

Incoming calls show an in-app prompt, an OS notification, and a tray update, including while the window is hidden. Ringtone and call audio can use different output devices. Device lists follow `devicechange`.

Offered audio codecs are ordered Opus, PCMU, PCMA, G.722, then `telephone-event`.

## Call records

When a call starts, NodePhone can `POST /calls` and then `PATCH /calls/{callId}` as the call changes state. The local history list is unchanged. If the API is not configured, the remote write is skipped and the call still completes.

The API base URL, region, and AWS credentials come from Settings → Call records, or from the environment when a setting is left blank. A saved setting wins over the environment.

| Setting | Environment fallback |
| --- | --- |
| API base URL | `NODEPHONE_CALLS_API_URL` |
| Region | `NODEPHONE_CALLS_REGION`, then `AWS_REGION`, then `AWS_DEFAULT_REGION` |
| Access key ID | `NODEPHONE_CALLS_ACCESS_KEY_ID`, then `AWS_ACCESS_KEY_ID` |
| Secret access key | `NODEPHONE_CALLS_SECRET_ACCESS_KEY`, then `AWS_SECRET_ACCESS_KEY` |
| Session token | `NODEPHONE_CALLS_SESSION_TOKEN`, then `AWS_SESSION_TOKEN` |

The base URL is the stack's `ApiEndpoint`, for example `https://abc123.execute-api.us-west-2.amazonaws.com`. If the region is blank and the host is an `execute-api` hostname, the region is taken from that host. Requests are signed with AWS Signature Version 4 for `execute-api`. Signing secrets are not written to the log. Secret access keys use the same OS credential store as SIP passwords.

`extension` on the record is the registered SIP user. `queueName` and `queueExtension` are separate: the queue's name and the queue's own extension. A header or the redirecting URI fills whichever one it actually identifies, and the other stays empty. `X-Queue-Wait-Time` and the other queue-wait headers become `queueWaitSeconds` when they parse as seconds. The phone also patches `ringSeconds`, `talkSeconds` (answered time with hold removed), `holdSeconds`, `muteSeconds`, and `earlyMediaSeconds` from timestamps it observed. It does not send a duration it did not measure. `durationSeconds` is still left for the API. A new call is `ringing`. Answer, including hold, stays `answered`. An unanswered end is `missed`, a SIP error or timeout is `failed`, and `REFER` is `transferred`.

Registration retries use exponential backoff. `401` / `403` / `407` stop the retry until the credentials are saved again or you press Retry. Sleep/wake uses Electron's `powerMonitor` resume event to register again.

## What a live trunk still has to prove

Unit tests cover SIP header rewriting, TCP framing, codec ordering, secret stripping, and a loopback UDP bridge. They do not prove:

- `200 OK` registration against a real registrar
- two-way audio, including carrier early media
- hold, transfer, or DTMF against a PBX
- certificate validation against a provider's TLS trunk

Those need a SIP server. Point an account at one and confirm the registration lamp and a test call. A local registrar for that check is in [`lab/README.md`](lab/README.md).
