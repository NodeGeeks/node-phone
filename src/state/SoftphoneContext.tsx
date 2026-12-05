/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { controlPhone, executeCallControl, projectCallControl } from "../services/call-control";
import { SipClientManager } from "../services/SipClientManager";
import type { SoftphoneSnapshot } from "../types/softphone";

interface SoftphoneContextValue {
  snapshot: SoftphoneSnapshot;
  phone: SipClientManager;
}

const SoftphoneContext = createContext<SoftphoneContextValue | null>(null);

export function SoftphoneProvider({ children }: { children: ReactNode }) {
  const [phone] = useState(() => new SipClientManager());
  const snapshot = useSyncExternalStore(phone.subscribe, phone.getSnapshot);

  useEffect(() => {
    if (typeof window.sipDesktop === "undefined") return;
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
  }, [phone]);

  const value = useMemo(() => ({ snapshot, phone }), [snapshot, phone]);
  return <SoftphoneContext.Provider value={value}>{children}</SoftphoneContext.Provider>;
}

export function useSoftphone(): SoftphoneContextValue {
  const value = useContext(SoftphoneContext);
  if (!value) throw new Error("useSoftphone must be used inside SoftphoneProvider.");
  return value;
}
