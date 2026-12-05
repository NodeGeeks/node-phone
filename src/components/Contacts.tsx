import { useState } from "react";
import { Phone, Trash } from "lucide-react";
import { useSoftphone } from "../state/SoftphoneContext";

export function Contacts() {
  const { snapshot, phone } = useSoftphone();
  const [name, setName] = useState("");
  const [number, setNumber] = useState("");
  const [company, setCompany] = useState("");

  return (
    <div className="flex h-full flex-col">
      <form
        className="grid grid-cols-2 gap-2 px-4 pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim() || !number.trim()) return;
          void phone.saveContact({ id: crypto.randomUUID(), name: name.trim(), number: number.trim(), company: company.trim() });
          setName("");
          setNumber("");
          setCompany("");
        }}
      >
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" aria-label="Contact name" className={fieldClass} />
        <input value={number} onChange={(event) => setNumber(event.target.value)} placeholder="Number" aria-label="Contact number" className={fieldClass} />
        <input value={company} onChange={(event) => setCompany(event.target.value)} placeholder="Company" aria-label="Company" className={`${fieldClass} col-span-2`} />
        <button type="submit" className="col-span-2 rounded-xl bg-amber py-2 text-sm font-semibold text-ink">
          Add contact
        </button>
      </form>
      <ul className="mt-3 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
        {snapshot.contacts.length === 0 ? <li className="px-2 py-8 text-center text-sm text-mist">No contacts yet.</li> : null}
        {snapshot.contacts.map((contact) => (
          <li key={contact.id} className="flex items-center gap-3 rounded-2xl px-2 py-2 hover:bg-panel">
            <div className="min-w-0 flex-1">
              <p className="truncate">{contact.name}</p>
              <p className="truncate font-mono text-xs text-mist">
                {contact.number}
                {contact.company ? ` · ${contact.company}` : ""}
              </p>
            </div>
            <button type="button" className="rounded-full bg-panel-2 p-2 text-mint" aria-label={`Call ${contact.name}`} onClick={() => void phone.dial(contact.number)}>
              <Phone size={16} />
            </button>
            <button type="button" className="rounded-full p-2 text-mist hover:text-rose" aria-label={`Delete ${contact.name}`} onClick={() => void phone.removeContact(contact.id)}>
              <Trash size={16} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const fieldClass = "rounded-xl bg-panel px-3 py-2 text-sm outline-none ring-1 ring-line";
