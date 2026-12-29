import { useCallback, useEffect, useMemo, useState } from "react";
import { DEFAULT_STUN, DEFAULT_VOICEMAIL_NUMBER, type SipAccount, type SipAccountDraft, type SipTransport } from "../../shared/types";
import { parseInviteInput, type InviteAccount } from "../../shared/invite";
import { useSoftphone } from "../state/SoftphoneContext";
import { QrScanner } from "./QrScanner";

const TRANSPORTS: SipTransport[] = ["udp", "tcp", "tls", "ws", "wss"];

export function PbxSignIn({
  account,
  onSaved,
  onCancel,
  submitLabel = "Connect",
}: {
  account?: SipAccount | null;
  onSaved?: () => void;
  onCancel?: () => void;
  submitLabel?: string;
}) {
  const { snapshot, phone } = useSoftphone();
  const [savedId, setSavedId] = useState(account?.id ?? "");
  const line = snapshot.lines.find((item) => item.accountId === (account?.id ?? savedId));
  const failed = line?.state === "auth-failed" || (Boolean(savedId || account?.id) && line?.state === "unregistered");
  const [domain, setDomain] = useState(account?.domain ?? "");
  const [extension, setExtension] = useState(account?.username ?? "");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [manual, setManual] = useState(Boolean(account));
  const [scanning, setScanning] = useState(false);
  const [advanced, setAdvanced] = useState(Boolean(account && !account.autoDiscover));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<SipAccountDraft>(() => draftFrom(account));
  const showAdvanced = advanced || Boolean(failed);

  const connectInvite = useCallback(
    async (redeemed: InviteAccount) => {
      const next = draftFromInvite(account, redeemed);
      setDomain(redeemed.domain);
      setExtension(redeemed.username);
      setDraft(next);
      setBusy(true);
      setError(null);
      try {
        await phone.saveAccount(next);
        setPassword("");
        setInvite("");
        const snap = phone.getSnapshot();
        const saved = findSavedAccount(snap.accounts, account?.id || savedId, redeemed.username, redeemed.domain);
        if (saved) {
          setSavedId(saved.id);
          if (!account?.id) await phone.selectAccount(saved.id);
        }
        const savedLine = snap.lines.find((item) => item.accountId === saved?.id);
        if (savedLine?.state === "registered") onSaved?.();
        else {
          setManual(true);
          setAdvanced(true);
        }
      } catch (caught) {
        setManual(true);
        setAdvanced(true);
        setError(caught instanceof Error ? caught.message : "The account could not be saved.");
      } finally {
        setBusy(false);
      }
    },
    [account, onSaved, phone, savedId],
  );

  const applyInvite = useCallback(
    (payload: string) => {
      setInvite(payload);
      setBusy(true);
      setError(null);
      void (async () => {
        try {
          parseInviteInput(payload);
          const redeemed = await window.sipDesktop.invites.redeem(payload);
          await connectInvite(redeemed);
        } catch (caught) {
          setManual(true);
          setAdvanced(true);
          setError(caught instanceof Error ? caught.message : "The invite could not be redeemed.");
          setBusy(false);
        }
      })();
    },
    [connectInvite],
  );

  useEffect(() => {
    const listen = window.sipDesktop?.system?.onProvision;
    if (!listen) return;
    return listen((payload) => {
      applyInvite(payload);
    });
  }, [applyInvite]);

  const title = account ? "Edit PBX extension" : "Sign in to your PBX";
  const status = useMemo(() => line?.detail ?? "", [line?.detail]);

  return (
    <form
      className="space-y-3 rounded-3xl bg-panel p-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        if (!manual && invite.trim()) {
          applyInvite(invite);
          return;
        }
        if (!domain.trim() || !extension.trim()) {
          setError("Enter the PBX domain and extension.");
          return;
        }
        if (!account && !password) {
          setError("Enter the extension password.");
          return;
        }
        const next = buildDraft({ account, draft, domain, extension, password });
        setBusy(true);
        void phone
          .saveAccount(next)
          .then(() => {
            setPassword("");
            const snap = phone.getSnapshot();
            const saved = findSavedAccount(snap.accounts, account?.id || savedId, extension.trim(), domain.trim());
            if (saved) {
              setSavedId(saved.id);
              if (!account?.id) void phone.selectAccount(saved.id);
            }
            const savedLine = snap.lines.find((item) => item.accountId === saved?.id);
            if (savedLine?.state === "registered") onSaved?.();
            else setAdvanced(true);
          })
          .catch((caught: unknown) => {
            setAdvanced(true);
            setError(caught instanceof Error ? caught.message : "The account could not be saved.");
          })
          .finally(() => setBusy(false));
      }}
    >
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-mist">
        Open an invite link or scan a QR code. NodePhone redeems the one-time invite and registers. You do not need the PBX domain or password.
      </p>
      <label className="block text-sm">
        <span className="mb-1 block text-mist">Invite link or QR payload</span>
        <textarea
          value={invite}
          onChange={(event) => setInvite(event.target.value)}
          rows={2}
          placeholder="Paste the invite URL. Opening or scanning it connects this extension."
          className={fieldClass}
        />
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          className="flex-1 rounded-xl bg-amber py-2 text-sm font-semibold text-ink"
          disabled={busy}
          onClick={() => {
            if (!invite.trim()) {
              setError("Paste an invite link or scan a QR code.");
              return;
            }
            applyInvite(invite);
          }}
        >
          {busy ? "Connecting…" : "Use invite"}
        </button>
        <button type="button" className="rounded-xl bg-panel-2 px-3 text-sm" onClick={() => setScanning((open) => !open)}>
          {scanning ? "Hide scanner" : "Scan QR code"}
        </button>
      </div>
      {scanning ? (
        <QrScanner
          onDetect={(payload) => {
            setScanning(false);
            applyInvite(payload);
          }}
          onClose={() => setScanning(false)}
        />
      ) : null}
      <button type="button" className="text-xs text-amber" onClick={() => setManual((shown) => !shown)}>
        {manual ? "Hide PBX details" : "Enter PBX details instead"}
      </button>
      {manual ? (
        <>
          <Field label="PBX domain" value={domain} onChange={setDomain} placeholder="pbx.example.com" />
          <Field label="Extension" value={extension} onChange={setExtension} placeholder="1001" />
          <label className="block text-sm">
            <span className="mb-1 block text-mist">Password</span>
            <div className="flex gap-2">
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                autoComplete="new-password"
                placeholder={account?.hasPassword ? "Saved. Leave blank to keep it." : "Required"}
                onChange={(event) => setPassword(event.target.value)}
                className={fieldClass}
              />
              <button type="button" className="rounded-xl bg-panel-2 px-3 text-xs" onClick={() => setShowPassword((shown) => !shown)}>
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </label>
        </>
      ) : null}
      {status && (account || savedId) ? <p className={`text-sm ${failed ? "text-rose" : "text-mist"}`}>{status}</p> : null}
      {failed ? (
        <p className="text-sm text-rose">
          Registration failed. Check the invite, or enter the domain, extension, and password. If the PBX uses a private certificate, import that certificate or its CA in advanced settings.
        </p>
      ) : null}
      {showAdvanced ? (
        <AdvancedFields draft={draft} onChange={setDraft} />
      ) : (
        <p className="text-xs text-mist">Transport, ports, and proxy stay hidden unless registration fails.</p>
      )}
      {error ? <p className="text-sm text-rose">{error}</p> : null}
      <div className="flex gap-2">
        {manual ? (
          <button type="submit" disabled={busy} className="flex-1 rounded-xl bg-amber py-2 text-sm font-semibold text-ink">
            {busy ? "Connecting…" : submitLabel}
          </button>
        ) : null}
        {account ? (
          <button
            type="button"
            className="rounded-xl bg-rose/20 px-3 text-sm text-rose"
            onClick={() => {
              void phone.removeAccount(account.id).then(() => onSaved?.());
            }}
          >
            Delete
          </button>
        ) : null}
        {onCancel ? (
          <button type="button" className="rounded-xl bg-panel-2 px-3 text-sm" onClick={onCancel}>
            Close
          </button>
        ) : null}
      </div>
    </form>
  );
}

function AdvancedFields({ draft, onChange }: { draft: SipAccountDraft; onChange: (draft: SipAccountDraft) => void }) {
  return (
    <div className="space-y-3 border-t border-line pt-3">
      <Field label="Display name" value={draft.displayName} onChange={(displayName) => onChange({ ...draft, displayName })} />
      <Field
        label="Authorization ID"
        value={draft.authUsername}
        onChange={(authUsername) => onChange({ ...draft, authUsername })}
        placeholder="Same as extension if empty"
      />
      <Field
        label="Voicemail number"
        value={draft.voicemailNumber}
        onChange={(voicemailNumber) => onChange({ ...draft, voicemailNumber })}
        placeholder="*97"
      />
      <Field
        label="Outbound proxy"
        value={draft.outboundProxy}
        onChange={(outboundProxy) => onChange({ ...draft, outboundProxy })}
        placeholder="optional host or host:port"
      />
      <label className="block text-sm">
        <span className="mb-1 block text-mist">Transport</span>
        <select
          value={draft.transport}
          onChange={(event) => onChange({ ...draft, transport: event.target.value as SipTransport, autoDiscover: false })}
          className={fieldClass}
        >
          {TRANSPORTS.map((transport) => (
            <option key={transport} value={transport}>
              {transport.toUpperCase()}
            </option>
          ))}
        </select>
      </label>
      <Field
        label="Port"
        value={draft.signalingPort ? String(draft.signalingPort) : ""}
        onChange={(value) => onChange({ ...draft, signalingPort: Number(value) || 0 })}
        placeholder="Transport default"
      />
      {draft.transport === "ws" || draft.transport === "wss" ? (
        <Field
          label="WebSocket URL"
          value={draft.websocketUrl}
          onChange={(websocketUrl) => onChange({ ...draft, websocketUrl })}
          placeholder="wss://pbx.example.com:8089/ws"
        />
      ) : (
        <p className="text-xs text-mist">UDP, TCP, and TLS are translated to a local WebSocket by the app.</p>
      )}
      <CertificateTrustFields draft={draft} onChange={onChange} />
      <Field
        label="Registration expiry (seconds)"
        value={String(draft.expires)}
        onChange={(value) => onChange({ ...draft, expires: Number(value) || 300 })}
      />
      <label className="block text-sm">
        <span className="mb-1 block text-mist">STUN servers</span>
        <textarea
          value={draft.stunServers.join("\n")}
          onChange={(event) =>
            onChange({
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
            onChange({
              ...draft,
              turnUrls: event.target.value.split("\n").map((item) => item.trim()).filter(Boolean),
            })
          }
          rows={2}
          placeholder="turn:turn.example.com:3478"
          className={fieldClass}
        />
      </label>
      <Field label="TURN username" value={draft.turnUsername ?? ""} onChange={(turnUsername) => onChange({ ...draft, turnUsername })} />
      <Field
        label="TURN credential"
        value={draft.turnCredential ?? ""}
        onChange={(turnCredential) => onChange({ ...draft, turnCredential })}
        placeholder="Leave blank to keep the saved credential"
      />
    </div>
  );
}

function findSavedAccount(
  accounts: SipAccount[],
  knownId: string,
  username: string,
  domain: string,
): SipAccount | undefined {
  if (knownId) {
    const byId = accounts.find((item) => item.id === knownId);
    if (byId) return byId;
  }
  return accounts.find((item) => item.username === username && item.domain === domain);
}

function draftFrom(account?: SipAccount | null): SipAccountDraft {
  return {
    id: account?.id,
    enabled: account?.enabled ?? true,
    displayName: account?.displayName ?? "",
    username: account?.username ?? "",
    authUsername: account?.authUsername ?? "",
    domain: account?.domain ?? "",
    outboundProxy: account?.outboundProxy ?? "",
    transport: account?.transport ?? "wss",
    websocketUrl: account?.websocketUrl ?? "",
    expires: account?.expires ?? 300,
    stunServers: account?.stunServers ?? [DEFAULT_STUN],
    turnUrls: account?.turnUrls ?? [],
    tlsVerify: true,
    trustedCertificatePem: account?.trustedCertificatePem ?? "",
    voicemailNumber: account?.voicemailNumber ?? DEFAULT_VOICEMAIL_NUMBER,
    signalingHost: account?.signalingHost ?? "",
    signalingPort: account?.signalingPort ?? 0,
    autoDiscover: account?.autoDiscover ?? true,
  };
}

function draftFromInvite(account: SipAccount | null | undefined, redeemed: InviteAccount): SipAccountDraft {
  const base = draftFrom(account);
  return {
    ...base,
    id: account?.id,
    enabled: true,
    displayName: redeemed.displayName || redeemed.username,
    username: redeemed.username,
    authUsername: redeemed.authUsername,
    domain: redeemed.domain,
    transport: redeemed.transport,
    websocketUrl: redeemed.websocketUrl,
    trustedCertificatePem: redeemed.trustedCertificatePem,
    autoDiscover: false,
    password: redeemed.password,
    tlsVerify: true,
  };
}

function buildDraft({
  account,
  draft,
  domain,
  extension,
  password,
}: {
  account?: SipAccount | null;
  draft: SipAccountDraft;
  domain: string;
  extension: string;
  password: string;
}): SipAccountDraft {
  const chosen = draft.autoDiscover === false;
  return {
    ...draft,
    id: account?.id,
    enabled: true,
    displayName: draft.displayName.trim() || extension.trim(),
    username: extension.trim(),
    domain: domain.trim(),
    autoDiscover: !chosen,
    password: password || undefined,
    transport: chosen ? draft.transport : "wss",
    websocketUrl: chosen ? draft.websocketUrl : "",
    signalingPort: chosen ? draft.signalingPort : 0,
  };
}

function CertificateTrustFields({
  draft,
  onChange,
}: {
  draft: SipAccountDraft;
  onChange: (draft: SipAccountDraft) => void;
}) {
  const [detail, setDetail] = useState("");
  const [certError, setCertError] = useState<string | null>(null);
  const pem = draft.trustedCertificatePem ?? "";

  const describePem = (value: string) => {
    const describe = window.sipDesktop?.certificates?.describe;
    if (!value.trim() || !describe) {
      setDetail("");
      return;
    }
    void describe(value)
      .then((summary) => {
        setDetail(`${summary.subject} · ${summary.fingerprint}`);
        setCertError(null);
      })
      .catch((caught: unknown) => {
        setDetail("");
        setCertError(caught instanceof Error ? caught.message : "The certificate could not be read.");
      });
  };

  return (
    <div className="space-y-2">
      <p className="text-sm text-mist">
        TLS and WSS verify the server certificate. Import the certificate installed on the PBX, or its CA, when that certificate is private or self-signed.
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-xl bg-panel-2 px-3 py-2 text-sm"
          onClick={() => {
            const choose = window.sipDesktop?.certificates?.choose;
            if (!choose) {
              setCertError("Certificate import is not available.");
              return;
            }
            void choose()
              .then((summary) => {
                if (!summary) return;
                onChange({ ...draft, trustedCertificatePem: summary.pem, tlsVerify: true });
                setDetail(`${summary.subject} · ${summary.fingerprint}`);
                setCertError(null);
              })
              .catch((caught: unknown) => {
                setCertError(caught instanceof Error ? caught.message : "The certificate could not be imported.");
              });
          }}
        >
          Import PBX certificate
        </button>
        {pem ? (
          <button
            type="button"
            className="rounded-xl bg-panel-2 px-3 py-2 text-sm"
            onClick={() => {
              onChange({ ...draft, trustedCertificatePem: "", tlsVerify: true });
              setDetail("");
              setCertError(null);
            }}
          >
            Remove certificate
          </button>
        ) : null}
      </div>
      <label className="block text-sm">
        <span className="mb-1 block text-mist">PBX certificate or CA (PEM)</span>
        <textarea
          value={pem}
          onChange={(event) => onChange({ ...draft, trustedCertificatePem: event.target.value, tlsVerify: true })}
          onBlur={() => describePem(pem)}
          rows={3}
          placeholder="Paste the PBX certificate or its CA. Leave empty to trust only publicly trusted certificates."
          className={fieldClass}
        />
      </label>
      {detail ? <p className="text-xs text-mist">{detail}</p> : null}
      {certError ? <p className="text-xs text-rose">{certError}</p> : null}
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
