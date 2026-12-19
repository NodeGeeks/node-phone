import {
  Invitation,
  Inviter,
  Registerer,
  RegistererState,
  SessionState,
  UserAgent,
  type Session,
} from "sip.js";

interface FarEndOptions {
  wsUrl: string;
  user: string;
  password: string;
  domain: string;
  autoAnswer?: boolean;
  earlyMedia?: boolean;
  answerDelayMs?: number;
}

interface FarEndApi {
  start(options: FarEndOptions): Promise<void>;
  dial(target: string): Promise<void>;
  hangup(): Promise<void>;
  answer(): Promise<void>;
  earlyMedia(): Promise<void>;
  state(): string;
}

const sessions = new Map<string, Session>();
let userAgent: UserAgent | undefined;
let registerer: Registerer | undefined;
let domain = "127.0.0.1";
let autoAnswer = true;
let sendEarlyMedia = false;
let answerDelayMs = 0;

const api: FarEndApi = {
  async start(options) {
    domain = options.domain;
    autoAnswer = options.autoAnswer !== false;
    sendEarlyMedia = options.earlyMedia === true;
    answerDelayMs = options.answerDelayMs ?? 0;
    const uri = UserAgent.makeURI(`sip:${options.user}@${options.domain}`);
    if (!uri) throw new Error("Far-end URI is invalid.");
    userAgent = new UserAgent({
      uri,
      authorizationUsername: options.user,
      authorizationPassword: options.password,
      transportOptions: { server: options.wsUrl },
      sessionDescriptionHandlerFactoryOptions: {
        iceGatheringTimeout: 2000,
        peerConnectionConfiguration: { iceServers: [] },
      },
      delegate: {
        onInvite: (invitation) => {
          sessions.set(invitation.id, invitation);
          invitation.stateChange.addListener((state) => {
            if (state === SessionState.Terminated) sessions.delete(invitation.id);
          });
          if (autoAnswer) {
            void (async () => {
              if (sendEarlyMedia) {
                await invitation.progress({
                  statusCode: 183,
                  sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
                });
              }
              if (answerDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, answerDelayMs));
              if (invitation.state !== SessionState.Terminated) {
                await invitation.accept({
                  sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
                });
              }
            })();
          } else {
            void invitation.progress();
          }
        },
      },
    });
    registerer = new Registerer(userAgent, { registrar: UserAgent.makeURI(`sip:${options.domain}`) });
    await userAgent.start();
    await registerer.register();
    await waitFor(() => registerer?.state === RegistererState.Registered, 8000);
  },
  async dial(target) {
    if (!userAgent) throw new Error("Far-end is not started.");
    const uri = UserAgent.makeURI(`sip:${target}@${domain}`);
    if (!uri) throw new Error("Target is invalid.");
    const inviter = new Inviter(userAgent, uri, {
      sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
    });
    sessions.set(inviter.id, inviter);
    inviter.stateChange.addListener((state) => {
      if (state === SessionState.Terminated) sessions.delete(inviter.id);
    });
    await inviter.invite();
  },
  async hangup() {
    for (const session of sessions.values()) {
      if (session.state === SessionState.Established) await session.bye();
      else if (session instanceof Inviter) await session.cancel();
      else if (session instanceof Invitation) await session.reject();
    }
  },
  async answer() {
    for (const session of sessions.values()) {
      if (session instanceof Invitation) {
        await session.accept({
          sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
        });
      }
    }
  },
  async earlyMedia() {
    for (const session of sessions.values()) {
      if (session instanceof Invitation) {
        await session.progress({
          statusCode: 183,
          sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
        });
      }
    }
  },
  state() {
    const live = [...sessions.values()][0];
    if (live) return live.state;
    return registerer?.state ?? "idle";
  },
};

function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error("Far-end registration timed out."));
        return;
      }
      setTimeout(tick, 50);
    };
    tick();
  });
}

declare global {
  interface Window {
    farEnd: FarEndApi;
  }
}

window.farEnd = api;
