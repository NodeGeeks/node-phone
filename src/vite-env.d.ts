/// <reference types="vite/client" />

interface HTMLMediaElement {
  setSinkId?(sinkId: string): Promise<void>;
}

interface AudioContext {
  setSinkId?(sinkId: string): Promise<void>;
}
