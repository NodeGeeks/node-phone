import { useState } from "react";
import { Phone, Trash } from "lucide-react";
import type { ExtensionPresence as WatchedRow, ExtensionPresenceState } from "../../shared/presence";
import { useSoftphone } from "../state/SoftphoneContext";

export function ExtensionPresence() {
  const { snapshot, phone } = useSoftphone();
  const account =
    snapshot.accounts.find((item) => item.id === snapshot.settings.activeAccountId) ??
    snapshot.accounts.find((item) => item.enabled);
  const [extension, setExtension] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rows = account ? snapshot.extensions.filter((item) => item.accountId === account.id) : [];
  const registered = account
    ? snapshot.lines.some((line) => line.accountId === account.id && line.state === "registered")
    : false;

  if (!account) {
    return (
      <section className="border-b border-line px-4 py-3" aria-label="Watched extensions">
        <h2 className="text-xs font-semibold tracking-[0.14em] text-mist uppercase">Extensions</h2>
        <p className="mt-2 text-sm text-mist">Add an account to watch extensions.</p>
      </section>
    );
  }

  return (
    <section className="border-b border-line px-4 py-3" aria-label="Watched extensions">
      <h2 className="text-xs font-semibold tracking-[0.14em] text-mist uppercase">Extensions</h2>
      {rows.length > 0 && !registered ? (
        <p className="mt-1 text-[11px] text-mist">Lamps update while this account is registered.</p>
      ) : null}
      <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto">
        {rows.length === 0 ? <li className="py-1 text-sm text-mist">No extensions watched.</li> : null}
        {rows.map((row) => (
          <ExtensionRow
            key={row.id}
            row={row}
            onCall={() => {
              setError(null);
              void phone.dial(row.extension, { accountId: row.accountId }).catch((caught: unknown) => {
                setError(caught instanceof Error ? caught.message : "The call could not be placed.");
              });
            }}
            onRemove={() => {
              setError(null);
              void phone.unwatchExtension(row.id).catch((caught: unknown) => {
                setError(caught instanceof Error ? caught.message : "That extension could not be removed.");
              });
            }}
          />
        ))}
      </ul>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!extension.trim()) return;
          setError(null);
          void phone
            .watchExtension(extension, label)
            .then(() => {
              setExtension("");
              setLabel("");
            })
            .catch((caught: unknown) => {
              setError(caught instanceof Error ? caught.message : "That extension could not be watched.");
            });
        }}
      >
        <input
          value={extension}
          onChange={(event) => setExtension(event.target.value)}
          placeholder="Extension"
          aria-label="Extension to watch"
          className={`${fieldClass} min-w-0 flex-1`}
        />
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="Label"
          aria-label="Extension label"
          className={`${fieldClass} w-24`}
        />
        <button type="submit" className="shrink-0 rounded-xl bg-amber px-3 py-2 text-sm font-semibold text-ink">
          Add
        </button>
      </form>
      {error ? <p className="mt-2 text-sm text-rose">{error}</p> : null}
    </section>
  );
}

function ExtensionRow({ row, onCall, onRemove }: { row: WatchedRow; onCall: () => void; onRemove: () => void }) {
  const name = row.label || row.extension;
  return (
    <li className="flex items-center gap-2 py-1">
      <span title={statusText(row.state)} className={`h-2.5 w-2.5 shrink-0 rounded-full ${lampClass(row.state)}`} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{name}</p>
        {row.label ? <p className="truncate font-mono text-[11px] text-mist">{row.extension}</p> : null}
      </div>
      <span className="shrink-0 text-[11px] text-mist">{statusText(row.state)}</span>
      <button type="button" className="rounded-full p-1.5 text-mint" aria-label={`Call ${name}`} onClick={onCall}>
        <Phone size={14} />
      </button>
      <button type="button" className="rounded-full p-1.5 text-mist hover:text-rose" aria-label={`Stop watching ${name}`} onClick={onRemove}>
        <Trash size={14} />
      </button>
    </li>
  );
}

function statusText(state: ExtensionPresenceState): string {
  if (state === "idle") return "Idle";
  if (state === "ringing") return "Ringing";
  if (state === "on-call") return "On a call";
  return "Unknown";
}

function lampClass(state: ExtensionPresenceState): string {
  if (state === "idle") return "bg-mint";
  if (state === "ringing") return "animate-pulse bg-amber";
  if (state === "on-call") return "bg-rose";
  return "bg-mist";
}

const fieldClass = "rounded-xl bg-panel px-3 py-2 text-sm outline-none ring-1 ring-line";
