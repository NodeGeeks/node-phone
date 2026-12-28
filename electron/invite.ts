import { parseInviteAccount, parseInviteInput, type InviteAccount } from "../shared/invite";

/** Redeem a one-time portal invite. The SIP password is returned once, then stored with safeStorage. */
export async function redeemInvite(inviteUrl: unknown): Promise<InviteAccount> {
  if (typeof inviteUrl !== "string") throw new Error("Paste the invite link.");
  const redeemUrl = parseInviteInput(inviteUrl);
  let response: Response;
  try {
    response = await fetch(redeemUrl, { method: "POST", headers: { accept: "application/json" } });
  } catch (error) {
    throw new Error("The invite could not be redeemed.", { cause: error });
  }
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) {
    throw new Error(body?.error || `The invite could not be redeemed (${response.status}).`);
  }
  return parseInviteAccount(body);
}
