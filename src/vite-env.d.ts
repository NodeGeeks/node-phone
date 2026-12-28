/// <reference types="vite/client" />

interface HTMLMediaElement {
  setSinkId?(sinkId: string): Promise<void>;
}

interface AudioContext {
  setSinkId?(sinkId: string): Promise<void>;
}

interface BarcodeDetector {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue: string }>>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetector;
}

interface Window {
  BarcodeDetector?: BarcodeDetectorConstructor;
}
