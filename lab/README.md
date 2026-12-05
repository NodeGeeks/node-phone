# Local SIP lab

A Docker Compose Asterisk the Electron softphone can register to on this machine. It is a test registrar only. The call-records stack in `infra/` is separate, and this lab does not deploy it.

## Start

From the repository root:

```bash
docker compose -f lab/docker-compose.yml up
```

Asterisk listens on `127.0.0.1` UDP port `5060`. The compose file uses host networking so that address is the host loopback, which is where the app's UDP bridge sends SIP. Stop with Ctrl-C. If you started it detached (`up -d`), stop with:

```bash
docker compose -f lab/docker-compose.yml down
```

The image is Asterisk 20.21.0. The process stays root inside the container so it can bind port 5060. Signaling is bound to loopback only.

## Extensions

| Username | Password | Role |
| --- | --- | --- |
| `1001` | `lab-1001` | Agent for the Lab Support queue |
| `1002` | `lab-1002` | Second phone |

Type the password into NodePhone when you add the account. This repo does not store lab accounts in the app.

| | |
| --- | --- |
| Queue name | Lab Support |
| Queue extension | `8000` |
| Agent | `1001` |

## Point NodePhone at the lab

Add an account with:

| Field | Value |
| --- | --- |
| SIP username | `1001` or `1002` |
| Authorization ID | empty (same as the username) |
| Password | the password in the table above |
| SIP domain | `127.0.0.1` |
| Outbound proxy | empty |
| Transport | UDP |

Leave the WebSocket URL empty. UDP does not use one.

Choosing UDP starts the local transport bridge (`electron/sip-transport-bridge.ts`). sip.js registers through a loopback WebSocket, and the bridge forwards the datagrams to `127.0.0.1:5060`. The account line should read `Registered · UDP`.

Add both accounts when you want the two extensions registered at once. TURN stays empty. The default STUN server can stay.

Codecs on the lab are PCMU, PCMA, and G.722, which the softphone already offers. This image has no Opus module.

## Place an outbound call

Register `1001` and `1002`. On `1001`, dial `1002` and place the call. `1002` rings. From `1002`, dial `1001` for the other direction. Those INVITEs are extension-to-extension and do not carry queue headers.

## Receive an inbound queue call

Register `1001` so the queue has an agent. From `1002`, dial `8000`.

The lab answers, waits two seconds, then rings `1001`. The agent INVITE includes the headers `parseInviteHints` in `shared/call-records.ts` already reads (the same names as `infra/README.md`):

| SIP header | Value | Call record field |
| --- | --- | --- |
| `X-Queue-Name` | `Lab Support` | `queueName` |
| `X-Queue-Extension` | `8000` | `queueExtension` |
| `X-Queue-Wait` | whole seconds the caller has waited, at least `2` | `queueWaitSeconds` |

NodePhone copies those onto the call record when the INVITE arrives. The call-records API is unchanged. If Settings → Call records has no API, the phone still takes the call and skips the remote write.
