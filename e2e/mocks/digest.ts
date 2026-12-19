import { createHash, randomBytes } from "node:crypto";

export interface DigestChallenge {
  realm: string;
  nonce: string;
}

export function newChallenge(realm: string): DigestChallenge {
  return { realm, nonce: randomBytes(16).toString("hex") };
}

export function wwwAuthenticate(challenge: DigestChallenge): string {
  return `Digest realm="${challenge.realm}", nonce="${challenge.nonce}", algorithm=MD5, qop="auth"`;
}

export function parseDigest(header: string | undefined): Record<string, string> | null {
  if (!header || !/^Digest\s+/i.test(header)) return null;
  const params: Record<string, string> = {};
  const body = header.replace(/^Digest\s+/i, "");
  const pattern = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^,\s]+))/g;
  for (const match of body.matchAll(pattern)) {
    const key = match[1]?.toLowerCase();
    if (!key) continue;
    params[key] = match[2] ?? match[3] ?? "";
  }
  return params.username && params.response ? params : null;
}

export function digestResponse(input: {
  username: string;
  realm: string;
  password: string;
  method: string;
  uri: string;
  nonce: string;
  qop?: string;
  nc?: string;
  cnonce?: string;
}): string {
  const ha1 = md5(`${input.username}:${input.realm}:${input.password}`);
  const ha2 = md5(`${input.method}:${input.uri}`);
  if (input.qop) {
    return md5(`${ha1}:${input.nonce}:${input.nc ?? ""}:${input.cnonce ?? ""}:${input.qop}:${ha2}`);
  }
  return md5(`${ha1}:${input.nonce}:${ha2}`);
}

export function verifyDigest(input: {
  authorization: string | undefined;
  method: string;
  password: string;
  challenge: DigestChallenge;
}): boolean {
  const params = parseDigest(input.authorization);
  if (!params) return false;
  if ((params.realm ?? "") !== input.challenge.realm) return false;
  if ((params.nonce ?? "") !== input.challenge.nonce) return false;
  const expected = digestResponse({
    username: params.username ?? "",
    realm: input.challenge.realm,
    password: input.password,
    method: input.method,
    uri: params.uri ?? "",
    nonce: input.challenge.nonce,
    qop: params.qop,
    nc: params.nc,
    cnonce: params.cnonce,
  });
  return expected === (params.response ?? "").toLowerCase();
}

function md5(value: string): string {
  return createHash("md5").update(value, "utf8").digest("hex");
}
