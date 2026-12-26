import { useEffect, useRef, useState } from "react";

export function QrScanner({ onDetect, onClose }: { onDetect: (payload: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const video = videoRef.current;
    const start = async () => {
      if (!window.BarcodeDetector) {
        setError("This computer cannot scan a QR code. Paste the invite link instead.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (!video || stopped) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        video.srcObject = stream;
        await video.play();
        const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
        const tick = async () => {
          if (stopped || !video) return;
          try {
            const codes = await detector.detect(video);
            const value = codes[0]?.rawValue?.trim();
            if (value) {
              onDetect(value);
              return;
            }
          } catch {
            // Keep scanning until a QR code is readable.
          }
          timer = window.setTimeout(() => void tick(), 250);
        };
        void tick();
      } catch {
        setError("The camera could not be opened. Paste the invite link instead.");
      }
    };
    void start();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onDetect]);

  return (
    <div className="space-y-2 rounded-2xl bg-ink p-3">
      <video ref={videoRef} className="aspect-square w-full rounded-xl bg-panel object-cover" muted playsInline />
      {error ? <p className="text-sm text-rose">{error}</p> : <p className="text-xs text-mist">Point the camera at the invite QR code.</p>}
      <button type="button" className="rounded-xl bg-panel-2 px-3 py-1 text-sm" onClick={onClose}>
        Close scanner
      </button>
    </div>
  );
}
