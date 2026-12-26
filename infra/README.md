# Call records stack

The admin portal stack is separate: [`admin-template.yaml`](admin-template.yaml) and [`../admin/README.md`](../admin/README.md). Do not deploy either stack from this repository's automation.

This stack stores one record per phone call so the softphone and other applications can create it when a call starts and update it until the call ends. It is a single CloudFormation stack: a DynamoDB table and an HTTP API (API Gateway + Node.js 20 Lambda). Every route requires IAM authentication (SigV4). There is no public route and no API key.

The Electron softphone is not part of this stack. A client that can sign requests calls the API directly.

## Queue and outbound rule

The softphone should fill the queue fields and `outboundRule` from the PBX SIP headers on the INVITE, then keep that same call record current with `PATCH` as the call changes state. `extension` stays the registered SIP user. `queueName` is the queue's name and `queueExtension` is the queue's own dialable extension; store only the one the PBX supplied, or both when both are known. Asterisk and FreePBX dialplans commonly copy those onto the INVITE as `X-Queue-Name` and `X-Queue-Extension`. If those headers are absent, the redirecting target in `Diversion` (RFC 5806) or `History-Info` (RFC 7044) is still the queue identity: a dialable user is `queueExtension`, and any other user is `queueName`. On an outbound INVITE, read `X-Outbound-Rule` (rule name) and `X-Outbound-Rule-Id` (rule id). Put other PBX headers in `metadata`. `POST /calls` when the call starts (`disposition` `ringing`), then `PATCH /calls/{callId}` when the call is answered, missed, transferred, or ended, and whenever a measured duration changes.

| SIP header | Call record |
| --- | --- |
| `X-Queue-Name` and other explicit queue-name headers | `queueName` |
| `X-Queue-Extension`, `X-Queue-Exten`, `X-Queue-Ext`, and the Asterisk or FreePBX queue-extension headers | `queueExtension` |
| `X-Queue`, `Queue`, and similar headers that do not say name or extension | `queueExtension` when the value is dialable (digits, optional leading `+` or `*`); otherwise `queueName` |
| `X-Queue-Wait`, `X-Queue-Wait-Time`, `X-Queue-Seconds`, and Asterisk queue hold-time headers | `queueWaitSeconds` when the value is a whole number of seconds or `mm:ss` / `hh:mm:ss`. The raw header stays in `metadata` either way. |
| `X-Outbound-Rule` | `outboundRule.name` |
| `X-Outbound-Rule-Id` | `outboundRule.id` |
| `Diversion`, `History-Info`, and any other PBX headers | `metadata`. A redirecting user fills `queueExtension` or `queueName` only when that field is still empty, using the same dialable-versus-name rule, and never when it is the registered user. |

Suggested updates after the initial `POST`: `answered` with `answeredAt` when the call connects; `missed` with `endedAt` when it ends unanswered; `transferred` on `REFER`; `failed` with `endedAt` on a SIP error or timeout; `endedAt` on `BYE` after an answer (`disposition` stays `answered`). Omit `durationSeconds` on that update and the API sets it.

## What the stack creates

| Resource | Name |
| --- | --- |
| DynamoDB table | `{TableNamePrefix}-call-records` |
| HTTP API | `{TableNamePrefix}-call-records` |
| Lambda | `{TableNamePrefix}-call-records` (Node.js 20, arm64) |

Node.js 20 is the runtime the function is built for. AWS marks `nodejs20.x` deprecated and stops new function creation on 2027-07-29; until then this stack still deploys on that runtime.
| Log group | `/aws/lambda/{TableNamePrefix}-call-records`, 30-day retention |

`TableNamePrefix` defaults to `nodephone`, so a deploy with no parameter overrides works. The CloudFormation stack name is the name you pass to `deploy`, not a template parameter. Use a different prefix for a second stack in the same account and Region.

The table uses on-demand billing (`PAY_PER_REQUEST`) and point-in-time recovery. DynamoDB encrypts it with an AWS owned key. Deleting the stack retains the table (`DeletionPolicy: Retain`); delete that table yourself before reusing the same prefix. The Lambda role can `GetItem` and `PutItem` on the table and `Query` the extension index only.

**Keys.** `callId` is the primary key, used by get and update. The global secondary index `byExtensionAndTime` uses `extension` as the partition key and `startedAt` as the sort key, so a list is a query for one extension over a time range. Timestamps are stored as UTC ISO-8601 (`2026-12-05T16:00:00.000Z`), which sorts lexicographically. The index projects the whole item. A get by `callId` is strongly consistent. The list uses the index, so a call created a moment ago can be fetched by id before it shows up in a list.

`extension` is the registered SIP user's extension, the value you query by. It is not the queue. `queueExtension` is the queue's own extension when the PBX supplies it. `queueName` is the queue's name. Other applications should read those three fields separately: a record may have a name and no queue extension, a queue extension and no name, or both. Set `account` as well when the SIP account id is different from `extension`.

## Build and deploy

The template expects `lambda/dist` from the build script. Do not package the TypeScript source directly.

```bash
./infra/scripts/build-lambda.sh
aws cloudformation package \
  --template-file infra/template.yaml \
  --s3-bucket YOUR_ARTIFACT_BUCKET \
  --output-template-file infra/packaged.yaml
aws cloudformation deploy \
  --template-file infra/packaged.yaml \
  --stack-name nodephone-call-records \
  --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND \
  --parameter-overrides TableNamePrefix=nodephone
```

`sam deploy --template-file infra/template.yaml` also uploads `CodeUri` after the same build. The script compiles `lambda/src` with esbuild into `lambda/dist/index.js` (CommonJS, handler `index.handler`). The Node.js 20 Lambda runtime supplies `@aws-sdk/client-dynamodb` and `@aws-sdk/lib-dynamodb`, so they are not vendored into the zip.

Check the template without deploying:

```bash
cfn-lint infra/template.yaml
aws cloudformation validate-template --template-body file://infra/template.yaml
```

`CAPABILITY_AUTO_EXPAND` is required because the function uses the SAM transform so CloudFormation can package the local build directory. `CAPABILITY_IAM` is required for the Lambda role. The role is not given a custom name.

## Authentication

API Gateway authorizes every route with `AWS_IAM`. A request without a valid SigV4 signature is rejected by API Gateway (typically 403) and does not reach Lambda. Sign with service `execute-api` in the API's Region.

```bash
awscurl --service execute-api --region "$AWS_REGION" \
  -X POST -H 'content-type: application/json' \
  -d '{"extension":"1001","direction":"inbound","remoteParty":{"number":"+15551234567"}}' \
  "$ApiEndpoint/calls"
```

Grant callers `execute-api:Invoke` on the `InvokeArn` output. That principal can read and write every extension; give it to backend roles.

```json
{
  "Effect": "Allow",
  "Action": "execute-api:Invoke",
  "Resource": "arn:aws:execute-api:REGION:ACCOUNT:API_ID/*/*/*"
}
```

The base URL is the `ApiEndpoint` output. Routes are at the root (`/calls`), not under a stage name.

## Routes

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/calls` | Create a record. `201` and a `location` header. |
| `GET` | `/calls/{callId}` | Fetch one record. |
| `PATCH` | `/calls/{callId}` | Partial update. Omitted fields stay as they are. |
| `GET` | `/calls?extension={extension}&from={iso}&to={iso}&limit={n}&nextToken={token}` | List one extension, newest `startedAt` first. |

`from` and `to` are optional inclusive bounds. `limit` defaults to 50 and cannot exceed 100. `extension` is required. A `nextToken` from the previous page must be sent with the same `extension`, `from`, and `to`.

| Status | Meaning |
| --- | --- |
| `201` | Created |
| `200` | Get, patch, or list |
| `400` | Validation error |
| `404` | Unknown `callId` |
| `409` | `callId` already exists, or a concurrent update won |
| `415` | `Content-Type` is present and is not `application/json` |
| `500` | Unexpected failure |

Error body:

```json
{ "error": "extension is required", "code": "VALIDATION_ERROR" }
```

`code` is `VALIDATION_ERROR`, `NOT_FOUND`, `CONFLICT`, `UNSUPPORTED_MEDIA_TYPE`, or `INTERNAL`.

## Call record

```json
{
  "callId": "3f1c0c2e-7b1a-4e0a-9c2d-6a8b0e4f1d22",
  "extension": "1001",
  "account": "sales-west",
  "direction": "inbound",
  "remoteParty": {
    "number": "+15551234567",
    "displayName": "Ada Lovelace"
  },
  "queueName": "support",
  "queueExtension": "8000",
  "outboundRule": {
    "id": "rule-42",
    "name": "US-Local"
  },
  "startedAt": "2026-12-05T16:00:00.000Z",
  "answeredAt": "2026-12-05T16:00:12.000Z",
  "endedAt": "2026-12-05T16:04:12.000Z",
  "durationSeconds": 240,
  "holdSeconds": 30,
  "muteSeconds": 5,
  "ringSeconds": 12,
  "talkSeconds": 210,
  "queueWaitSeconds": 45,
  "earlyMediaSeconds": 4,
  "disposition": "answered",
  "sipCallId": "abc123@pbx.example.com",
  "metadata": {
    "X-Queue-Name": "support",
    "X-Queue-Extension": "8000",
    "X-Queue-Wait-Time": "45",
    "X-Outbound-Rule": "US-Local",
    "X-Outbound-Rule-Id": "rule-42",
    "Diversion": "<sip:support@pbx.example.com>;reason=unconditional"
  },
  "createdAt": "2026-12-05T16:00:00.100Z",
  "updatedAt": "2026-12-05T16:04:12.200Z",
  "version": 3
}
```

`direction` is `inbound` or `outbound`. `disposition` is `ringing`, `answered`, `missed`, `transferred`, or `failed`. `version`, `createdAt`, and `updatedAt` are server-managed. Send `callId` on create or the server assigns a UUID. `PATCH` takes `callId` from the path only.

Minimal create (response includes the generated fields and `disposition: "ringing"`):

```json
{
  "extension": "1001",
  "direction": "inbound",
  "remoteParty": { "number": "+15551234567", "displayName": "Ada Lovelace" }
}
```

Partial update. This sets the answer time and replaces `metadata` entirely; fields left out are unchanged:

```json
{
  "disposition": "answered",
  "answeredAt": "2026-12-05T16:00:12.000Z",
  "queueName": "support",
  "outboundRule": { "id": "rule-42", "name": "US-Local" }
}
```

`null` clears an optional field (`queueName`, `queueExtension`, `account`, `outboundRule`, `answeredAt`, `endedAt`, `durationSeconds`, `holdSeconds`, `muteSeconds`, `ringSeconds`, `talkSeconds`, `queueWaitSeconds`, `earlyMediaSeconds`, `sipCallId`, `metadata`, `remoteParty.displayName`). Clearing `endedAt` without a new `durationSeconds` also clears `durationSeconds`. It does not clear the measured fields. `remoteParty.number`, `extension`, `direction`, `disposition`, and `startedAt` cannot be cleared. An `outboundRule` object needs `id` or `name` (or both). Nested `remoteParty` and `outboundRule` patches merge with the stored object. `metadata` is replaced, not merged; `{}` or `null` clears it. Values are strings (PBX headers), at most 32 entries.

List response:

```json
{
  "items": [],
  "nextToken": "opaque"
}
```

`nextToken` is omitted on the last page.

Timestamps must include a timezone (`Z` or an offset) and are stored in UTC. `durationSeconds` is the answer-to-end span when the call was answered, otherwise the start-to-end span, and it includes time on hold. An explicit `durationSeconds` is stored as sent. The API does not derive the measured fields below; omit one to leave it unknown, and send an integer only for a value the client actually observed. `0` is a measured zero, not a stand-in for unknown. Each successful write increments `version`. Two overlapping updates produce `409`; fetch the record and retry. There is no delete route.

| Field | Seconds | Where it comes from |
| --- | --- | --- |
| `holdSeconds` | Accumulated hold, including several holds | Client timestamps for hold and resume. An open hold is included when the hold ends or the call ends. |
| `muteSeconds` | Accumulated mute | Client timestamps for mute and unmute, closed the same way. |
| `ringSeconds` | Start until answer, or until a miss or failure | Client `startedAt` and `answeredAt`, or `endedAt` when the call never connects. |
| `talkSeconds` | Answered media time, excluding hold | Client answer, hold, and end timestamps. |
| `queueWaitSeconds` | Caller wait in the queue before the phone rang the user | A PBX header such as `X-Queue-Wait-Time`. Absent when the PBX did not send one. |
| `earlyMediaSeconds` | Early media until answer or end | Client, only after early media was actually heard. |

## Local checks

```bash
cd infra/lambda
npm ci
npm test
npm run typecheck
npm run build
```

`npm test` covers create, partial update, duration, list paging, and the template's IAM routes, on-demand billing, and point-in-time recovery.
