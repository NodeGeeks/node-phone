import { useState } from "react";
import { DEFAULT_CALL_CONTROL_PORT } from "../../shared/types";
import { useSoftphone } from "../state/SoftphoneContext";

export function CallControlSettings() {
  const { snapshot, phone } = useSoftphone();
  const saved = snapshot.settings.callControl;
  const [enabled, setEnabled] = useState(saved.enabled);
  const [port, setPort] = useState(String(saved.port || DEFAULT_CALL_CONTROL_PORT));
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const save = (rotateToken = false) => {
    setError(null);
    setNote(null);
    const parsed = Number(port);
    void phone
      .updateCallControl({ enabled, port: parsed, ...(rotateToken ? { rotateToken: true } : {}) })
      .then(() => phone.revealCallControlToken())
      .then((value) => {
        setToken(rotateToken || !saved.hasToken ? value : token);
        setNote(rotateToken ? "New token saved. Update the other application." : "Saved.");
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Call control settings could not be saved.");
      });
  };

  return (
    <form
      className="space-y-3 rounded-3xl bg-panel p-4"
      onSubmit={(event) => {
        event.preventDefault();
        save(false);
      }}
    >
      <div>
        <h2 className="text-lg font-semibold">Call control</h2>
        <p className="mt-1 text-xs text-mist">
          Other programs on this computer can place and control calls over HTTP. The listener stays on 127.0.0.1 and requires the bearer token. Web pages are rejected.
        </p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        Enable call control
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-mist">Port</span>
        <input
          value={port}
          inputMode="numeric"
          onChange={(event) => setPort(event.target.value)}
          className="w-full rounded-xl bg-ink px-3 py-2 outline-none ring-1 ring-line"
        />
      </label>
      <p className="font-mono text-xs text-mist">http://127.0.0.1:{port || DEFAULT_CALL_CONTROL_PORT}/v1/phone</p>
      {token ? (
        <label className="block text-sm">
          <span className="mb-1 block text-mist">Bearer token</span>
          <input readOnly value={token} className="w-full rounded-xl bg-ink px-3 py-2 font-mono text-xs outline-none ring-1 ring-line" />
        </label>
      ) : (
        <p className="text-xs text-mist">{saved.hasToken ? "A token is saved. Show it to copy it into another application." : "A token is created the first time you enable call control."}</p>
      )}
      {error ? <p className="text-sm text-rose">{error}</p> : null}
      {note ? <p className="text-sm text-mint">{note}</p> : null}
      <div className="flex gap-2">
        <button type="submit" className="rounded-xl bg-amber px-3 py-2 text-sm font-semibold text-ink">
          Save
        </button>
        <button
          type="button"
          className="rounded-xl bg-panel-2 px-3 py-2 text-sm"
          onClick={() => {
            setError(null);
            void phone
              .revealCallControlToken()
              .then((value) => setToken(value))
              .catch((caught: unknown) => {
                setError(caught instanceof Error ? caught.message : "The token could not be shown.");
              });
          }}
        >
          Show token
        </button>
        <button type="button" className="rounded-xl bg-panel-2 px-3 py-2 text-sm" onClick={() => save(true)}>
          New token
        </button>
      </div>
    </form>
  );
}
