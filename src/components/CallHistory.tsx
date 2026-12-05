import { useMemo, useState } from "react";
import { Phone } from "lucide-react";
import { useSoftphone } from "../state/SoftphoneContext";
import type { CallLogEntry } from "../../shared/types";

type Filter = "all" | "missed" | "incoming" | "outgoing";

export function CallHistory() {
  const { snapshot, phone } = useSoftphone();
  const [filter, setFilter] = useState<Filter>("all");
  const entries = useMemo(
    () =>
      snapshot.history.filter((entry) => {
        if (filter === "missed") return entry.disposition === "missed";
        if (filter === "incoming") return entry.direction === "incoming" && entry.disposition !== "missed";
        if (filter === "outgoing") return entry.direction === "outgoing";
        return true;
      }),
    [filter, snapshot.history],
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pt-4">
        <div className="flex gap-2">
          {(["all", "missed", "incoming", "outgoing"] as Filter[]).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setFilter(item)}
              className={`rounded-full px-3 py-1 text-xs capitalize ${filter === item ? "bg-amber text-ink" : "bg-panel-2 text-mist"}`}
            >
              {item}
            </button>
          ))}
        </div>
        <button type="button" className="text-xs text-mist hover:text-paper" onClick={() => void phone.clearHistory()}>
          Clear
        </button>
      </div>
      <ul className="mt-3 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
        {entries.length === 0 ? <li className="px-2 py-8 text-center text-sm text-mist">No calls yet.</li> : null}
        {entries.map((entry) => (
          <li key={entry.id}>
            <HistoryRow entry={entry} onRedial={() => void phone.dial(entry.remoteNumber)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function HistoryRow({ entry, onRedial }: { entry: CallLogEntry; onRedial: () => void }) {
  const missed = entry.disposition === "missed";
  return (
    <div className="flex items-center gap-3 rounded-2xl px-2 py-2 hover:bg-panel">
      <div className="min-w-0 flex-1">
        <p className={`truncate ${missed ? "text-rose" : "text-paper"}`}>{entry.remoteName || entry.remoteNumber}</p>
        <p className="truncate text-xs text-mist">
          {entry.direction} · {entry.disposition}
          {entry.durationSec > 0 ? ` · ${formatDuration(entry.durationSec)}` : ""} · {formatWhen(entry.startedAt)}
        </p>
      </div>
      <button type="button" className="rounded-full bg-panel-2 p-2 text-mint" aria-label={`Call ${entry.remoteNumber}`} onClick={onRedial}>
        <Phone size={16} />
      </button>
    </div>
  );
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remain = seconds % 60;
  return `${minutes}:${String(remain).padStart(2, "0")}`;
}

function formatWhen(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(timestamp);
}
