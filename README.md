# NodePhone

A desktop SIP softphone for RFC 3261 servers, IP-PBXs, and SIP trunks. It registers one or more accounts and places or receives calls with Chromium's WebRTC media engine.

## Stack

- Electron, Vite, React, and TypeScript
- Tailwind CSS and Lucide
- [sip.js](https://github.com/onsip/SIP.js) for SIP over WebSocket
- A local UDP, TCP, and TLS bridge in `electron/sip-transport-bridge.ts` for registrars that are not WebSocket servers
- Electron `safeStorage` for SIP and TURN passwords
- `electron-store` for accounts (without passwords), contacts, watched extensions, call history, and audio preferences

The renderer is isolated: `contextIsolation` is on, `nodeIntegration` is off, and the preload script exposes `window.sipDesktop`.

## Documentation site

The GitHub Pages source is the static site in [`docs/`](docs/). It includes a showcase, a configuration tutorial, and developer notes for a local call-control bridge.

GitHub Pages is not turned on by adding these files. After this lands on `main`, publish it from the repository Pages settings: deploy from branch `main`, folder `/docs`. A project site is then served at `https://nodegeeks.github.io/node-phone/`.

To preview locally:

```bash
python3 -m http.server 8080 --directory docs
```

Open `http://127.0.0.1:8080/`.

## Scripts

```bash
npm install
npm run dev
npm run typecheck
npm run lint
npm test
npm run test:unit
npm run test:e2e
npm run coverage
npm run build
npm run preview
```

On Linux, `dev` and `preview` start a session bus when `DBUS_SESSION_BUS_ADDRESS` is missing or `autolaunch:`. Electron would otherwise run `dbus-launch`, which aborts the process before the window is shown. The sandbox stays on.

`preview` launches the production build. On a machine without a display, run it under `xvfb-run`.

## Admin portal and invites

An admin portal can sync PBX users and issue a one-time invite link or QR code. The link and QR code are a portal URL (`/i/{token}`). They do not contain the SIP password. The phone redeems that URL through the invite API. The user does not type the domain or SIP password. The admin can attach that PBX certificate or CA PEMs to the PBX connection. Redeeming an invite saves those public certificates on that account for TLS and WSS. A second PBX keeps its own certificates. The private key is not stored or sent.

The portal source is in [`admin/`](admin/). The AWS template is [`infra/admin-template.yaml`](infra/admin-template.yaml). Deploying that stack is a separate operator step. This repository does not deploy it, a PBX, or the call-records backend.

Local portal:

```bash
cd admin
npm install
npm start
```

Open `http://127.0.0.1:8787/`. See [`admin/README.md`](admin/README.md) for sign-in, 3CX XAPI, FreePBX/Asterisk lab-style users, the invite API, and how an admin creates an invite.

## Terms of service

On first launch, NodePhone shows a development disclaimer and terms of service. Sign-in and calling stay blocked until the user agrees. Agreement is stored on this computer. If the terms version changes, the app asks again. After agreement, **Terms** in the window header opens the same text.

The documentation site includes the same disclaimer and terms in [`docs/terms.html`](docs/terms.html). Those pages are not legal advice.

## Sign in

After the terms are accepted, the first screen asks the user to open an invite link or scan a QR code. The invite is a one-time portal URL such as `http://127.0.0.1:8787/i/{token}`. The QR code encodes that URL. NodePhone redeems the invite once, receives the SIP account, and registers, so the user does not need to know the PBX domain or password. After sign-in the password is stored in the OS credential store (`safeStorage`) and is not written to the settings file.

A `nodephone://invite?url=` link is accepted only when it points at that same one-time portal invite. The SIP password is not placed in the invite URL or the QR code. The domain, extension, and password form remains as a fallback. NodePhone looks up the server with SIP DNS (RFC 3263) and tries WSS, then TLS, then UDP. The last successful transport, host, and port are remembered. Advanced fields stay hidden until registration fails, then the screen shows the error and those fields.

Example invite: `http://127.0.0.1:8787/i/{token}`.

## Accounts

Each account can also keep a display name, optional authorization ID, outbound proxy, expiry, STUN servers, optional TURN servers, and an optional voicemail number. The voicemail number starts as `*97`. Clear it to keep the waiting indicator without dialing.

Transports:

- `WSS` and `WS` connect sip.js directly to the WebSocket URL.
- `UDP` (5060), `TCP` (5060), and `TLS` (5061) start a loopback WebSocket. The main process rewrites Via and Contact, then forwards the message to the trunk. Responses are mapped back so sip.js can match the transaction.

TLS and WSS verify the server certificate against the system trust store. A PBX that uses a private or self-signed certificate will not connect until that certificate or its CA is trusted. An invite can deliver the certificates the admin saved on that PBX connection. For sign-in without an invite, open advanced account settings, choose **Import PBX certificate**, or paste the PEM. Each account keeps its own certificates. NodePhone stores the PEM with the other local account settings and checks the connection against it. Verification stays on. The app does not accept an unmatched certificate, and it does not turn verification off.

Passwords are encrypted with `safeStorage` and kept out of the settings file. If Linux has no secret service, Electron's `basic_text` backend is used. That store is still ciphertext, not the password itself, and the settings screen says so.

## Calls

Outbound calls support early media (`183 Session Progress`) by attaching the remote audio stream before `200 OK`. In a call you can mute, hold and resume (`re-INVITE` with `a=sendonly` / `a=sendrecv`), send DTMF (RFC 4733, then SIP INFO), and transfer blind or attended (`REFER`, with `Replaces` for attended).

On a connected call, **Add** takes a third number. The phone dials that number without holding or transferring the original party. When the third party answers, the phone mixes the audio locally so each person hears the other two. **Drop** removes the third party and leaves the original call up. The active call panel lists who is in the conference.

Incoming calls show an in-app prompt, an OS notification, and a tray update, including while the window is hidden. Ringtone and call audio can use different output devices. Device lists follow `devicechange`.

Offered audio codecs are ordered Opus, PCMU, PCMA, G.722, then `telephone-event`.

## Voicemail

After an account registers, NodePhone subscribes to the SIP `message-summary` event and also accepts an unsolicited message-waiting `NOTIFY`. A `Voice-Message` count, in the NOTIFY body or on the message itself, lights an indicator under the window header for that account. The indicator shows the new and old counts when the header includes them. Call on that indicator, and Voicemail on the dial pad, dial the account's voicemail number. With the number left blank, the indicator still shows and nothing is dialed. The indicator clears when a later `NOTIFY` reports zero new messages or `Messages-Waiting: no`, and when the account unregisters.

## Extension presence

The Phone tab has an Extensions list under the account header. Add the extensions to watch; they are stored on this computer for the account selected in the header. While that account is registered, NodePhone sends `SUBSCRIBE` for the `dialog` event (`application/dialog-info+xml`). If that subscription is rejected or ends, it subscribes to `presence` (`application/pidf+xml`) instead.

Each row shows Idle, Ringing, On a call, or Unknown. A full dialog document with no active dialog is idle. Dialog `early`, `proceeding`, and `trying` are ringing, and ringing wins when another dialog is already confirmed. Dialog `confirmed` is on a call. PIDF `open` is idle, and `on-the-phone` is on a call. A PIDF `closed` tuple with no activity, and any other body, stays Unknown.

Removing an extension, or the account unregistering, sends `SUBSCRIBE` with `Expires: 0` and clears the lamp. The watch list itself stays until you remove the extension. Deleting the account removes its watched extensions. Unit tests classify typical NOTIFY bodies and clear lamps on unregister. A live PBX still has to accept the subscription.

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

## Call control

Other programs on this computer can control the running phone. Settings → Call control turns on an HTTP server bound to `127.0.0.1` (port `4738` unless you change it). Every request needs `Authorization: Bearer <token>` and a loopback `Host`. A request that carries a browser `Origin` is rejected, so a web page cannot drive the phone. The token is created when you enable the API and is stored with the OS credential store. Show it from that settings panel and paste it into the other program. New token replaces it immediately.

`GET /v1/phone` returns the registered accounts and the live calls. `GET /v1/events` is a server-sent stream of that same snapshot. The other routes are `POST`:

| Path | Body | Action |
| --- | --- | --- |
| `/v1/calls` | `{ "number": "1002", "accountId": "optional" }` | Dial. `201` and `{ "callId" }`. |
| `/v1/calls/{callId}/answer` | none | Answer |
| `/v1/calls/{callId}/decline` | none | Decline |
| `/v1/calls/{callId}/ignore` | none | Silence the incoming prompt |
| `/v1/calls/{callId}/hangup` | none | Hang up or cancel |
| `/v1/calls/{callId}/hold` | none | Hold |
| `/v1/calls/{callId}/resume` | none | Resume |
| `/v1/calls/{callId}/mute` | `{ "muted": true }` | Mute or unmute |
| `/v1/calls/{callId}/dtmf` | `{ "tones": "12#" }` | Send DTMF |
| `/v1/calls/{callId}/transfer` | `{ "target": "1003" }` | Blind transfer |
| `/v1/calls/{callId}/transfer` | `{ "target": "1003", "attended": true }` | Hold and dial the consult |
| `/v1/calls/{callId}/transfer` | `{ "complete": true }` | Complete the attended transfer |
| `/v1/calls/{callId}/transfer` | `{ "cancel": true }` | Drop the consult and resume |
| `/v1/calls/{callId}/conference` | `{ "number": "1003" }` | Dial a third party into the call |
| `/v1/calls/{callId}/conference` | `{ "drop": true }` | Drop the third party and keep the original call |
| `/v1/accounts/{accountId}/select` | none | Choose the account used for the next outbound call |

A successful action returns `{ "ok": true }`. Unknown calls and accounts are `404`. The phone not being ready is `503`.

```bash
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:4738/v1/phone
curl -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"number":"1002"}' http://127.0.0.1:4738/v1/calls
```

Registration retries use exponential backoff. `401` / `403` / `407` stop the retry until the credentials are saved again or you press Retry. Sleep/wake uses Electron's `powerMonitor` resume event to register again.

## End-to-end tests

`npm test` runs the unit tests and then the Electron end-to-end suite. `npm run coverage` measures line coverage of `src/`, `electron/`, and `shared/` and fails below 70%.

The suite starts local test doubles. It does not deploy a PBX, API Gateway, Lambda, or DynamoDB.

- **Mock SIP PBX** in `e2e/mocks/sip-pbx.ts`. Signaling follows open SIP standards: RFC 3261 (REGISTER, INVITE, ACK, BYE, CANCEL, OPTIONS, INFO), RFC 2617 / RFC 7616 digest authentication, RFC 7118 SIP over WebSocket, RFC 3261 UDP, RFC 6665 and RFC 3842 `message-summary`, RFC 4235 dialog-info, RFC 3856 presence, and RFC 3515 REFER. Asterisk ARI publishes Swagger, but NodePhone talks SIP to the registrar, so the mock follows those SIP RFCs. Media stays between the registered user agents.
- **Far-end phones** in Chromium, using sip.js, register as `1002`, `1003`, and `*97` and auto-answer.
- **Mock call-records API** in `e2e/mocks/call-records-api.ts`. It accepts the phone's `POST /calls` and `PATCH /calls/{callId}` only when the request carries a valid AWS Signature Version 4 `execute-api` signature.

The Electron window is driven with Playwright. Chromium fake media devices supply microphone audio. The suite covers registration (including a rejected password and UDP through the transport bridge), outbound and inbound calls, hold, mute, DTMF, local recording, conference add/drop, voicemail waiting, extension presence, signed call records, and the loopback call-control API.

## What a live trunk still has to prove

The end-to-end suite proves registration, call setup, hold, DTMF, conference signaling, message-waiting, and presence against the mock PBX. It does not prove:

- two-way audio on a real network, including carrier early media
- hold, transfer, or DTMF against a specific vendor PBX
- a three-way mix that a far-end person can hear
- a specific vendor PBX certificate beyond importing that certificate or its CA

Those need a SIP server. Point an account at one and confirm the registration lamp and a test call. A local registrar for that check is in [`lab/README.md`](lab/README.md).
