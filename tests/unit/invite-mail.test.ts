// The hand-over invite is a new client's first contact with 302. It must say who is behind it, what to do and
// what to have ready, link the privacy and terms pages, show the link as a button AND as plain text, carry a
// plain-text part, and send replies to a mailbox that exists.
import { describe, expect, it } from "vitest";
import { inviteMail, PRIVACY_URL, TERMS_URL } from "../../site/src/team/inviteMail";
import { REPLY_TO, sendTeamMail, type TeamEnv } from "../../site/src/team/mail";

const LINK = `https://acme.my302studio.com/#invite=${"A".repeat(32)}`;
const mail = inviteMail("owner@example.test", "Acme Co", LINK);

describe("the invite email", () => {
  it("names 302 Digital and Will, and says what the studio does", () => {
    for (const part of [mail.text, mail.html!]) {
      expect(part).toContain("302 Digital");
      expect(part).toContain("Your contact is Will at 302 Digital");
      expect(part).toContain("short captioned clips");
      expect(part).toContain("Nothing posts until you say yes");
    }
  });
  it("lists what to have ready: Buffer, the channels and the optional own AI key (the real Connect list)", () => {
    for (const part of [mail.text, mail.html!]) {
      expect(part).toMatch(/Buffer account/);
      expect(part).toMatch(/Instagram, TikTok or YouTube/);
      expect(part).toMatch(/Optional: your own Claude, OpenAI or Gemini key/);
    }
  });
  it("has the invite as a real button link and the plain link below, and in the text part", () => {
    const html = mail.html!;
    expect(html).toMatch(new RegExp(`<a href="${LINK.replace(/[.#]/g, "\\$&")}"[^>]*>Open your studio</a>`));
    expect(html).toContain(`>${LINK}</a>`); // the plain link, visible
    expect(mail.text).toContain(LINK);
  });
  it("links 302's privacy and terms pages in both parts", () => {
    expect(PRIVACY_URL).toBe("https://my302studio.com/privacy");
    expect(TERMS_URL).toBe("https://my302studio.com/terms");
    for (const part of [mail.text, mail.html!]) {
      expect(part).toContain("https://my302studio.com/privacy");
      expect(part).toContain("https://my302studio.com/terms");
    }
    expect(mail.html).toContain('href="https://my302studio.com/privacy"');
    expect(mail.html).toContain('href="https://my302studio.com/terms"');
  });
  it("keeps the subject, and a studio name with markup cannot break the HTML", () => {
    expect(mail.subject).toBe("Your Acme Co studio is ready");
    const odd = inviteMail("o@example.test", `A&B <i>"x"`, LINK);
    expect(odd.html).not.toContain("<i>");
    expect(odd.html).toContain("A&amp;B &lt;i&gt;&quot;x&quot;");
    expect(odd.subject).toBe(`Your A&B <i>"x" studio is ready`);
  });
  it("says nothing that is not true: no promise of a time, a price or a result", () => {
    expect(mail.text).not.toMatch(/minutes|free trial|guarantee|\$\d/i);
  });
  it("uses no hollow marketing words", () => {
    expect(mail.text + mail.html).not.toMatch(/seamless|streamline|unlock|elevate|leverage|supercharge|game-changer|delve|excited to|journey|empower|revolution/i);
  });
});

describe("sending it (the real sender path, not the fake)", () => {
  it("passes the HTML and the reply-to to the email binding, which is info@ (it forwards to Will)", async () => {
    const sent: Record<string, unknown>[] = [];
    const env = { EMAIL: { send: async (m: Record<string, unknown>) => { sent.push(m); } } } as unknown as TeamEnv;
    expect((await sendTeamMail(env, "my302studio.com", mail)).ok).toBe(true);
    expect(REPLY_TO).toBe("info@my302studio.com");
    expect(sent[0].replyTo).toBe("info@my302studio.com");
    expect(sent[0].html).toBe(mail.html);
    expect(sent[0].text).toBe(mail.text);
    expect((sent[0].from as { email: string }).email).toBe("login@my302studio.com");
  });
  it("a mail without html or replyTo (the login code) still sends plain paragraphs and promises no reply-to", async () => {
    const sent: Record<string, unknown>[] = [];
    const env = { EMAIL: { send: async (m: Record<string, unknown>) => { sent.push(m); } } } as unknown as TeamEnv;
    await sendTeamMail(env, "my302studio.com", { to: "a@example.test", subject: "s", text: "one\n\ntwo" });
    expect(sent[0].html).toBe("<p>one</p><p>two</p>");
    expect("replyTo" in sent[0]).toBe(false);
  });
});
