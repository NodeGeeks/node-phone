import { useEffect, useState } from "react";
import { Circle, Grid3x3, Mic, MicOff, Pause, PhoneForwarded, PhoneOff, Play, Square } from "lucide-react";
import { captureNotice } from "../../shared/call-recording";
import { RecordingsList } from "./RecordingsList";
import { useSoftphone } from "../state/SoftphoneContext";
import type { CallView } from "../types/softphone";

const TONES = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

export function ActiveCallPanel({ calls }: { calls: CallView[] }) {
  const { phone, snapshot } = useSoftphone();
  const focused = calls.find((call) => call.phase !== "held") ?? calls[0];
  const [keypad, setKeypad] = useState(false);
  const [transfer, setTransfer] = useState(false);
  const [target, setTarget] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!focused) return null;
  const consult = calls.find((call) => call.id === focused.consultCallId);
  const recording = snapshot.recording;
  const showRecord = focused.phase === "connected" || recording !== null;

  const run = async (action: () => Promise<void> | void) => {
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That call control failed.");
    }
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto px-5 py-6">
      <div className="text-center">
        <p className="text-xs tracking-[0.2em] text-amber uppercase">{labelFor(focused)}</p>
        <h2 className="mt-2 text-2xl font-semibold">{focused.remoteName}</h2>
        <p className="font-mono text-mist">{focused.remoteNumber}</p>
        <p className="mt-1 text-sm text-mist">{focused.accountLabel}</p>
        <p className="mt-4 font-mono text-3xl">
          {focused.answeredAt ? <Timer from={focused.answeredAt} /> : phaseText(focused)}
        </p>
        {focused.earlyMedia ? <p className="mt-2 text-sm text-mint">Early media</p> : null}
        {recording ? (
          <p className="mt-2 text-sm text-rose">
            {captureNotice(recording.capture)}
            {recording.callId !== focused.id ? <span className="text-mist"> · {recording.remoteNumber}</span> : null}
          </p>
        ) : null}
        {focused.quality ? (
          <p className="mt-3 font-mono text-xs text-mist">
            Loss {focused.quality.lossPct.toFixed(1)}% · Jitter {Math.round(focused.quality.jitterMs)} ms · RTT{" "}
            {Math.round(focused.quality.rttMs)} ms
          </p>
        ) : null}
      </div>

      {calls.length > 1 ? (
        <div className="mt-4 flex justify-center gap-2">
          {calls.map((call) => (
            <span key={call.id} className="rounded-full bg-panel-2 px-3 py-1 text-xs text-mist">
              {call.remoteNumber} · {call.phase}
            </span>
          ))}
        </div>
      ) : null}

      <div className="mt-auto grid grid-cols-3 gap-3">
        <Tool
          label={focused.muted ? "Unmute" : "Mute"}
          icon={focused.muted ? MicOff : Mic}
          onClick={() => phone.mute(focused.id, !focused.muted)}
        />
        <Tool
          label={focused.held ? "Resume" : "Hold"}
          icon={focused.held ? Play : Pause}
          onClick={() => void run(() => (focused.held ? phone.resume(focused.id) : phone.hold(focused.id)))}
        />
        {showRecord ? (
          <Tool
            label={recording ? "Stop recording" : "Record"}
            icon={recording ? Square : Circle}
            pressed={recording !== null}
            tone="rose"
            onClick={() =>
              void run(() => (recording ? phone.stopCallRecording(recording.callId) : phone.startCallRecording(focused.id)))
            }
          />
        ) : null}
        <Tool label="Keypad" icon={Grid3x3} pressed={keypad} onClick={() => setKeypad((open) => !open)} />
        <Tool label="Transfer" icon={PhoneForwarded} pressed={transfer} onClick={() => setTransfer((open) => !open)} />
      </div>

      {keypad ? (
        <div className="mt-4 grid grid-cols-3 gap-2">
          {TONES.map((tone) => (
            <button
              key={tone}
              type="button"
              className="rounded-xl bg-panel-2 py-3 font-mono text-lg"
              onClick={() => void run(() => phone.sendDtmf(focused.id, tone))}
            >
              {tone}
            </button>
          ))}
        </div>
      ) : null}

      {transfer ? (
        <form
          className="mt-4 space-y-2 rounded-2xl bg-panel p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => phone.blindTransfer(focused.id, target));
          }}
        >
          <input
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            placeholder="Extension or number"
            aria-label="Transfer target"
            className="w-full rounded-xl bg-ink px-3 py-2 outline-none ring-1 ring-line"
          />
          <div className="grid grid-cols-2 gap-2">
            <button type="submit" className="rounded-xl bg-panel-2 py-2 text-sm">
              Blind
            </button>
            <button
              type="button"
              className="rounded-xl bg-panel-2 py-2 text-sm"
              onClick={() => void run(() => phone.beginAttendedTransfer(focused.id, target))}
            >
              Consult
            </button>
          </div>
          {consult ? (
            <div className="flex gap-2">
              <button
                type="button"
                className="flex-1 rounded-xl bg-mint py-2 text-sm text-ink"
                onClick={() => void run(() => phone.completeAttendedTransfer(focused.id))}
              >
                Complete
              </button>
              <button
                type="button"
                className="flex-1 rounded-xl bg-panel-2 py-2 text-sm"
                onClick={() => void run(() => phone.cancelAttendedTransfer(focused.id))}
              >
                Cancel consult
              </button>
            </div>
          ) : null}
        </form>
      ) : null}

      {error ? <p className="mt-3 text-center text-sm text-rose">{error}</p> : null}
      <RecordingsList directory={snapshot.recordingsDirectory} files={snapshot.recordings} />

      <button
        type="button"
        className="mx-auto mt-5 flex h-16 w-16 items-center justify-center rounded-full bg-rose text-white"
        aria-label="Hang up"
        onClick={() => void run(() => phone.hangup(focused.id))}
      >
        <PhoneOff />
      </button>
    </div>
  );
}

function Tool({
  label,
  icon: Icon,
  onClick,
  pressed = false,
  tone = "amber",
}: {
  label: string;
  icon: typeof Mic;
  onClick: () => void;
  pressed?: boolean;
  tone?: "amber" | "rose";
}) {
  const pressedClass = tone === "rose" ? "bg-rose text-white" : "bg-amber text-ink";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      className={`flex flex-col items-center gap-1 rounded-2xl py-3 text-center text-xs leading-tight ${pressed ? pressedClass : "bg-panel-2 text-paper"}`}
    >
      <Icon size={18} />
      {label}
    </button>
  );
}

function Timer({ from }: { from: number }) {
  const [now, setNow] = useState(from);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [from]);
  const seconds = Math.max(0, Math.floor((now - from) / 1000));
  const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
  const remain = String(seconds % 60).padStart(2, "0");
  return (
    <span>
      {minutes}:{remain}
    </span>
  );
}

function labelFor(call: CallView): string {
  if (call.earlyMedia && call.phase !== "connected") return "Early media";
  if (call.phase === "held") return "On hold";
  if (call.phase === "ringing") return call.direction === "incoming" ? "Incoming" : "Ringing";
  if (call.phase === "connecting") return "Connecting";
  return call.direction === "incoming" ? "Incoming call" : "Outgoing call";
}

function phaseText(call: CallView): string {
  if (call.phase === "ringing") return call.direction === "outgoing" ? "Ringing" : "Incoming";
  if (call.phase === "connecting") return "Connecting";
  return "—";
}
