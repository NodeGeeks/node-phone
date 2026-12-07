import {
  startRecording,
  stopRecording,
  initialRecorderState,
  type RecordingCapture,
  type RecordingSession,
  type RecorderState,
  type StoppedRecording,
} from "../../shared/call-recording";

export interface CaptureInput {
  callId: string;
  remoteNumber: string;
  startedAt: number;
  local: MediaStream | null;
  remote: MediaStream | null;
  /** Microphone opened only for this recording. Stopped when the recording ends. */
  ownedLocal: MediaStream | null;
}

interface MediaHold {
  recorder: MediaRecorder;
  context: AudioContext;
  chunks: Blob[];
  sources: MediaStreamAudioSourceNode[];
  ownedTracks: MediaStreamTrack[];
  stopped: Promise<Blob>;
  resolve: (blob: Blob) => void;
}

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm"];

export class LocalCallRecorder {
  private state: RecorderState = initialRecorderState();
  private media: MediaHold | null = null;

  activeSession(): RecordingSession | null {
    return this.state.session;
  }

  async start(input: CaptureInput): Promise<RecordingSession> {
    if (this.state.phase === "recording") {
      stopTracks(input.ownedLocal);
      throw new Error("A recording is already in progress.");
    }
    let next: ReturnType<typeof startRecording>;
    try {
      next = startRecording(this.state, {
        callId: input.callId,
        remoteNumber: input.remoteNumber,
        startedAt: input.startedAt,
        streams: { local: hasLiveAudio(input.local), remote: hasLiveAudio(input.remote) },
      });
    } catch (error) {
      stopTracks(input.ownedLocal);
      throw error;
    }
    this.state = next;
    try {
      await this.openMedia(next.session.capture, input);
      return next.session;
    } catch (error) {
      this.state = initialRecorderState();
      this.abandonMedia(input.ownedLocal);
      throw error;
    }
  }

  async stop(stoppedAt: number): Promise<{ recording: StoppedRecording; blob: Blob }> {
    const result = stopRecording(this.state, stoppedAt);
    this.state = result.state;
    const blob = await this.finishMedia();
    return { recording: result.recording, blob };
  }

  private async openMedia(capture: RecordingCapture, input: CaptureInput): Promise<void> {
    const mimeType = supportedMime();
    const context = new AudioContext();
    const ownedTracks = input.ownedLocal?.getAudioTracks() ?? [];
    try {
      const destination = context.createMediaStreamDestination();
      const sources: MediaStreamAudioSourceNode[] = [];
      const connect = (stream: MediaStream | null) => {
        if (!hasLiveAudio(stream)) return;
        const source = context.createMediaStreamSource(stream);
        source.connect(destination);
        sources.push(source);
      };
      if (capture !== "remote") connect(input.local);
      if (capture !== "local") connect(input.remote);
      if (destination.stream.getAudioTracks().length === 0) throw new Error("No audio is available to record.");
      await context.resume();
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(destination.stream, { mimeType });
      let resolve: (blob: Blob) => void = () => undefined;
      const stopped = new Promise<Blob>((done) => {
        resolve = done;
      });
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = () => {
        resolve(new Blob(chunks, { type: recorder.mimeType || mimeType }));
      };
      recorder.onerror = () => {
        resolve(new Blob(chunks, { type: recorder.mimeType || mimeType }));
      };
      recorder.start(1000);
      this.media = { recorder, context, chunks, sources, ownedTracks, stopped, resolve };
    } catch (error) {
      void context.close();
      ownedTracks.forEach((track) => track.stop());
      throw error;
    }
  }

  private async finishMedia(): Promise<Blob> {
    const media = this.media;
    if (!media) throw new Error("Recording audio was not started.");
    this.media = null;
    let timer: number | undefined;
    try {
      if (media.recorder.state === "inactive") {
        media.resolve(new Blob(media.chunks, { type: media.recorder.mimeType || "audio/webm" }));
      } else {
        media.recorder.requestData();
        media.recorder.stop();
      }
      return await new Promise<Blob>((resolve, reject) => {
        timer = window.setTimeout(() => reject(new Error("Recording did not finish.")), 5000);
        media.stopped.then(resolve, reject);
      });
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
      this.releaseGraph(media);
    }
  }

  private abandonMedia(ownedLocal: MediaStream | null): void {
    const media = this.media;
    this.media = null;
    if (media) {
      if (media.recorder.state !== "inactive") media.recorder.stop();
      this.releaseGraph(media);
      return;
    }
    stopTracks(ownedLocal);
  }

  private releaseGraph(media: MediaHold): void {
    for (const source of media.sources) {
      try {
        source.disconnect();
      } catch {
        // The node is already disconnected when the context closes.
      }
    }
    media.ownedTracks.forEach((track) => track.stop());
    void media.context.close();
  }
}

function hasLiveAudio(stream: MediaStream | null): stream is MediaStream {
  return !!stream?.getAudioTracks().some((track) => track.readyState === "live");
}

function stopTracks(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

function supportedMime(): string {
  if (typeof MediaRecorder === "undefined") throw new Error("This computer cannot record call audio.");
  const mime = MIME_CANDIDATES.find((item) => MediaRecorder.isTypeSupported(item));
  if (!mime) throw new Error("This computer cannot record call audio.");
  return mime;
}
