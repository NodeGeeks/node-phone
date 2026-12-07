import { useState } from "react";
import { DEFAULT_STUN, DEFAULT_VOICEMAIL_NUMBER, type SipAccount, type SipAccountDraft, type SipTransport } from "../../shared/types";
import { useSoftphone } from "../state/SoftphoneContext";
import { AudioSettings } from "./AudioSettings";
import { CallControlSettings } from "./CallControlSettings";
import { CallRecordsSettings } from "./CallRecordsSettings";

const TRANSPORTS: SipTransport[] = ["udp", "tcp", "tls", "ws", "wss"];

export function AccountSettings() {
  const { snapshot, phone } = useSoftphone();
  const [draft, setDraft] = useState<SipAccountDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const startNew = () => {
    setError(null);
    setDraft({
      enabled: true,
      displayName: "",
      username: "",
      authUsername: "",
      domain: "",
      outboundProxy: "",
      transport: "udp",
      websocketUrl: "",
      expires: 300,
      stunServers: [DEFAULT_STUN],
      turnUrls: [],
      tlsVerify: true,
      voicemailNumber: DEFAULT_VOICEMAIL_NUMBER,
    });
  };

  const edit = (account: SipAccount) => {
    setError(null);
    setDraft({
      id: account.id,
      enabled: account.enabled,
      displayName: account.displayName,
      username: account.username,
      authUsername: account.authUsername,
      domain: account.domain,
      outboundProxy: account.outboundProxy,
      transport: account.transport,
      websocketUrl: account.websocketUrl,
      expires: account.expires,
      stunServers: account.stunServers,
      turnUrls: account.turnUrls,
      tlsVerify: account.tlsVerify,
      voicemailNumber: account.voicemailNumber,
    });
  };

  return (
    <div className="h-full space-y-4 overflow-y-auto px-4 py-4">
      {snapshot.encryption.fallback ? (
        <p className="rounded-2xl bg-panel px-3 py-2 text-xs text-amber">
          The OS keychain is unavailable, so passwords are encrypted with Electron&apos;s local cipher. They are not stored in plaintext. A system keychain is stronger when this desktop has one.
        </p>
      ) : null}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Accounts</h2>
        <button type="button" className="rounded-full bg-amber px-3 py-1 text-sm font-semibold text-ink" onClick={startNew}>
          Add
        </button>
      </div>
      <ul className="space-y-2">
        {snapshot.accounts.map((account) => {
          const line = snapshot.lines.find((item) => item.accountId === account.id);
          return (
            <li key={account.id} className="rounded-2xl bg-panel p-3">
              <div className="flex items-start justify-between gap-3">
                <button type="button" className="min-w-0 text-left" onClick={() => edit(account)}>
                  <p className="truncate font-medium">{account.displayName || account.username}</p>
                  <p className="truncate font-mono text-xs text-mist">
                    {account.username}@{account.domain} · {account.transport.toUpperCase()}
                  </p>
                </button>
                <button
                  type="button"
                  className={`rounded-full px-3 py-1 text-xs ${account.enabled ? "bg-mint/20 text-mint" : "bg-panel-2 text-mist"}`}
                  onClick={() => void phone.saveAccount({ ...account, enabled: !account.enabled })}
                >
                  {account.enabled ? "On" : "Off"}
                </button>
              </div>
              <p className={`mt-2 text-xs ${line?.state === "auth-failed" ? "text-rose" : line?.state === "registered" ? "text-mint" : "text-mist"}`}>
                {line?.detail || (account.enabled ? "Not registered" : "Disabled")}
              </p>
              {line?.state === "auth-failed" ? (
                <button type="button" className="mt-2 text-xs text-amber" onClick={() => void phone.retryRegistration(account.id)}>
                  Retry registration
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>

      {draft ? (
        <form
          className="space-y-3 rounded-3xl bg-panel p-4"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            void phone.saveAccount(draft).then(() => setDraft(null)).catch((caught: unknown) => {
              setError(caught instanceof Error ? caught.message : "The account could not be saved.");
            });
          }}
        >
          <Field label="Display name" value={draft.displayName} onChange={(displayName) => setDraft({ ...draft, displayName })} />
          <Field label="SIP username" value={draft.username} onChange={(username) => setDraft({ ...draft, username })} />
          <Field label="Authorization ID" value={draft.authUsername} onChange={(authUsername) => setDraft({ ...draft, authUsername })} placeholder="Same as username if empty" />
          <label className="block text-sm">
            <span className="mb-1 block text-mist">Password</span>
            <div className="flex gap-2">
              <input
                type={showPassword ? "text" : "password"}
                value={draft.password ?? ""}
                autoComplete="new-password"
                placeholder={draft.id ? "Saved. Leave blank to keep it." : "Required"}
                onChange={(event) => setDraft({ ...draft, password: event.target.value })}
                className={fieldClass}
              />
              <button type="button" className="rounded-xl bg-panel-2 px-3 text-xs" onClick={() => setShowPassword((shown) => !shown)}>
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </label>
          <Field label="SIP domain" value={draft.domain} onChange={(domain) => setDraft({ ...draft, domain })} placeholder="pbx.example.com" />
          <Field
            label="Voicemail number"
            value={draft.voicemailNumber}
            onChange={(voicemailNumber) => setDraft({ ...draft, voicemailNumber })}
            placeholder="*97"
          />
          <p className="text-xs text-mist">Dialed to check voicemail. Leave blank to show a waiting indicator without calling.</p>
          <Field label="Outbound proxy" value={draft.outboundProxy} onChange={(outboundProxy) => setDraft({ ...draft, outboundProxy })} placeholder="optional host or host:port" />
          <label className="block text-sm">
            <span className="mb-1 block text-mist">Transport</span>
            <select
              value={draft.transport}
              onChange={(event) => setDraft({ ...draft, transport: event.target.value as SipTransport })}
              className={fieldClass}
            >
              {TRANSPORTS.map((transport) => (
                <option key={transport} value={transport}>
                  {transport.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          {draft.transport === "udp" ? (
            <p className="text-xs text-mist">UDP uses the built-in bridge. Very large WebRTC offers are more reliable over TCP or TLS.</p>
          ) : null}
          {draft.transport === "ws" || draft.transport === "wss" ? (
            <Field label="WebSocket URL" value={draft.websocketUrl} onChange={(websocketUrl) => setDraft({ ...draft, websocketUrl })} placeholder="wss://pbx.example.com:8089/ws" />
          ) : (
            <p className="text-xs text-mist">UDP, TCP, and TLS are translated to a local WebSocket by the app. No external proxy is required.</p>
          )}
          {draft.transport === "tls" ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.tlsVerify} onChange={(event) => setDraft({ ...draft, tlsVerify: event.target.checked })} />
              Verify TLS certificate
            </label>
          ) : null}
          <Field label="Registration expiry (seconds)" value={String(draft.expires)} onChange={(value) => setDraft({ ...draft, expires: Number(value) || 300 })} />
          <label className="block text-sm">
            <span className="mb-1 block text-mist">STUN servers</span>
            <textarea
              value={draft.stunServers.join("\n")}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  stunServers: event.target.value.split("\n").map((item) => item.trim()).filter(Boolean),
                })
              }
              rows={2}
              className={fieldClass}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-mist">TURN URLs</span>
            <textarea
              value={draft.turnUrls.join("\n")}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  turnUrls: event.target.value.split("\n").map((item) => item.trim()).filter(Boolean),
                })
              }
              rows={2}
              placeholder="turn:turn.example.com:3478"
              className={fieldClass}
            />
          </label>
          <Field label="TURN username" value={draft.turnUsername ?? ""} onChange={(turnUsername) => setDraft({ ...draft, turnUsername })} />
          <Field label="TURN credential" value={draft.turnCredential ?? ""} onChange={(turnCredential) => setDraft({ ...draft, turnCredential })} placeholder="Leave blank to keep the saved credential" />
          {error ? <p className="text-sm text-rose">{error}</p> : null}
          <div className="flex gap-2">
            <button type="submit" className="flex-1 rounded-xl bg-amber py-2 text-sm font-semibold text-ink">
              Save
            </button>
            {draft.id ? (
              <button
                type="button"
                className="rounded-xl bg-rose/20 px-3 text-sm text-rose"
                onClick={() => {
                  void phone.removeAccount(draft.id ?? "").then(() => setDraft(null));
                }}
              >
                Delete
              </button>
            ) : null}
            <button type="button" className="rounded-xl bg-panel-2 px-3 text-sm" onClick={() => setDraft(null)}>
              Close
            </button>
          </div>
        </form>
      ) : null}

      <AudioSettings />
      <CallRecordsSettings />
      <CallControlSettings />
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-mist">{label}</span>
      <input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} className={fieldClass} />
    </label>
  );
}

const fieldClass = "w-full rounded-xl bg-ink px-3 py-2 outline-none ring-1 ring-line";
