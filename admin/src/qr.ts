import QRCode from "qrcode";

export async function qrSvg(text: string, sizePx = 240): Promise<string> {
  return QRCode.toString(text, {
    type: "svg",
    margin: 2,
    width: sizePx,
    errorCorrectionLevel: "M",
    color: { dark: "#10141f", light: "#f4f1ea" },
  });
}
