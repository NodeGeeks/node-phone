import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  assertRecordingFileName,
  isRecordingFileName,
  type RecordingList,
  type RecordingSaveResult,
  type SavedRecordingFile,
} from "../shared/call-recording";

export function recordingsFolder(userData: string): string {
  return path.join(userData, "recordings");
}

export function resolveRecordingPath(directory: string, fileName: string): string {
  const safe = assertRecordingFileName(fileName);
  const root = path.resolve(directory);
  const target = path.resolve(root, safe);
  const relative = path.relative(root, target);
  if (relative !== safe || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Recording file name is not allowed.");
  }
  return target;
}

export async function saveCallRecording(directory: string, fileName: string, bytes: Uint8Array): Promise<RecordingSaveResult> {
  if (bytes.byteLength === 0) throw new Error("The recording was empty.");
  const target = resolveRecordingPath(directory, fileName);
  const root = path.dirname(target);
  await mkdir(root, { recursive: true });
  await writeFile(target, bytes);
  const info = await stat(target);
  const file: SavedRecordingFile = {
    fileName: path.basename(target),
    path: target,
    bytes: info.size,
    modifiedAt: info.mtimeMs,
  };
  return { directory: root, file };
}

export async function listCallRecordings(directory: string): Promise<RecordingList> {
  const root = path.resolve(directory);
  let names: string[];
  try {
    names = await readdir(root);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { directory: root, files: [] };
    throw error;
  }
  const files: SavedRecordingFile[] = [];
  for (const name of names) {
    if (!isRecordingFileName(name)) continue;
    const target = resolveRecordingPath(root, name);
    const info = await stat(target);
    if (!info.isFile()) continue;
    files.push({ fileName: name, path: target, bytes: info.size, modifiedAt: info.mtimeMs });
  }
  files.sort((left, right) => right.modifiedAt - left.modifiedAt || right.fileName.localeCompare(left.fileName));
  return { directory: root, files: files.slice(0, 50) };
}

export function parseRecordingSave(input: unknown): { fileName: string; bytes: Uint8Array } {
  if (!input || typeof input !== "object") throw new Error("Invalid recording.");
  const record = input as Record<string, unknown>;
  const fileName = assertRecordingFileName(typeof record.fileName === "string" ? record.fileName : "");
  const bytes = copyBytes(record.bytes);
  if (bytes.byteLength === 0) throw new Error("The recording was empty.");
  return { fileName, bytes };
}

function copyBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error("Recording data is invalid.");
}
