/** Bump this when the terms text changes so the app asks for agreement again. */
export const TERMS_VERSION = "1";

export const TERMS_BLOCKED_MESSAGE = "Accept the terms of service before using NodePhone.";

export const DEVELOPMENT_DISCLAIMER =
  "The majority of NodePhone was developed by Grok. This is a development disclaimer, not a warranty and not legal advice. NodePhone is open-source SIP softphone software. It may contain errors, incomplete features, or behavior that does not match a particular server or PBX. Review the source, test it with your own SIP system, and decide whether it is suitable before you rely on it for real calls.";

export interface TermsSection {
  id: string;
  title: string;
  paragraphs: string[];
}

export const TERMS_SECTIONS: TermsSection[] = [
  {
    id: "acceptance",
    title: "1. Acceptance",
    paragraphs: [
      "These terms apply to NodePhone, an open-source desktop SIP softphone. By installing, opening, or using NodePhone, or by agreeing in the app, you accept these terms. If you do not agree, do not use the software.",
      "NodePhone will not let you sign in, register an account, or place or receive calls until you agree to the current terms. Agreement is stored on this computer. If the terms version changes, NodePhone will ask you to agree again before you can use the software.",
    ],
  },
  {
    id: "software",
    title: "2. The software",
    paragraphs: [
      "NodePhone is a SIP client. You connect it to SIP servers, IP-PBXs, or trunks that you operate or are authorized to use. NodePhone does not provide telephone service, a phone number, emergency calling, or a PBX.",
      "Optional features, including call records, call control, and invites, talk only to services you configure. Those services are yours to run and secure.",
    ],
  },
  {
    id: "as-is",
    title: "3. Provided as-is, with no warranty",
    paragraphs: [
      "NodePhone is provided as-is and as available, without warranty of any kind, express or implied, including merchantability, fitness for a particular purpose, and non-infringement.",
      "Calls may fail. Registration, audio, recording, presence, voicemail, and integrations may not work on every network, device, or server. You are responsible for testing NodePhone with your own system.",
    ],
  },
  {
    id: "liability",
    title: "4. Release and limitation of liability",
    paragraphs: [
      "To the fullest extent permitted by law, NodeGeeks, Aaron Russell, and any contributors are released from liability for NodePhone and for any usage of the software.",
      "You agree that NodeGeeks, Aaron Russell, and any contributors cannot be sued or held accountable for any usage of the software. That includes failed or dropped calls, missed calls, lost or corrupted data, recordings, privacy issues, charges from a carrier or PBX, security problems, and any other loss or damage.",
      "You use NodePhone at your own risk. If a law does not allow a full release, liability is limited to the fullest extent that law allows.",
    ],
  },
  {
    id: "lawful-use",
    title: "5. Lawful use",
    paragraphs: [
      "You are responsible for obeying local and federal laws, and any other laws that apply where you live or where you use the software.",
      "You may not use NodePhone for unlawful calling, harassment, fraud, interception, or any other illegal purpose. You are responsible for the accounts, numbers, and servers you connect, and for the calls you place or answer.",
    ],
  },
  {
    id: "recording",
    title: "6. Call recording and privacy",
    paragraphs: [
      "NodePhone can record calls and can store recordings, call history, contacts, watched extensions, and account settings on this computer. Passwords are kept in the operating system credential store when that store is available.",
      "If you configure a call-records API, NodePhone can send call details to that server. Recordings stay on this computer unless you copy or upload them yourself.",
      "You are responsible for telling the other parties and for getting any consent the law requires before you record a call. You are responsible for how you store, share, and delete recordings and call data.",
    ],
  },
  {
    id: "changes",
    title: "7. Changes to these terms",
    paragraphs: [
      "These terms can change. The current version is shown in the app and on the NodePhone documentation site. Continued use after a change requires you to agree to the updated terms when NodePhone asks.",
    ],
  },
  {
    id: "not-advice",
    title: "8. Not legal advice",
    paragraphs: [
      "These terms and the development disclaimer are not legal advice. They describe the conditions for using this open-source softphone. If you need legal advice, ask a qualified lawyer.",
    ],
  },
];

export interface TermsStatus {
  version: string;
  acceptedVersion: string;
  accepted: boolean;
  acceptedAt: string;
}

export function termsAccepted(acceptedVersion: string | null | undefined, currentVersion = TERMS_VERSION): boolean {
  return typeof acceptedVersion === "string" && acceptedVersion === currentVersion;
}

export function termsPlainText(): string {
  const sections = TERMS_SECTIONS.map((section) => `${section.title}\n${section.paragraphs.join("\n\n")}`).join("\n\n");
  return `Development disclaimer\n${DEVELOPMENT_DISCLAIMER}\n\nTerms of service\nVersion ${TERMS_VERSION}\n\n${sections}`;
}
