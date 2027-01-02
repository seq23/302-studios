// scripts/cause-proof.mjs: the TEST hand-over proof that a failed report's cause shows on /team/studios (PR #91). Here it
// runs against the site Worker's own default export over the real site migrations; CI also runs it under wrangler dev.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { CAUSE, causeProof } from "../../scripts/cause-proof.mjs";
import siteWorker from "../../site/src/index";
import { outbox } from "../../site/src/team/mail";
import { sqliteD1 } from "./helpers/sqlite-d1";

vi.mock("../../docs/302/PLAN.md", () => ({ default: "" }));
vi.mock("../../docs/302/COSTS-AND-SIGNUPS.md", () => ({ default: "" }));

const HARNESS = "test-harness-key-for-tests-0123456789abcdef";
const ADMIN = "team-admin-key-for-tests-0123456789abcdef";

let site: ReturnType<typeof sqliteD1>;
let asked: string[];
beforeEach(() => {
  outbox.length = 0;
  asked = [];
  site = sqliteD1("../../../site/migrations");
});

const env = () => ({ DB: site.DB, TEAM_SEED: "owner@example.test", TEAM_SESSION_SECRET: "team-session-secret-for-tests-0123456789", FAKE_SERVICES: "1", TEAM_ADMIN_KEY: ADMIN, TEST_HARNESS_KEY: HARNESS, DEVELOPER_EMAIL: "dev@example.test" });
const worker = async (input: string, init?: RequestInit) => {
  asked.push(input);
  return siteWorker.fetch(new Request(input, init), env() as never);
};
const run = (over: Partial<Parameters<typeof causeProof>[0]> = {}) => causeProof({ base: "https://localhost", harnessKey: HARNESS, adminKey: ADMIN, fetch: worker, ...over });

describe("the Cause: proof on a TEST hand-over", () => {
  it("quotes the line the page renders, and a second run on the same site is not fooled by the first", async () => {
    const r = await run();
    expect(r.code, r.lines.join("\n")).toBe(0);
    expect(r.lines[0]).toBe(`CAUSE-ON-PAGE Cause: ${CAUSE}`);
    expect(site.raw.prepare("SELECT name, status, stop_cause FROM team_handovers").all()).toEqual([{ name: "TEST Form Proof", status: "failed", stop_cause: CAUSE }]);
    expect(outbox).toHaveLength(0);
    // The cause is already there: a page that says so before the report proves nothing.
    expect((await run()).lines[0]).toContain("already says Cause:");
  });
  it("fails when the page does not show the cause", async () => {
    const r = await run({
      fetch: async (input, init) => {
        const res = await worker(input, init);
        return input.endsWith("/team/studios") ? new Response((await res.text()).replaceAll("Cause:", "Why:"), res) : res;
      },
    });
    expect(r.code).toBe(1);
    expect(r.lines[0]).toContain('No "Cause:" line');
  });
  it("fails with a wrong key, at the session or at the report", async () => {
    expect((await run({ harnessKey: `${HARNESS}x` })).lines[0]).toContain("No TEST owner session (HTTP 404)");
    expect((await run({ adminKey: `${ADMIN}x` })).lines[0]).toContain("The failed report was refused (HTTP 401)");
  });
  it.each(["https://my302studio.com", "https://localhost.my302studio.com", "https://preview.example"])("never talks to %s", async (base) => {
    const r = await run({ base });
    expect(r.code).toBe(1);
    expect(asked).toEqual([]);
  });
  it("runs as a keyless job on pull requests and on main, so its result is written by a job", () => {
    const y = readFileSync(".github/workflows/selftest-team-cause.yml", "utf8");
    const doc = parse(y);
    expect(Object.keys(doc.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
    expect(doc.on.push.branches).toEqual(["main"]);
    for (const p of ["site/**", "shared/**", "scripts/cause-proof.mjs"]) expect(doc.on.push.paths).toContain(p);
    expect(doc.jobs.cause.steps.at(-1).run).toBe("node scripts/cause-proof.mjs");
    expect(y).not.toMatch(/secrets\./);
  });
});
