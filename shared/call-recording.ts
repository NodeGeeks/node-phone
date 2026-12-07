/**
 * Local call recording state. Pure data: no audio devices, no files, no network.
 * The phone keeps the file on this computer and does not upload it.
 */

export const RECORDING_CAPTURES = ["both", "local", "remote"] as const;
export type RecordingCapture = (typeof RECORDING_CAPTURES)[number];

export interface RecordingStreams {
  local: boolean;
  remote: boolean;
}

export interface RecordingSession {
  callId: string;
  remoteNumber: string;
  fileName: string;
  capture: RecordingCapture;
  startedAt: number;
}

export interface StoppedRecording extends RecordingSession {
  stoppedAt: number;
}

export type RecorderState =
  | { phase: "idle"; session: null }
  | { phase: "recording"; session: RecordingSession };

export interface SavedRecordingFile {
  fileName: string;
  path: string;
  bytes: number;
  modifiedAt: number;
}

export interface RecordingList {
  directory: string;
  files: SavedRecordingFile[];
}

export interface RecordingSaveRequest {
  fileName: string;
  bytes: Uint8Array;
}

export interface RecordingSaveResult {
  directory: string;
  file: SavedRecordingFile;
}

const FILE_NAME = /^(\d{8})-(\d{6})-(\d{3})-(both|local|remote)-([A-Za-z0-9.+-]{1,48})\.webm$/;

export function initialRecorderState(): RecorderState {
  return { phase: "idle", session: null };
}

export function chooseCapture(streams: RecordingStreams): RecordingCapture | null {
  if (streams.local && streams.remote) return "both";
  if (streams.local) return "local";
  if (streams.remote) return "remote";
  return null;
}

export function captureNotice(capture: RecordingCapture): string {
  if (capture === "both") return "Recording both sides.";
  if (capture === "local") return "Recording microphone only. Remote audio is not available.";
  return "Recording remote audio only. The microphone is not available.";
}

export function savedRecordingNote(fileName: string): string | null {
  const capture = captureFromFileName(fileName);
  if (capture === "both") return "Both sides";
  if (capture === "local") return "Microphone only";
  if (capture === "remote") return "Remote audio only";
  return null;
}

export function captureFromFileName(fileName: string): RecordingCapture | null {
  const match = FILE_NAME.exec(fileName);
  const capture = match?.[4];
  if (capture === "both" || capture === "local" || capture === "remote") return capture;
  return null;
}

export function isRecordingFileName(fileName: string): boolean {
  return FILE_NAME.test(fileName);
}

export function assertRecordingFileName(fileName: string): string {
  if (!isRecordingFileName(fileName)) throw new Error("Recording file name is not allowed.");
  return fileName;
}

export function recordingFileName(remoteNumber: string, startedAt: number, capture: RecordingCapture): string {
  const name = `${stamp(startedAt)}-${capture}-${partySlug(remoteNumber)}.webm`;
  return assertRecordingFileName(name);
}

export function startRecording(
  state: RecorderState,
  input: { callId: string; remoteNumber: string; startedAt: number; streams: RecordingStreams },
): Extract<RecorderState, { phase: "recording" }> {
  if (state.phase === "recording") throw new Error("A recording is already in progress.");
  const callId = input.callId.trim();
  if (!callId) throw new Error("Recording needs a call.");
  if (!Number.isFinite(input.startedAt)) throw new Error("Recording time is invalid.");
  const capture = chooseCapture(input.streams);
  if (!capture) throw new Error("No audio is available to record.");
  return {
    phase: "recording",
    session: {
      callId,
      remoteNumber: input.remoteNumber,
      fileName: recordingFileName(input.remoteNumber, input.startedAt, capture),
      capture,
      startedAt: input.startedAt,
    },
  };
}

export function stopRecording(state: RecorderState, stoppedAt: number): { state: RecorderState; recording: StoppedRecording } {
  if (state.phase !== "recording") throw new Error("There is no recording to stop.");
  if (!Number.isFinite(stoppedAt)) throw new Error("Recording time is invalid.");
  if (stoppedAt < state.session.startedAt) throw new Error("Recording stop time is before it started.");
  return {
    state: { phase: "idle", session: null },
    recording: { ...state.session, stoppedAt },
  };
}

function stamp(startedAt: number): string {
  if (!Number.isFinite(startedAt)) throw new Error("Recording time is invalid.");
  const date = new Date(startedAt);
  const part = (value: number, width: number) => String(value).padStart(width, "0");
  return [
    `${part(date.getUTCFullYear(), 4)}${part(date.getUTCMonth() + 1, 2)}${part(date.getUTCDate(), 2)}`,
    `${part(date.getUTCHours(), 2)}${part(date.getUTCMinutes(), 2)}${part(date.getUTCSeconds(), 2)}`,
    part(date.getUTCMilliseconds(), 3),
  ].join("-");
}

function partySlug(remoteNumber: string): string {
  const slug = remoteNumber
    .trim()
    .replace(/[^A-Za-z0-9.+-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 48);
  return slug || "unknown";
}
