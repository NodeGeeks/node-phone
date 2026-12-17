import type { AudioMix, MixSource } from "../../shared/conference";

export interface MixerLeg {
  sink: "original" | "third";
  remote: MediaStream;
  setOutbound: (track: MediaStreamTrack) => Promise<void>;
}

interface MixInput {
  mixes: AudioMix[];
  mic: MediaStream;
  micMuted: boolean;
  legs: MixerLeg[];
  playLocal: (stream: MediaStream) => Promise<void>;
}

/**
 * Connects the routes from `audioMix` with the Web Audio API.
 * Each remote leg's outbound track is replaced with a mix of the microphone
 * and the other remote party. The local speaker plays both remote parties.
 * Closing the mixer does not stop the microphone track.
 */
export class ConferenceMixer {
  private context?: AudioContext;
  private micGain?: GainNode;
  private appliedKey = "";
  private generation = 0;
  private chain: Promise<void> = Promise.resolve();

  apply(input: MixInput): Promise<void> {
    const run = this.chain.then(() => this.applyNow(input));
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  setMicMuted(muted: boolean): void {
    if (!this.micGain || !this.context) return;
    this.micGain.gain.setValueAtTime(muted ? 0 : 1, this.context.currentTime);
  }

  stop(): void {
    this.generation += 1;
    this.appliedKey = "";
    this.micGain = undefined;
    const context = this.context;
    this.context = undefined;
    void context?.close();
  }

  private async applyNow(input: MixInput): Promise<void> {
    const key = mixKey(input);
    if (key === this.appliedKey && this.context) {
      this.setMicMuted(input.micMuted);
      return;
    }
    const generation = ++this.generation;
    const context = new AudioContext();
    await context.resume().catch(() => undefined);
    if (generation !== this.generation) {
      void context.close();
      return;
    }

    const micGain = context.createGain();
    micGain.gain.value = input.micMuted ? 0 : 1;
    context.createMediaStreamSource(input.mic).connect(micGain);
    const sources = new Map<MixSource, AudioNode>([["mic", micGain]]);
    for (const leg of input.legs) {
      if (leg.remote.getAudioTracks().length === 0) {
        void context.close();
        throw new Error("A conference party has no audio to mix.");
      }
      sources.set(leg.sink, context.createMediaStreamSource(leg.remote));
    }

    for (const mix of input.mixes) {
      const destination = context.createMediaStreamDestination();
      for (const source of mix.sources) {
        const node = sources.get(source);
        if (!node) {
          void context.close();
          throw new Error("The conference mix is missing a party.");
        }
        node.connect(destination);
      }
      const [track] = destination.stream.getAudioTracks();
      if (!track) {
        void context.close();
        throw new Error("The conference mix produced no audio.");
      }
      if (generation !== this.generation) {
        void context.close();
        return;
      }
      if (mix.sink === "local") await input.playLocal(destination.stream);
      else {
        const leg = input.legs.find((item) => item.sink === mix.sink);
        if (!leg) {
          void context.close();
          throw new Error("The conference mix is missing a party.");
        }
        await leg.setOutbound(track);
      }
    }

    if (generation !== this.generation) {
      void context.close();
      return;
    }
    const previous = this.context;
    this.context = context;
    this.micGain = micGain;
    this.appliedKey = key;
    if (previous && previous !== context) void previous.close();
  }
}

function mixKey(input: MixInput): string {
  const legs = input.legs
    .map((leg) => `${leg.sink}:${leg.remote.getAudioTracks().map((track) => track.id).join(",")}`)
    .join("|");
  const mic = input.mic.getAudioTracks().map((track) => track.id).join(",");
  return `${mic}#${legs}`;
}
