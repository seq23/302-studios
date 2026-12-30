import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs script
import { dnsReady, healthzSoon, smoke } from "../../scripts/studio.mjs";

const HOST = "studio9.example.com";
const dnsError = (code: string) => Object.assign(new Error(code), { code });

/** The zone's own servers say "no such name" `missing` times, then answer. Every name the system resolver is asked is kept. */
function fakeDns({ missing = 0, error = "ENOTFOUND" } = {}) {
  const system: string[] = [];
  const own: string[] = [];
  let servers: string[] = [];
  const dns = {
    resolveNs: async (name: string) => {
      system.push(name);
      if (name !== "example.com") throw dnsError("ENODATA");
      return ["ns1.zone.test"];
    },
    resolve4: async (name: string) => {
      system.push(name);
      return ["192.0.2.53"];
    },
    Resolver: class {
      setServers(ips: string[]) {
        servers = ips;
      }
      async resolve4(name: string) {
        own.push(name);
        if (own.length <= missing) throw dnsError(error);
        return ["192.0.2.1"];
      }
    },
  };
  return { dns, system, own, servers: () => servers };
}

const noWait = async () => {};

describe("dnsReady (studio6, 30 Dec 2026: the runner asked before the new hostname existed and kept the 'no')", () => {
  it("waits on the zone's own name servers and never asks the system resolver for the new hostname", async () => {
    const f = fakeDns({ missing: 7 });
    expect(await dnsReady(HOST, { dns: f.dns, sleep: noWait })).toBe(true);
    expect(f.servers()).toEqual(["192.0.2.53"]);
    expect(f.own).toHaveLength(8);
    expect(f.system).not.toContain(HOST);
  });
  it("says false, not true, when the name never appears", async () => {
    const f = fakeDns({ missing: 999 });
    expect(await dnsReady(HOST, { tries: 5, dns: f.dns, sleep: noWait })).toBe(false);
    expect(f.own).toHaveLength(5);
  });
  it("gives up after three failures that are not 'no such name' (servers that cannot be asked)", async () => {
    const f = fakeDns({ missing: 999, error: "ETIMEOUT" });
    expect(await dnsReady(HOST, { tries: 50, dns: f.dns, sleep: noWait })).toBe(false);
    expect(f.own).toHaveLength(3);
  });
  it("says false when the zone's name servers cannot be found", async () => {
    const f = fakeDns();
    f.dns.resolveNs = async () => {
      throw dnsError("ESERVFAIL");
    };
    expect(await dnsReady(HOST, { dns: f.dns, sleep: noWait })).toBe(false);
  });
});

describe("healthzSoon", () => {
  it("does not request the hostname until it exists, and waits before asking when it could not tell", async () => {
    const seen: string[] = [];
    const out = await healthzSoon(`https://${HOST}`, "ok", {
      ready: async (h: string) => (seen.push(`ready ${h}`), false),
      sleep: async (ms: number) => void seen.push(`sleep ${ms}`),
      fetcher: async (u: string) => (seen.push(`fetch ${u}`), new Response("ok")),
    });
    expect(seen).toEqual([`ready ${HOST}`, "sleep 60000", `fetch https://${HOST}/healthz`]);
    expect(out.body).toBe("ok");
  });
});

describe("smoke of a brand-new studio", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const s = { slug: "studio9", appName: "Nine", url: `https://${HOST}`, workersDevUrl: "https://nine.workers.dev" };
  const answer = (url: string) => {
    if (url === `${s.url}/healthz`) return new Response('{"studio":"studio9","fake":false,"login":"code"}');
    if (url === `${s.url}/api/me`) return new Response("{}", { status: 401 });
    if (url === `${s.url}/studio-theme.css`) return new Response(":root{}");
    if (url === `${s.url}/api/studio`) return Response.json({ appName: "Nine" });
    if (url === `${s.workersDevUrl}/dump?x=1`) return new Response(null, { status: 301, headers: { location: `${s.url}/dump?x=1` } });
    return new Response("page");
  };
  const unreachable = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  const opts = { ready: async () => true, sleep: noWait };

  it("passes when the hostname answers only after about eight minutes (the old five-minute read gave up)", async () => {
    let reads = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/healthz") && ++reads <= 100) throw unreachable();
      return answer(url);
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(smoke(s, opts)).resolves.toBeUndefined();
    expect(reads).toBe(101);
  });

  it("stops with the network's own reason when it never answers", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/healthz")) throw unreachable();
      return answer(url);
    });
    await expect(smoke(s, opts)).rejects.toThrow("/healthz: no answer (ENOTFOUND)");
  });
});
