# NodePhone admin portal

AWS-hosted portal so an admin can sign in, connect a PBX, sync users, and send a one-time invite link or QR code. The NodePhone user never types the SIP domain or password.

This folder is the application. The CloudFormation template is [`infra/admin-template.yaml`](../infra/admin-template.yaml). Deploying the stack, a PBX, or the call-records backend is left to the operator. This repository does not deploy them.

## What an admin does

1. Open the portal URL (the stack output `PortalUrl` after you deploy, or `http://127.0.0.1:8787/` locally).
2. Sign in. Local runs accept a username and password. The AWS stack uses Cognito, plus Microsoft, Google, or Okta when those identity providers are configured.
3. Connect a PBX:
   - **3CX.** API base URL, client id, and client secret from Admin → Integrations → API. Sync reads XAPI `Users` fields `Number`, `AuthID`, and `AuthPassword`. The SIP domain is the registrar the phone should use.
   - **FreePBX / Asterisk.** SIP domain and transport, then add users with lab-style credentials (extension, SIP password), the same fields as [`lab/README.md`](../lab/README.md). Optional GraphQL API credentials can sync extensions. This portal does not start Asterisk.
   - **Certificates.** Paste the PBX certificate or CA PEMs on that connection. Each PBX keeps its own certificates. Private keys are dropped and are not stored.
4. If 3CX conceals `AuthPassword`, the user row says so. Press **Set new secret**, then rotate that secret on the PBX if the connector could not write it.
5. Press **Create invite**. Copy the link or show the QR code. Both are the one-time portal URL `{PortalUrl}i/{token}`. They do not contain the SIP password. The invite works once and expires after 24 hours.
6. NodePhone redeems that URL. The user does not type the domain or SIP password. The redeem response includes the public certificates saved on that PBX connection.

## Invite API

The invite URL and QR payload are `{base}/i/{token}` only. The token is not the SIP password.

| Method | Path | Auth | Result |
| --- | --- | --- | --- |
| `GET` | `/api/invites/{token}` | none | Peek: display name, extension, expiry. No password. Does not consume the invite. |
| `POST` | `/api/invites/{token}/redeem` | none | One-time redeem. Returns `displayName`, `username`, `authUsername`, `password`, `domain`, `transport`, `websocketUrl`, `trustedCertificatePem`. A second redeem is `410`. |
| `PATCH` | `/api/connections/{id}` | admin | Save `trustedCertificatePem` for that PBX connection. |

`GET /i/{token}` is the landing page for the same URL.

## Local run

```bash
cd admin
npm install
npm start
```

Open `http://127.0.0.1:8787/`. Local sign-in defaults to `admin` / `nodephone-local`. Override with `ADMIN_USERNAME` and `ADMIN_PASSWORD`.

```bash
npm test
npm run typecheck
```

## 3CX password handling

The published XAPI schema lists `AuthPassword` as a string on `Pbx.User`. A live PBX may return `Pbx.ConcealedPassword` (`Concealed`, `Value`) or omit the secret. The connector treats a concealed or empty field as unavailable. It does not guess the password.

## AWS package (do not deploy from this change)

```bash
./admin/scripts/build.sh
aws cloudformation package \
  --template-file infra/admin-template.yaml \
  --s3-bucket YOUR_ARTIFACT_BUCKET \
  --output-template-file infra/admin-packaged.yaml
aws cloudformation deploy \
  --template-file infra/admin-packaged.yaml \
  --stack-name nodephone-admin \
  --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND \
  --parameter-overrides NamePrefix=nodephone AdminEmail=admin@example.com
```

Leave Google, Microsoft, and Okta parameters blank to use Cognito users only. Fill a provider's client id and secret to show that sign-in button.

`PortalUrl` is the hosted portal. Lambda must be able to reach the PBX API. A private PBX needs network path from the function; this template does not create a VPC or a PBX.
