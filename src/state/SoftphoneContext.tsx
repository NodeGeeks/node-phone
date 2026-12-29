/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { TERMS_VERSION, type TermsStatus } from "../../shared/terms";
import { controlPhone, executeCallControl, projectCallControl } from "../services/call-control";
import { SipClientManager } from "../services/SipClientManager";
import type { SoftphoneSnapshot } from "../types/softphone";

interface SoftphoneContextValue {
  snapshot: SoftphoneSnapshot;
  phone: SipClientManager;
  terms: TermsStatus | null;
  acceptTerms: () => Promise<void>;
}

const SoftphoneContext = createContext<SoftphoneContextValue | null>(null);

const unreadTerms: TermsStatus = {
  version: TERMS_VERSION,
  acceptedVersion: "",
  accepted: false,
  acceptedAt: "",
};

export function SoftphoneProvider({ children }: { children: ReactNode }) {
  const [phone] = useState(() => new SipClientManager());
  const snapshot = useSyncExternalStore(phone.subscribe, phone.getSnapshot);
  const [terms, setTerms] = useState<TermsStatus | null>(null);

  useEffect(() => {
    if (typeof window.sipDesktop === "undefined") return;
    let cancelled = false;
    const load = window.sipDesktop.terms?.get;
    if (!load) {
      queueMicrotask(() => {
        if (!cancelled) setTerms(unreadTerms);
      });
      return;
    }
    void load()
      .then((status) => {
        if (!cancelled) setTerms(status);
      })
      .catch(() => {
        if (!cancelled) setTerms(unreadTerms);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const acceptTerms = useCallback(async () => {
    const status = await window.sipDesktop.terms.accept();
    setTerms(status);
  }, []);

  useEffect(() => {
    if (typeof window.sipDesktop === "undefined") return;
    if (!terms?.accepted) return;
    const token = phone.claim();
    const stopResume = window.sipDesktop.system.onResume(() => {
      void phone.reregisterAll();
    });
    const stopShutdown = window.sipDesktop.system.onShutdown(() => phone.release(token));
    const stopActions = window.sipDesktop.system.onNotificationAction((payload) => {
      const action =
        payload.action === "answer"
          ? phone.answer(payload.callId)
          : payload.action === "decline"
            ? phone.decline(payload.callId)
            : Promise.resolve();
      void action.catch((error: unknown) => {
        phone.showError(error instanceof Error ? error.message : "The call action failed.");
      });
    });
    const controlled = controlPhone(phone);
    const stopControl = window.sipDesktop.callControl.onCommand((request) => {
      void executeCallControl(controlled, request.command).then((response) => {
        window.sipDesktop.callControl.result(request.id, response);
      });
    });
    const publish = () => window.sipDesktop.callControl.publish(projectCallControl(phone.getSnapshot()));
    const stopPublish = phone.subscribe(publish);
    publish();
    const online = () => void phone.reregisterAll();
    const offline = () => phone.markOffline();
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      stopResume();
      stopShutdown();
      stopActions();
      stopControl();
      stopPublish();
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      phone.release(token);
    };
  }, [phone, terms?.accepted]);

  const value = useMemo(() => ({ snapshot, phone, terms, acceptTerms }), [snapshot, phone, terms, acceptTerms]);
  return <SoftphoneContext.Provider value={value}>{children}</SoftphoneContext.Provider>;
}

export function useSoftphone(): SoftphoneContextValue {
  const value = useContext(SoftphoneContext);
  if (!value) throw new Error("useSoftphone must be used inside SoftphoneProvider.");
  return value;
}
