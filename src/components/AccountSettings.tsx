import { useState } from "react";
import { useSoftphone } from "../state/SoftphoneContext";
import { AudioSettings } from "./AudioSettings";
import { CallControlSettings } from "./CallControlSettings";
import { CallRecordsSettings } from "./CallRecordsSettings";
import { PbxSignIn } from "./PbxSignIn";
import type { SipAccount } from "../../shared/types";

export function AccountSettings() {
  const { snapshot, phone } = useSoftphone();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SipAccount | null>(null);

  return (
    <div className="h-full space-y-4 overflow-y-auto px-4 py-4">
      {snapshot.encryption.fallback ? (
        <p className="rounded-2xl bg-panel px-3 py-2 text-xs text-amber">
          The OS keychain is unavailable, so passwords are encrypted with Electron&apos;s local cipher. They are not stored in plaintext. A system keychain is stronger when this desktop has one.
        </p>
      ) : null}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Accounts</h2>
        <button
          type="button"
          className="rounded-full bg-amber px-3 py-1 text-sm font-semibold text-ink"
          onClick={() => {
            setEditing(null);
            setAdding(true);
          }}
        >
          Add
        </button>
      </div>
      <ul className="space-y-2">
        {snapshot.accounts.map((account) => {
          const line = snapshot.lines.find((item) => item.accountId === account.id);
          return (
            <li key={account.id} className="rounded-2xl bg-panel p-3">
              <div className="flex items-start justify-between gap-3">
                <button
                  type="button"
                  className="min-w-0 text-left"
                  onClick={() => {
                    setAdding(false);
                    setEditing(account);
                  }}
                >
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

      {adding ? <PbxSignIn onSaved={() => setAdding(false)} onCancel={() => setAdding(false)} /> : null}
      {editing ? (
        <PbxSignIn
          account={snapshot.accounts.find((item) => item.id === editing.id) ?? editing}
          submitLabel="Save"
          onSaved={() => setEditing(null)}
          onCancel={() => setEditing(null)}
        />
      ) : null}

      <AudioSettings />
      <CallRecordsSettings />
      <CallControlSettings />
      <p className="text-xs text-mist">Open Terms in the window header to read the terms of service and development disclaimer again.</p>
    </div>
  );
}
