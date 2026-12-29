import { useState } from "react";
import { DEVELOPMENT_DISCLAIMER, TERMS_SECTIONS, TERMS_VERSION } from "../../shared/terms";

export function TermsDocument() {
  return (
    <div className="space-y-4 text-sm leading-6 text-paper select-text">
      <section className="rounded-2xl bg-panel p-3">
        <h2 className="text-base font-semibold">Development disclaimer</h2>
        <p className="mt-2 text-mist">{DEVELOPMENT_DISCLAIMER}</p>
      </section>
      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold">Terms of service</h2>
          <p className="text-xs text-mist">Version {TERMS_VERSION}</p>
        </div>
        {TERMS_SECTIONS.map((section) => (
          <section key={section.id}>
            <h3 className="font-semibold">{section.title}</h3>
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph} className="mt-2 text-mist">
                {paragraph}
              </p>
            ))}
          </section>
        ))}
      </section>
    </div>
  );
}

export function TermsScreen({
  mode,
  onAccept,
  onClose,
}: {
  mode: "agree" | "read";
  onAccept?: () => Promise<void>;
  onClose?: () => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="flex h-full flex-col bg-ink" role="dialog" aria-labelledby="terms-title" aria-modal={mode === "agree"}>
      <header className="border-b border-line px-4 py-3">
        <p className="text-sm font-semibold tracking-wide">NodePhone</p>
        <p className="text-[11px] text-mist">SIP softphone</p>
        <h1 id="terms-title" className="mt-2 text-lg font-semibold">
          {mode === "agree" ? "Agree to the terms to use NodePhone" : "Terms of service"}
        </h1>
        {mode === "agree" ? (
          <p className="mt-1 text-sm text-mist">Sign-in and calling stay blocked until you agree.</p>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <TermsDocument />
      </div>
      <div className="space-y-3 border-t border-line px-4 py-3">
        {error ? <p className="text-sm text-rose">{error}</p> : null}
        {mode === "agree" ? (
          <>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={agreed}
                onChange={(event) => setAgreed(event.target.checked)}
              />
              <span>I agree to the terms of service</span>
            </label>
            <button
              type="button"
              disabled={!agreed || busy}
              className="w-full rounded-xl bg-amber py-2 text-sm font-semibold text-ink disabled:opacity-50"
              onClick={() => {
                if (!onAccept) return;
                setBusy(true);
                setError(null);
                void onAccept()
                  .catch((caught: unknown) => {
                    setError(caught instanceof Error ? caught.message : "The agreement could not be saved.");
                  })
                  .finally(() => setBusy(false));
              }}
            >
              {busy ? "Saving…" : "Agree and continue"}
            </button>
          </>
        ) : (
          <button type="button" className="w-full rounded-xl bg-panel-2 py-2 text-sm" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    </div>
  );
}
