import type { AudioPrefs } from "../../shared/types";
import type { DeviceOption } from "../types/softphone";

const DTMF: Record<string, [number, number]> = {
  "1": [697, 1209],
  "2": [697, 1336],
  "3": [697, 1477],
  "4": [770, 1209],
  "5": [770, 1336],
  "6": [770, 1477],
  "7": [852, 1209],
  "8": [852, 1336],
  "9": [852, 1477],
  "*": [941, 1209],
  "0": [941, 1336],
  "#": [941, 1477],
};

type ToneKind = "ring" | "ringback";

export class AudioManager {
  private prefs: AudioPrefs = { microphoneId: "", speakerId: "", ringerId: "" };
  private remote = new Audio();
  private toneContext?: AudioContext;
  private toneTimer?: number;
  private toneKind?: ToneKind;
  private meterStream?: MediaStream;
  private meterContext?: AudioContext;
  private meterFrame?: number;
  private onDevices?: () => void;

  constructor() {
    this.remote.autoplay = true;
    navigator.mediaDevices?.addEventListener("devicechange", () => this.onDevices?.());
  }

  setDeviceListener(listener: () => void): void {
    this.onDevices = listener;
  }

  setPrefs(prefs: AudioPrefs): void {
    this.prefs = prefs;
    void this.applySink(this.remote, prefs.speakerId);
    if (this.toneContext) void this.applyContextSink(this.toneContext, this.toneSink());
  }

  constraints(): MediaStreamConstraints {
    const audio: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };
    if (this.prefs.microphoneId) audio.deviceId = { exact: this.prefs.microphoneId };
    return { audio, video: false };
  }

  async listDevices(): Promise<{ microphones: DeviceOption[]; speakers: DeviceOption[] }> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const map = (kind: MediaDeviceKind): DeviceOption[] =>
      devices
        .filter((device) => device.kind === kind)
        .map((device, index) => ({
          deviceId: device.deviceId,
          label: device.label || (kind === "audioinput" ? `Microphone ${index + 1}` : `Speaker ${index + 1}`),
        }));
    return { microphones: map("audioinput"), speakers: map("audiooutput") };
  }

  async attachRemote(stream: MediaStream): Promise<void> {
    if (this.remote.srcObject !== stream) this.remote.srcObject = stream;
    await this.applySink(this.remote, this.prefs.speakerId);
    await this.remote.play().catch(() => undefined);
  }

  detachRemote(): void {
    this.remote.pause();
    this.remote.srcObject = null;
  }

  playRingtone(): void {
    this.startCadence("ring");
  }

  stopRingtone(): void {
    if (this.toneKind === "ring") this.stopCadence();
  }

  playRingback(): void {
    this.startCadence("ringback");
  }

  stopRingback(): void {
    if (this.toneKind === "ringback") this.stopCadence();
  }

  async playDtmf(tone: string): Promise<void> {
    const pair = DTMF[tone];
    if (!pair) return;
    await this.burst(pair, 0.12, this.prefs.speakerId);
  }

  async playTestChime(): Promise<void> {
    await this.burst([523.25, 659.25], 0.18, this.prefs.speakerId);
  }

  async requestLabels(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia(this.constraints());
    stream.getTracks().forEach((track) => track.stop());
  }

  startMicMeter(onLevel: (level: number) => void): void {
    this.stopMicMeter();
    void navigator.mediaDevices.getUserMedia(this.constraints()).then((stream) => {
      this.meterStream = stream;
      const context = new AudioContext();
      this.meterContext = context;
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const value of samples) {
          const centered = (value - 128) / 128;
          sum += centered * centered;
        }
        onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 3));
        this.meterFrame = window.requestAnimationFrame(tick);
      };
      tick();
    }).catch(() => onLevel(0));
  }

  stopMicMeter(): void {
    if (this.meterFrame) window.cancelAnimationFrame(this.meterFrame);
    this.meterFrame = undefined;
    this.meterStream?.getTracks().forEach((track) => track.stop());
    this.meterStream = undefined;
    void this.meterContext?.close();
    this.meterContext = undefined;
  }

  stopAll(): void {
    this.stopCadence();
    this.stopMicMeter();
    this.detachRemote();
  }

  private startCadence(kind: ToneKind): void {
    if (this.toneKind === kind && this.toneContext) return;
    this.stopCadence();
    this.toneKind = kind;
    const context = new AudioContext();
    this.toneContext = context;
    void this.applyContextSink(context, this.toneSink());
    const pulse = () => {
      if (this.toneContext !== context) return;
      const frequencies = kind === "ring" ? [440, 480] : [440];
      const duration = kind === "ring" ? 1.6 : 1;
      const gap = kind === "ring" ? 3.2 : 3;
      this.playOscillators(context, frequencies, duration, 0.08);
      this.toneTimer = window.setTimeout(pulse, (duration + gap) * 1000);
    };
    pulse();
  }

  private stopCadence(): void {
    if (this.toneTimer) window.clearTimeout(this.toneTimer);
    this.toneTimer = undefined;
    this.toneKind = undefined;
    void this.toneContext?.close();
    this.toneContext = undefined;
  }

  private toneSink(): string {
    return this.toneKind === "ringback" ? this.prefs.speakerId : this.prefs.ringerId;
  }

  private async burst(frequencies: number[], seconds: number, sinkId: string): Promise<void> {
    const context = new AudioContext();
    await this.applyContextSink(context, sinkId);
    this.playOscillators(context, frequencies, seconds, 0.12);
    window.setTimeout(() => void context.close(), seconds * 1000 + 80);
  }

  private playOscillators(context: AudioContext, frequencies: number[], seconds: number, gainValue: number): void {
    const gain = context.createGain();
    gain.gain.setValueAtTime(gainValue, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + seconds);
    gain.connect(context.destination);
    for (const frequency of frequencies) {
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      oscillator.start();
      oscillator.stop(context.currentTime + seconds);
    }
  }

  private async applySink(element: HTMLMediaElement, sinkId: string): Promise<void> {
    if (!element.setSinkId || !sinkId) return;
    await element.setSinkId(sinkId).catch(() => undefined);
  }

  private async applyContextSink(context: AudioContext, sinkId: string): Promise<void> {
    if (!context.setSinkId || !sinkId) return;
    await context.setSinkId(sinkId).catch(() => undefined);
  }
}
