import { Voicemail } from "lucide-react";
import type { VoicemailIndicator } from "../../shared/mwi";
import { useSoftphone } from "../state/SoftphoneContext";

export function VoicemailWaiting() {
  const { snapshot, phone } = useSoftphone();
  const registered = new Set(
    snapshot.lines.filter((line) => line.state === "registered").map((line) => line.accountId),
  );
  const byId = new Map(snapshot.voicemail.map((item) => [item.accountId, item]));
  const rows = snapshot.accounts.flatMap((account) => {
    const indicator = byId.get(account.id);
    return indicator && registered.has(account.id) ? [{ account, indicator }] : [];
  });
  if (rows.length === 0) return null;

  return (
    <ul className="space-y-2 px-4 pt-3" aria-live="polite">
      {rows.map(({ account, indicator }) => {
        const name = account.displayName.trim() || account.username;
        const number = account.voicemailNumber.trim();
        const detail = indicatorText(indicator);
        return (
          <li key={account.id} className="flex items-center gap-3 rounded-2xl bg-amber/15 px-3 py-2" title={urgentTitle(indicator)}>
            <Voicemail size={18} className="shrink-0 text-amber" aria-hidden />
            <p className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-amber">{name}</span>
              <span className="block truncate text-xs text-paper">{detail}</span>
            </p>
            {number ? (
              <button
                type="button"
                className="rounded-full bg-amber px-3 py-1 text-xs font-semibold text-ink"
                aria-label={`Call voicemail for ${name}`}
                onClick={() => {
                  void phone.callVoicemail(account.id).catch((error: unknown) => {
                    phone.showError(error instanceof Error ? error.message : "Voicemail could not be called.");
                  });
                }}
              >
                Call
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function indicatorText(indicator: VoicemailIndicator): string {
  if (indicator.newCount === undefined || indicator.oldCount === undefined) return "Voicemail waiting";
  return `${indicator.newCount} new, ${indicator.oldCount} old`;
}

function urgentTitle(indicator: VoicemailIndicator): string | undefined {
  if (indicator.urgentNew === undefined && indicator.urgentOld === undefined) return undefined;
  return `${indicator.urgentNew ?? 0} urgent new, ${indicator.urgentOld ?? 0} urgent old`;
}
