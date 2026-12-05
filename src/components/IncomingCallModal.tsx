import { Phone, PhoneOff, BellOff } from "lucide-react";
import { useSoftphone } from "../state/SoftphoneContext";
import type { CallView } from "../types/softphone";

export function IncomingCallModal({ call }: { call: CallView }) {
  const { phone } = useSoftphone();
  return (
    <div className="absolute inset-0 z-20 flex items-end bg-ink/80 p-4 backdrop-blur-sm">
      <section className="w-full rounded-3xl border border-line bg-panel p-5 shadow-2xl" role="dialog" aria-label="Incoming call">
        <div className="mx-auto mb-4 h-16 w-16 animate-pulse rounded-full bg-amber/20 ring-8 ring-amber/10" />
        <p className="text-center text-xs tracking-[0.2em] text-amber uppercase">Incoming</p>
        <h2 className="mt-1 text-center text-2xl font-semibold">{call.remoteName}</h2>
        <p className="text-center font-mono text-mist">{call.remoteNumber}</p>
        <p className="mt-1 text-center text-sm text-mist">{call.accountLabel}</p>
        <div className="mt-6 grid grid-cols-3 gap-3">
          <Action label="Decline" className="bg-rose text-white" icon={PhoneOff} onClick={() => void phone.decline(call.id)} />
          <Action label="Ignore" className="bg-panel-2" icon={BellOff} onClick={() => void phone.ignore(call.id)} />
          <Action label="Answer" className="bg-mint text-ink" icon={Phone} onClick={() => void phone.answer(call.id)} />
        </div>
      </section>
    </div>
  );
}

export function IgnoredCallBanner({ call }: { call: CallView }) {
  const { phone } = useSoftphone();
  return (
    <div className="mx-4 mt-3 flex items-center justify-between rounded-2xl bg-panel-2 px-3 py-2">
      <div>
        <p className="text-sm">{call.remoteName}</p>
        <p className="font-mono text-xs text-mist">{call.remoteNumber}</p>
      </div>
      <div className="flex gap-2">
        <button type="button" className="rounded-full bg-rose px-3 py-1 text-xs" onClick={() => void phone.decline(call.id)}>
          Decline
        </button>
        <button type="button" className="rounded-full bg-mint px-3 py-1 text-xs text-ink" onClick={() => void phone.answer(call.id)}>
          Answer
        </button>
      </div>
    </div>
  );
}

function Action({
  label,
  className,
  icon: Icon,
  onClick,
}: {
  label: string;
  className: string;
  icon: typeof Phone;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className={`flex flex-col items-center gap-1 rounded-2xl py-3 text-xs ${className}`}>
      <Icon size={18} />
      {label}
    </button>
  );
}
