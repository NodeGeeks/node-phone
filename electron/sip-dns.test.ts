import assert from "node:assert/strict";
import test from "node:test";
import { lookupSipServer, type SipDnsResolver } from "./sip-dns";

function resolver(partial: Partial<SipDnsResolver>): SipDnsResolver {
  return {
    resolveNaptr: async () => {
      throw new Error("no naptr");
    },
    resolveSrv: async () => {
      throw new Error("no srv");
    },
    resolve4: async () => ["203.0.113.10"],
    resolve6: async () => [],
    ...partial,
  };
}

test("SIP DNS uses NAPTR and SRV, then falls back to WSS TLS and UDP defaults", async () => {
  const ip = await lookupSipServer("127.0.0.1");
  assert.deepEqual(ip.udp, [{ host: "127.0.0.1", port: 5060 }]);
  const named = await lookupSipServer(
    "pbx.example.com",
    resolver({
      resolveNaptr: async () => [
        { flags: "s", service: "SIPS+D2T", replacement: "_sips._tcp.pbx.example.com", order: 10, preference: 10 },
        { flags: "s", service: "SIP+D2U", replacement: "_sip._udp.pbx.example.com", order: 20, preference: 10 },
      ],
      resolveSrv: async (hostname) => {
        if (hostname.startsWith("_sips._tcp")) return [{ name: "sip.example.com", port: 5061, priority: 10, weight: 10 }];
        return [{ name: "sip.example.com", port: 5060, priority: 10, weight: 5 }];
      },
    }),
  );
  assert.equal(named.tls[0]?.host, "sip.example.com");
  assert.equal(named.udp[0]?.port, 5060);
  assert.ok(named.wss.some((item) => item.port === 443));
  const fallback = await lookupSipServer("missing.example", resolver({ resolve4: async () => {
    throw new Error("nx");
  }, resolve6: async () => {
    throw new Error("nx");
  } }));
  assert.equal(fallback.tls[0]?.port, 5061);
  await assert.rejects(() => lookupSipServer(" "), /PBX domain/);
});
