import {
  executeCallControl,
  type CallControlState,
  type ControlledPhone,
} from "../../shared/call-control";
import type { SoftphoneSnapshot } from "../types/softphone";
import type { SipClientManager } from "./SipClientManager";

export function projectCallControl(snapshot: SoftphoneSnapshot): CallControlState {
  const lines = new Map(snapshot.lines.map((line) => [line.accountId, line]));
  return {
    ready: snapshot.ready,
    activeAccountId: snapshot.settings.activeAccountId,
    accounts: snapshot.accounts.map((account) => {
      const line = lines.get(account.id);
      return {
        id: account.id,
        displayName: account.displayName,
        username: account.username,
        domain: account.domain,
        enabled: account.enabled,
        line: line ? { state: line.state, detail: line.detail } : null,
      };
    }),
    calls: snapshot.calls.map((call) => ({
      id: call.id,
      accountId: call.accountId,
      accountLabel: call.accountLabel,
      direction: call.direction,
      phase: call.phase,
      remoteNumber: call.remoteNumber,
      remoteName: call.remoteName,
      startedAt: call.startedAt,
      ...(call.answeredAt === undefined ? {} : { answeredAt: call.answeredAt }),
      muted: call.muted,
      held: call.held,
      earlyMedia: call.earlyMedia,
      ignored: call.ignored,
      ...(call.parentCallId ? { parentCallId: call.parentCallId } : {}),
      ...(call.consultCallId ? { consultCallId: call.consultCallId } : {}),
      ...(call.conference ? { conference: call.conference } : {}),
    })),
  };
}

export function controlPhone(phone: SipClientManager): ControlledPhone {
  return {
    get ready() {
      return phone.getSnapshot().ready;
    },
    get accountIds() {
      return new Set(phone.getSnapshot().accounts.map((account) => account.id));
    },
    get callIds() {
      return new Set(phone.getSnapshot().calls.map((call) => call.id));
    },
    dial: (number, accountId) => phone.dial(number, accountId ? { accountId } : undefined),
    answer: (callId) => phone.answer(callId),
    decline: (callId) => phone.decline(callId),
    ignore: (callId) => phone.ignore(callId),
    hangup: (callId) => phone.hangup(callId),
    hold: (callId) => phone.hold(callId),
    resume: (callId) => phone.resume(callId),
    mute: (callId, muted) => phone.mute(callId, muted),
    dtmf: (callId, tones) => phone.sendDtmf(callId, tones),
    blindTransfer: (callId, target) => phone.blindTransfer(callId, target),
    beginAttendedTransfer: (callId, target) => phone.beginAttendedTransfer(callId, target),
    completeAttendedTransfer: (callId) => phone.completeAttendedTransfer(callId),
    cancelAttendedTransfer: (callId) => phone.cancelAttendedTransfer(callId),
    addConferenceParty: (callId, number) => phone.addConferenceParty(callId, number),
    dropConferenceParty: (callId) => phone.dropConferenceParty(callId),
    selectAccount: (accountId) => phone.selectAccount(accountId),
  };
}

export { executeCallControl };
