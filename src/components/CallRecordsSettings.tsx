import { useState } from "react";
import type { CallRecordsSettingsPatch } from "../../shared/types";
import { useSoftphone } from "../state/SoftphoneContext";

export function CallRecordsSettings() {
  const { snapshot, phone } = useSoftphone();
  const saved = snapshot.settings.callRecords;
  const [apiBaseUrl, setApiBaseUrl] = useState(saved.apiBaseUrl);
  const [region, setRegion] = useState(saved.region);
  const [accessKeyId, setAccessKeyId] = useState(saved.accessKeyId);
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [sessionToken, setSessionToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  const save = (patch: CallRecordsSettingsPatch) => {
    setError(null);
    setSavedNote(null);
    void phone
      .updateCallRecords(patch)
      .then(() => {
        setSecretAccessKey("");
        setSessionToken("");
        setSavedNote("Saved. Blank fields keep using the environment.");
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Call records settings could not be saved.");
      });
  };

  return (
    <form
      className="space-y-3 rounded-3xl bg-panel p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const patch: CallRecordsSettingsPatch = {
          apiBaseUrl: apiBaseUrl.trim(),
          region: region.trim(),
          accessKeyId: accessKeyId.trim(),
        };
        if (secretAccessKey) patch.secretAccessKey = secretAccessKey;
        if (sessionToken) patch.sessionToken = sessionToken;
        save(patch);
      }}
    >
      <div>
        <h2 className="text-lg font-semibold">Call records</h2>
        <p className="mt-1 text-xs text-mist">
          Optional. When the API base URL is set here or in NODEPHONE_CALLS_API_URL, each call is signed with AWS Signature Version 4 and stored remotely. Otherwise history stays on this device and the call is unaffected.
        </p>
      </div>
      <Field label="API base URL" value={apiBaseUrl} onChange={setApiBaseUrl} placeholder="https://abc.execute-api.us-west-2.amazonaws.com" />
      <Field label="Region" value={region} onChange={setRegion} placeholder="us-west-2 or AWS_REGION" />
      <Field label="Access key ID" value={accessKeyId} onChange={setAccessKeyId} placeholder="or AWS_ACCESS_KEY_ID" />
      <SecretField
        label="Secret access key"
        value={secretAccessKey}
        onChange={setSecretAccessKey}
        saved={saved.hasSecretAccessKey}
        placeholder="Leave blank to keep the saved key"
        onClear={() => save({ secretAccessKey: null })}
      />
      <SecretField
        label="Session token"
        value={sessionToken}
        onChange={setSessionToken}
        saved={saved.hasSessionToken}
        placeholder="Optional. Leave blank to keep the saved token"
        onClear={() => save({ sessionToken: null })}
      />
      <p className="text-xs text-mist">
        A saved value wins. When a field is blank, NodePhone uses NODEPHONE_CALLS_REGION or AWS_REGION, NODEPHONE_CALLS_ACCESS_KEY_ID or AWS_ACCESS_KEY_ID, and the matching secret and session token variables.
      </p>
      {error ? <p className="text-sm text-rose">{error}</p> : null}
      {savedNote ? <p className="text-sm text-mint">{savedNote}</p> : null}
      <button type="submit" className="w-full rounded-xl bg-amber py-2 text-sm font-semibold text-ink">
        Save call records
      </button>
    </form>
  );
}

function SecretField({
  label,
  value,
  onChange,
  saved,
  placeholder,
  onClear,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  saved: boolean;
  placeholder: string;
  onClear: () => void;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-mist">{label}</span>
      <input
        type="password"
        value={value}
        autoComplete="off"
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className={fieldClass}
      />
      {saved ? (
        <button type="button" className="mt-1 text-xs text-amber" onClick={onClear}>
          Clear saved value
        </button>
      ) : null}
    </label>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-mist">{label}</span>
      <input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} className={fieldClass} />
    </label>
  );
}

const fieldClass = "w-full rounded-xl bg-ink px-3 py-2 outline-none ring-1 ring-line";
