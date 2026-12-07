import { useCallback, useEffect, useRef, useState } from "react";
import { Delete, Phone } from "lucide-react";
import { RecordingsList } from "./RecordingsList";
import { useSoftphone } from "../state/SoftphoneContext";

const KEYS = [
  ["1", ""],
  ["2", "ABC"],
  ["3", "DEF"],
  ["4", "GHI"],
  ["5", "JKL"],
  ["6", "MNO"],
  ["7", "PQRS"],
  ["8", "TUV"],
  ["9", "WXYZ"],
  ["*", ""],
  ["0", "+"],
  ["#", ""],
] as const;

export function Dialpad() {
  const { snapshot, phone } = useSoftphone();
  const [number, setNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const activeAccount =
    snapshot.accounts.find((account) => account.id === snapshot.settings.activeAccountId) ??
    snapshot.accounts.find((account) => account.enabled);
  const voicemailNumber = activeAccount?.voicemailNumber.trim() ?? "";
  const registered = snapshot.lines.some((line) => line.accountId === activeAccount?.id && line.state === "registered");
  const inputRef = useRef<HTMLInputElement>(null);
  const held = useRef<number | undefined>(undefined);
  const place = useCallback(
    async (value: string) => {
      setError(null);
      try {
        await phone.dial(value);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "The call could not be placed.");
      }
    },
    [phone],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Enter" && document.activeElement === inputRef.current) {
        event.preventDefault();
        void place(number);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [number, place]);

  const press = (digit: string) => {
    setNumber((current) => `${current}${digit}`.slice(0, 64));
    inputRef.current?.focus();
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto px-4 pb-3">
      <label className="mt-4 block">
        <span className="sr-only">Number or SIP URI</span>
        <input
          ref={inputRef}
          value={number}
          onChange={(event) => setNumber(event.target.value)}
          placeholder="Number or SIP URI"
          aria-label="Number or SIP URI"
          className="w-full bg-transparent text-center font-mono text-3xl tracking-wide text-paper outline-none placeholder:text-mist/50"
        />
      </label>
      {voicemailNumber ? (
        <button
          type="button"
          className="mx-auto mt-3 rounded-full bg-panel px-4 py-1.5 text-xs font-semibold tracking-wide text-amber uppercase disabled:opacity-40"
          aria-label="Call voicemail"
          disabled={!registered}
          onClick={() => {
            if (!activeAccount) return;
            setError(null);
            void phone.callVoicemail(activeAccount.id).catch((caught: unknown) => {
              setError(caught instanceof Error ? caught.message : "Voicemail could not be called.");
            });
          }}
        >
          Voicemail
        </button>
      ) : null}
      <div className="mt-4 grid grid-cols-3 gap-3">
        {KEYS.map(([digit, letters]) => (
          <button
            key={digit}
            type="button"
            className="flex h-16 flex-col items-center justify-center rounded-2xl bg-panel-2 text-paper transition active:translate-y-px active:bg-line"
            onClick={() => press(digit)}
            onPointerDown={() => {
              if (digit !== "0") return;
              held.current = window.setTimeout(() => {
                setNumber((current) => `${current.slice(0, -1)}+`);
                held.current = undefined;
              }, 450);
            }}
            onPointerUp={() => {
              if (held.current) window.clearTimeout(held.current);
              held.current = undefined;
            }}
            onPointerLeave={() => {
              if (held.current) window.clearTimeout(held.current);
              held.current = undefined;
            }}
          >
            <span className="text-2xl leading-none">{digit}</span>
            <span className="mt-1 h-3 text-[10px] tracking-[0.18em] text-mist">{letters}</span>
          </button>
        ))}
      </div>
      <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <button
          type="button"
          className="justify-self-end rounded-full p-3 text-mist hover:text-paper disabled:opacity-30"
          aria-label="Backspace"
          disabled={!number}
          onClick={() => setNumber((current) => current.slice(0, -1))}
        >
          <Delete />
        </button>
        <button
          type="button"
          className="flex h-16 w-16 items-center justify-center rounded-full bg-amber text-ink shadow-lg shadow-amber/20 disabled:opacity-40"
          aria-label="Call"
          disabled={!number.trim()}
          onClick={() => void place(number)}
        >
          <Phone />
        </button>
        <button
          type="button"
          className="justify-self-start text-xs font-semibold tracking-wide text-mist uppercase hover:text-paper disabled:opacity-30"
          disabled={!snapshot.settings.lastDialed}
          onClick={() => {
            const last = snapshot.settings.lastDialed;
            setNumber(last);
            void place(last);
          }}
        >
          Redial
        </button>
      </div>
      {error ? <p className="mt-3 text-center text-sm text-rose">{error}</p> : null}
      {snapshot.recordings.length > 0 ? (
        <div className="mt-auto">
          <RecordingsList directory={snapshot.recordingsDirectory} files={snapshot.recordings} />
        </div>
      ) : null}
    </div>
  );
}
