import type { SipDesktopApi } from "../../shared/desktop-api";

declare global {
  interface Window {
    sipDesktop: SipDesktopApi;
  }
}

export {};
