// Client Brain's first way in: read the accounts she connected in Buffer, suggest parts of the
// profile, and let her add the ones that sound like her. Nothing is written until she adds one, and
// adding never replaces her words (worker/lib/accountRead.ts).
import { useState } from "react";
import { Link } from "react-router-dom";
import { BRAND_PROFILE_SECTIONS, PLATFORM_LABEL, type BrandProfileKey, type Platform } from "@shared/constants";
import type { BrandProfileSections } from "@shared/types";
import { post } from "../lib/api";
import { plural } from "../lib/format";
import { Card, Notice, useToast } from "./ui";

export interface AccountsResult {
  connected: number;
  read: { platform: Platform; handle: string; items: number; note?: string }[];
  notRead: { platform: Platform; handle: string; why: string }[];
  suggestions: Partial<Record<BrandProfileKey, string>> | null;
}

/** The parts with nothing in the profile and nothing suggested: hers to fill in. */
export function gapsAfter(sections: BrandProfileSections | null, suggestions: AccountsResult["suggestions"]): string[] {
  return BRAND_PROFILE_SECTIONS.filter((s) => s.key !== "video_feel" && !sections?.[s.key]?.trim() && !suggestions?.[s.key]).map((s) => s.label);
}

const oneSpace = (s: string) => s.replace(/\s+/g, " ").trim();

/** The line over a suggestion: what pressing the button will do, or has done. */
export function cardMeta(done: boolean, now: string): string {
  if (done) return "Added to your profile.";
  return now ? "Suggested from your accounts. Yours stays and this goes under it." : "Suggested from your accounts. This part is empty now.";
}

interface Props {
  sections: BrandProfileSections | null;
  locked: boolean;
  /** Unsaved typing on the page: adding would reload over it, so save comes first. */
  dirty: boolean;
  reload: () => void;
  initial?: AccountsResult | null;
}

export function FromAccounts({ sections, locked, dirty, reload, initial = null }: Props) {
  const toast = useToast();
  const [result, setResult] = useState<AccountsResult | null>(initial);
  const [added, setAdded] = useState<BrandProfileKey[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  async function readAccounts() {
    setBusy("read");
    try {
      setResult(await post<AccountsResult>("/api/brain/profile/suggest"));
      setAdded([]);
    } catch (e) {
      toast.bad(e);
    } finally {
      setBusy(null);
    }
  }

  async function add(key: BrandProfileKey, text: string) {
    setBusy(key);
    try {
      await post("/api/brain/profile/accept", { key, text });
      setAdded((x) => [...x, key]);
      toast.ok("Added. Read it over, then lock your profile.");
      reload();
    } catch (e) {
      toast.bad(e);
    } finally {
      setBusy(null);
    }
  }

  const suggested = BRAND_PROFILE_SECTIONS.filter((s) => result?.suggestions?.[s.key]);
  // Not offered again once the profile already says it, word for word; checked here, so the profile
  // is never sent to the model. One added just now stays on screen as added.
  const found = suggested.filter((s) => added.includes(s.key) || !oneSpace(sections?.[s.key] ?? "").includes(oneSpace(result!.suggestions![s.key]!)));
  const gaps = result?.read.length ? gapsAfter(sections, result.suggestions) : [];

  return (
    <section className="section" aria-labelledby="accounts-h">
      <h2 id="accounts-h">Draft from your accounts</h2>
      <p className="soft">We read the accounts you connected and suggest what goes in your profile. You add what sounds like you and fill in the rest. Your own words stay.</p>
      <button className="btn dark block" disabled={busy === "read"} onClick={readAccounts}>
        {busy === "read" ? "Reading your accounts…" : result ? "Read them again" : "Read my accounts"}
      </button>
      <p className="meta">Uses free AI models, not your own Claude, OpenAI or Gemini key.</p>

      {result && result.connected === 0 ? (
        <Notice tone="warn">
          <span>
            No social account is connected yet, so there is nothing to read. Connect Buffer, add TikTok, Instagram or YouTube to it, then press this again. <Link to="/settings/connections">Connect</Link> · <Link to="/help/add-channels-in-buffer">How to add them</Link>
          </span>
        </Notice>
      ) : null}

      {result?.connected ? (
        <Card className="flat">
          <div className="list" aria-label="Accounts read">
            {result.read.map((a) => (
              <div key={a.platform} className="list-row">
                <div className="grow">
                  <div className="title brain-ellipsis">
                    {PLATFORM_LABEL[a.platform]} · {a.handle}
                  </div>
                  <div className="meta">Read {plural(a.items, "post or line", "posts and lines")}</div>
                  {a.note ? <div className="meta">{a.note}</div> : null}
                </div>
                <span className="pill ok">Read</span>
              </div>
            ))}
            {result.notRead.map((a) => (
              <div key={a.platform} className="list-row">
                <div className="grow">
                  <div className="title brain-ellipsis">
                    {PLATFORM_LABEL[a.platform]} · {a.handle}
                  </div>
                  <div className="meta">{a.why}</div>
                </div>
                <span className="pill warn">Not read</span>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {found.length && (locked || dirty) ? (
        <Notice tone="warn">
          <span>{locked ? "Your profile is locked. Press Unlock to edit below, then add these." : "Save your changes below first, then add these."}</span>
        </Notice>
      ) : null}

      {found.map((s) => {
        const now = sections?.[s.key]?.trim() ?? "";
        const text = result!.suggestions![s.key]!;
        const done = added.includes(s.key);
        return (
          <Card key={s.key} className="flat">
            <h3>{s.label}</h3>
            <p className="meta">{cardMeta(done, now)}</p>
            <p className="brain-suggestion">{text}</p>
            <button className="btn quiet block" disabled={locked || dirty || done || busy !== null} onClick={() => add(s.key, text)}>
              {done ? "Added" : now ? "Add under mine" : "Add this"}
            </button>
          </Card>
        );
      })}

      {result?.read.length && !found.length ? <p className="soft">{suggested.length ? "Everything we suggested is already in your profile." : "Your accounts did not say enough to suggest anything. Fill in the parts below yourself."}</p> : null}
      {gaps.length ? <p className="soft">Still empty, yours to fill in: {gaps.join(", ")}.</p> : null}
    </section>
  );
}
