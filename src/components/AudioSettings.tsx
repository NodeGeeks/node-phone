import { useEffect, useState } from "react";
import { useSoftphone } from "../state/SoftphoneContext";
import type { AudioPrefs } from "../../shared/types";
import type { DeviceOption } from "../types/softphone";

export function AudioSettings() {
  const { snapshot, phone } = useSoftphone();
  const [level, setLevel] = useState(0);
  const [meterOn, setMeterOn] = useState(false);
  const labelsMissing = snapshot.microphones.some((device) => device.label.startsWith("Microphone "));

  useEffect(() => {
    if (!meterOn) return;
    phone.audio.startMicMeter(setLevel);
    return () => phone.audio.stopMicMeter();
  }, [meterOn, phone]);

  const update = (patch: Partial<AudioPrefs>) => {
    void phone.updateAudio({ ...snapshot.settings.audio, ...patch });
  };

  return (
    <section className="space-y-3 rounded-3xl bg-panel p-4">
      <h3 className="text-sm font-semibold tracking-wide text-mist uppercase">Audio</h3>
      <DeviceSelect
        label="Microphone"
        value={snapshot.settings.audio.microphoneId}
        devices={snapshot.microphones}
        onChange={(microphoneId) => update({ microphoneId })}
      />
      <DeviceSelect
        label="Call audio"
        value={snapshot.settings.audio.speakerId}
        devices={snapshot.speakers}
        onChange={(speakerId) => update({ speakerId })}
      />
      <DeviceSelect
        label="Ringer"
        value={snapshot.settings.audio.ringerId}
        devices={snapshot.speakers}
        onChange={(ringerId) => update({ ringerId })}
      />
      {labelsMissing ? (
        <button type="button" className="text-sm text-amber" onClick={() => void phone.enableMicrophoneLabels()}>
          Allow microphone access to show device names
        </button>
      ) : null}
      <div className="flex items-center gap-3">
        <button type="button" className="rounded-xl bg-panel-2 px-3 py-2 text-sm" onClick={() => setMeterOn((on) => !on)}>
          {meterOn ? "Stop meter" : "Mic meter"}
        </button>
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-ink">
          <div className="h-full bg-mint" style={{ width: `${Math.round(level * 100)}%` }} />
        </div>
      </div>
      <button type="button" className="rounded-xl bg-panel-2 px-3 py-2 text-sm" onClick={() => void phone.audio.playTestChime()}>
        Play speaker test
      </button>
      <p className="text-xs text-mist">Calls use echo cancellation, noise suppression, and automatic gain. USB and Bluetooth devices appear when they are plugged in.</p>
    </section>
  );
}

function DeviceSelect({
  label,
  value,
  devices,
  onChange,
}: {
  label: string;
  value: string;
  devices: DeviceOption[];
  onChange: (deviceId: string) => void;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-mist">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-xl bg-ink px-3 py-2 outline-none ring-1 ring-line"
      >
        <option value="">System default</option>
        {devices.map((device) => (
          <option key={device.deviceId} value={device.deviceId}>
            {device.label}
          </option>
        ))}
      </select>
    </label>
  );
}
