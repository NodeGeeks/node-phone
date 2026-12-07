import { savedRecordingNote, type SavedRecordingFile } from "../../shared/call-recording";

export function RecordingsList({ directory, files }: { directory: string; files: SavedRecordingFile[] }) {
  if (!directory && files.length === 0) return null;
  return (
    <div className="mt-4 rounded-2xl bg-panel px-3 py-3">
      <p className="text-[11px] tracking-[0.14em] text-mist uppercase">Saved on this computer</p>
      {directory ? <p className="mt-1 break-all font-mono text-[11px] text-paper">{directory}</p> : null}
      <p className="mt-1 text-[11px] text-mist">Nothing is uploaded.</p>
      {files.length > 0 ? (
        <ul className="mt-2 max-h-24 space-y-1 overflow-auto">
          {files.slice(0, 8).map((file) => {
            const note = savedRecordingNote(file.fileName);
            return (
              <li key={file.path} className="break-all font-mono text-[11px] text-mist" title={file.path}>
                <span className="text-paper">{file.fileName}</span>
                {note ? <span> · {note}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
