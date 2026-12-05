import type { SessionDescriptionHandlerModifier } from "sip.js";
import { orderAudioCodecs } from "../../shared/sdp";

export const preferTelephonyCodecs: SessionDescriptionHandlerModifier = (description) => {
  if (!description.sdp) return Promise.resolve(description);
  return Promise.resolve({ ...description, sdp: orderAudioCodecs(description.sdp) });
};
