// 302 studios start jobs with workflow_dispatch, so their GitHub key needs only "Actions: write" on
// this repo (never write access to its code). The Worker calls job-<type>.yml on main with the signed
// payload as string inputs, and every job workflow accepts exactly those inputs.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { workflowDispatchBody } from "@worker/services/github";

const WF = path.resolve(__dirname, "../../.github/workflows");
const INPUTS = ["job_id", "nonce", "ts", "sig", "worker_url", "studio"];
afterEach(() => vi.unstubAllGlobals());

describe("workflow dispatch", () => {
  it("sends the signed payload as string inputs on main", () => {
    const b = workflowDispatchBody({ STUDIO_SLUG: "studio1", PUBLIC_BASE_URL: "https://studio1.my302studio.com" }, "cut", { jobId: "job_1", nonce: "n", ts: 17, sig: "s" });
    expect(b).toEqual({ ref: "main", inputs: { job_id: "job_1", nonce: "n", ts: "17", sig: "s", worker_url: "https://studio1.my302studio.com", studio: "STUDIO1" } });
  });
  const jobs = readdirSync(WF).filter((f) => /^job-\w+\.yml$/.test(f));
  it("there are job workflows to check", () => expect(jobs.length).toBeGreaterThanOrEqual(10));
  it.each(jobs)("%s accepts the inputs and reads them when there is no client_payload", (f) => {
    const src = readFileSync(path.join(WF, f), "utf8");
    const on = parse(src).on as Record<string, { inputs?: Record<string, unknown> }>;
    expect(Object.keys(on.workflow_dispatch?.inputs ?? {}).sort()).toEqual([...INPUTS].sort());
    expect(src).not.toMatch(/client_payload\.(\w+) \}\}/);
    for (const m of src.matchAll(/github\.event\.client_payload\.(\w+)/g)) expect(src).toContain(`github.event.client_payload.${m[1]} || inputs.${m[1]}`);
  });
});
