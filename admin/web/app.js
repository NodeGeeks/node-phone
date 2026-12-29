const app = document.getElementById("app");
const state = {
  auth: null,
  me: null,
  connections: [],
  selected: null,
  users: [],
  invite: null,
  error: "",
  notice: "",
};

const inviteMatch = location.pathname.match(/^\/i\/([^/]+)$/);

boot().catch((err) => {
  state.error = err instanceof Error ? err.message : "The portal failed to start.";
  render();
});

async function boot() {
  state.auth = await api("/api/auth/config");
  if (inviteMatch) {
    await renderInviteLanding(inviteMatch[1]);
    return;
  }
  const params = new URLSearchParams(location.search);
  const code = params.get("code");
  if (code && state.auth.cognito) {
    await finishCognito(code);
    history.replaceState({}, "", "/");
  }
  try {
    state.me = await api("/api/me");
    await loadConnections();
  } catch {
    state.me = null;
  }
  render();
}

async function renderInviteLanding(token) {
  try {
    const peek = await api(`/api/invites/${encodeURIComponent(token)}`);
    app.innerHTML = `
      <header><div><strong>NodePhone</strong><span>Invite</span></div></header>
      <main>
        <h1>Set up NodePhone</h1>
        <p class="lede">This invite is for ${escapeHtml(peek.displayName)} on ${escapeHtml(peek.connectionName)}. The link and QR code do not contain the SIP password. NodePhone redeems this URL. You do not type the domain or password.</p>
        <div class="card">
          <p>Open this invite URL in NodePhone, or scan the QR code from the admin who sent it.</p>
          <p class="mono invite-url">${escapeHtml(location.href)}</p>
          <p class="muted">The invite works once and expires at ${escapeHtml(peek.expiresAt)}.</p>
          ${peek.redeemed ? `<p class="bad">This invite was already used.</p>` : ""}
        </div>
      </main>`;
  } catch (err) {
    app.innerHTML = `
      <header><div><strong>NodePhone</strong><span>Invite</span></div></header>
      <main>
        <h1>Invite unavailable</h1>
        <p class="bad">${escapeHtml(err instanceof Error ? err.message : "This invite cannot be used.")}</p>
      </main>`;
  }
}

function render() {
  if (inviteMatch) return;
  if (!state.me) {
    renderLogin();
    return;
  }
  renderHome();
}

function renderLogin() {
  const cognito = state.auth?.cognito;
  const providers = cognito?.providers ?? [];
  app.innerHTML = `
    <header><div><strong>NodePhone</strong><span>Admin portal</span></div></header>
    <main>
      <h1>Admin sign-in</h1>
      <p class="lede">Connect a PBX, sync users, and send a one-time invite so a NodePhone user never types the domain or SIP password.</p>
      ${state.error ? `<p class="bad">${escapeHtml(state.error)}</p>` : ""}
      ${
        providers.length
          ? `<div class="sso">
              ${providers.includes("Microsoft") ? `<button class="primary" data-idp="Microsoft">Continue with Microsoft</button>` : ""}
              ${providers.includes("Google") ? `<button class="primary" data-idp="Google">Continue with Google</button>` : ""}
              ${providers.includes("Okta") ? `<button class="primary" data-idp="Okta">Continue with Okta</button>` : ""}
            </div>`
          : `<p class="muted">Company sign-in with Microsoft, Google, or Okta appears here when those identity providers are configured on the stack.</p>`
      }
      ${
        cognito
          ? `<div class="card"><p class="muted">Or use the Cognito hosted sign-in for this portal.</p><button data-idp="">Open Cognito sign-in</button></div>`
          : ""
      }
      ${
        state.auth?.localLogin
          ? `<form class="card" id="login-form">
              <p class="muted">Local sign-in is for this machine only. The AWS stack uses Cognito.</p>
              <label><span>Username</span><input name="username" autocomplete="username" value="admin" /></label>
              <label><span>Password</span><input name="password" type="password" autocomplete="current-password" /></label>
              <button class="primary" type="submit">Sign in</button>
            </form>`
          : ""
      }
    </main>`;
  app.querySelectorAll("[data-idp]").forEach((button) => {
    button.addEventListener("click", () => startCognito(button.getAttribute("data-idp") || ""));
  });
  const form = document.getElementById("login-form");
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    try {
      state.error = "";
      state.me = await api("/api/auth/login", {
        method: "POST",
        body: { username: data.get("username"), password: data.get("password") },
      });
      await loadConnections();
      render();
    } catch (err) {
      state.error = err instanceof Error ? err.message : "Sign-in failed.";
      render();
    }
  });
}

function renderHome() {
  const selected = state.connections.find((item) => item.id === state.selected) ?? null;
  app.innerHTML = `
    <header>
      <div><strong>NodePhone</strong><span>Admin portal</span></div>
      <div class="row">
        <span class="muted">${escapeHtml(state.me.name || "admin")}</span>
        <button class="ghost" id="logout">Sign out</button>
      </div>
    </header>
    <main>
      <h1>PBX connections</h1>
      <p class="lede">Sync users from 3CX XAPI or add FreePBX/Asterisk users with lab-style SIP credentials. Then create a one-time invite link or QR code.</p>
      ${state.error ? `<p class="bad">${escapeHtml(state.error)}</p>` : ""}
      ${state.notice ? `<p class="ok">${escapeHtml(state.notice)}</p>` : ""}
      <div class="card">
        <h2>Connect a PBX</h2>
        <form id="connect-form">
          <label><span>Connector</span>
            <select name="kind" id="kind">
              <option value="3cx">3CX (XAPI)</option>
              <option value="freepbx">FreePBX / Asterisk</option>
            </select>
          </label>
          <label><span>Name</span><input name="name" placeholder="Office PBX" /></label>
          <label><span>SIP domain</span><input name="domain" placeholder="pbx.example.com" required /></label>
          <label><span>Transport</span>
            <select name="transport">
              <option>udp</option><option>tcp</option><option>tls</option><option>ws</option><option>wss</option>
            </select>
          </label>
          <label><span>PBX certificate or CA (PEM)</span>
            <textarea name="trustedCertificatePem" rows="4" placeholder="Paste the certificate installed on this PBX, or its CA. Private keys are not stored."></textarea>
          </label>
          <p class="muted">Each PBX connection keeps its own certificates. Invites for this PBX send those public certificates to NodePhone. Do not paste the PBX private key.</p>
          <div id="threecx-fields">
            <label><span>3CX API base URL</span><input name="apiBaseUrl" placeholder="https://pbx.example.com:5001" /></label>
            <label><span>Client ID</span><input name="clientId" autocomplete="off" /></label>
            <label><span>Client secret</span><input name="clientSecret" type="password" autocomplete="off" /></label>
            <p class="muted">Uses the published XAPI Users fields Number, AuthID, and AuthPassword. A live 3CX may conceal AuthPassword.</p>
          </div>
          <div id="freepbx-fields" hidden>
            <label><span>FreePBX API base URL (optional)</span><input name="fpbxApi" placeholder="Leave blank to add lab-style SIP users by hand" /></label>
            <label><span>API client ID (optional)</span><input name="fpbxClientId" /></label>
            <label><span>API client secret (optional)</span><input name="fpbxClientSecret" type="password" /></label>
            <p class="muted">Without the API, add each extension with the SIP username and password, the same fields as the local lab (for example 1001 / lab-1001). This portal does not deploy a PBX.</p>
          </div>
          <button class="primary" type="submit">Save connection</button>
        </form>
      </div>
      <div class="card">
        <h2>Saved connections</h2>
        ${
          state.connections.length === 0
            ? `<p class="muted">No PBX is connected yet.</p>`
            : `<table><thead><tr><th>Name</th><th>Kind</th><th>Domain</th><th></th></tr></thead><tbody>
              ${state.connections
                .map(
                  (item) => `<tr>
                    <td>${escapeHtml(item.name)}</td>
                    <td>${escapeHtml(item.kind)}</td>
                    <td class="mono">${escapeHtml(item.domain)}</td>
                    <td><button data-open="${escapeHtml(item.id)}">Open</button></td>
                  </tr>`,
                )
                .join("")}
            </tbody></table>`
        }
      </div>
      ${selected ? connectionPanel(selected) : ""}
      ${state.invite ? invitePanel(state.invite) : ""}
    </main>`;

  document.getElementById("logout")?.addEventListener("click", async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    state.me = null;
    state.invite = null;
    render();
  });
  const kind = document.getElementById("kind");
  const syncKind = () => {
    const is3cx = kind.value === "3cx";
    document.getElementById("threecx-fields").hidden = !is3cx;
    document.getElementById("freepbx-fields").hidden = is3cx;
  };
  kind?.addEventListener("change", syncKind);
  syncKind();
  document.getElementById("connect-form")?.addEventListener("submit", onConnect);
  document.getElementById("cert-form")?.addEventListener("submit", onSaveCertificates);
  app.querySelectorAll("[data-open]").forEach((button) => {
    button.addEventListener("click", () => openConnection(button.getAttribute("data-open")));
  });
  document.getElementById("sync")?.addEventListener("click", () => syncSelected());
  document.getElementById("lab-form")?.addEventListener("submit", onLabUser);
  app.querySelectorAll("[data-invite]").forEach((button) => {
    button.addEventListener("click", () => createInvite(button.getAttribute("data-invite")));
  });
  app.querySelectorAll("[data-rotate]").forEach((button) => {
    button.addEventListener("click", () => rotateSecret(button.getAttribute("data-rotate")));
  });
  document.getElementById("copy-invite")?.addEventListener("click", async () => {
    const url = state.invite?.inviteUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      state.notice = "Invite link copied.";
    } catch {
      state.notice = "Copy the invite link from the page.";
    }
    render();
  });
}

function connectionPanel(selected) {
  return `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h2>${escapeHtml(selected.name)}</h2>
        <button class="primary" id="sync">Sync users</button>
      </div>
      <p class="muted">${escapeHtml(selected.lastSyncDetail || "Not synced yet.")}</p>
      <form id="cert-form">
        <h3>PBX certificates</h3>
        <p class="muted">These public certificates belong to this PBX only. Invites for this connection send them to NodePhone for TLS and WSS. A second PBX keeps a separate set.</p>
        <label><span>PBX certificate or CA (PEM)</span>
          <textarea name="trustedCertificatePem" rows="5">${escapeHtml(selected.trustedCertificatePem || "")}</textarea>
        </label>
        <button type="submit">Save certificates</button>
      </form>
      ${
        selected.kind === "freepbx"
          ? `<form id="lab-form">
              <h3>Add lab-style SIP user</h3>
              <label><span>Extension / SIP username</span><input name="extension" placeholder="1001" required /></label>
              <label><span>Display name</span><input name="displayName" placeholder="Lab Agent" /></label>
              <label><span>SIP password</span><input name="password" type="password" placeholder="lab-1001" required /></label>
              <button type="submit">Add user</button>
            </form>`
          : ""
      }
      <table>
        <thead><tr><th>User</th><th>Auth ID</th><th>Password</th><th></th></tr></thead>
        <tbody>
          ${
            state.users.length === 0
              ? `<tr><td colspan="4" class="muted">No users yet.</td></tr>`
              : state.users
                  .map(
                    (user) => `<tr>
                      <td>${escapeHtml(user.displayName)}<div class="mono muted">${escapeHtml(user.extension)}</div></td>
                      <td class="mono">${escapeHtml(user.authUsername || user.username)}</td>
                      <td>${passwordCell(user)}</td>
                      <td class="row">
                        <button data-rotate="${escapeHtml(user.id)}">Set new secret</button>
                        <button class="primary" data-invite="${escapeHtml(user.id)}" ${user.passwordState === "known" ? "" : "disabled"}>Create invite</button>
                      </td>
                    </tr>`,
                  )
                  .join("")
          }
        </tbody>
      </table>
    </div>`;
}

function passwordCell(user) {
  if (user.passwordState === "known") return `<span class="ok">Secret stored</span>`;
  if (user.passwordState === "concealed") return `<span class="warn">${escapeHtml(user.passwordNote)}</span>`;
  return `<span class="bad">${escapeHtml(user.passwordNote || "Password missing")}</span>`;
}

function invitePanel(invite) {
  return `
    <div class="card">
      <h2>One-time invite</h2>
      <p>Send this link or QR code to ${escapeHtml(invite.user.displayName)}. NodePhone redeems it once and stores the SIP account. The user never types the domain or password.</p>
      <p class="mono invite-url" id="invite-url">${escapeHtml(invite.inviteUrl)}</p>
      <div class="row">
        <button type="button" id="copy-invite">Copy invite link</button>
      </div>
      <p class="muted">Expires ${escapeHtml(invite.expiresAt)}</p>
      <div class="qr">${invite.qrSvg}</div>
    </div>`;
}

async function onConnect(event) {
  event.preventDefault();
  const data = new FormData(event.target);
  const kind = String(data.get("kind"));
  const body = {
    kind,
    name: data.get("name"),
    domain: data.get("domain"),
    transport: data.get("transport"),
    apiBaseUrl: kind === "3cx" ? data.get("apiBaseUrl") : data.get("fpbxApi"),
    clientId: kind === "3cx" ? data.get("clientId") : data.get("fpbxClientId"),
    clientSecret: kind === "3cx" ? data.get("clientSecret") : data.get("fpbxClientSecret"),
    trustedCertificatePem: data.get("trustedCertificatePem"),
  };
  try {
    state.error = "";
    const created = await api("/api/connections", { method: "POST", body });
    await loadConnections();
    await openConnection(created.id);
  } catch (err) {
    state.error = err instanceof Error ? err.message : "The connection could not be saved.";
    render();
  }
}

async function onSaveCertificates(event) {
  event.preventDefault();
  const data = new FormData(event.target);
  try {
    state.error = "";
    const updated = await api(`/api/connections/${state.selected}`, {
      method: "PATCH",
      body: { trustedCertificatePem: data.get("trustedCertificatePem") },
    });
    state.connections = state.connections.map((item) => (item.id === updated.id ? updated : item));
    state.notice = "Certificates saved for this PBX.";
    render();
  } catch (err) {
    state.error = err instanceof Error ? err.message : "The certificates could not be saved.";
    render();
  }
}

async function onLabUser(event) {
  event.preventDefault();
  const data = new FormData(event.target);
  try {
    state.error = "";
    await api(`/api/connections/${state.selected}/users`, {
      method: "POST",
      body: {
        extension: data.get("extension"),
        displayName: data.get("displayName"),
        password: data.get("password"),
      },
    });
    await openConnection(state.selected);
  } catch (err) {
    state.error = err instanceof Error ? err.message : "The user could not be saved.";
    render();
  }
}

async function loadConnections() {
  const result = await api("/api/connections");
  state.connections = result.items ?? [];
}

async function openConnection(id) {
  state.selected = id;
  state.invite = null;
  const result = await api(`/api/connections/${id}/users`);
  state.users = result.items ?? [];
  const connection = await api(`/api/connections/${id}`);
  state.connections = state.connections.map((item) => (item.id === id ? connection : item));
  render();
}

async function syncSelected() {
  try {
    state.error = "";
    const result = await api(`/api/connections/${state.selected}/sync`, { method: "POST" });
    state.users = result.users ?? [];
    state.notice = result.connection.lastSyncDetail;
    await loadConnections();
    render();
  } catch (err) {
    state.error = err instanceof Error ? err.message : "Sync failed.";
    render();
  }
}

async function rotateSecret(userId) {
  try {
    state.error = "";
    const result = await api(`/api/users/${userId}/rotate-secret`, { method: "POST", body: {} });
    state.notice = `New SIP secret stored for this user. If the PBX was updated, the phone will use the rotated secret.`;
    await openConnection(state.selected);
    state.notice = `New SIP secret stored. Value shown once: ${result.password}`;
    render();
  } catch (err) {
    state.error = err instanceof Error ? err.message : "The secret could not be rotated.";
    render();
  }
}

async function createInvite(userId) {
  try {
    state.error = "";
    state.invite = await api(`/api/users/${userId}/invites`, { method: "POST" });
    render();
  } catch (err) {
    state.error = err instanceof Error ? err.message : "The invite could not be created.";
    render();
  }
}

async function startCognito(idp) {
  const cognito = state.auth.cognito;
  const verifier = randomVerifier();
  sessionStorage.setItem("pkce", verifier);
  const challenge = await pkceChallenge(verifier);
  const url = new URL(`https://${cognito.domain}/oauth2/authorize`);
  url.searchParams.set("client_id", cognito.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("redirect_uri", cognito.redirectUri);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", challenge);
  if (idp) url.searchParams.set("identity_provider", idp);
  location.href = url.toString();
}

async function finishCognito(code) {
  const cognito = state.auth.cognito;
  const verifier = sessionStorage.getItem("pkce") || "";
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cognito.clientId,
    code,
    redirect_uri: cognito.redirectUri,
    code_verifier: verifier,
  });
  const response = await fetch(`https://${cognito.domain}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) throw new Error("Cognito token exchange failed.");
  const json = await response.json();
  sessionStorage.setItem("access_token", json.access_token);
}

async function api(path, options = {}) {
  const headers = { accept: "application/json" };
  const token = sessionStorage.getItem("access_token");
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.body) headers["content-type"] = "application/json";
  const response = await fetch(path, {
    method: options.method || "GET",
    headers,
    credentials: "include",
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || `Request failed (${response.status})`);
  return json;
}

function randomVerifier() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
