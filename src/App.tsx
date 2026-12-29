import { useEffect, useState } from "react";
import { Clock, Phone, Settings, Users, X } from "lucide-react";
import { AccountSettings } from "./components/AccountSettings";
import { PbxSignIn } from "./components/PbxSignIn";
import { ActiveCallPanel } from "./components/ActiveCallPanel";
import { CallHistory } from "./components/CallHistory";
import { Contacts } from "./components/Contacts";
import { Dialpad } from "./components/Dialpad";
import { ExtensionPresence } from "./components/ExtensionPresence";
import { IgnoredCallBanner, IncomingCallModal } from "./components/IncomingCallModal";
import { TermsScreen } from "./components/TermsOfService";
import { VoicemailWaiting } from "./components/VoicemailWaiting";
import { useSoftphone } from "./state/SoftphoneContext";
import type { LineState } from "./types/softphone";

type Tab = "phone" | "history" | "contacts" | "settings";

export default function App() {
  const { terms, acceptTerms } = useSoftphone();
  const [readingTerms, setReadingTerms] = useState(false);

  if (!terms) {
    return (
      <div className="flex h-full flex-col bg-ink">
        <header className="border-b border-line px-4 py-3">
          <p className="text-sm font-semibold tracking-wide">NodePhone</p>
          <p className="text-[11px] text-mist">SIP softphone</p>
        </header>
        <p className="px-4 py-8 text-center text-sm text-mist">Starting…</p>
      </div>
    );
  }

  if (!terms.accepted) {
    return <TermsScreen mode="agree" onAccept={acceptTerms} />;
  }

  return (
    <div className="relative h-full">
      <Shell onReadTerms={() => setReadingTerms(true)} />
      {readingTerms ? (
        <div className="absolute inset-0 z-20">
          <TermsScreen mode="read" onClose={() => setReadingTerms(false)} />
        </div>
      ) : null}
    </div>
  );
}

function Shell({ onReadTerms }: { onReadTerms: () => void }) {
  const { snapshot, phone } = useSoftphone();
  const [tab, setTab] = useState<Tab>("phone");
  const incoming = snapshot.calls.find((call) => call.direction === "incoming" && call.phase === "ringing" && !call.ignored);
  const ignored = snapshot.calls.find((call) => call.direction === "incoming" && call.phase === "ringing" && call.ignored);
  const live = snapshot.calls.filter((call) => !(call.direction === "incoming" && call.phase === "ringing"));
  const activeAccount = snapshot.accounts.find((account) => account.id === snapshot.settings.activeAccountId) ?? snapshot.accounts.find((account) => account.enabled);
  const activeLine = snapshot.lines.find((line) => line.accountId === activeAccount?.id);
  const onlyAccount = snapshot.accounts.length === 1 ? snapshot.accounts[0] : undefined;
  const onlyLine = snapshot.lines.find((line) => line.accountId === onlyAccount?.id);
  const needsSetup =
    snapshot.ready &&
    (snapshot.accounts.length === 0 || (Boolean(onlyAccount) && onlyLine?.state !== "registered"));

  useEffect(() => {
    if (tab === "history" && snapshot.settings.missedCount > 0) void phone.markHistorySeen();
  }, [tab, snapshot.settings.missedCount, phone]);

  return (
    <div className="relative flex h-full flex-col bg-ink">
      <header className="flex items-center gap-3 border-b border-line px-4 py-3">
        <div>
          <p className="text-sm font-semibold tracking-wide">NodePhone</p>
          <p className="text-[11px] text-mist">SIP softphone</p>
        </div>
        <label className="ml-auto min-w-0 flex-1">
          <span className="sr-only">Outbound account</span>
          <select
            value={activeAccount?.id ?? ""}
            onChange={(event) => {
              if (event.target.value) void phone.selectAccount(event.target.value);
            }}
            className="w-full truncate rounded-xl bg-panel px-2 py-1 text-sm outline-none"
          >
            {snapshot.accounts.length === 0 ? <option value="">No account</option> : null}
            {snapshot.accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.displayName || account.username}
              </option>
            ))}
          </select>
        </label>
        <StatusLamp state={activeLine?.state ?? onlyLine?.state ?? "unregistered"} title={activeLine?.detail ?? onlyLine?.detail ?? "Unregistered"} />
        <button type="button" className="shrink-0 text-xs text-mist" onClick={onReadTerms}>
          Terms
        </button>
      </header>

      {snapshot.error ? (
        <div className="mx-4 mt-3 flex items-start gap-2 rounded-2xl bg-rose/15 px-3 py-2 text-sm text-rose">
          <p className="flex-1">{snapshot.error}</p>
          <button type="button" aria-label="Dismiss error" onClick={() => phone.dismissError()}>
            <X size={16} />
          </button>
        </div>
      ) : null}

      {snapshot.ready ? <VoicemailWaiting /> : null}

      <main className="min-h-0 flex-1">
        {!snapshot.ready ? <p className="px-4 py-8 text-center text-sm text-mist">Starting…</p> : null}
        {needsSetup ? (
          <div className="h-full overflow-y-auto px-4 py-4">
            <PbxSignIn account={onlyAccount ?? null} submitLabel={onlyAccount ? "Save" : "Connect"} />
          </div>
        ) : null}
        {snapshot.ready && !needsSetup && tab === "phone" ? (
          <div className="flex h-full min-h-0 flex-col">
            <ExtensionPresence />
            <div className="min-h-0 flex-1 overflow-y-auto">
              {ignored ? <IgnoredCallBanner call={ignored} /> : null}
              {live.length > 0 ? <ActiveCallPanel calls={live} /> : <Dialpad />}
            </div>
          </div>
        ) : null}
        {snapshot.ready && !needsSetup && tab === "history" ? <CallHistory /> : null}
        {snapshot.ready && !needsSetup && tab === "contacts" ? <Contacts /> : null}
        {snapshot.ready && !needsSetup && tab === "settings" ? <AccountSettings /> : null}
      </main>

      {snapshot.accounts.length === 0 ? null : (
      <nav className="grid grid-cols-4 border-t border-line bg-panel/80 px-2 py-2">
        <TabButton label="Phone" icon={Phone} selected={tab === "phone"} onClick={() => setTab("phone")} />
        <TabButton
          label="History"
          icon={Clock}
          selected={tab === "history"}
          badge={snapshot.settings.missedCount}
          onClick={() => setTab("history")}
        />
        <TabButton label="Contacts" icon={Users} selected={tab === "contacts"} onClick={() => setTab("contacts")} />
        <TabButton label="Settings" icon={Settings} selected={tab === "settings"} onClick={() => setTab("settings")} />
      </nav>
      )}

      {incoming ? <IncomingCallModal call={incoming} /> : null}
    </div>
  );
}

function StatusLamp({ state, title }: { state: LineState; title: string }) {
  const color =
    state === "registered" ? "bg-mint" : state === "auth-failed" ? "bg-rose" : state === "registering" ? "bg-amber" : "bg-mist";
  return <span title={title} className={`h-2.5 w-2.5 shrink-0 rounded-full ${color}`} />;
}

function TabButton({
  label,
  icon: Icon,
  selected,
  badge = 0,
  onClick,
}: {
  label: string;
  icon: typeof Phone;
  selected: boolean;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className={`relative flex flex-col items-center gap-1 py-1 text-[11px] ${selected ? "text-amber" : "text-mist"}`}>
      <Icon size={18} />
      {label}
      {badge > 0 ? (
        <span className="absolute top-0 right-4 min-w-4 rounded-full bg-rose px-1 text-[10px] text-white">{badge}</span>
      ) : null}
    </button>
  );
}
