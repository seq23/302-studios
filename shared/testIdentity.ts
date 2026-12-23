// The only identities a post-deploy form proof may sign in as, and what counts as a test studio.
// Both the team site and every studio read these, so neither side can be talked into a real one.
//
// The inbox is the developer's login address, a deploy-time secret (DEVELOPER_EMAIL) on the team site and
// on every studio, never committed. No inbox set means nothing is TEST and the harness is closed.
//
// A TEST identity is a "+test-" address of that inbox: never the plain inbox (that is a real team member)
// and never anybody else. Its mail lands in that inbox, marked TEST.
// A TEST studio is one whose NAME starts "TEST " AND whose owner is that inbox. Both, always: a studio
// cannot become a test studio by being renamed, and a real client's address can never match.

export const TEST_TTL_MS = 15 * 60_000;

/** The part after "+" when `email` is this inbox ("" for the plain address), or null when it is not. */
function tagOf(email: string, inbox: string | undefined): string | null {
  const own = /^([^\s@+]{1,64})@([^\s@]+)$/.exec((inbox ?? "").trim().toLowerCase());
  const got = /^([^\s@+]{1,64})(?:\+([^\s@]*))?@([^\s@]+)$/.exec(email.trim().toLowerCase());
  return own && got && got[1] === own[1] && got[3] === own[2] ? (got[2] ?? "") : null;
}

export const testAddress = (inbox: string | undefined, role: "owner" | "member"): string => {
  const own = /^([^\s@+]{1,64})@([^\s@]+)$/.exec((inbox ?? "").trim().toLowerCase());
  return own ? `${own[1]}+test-${role}@${own[2]}` : "";
};
export const isTestIdentity = (email: string, inbox: string | undefined): boolean => /^test-[a-z0-9-]{1,40}$/.test(tagOf(email, inbox) ?? "");
export const isOwnerInbox = (email: string, inbox: string | undefined): boolean => /^[a-z0-9._-]{0,60}$/.test(tagOf(email, inbox) ?? " ");
export const isTestStudioName = (name: string): boolean => /^TEST [\p{L}\p{N}][\p{L}\p{N} &'’\-]{0,60}$/u.test(name);
export const isTestStudio = (name: string, ownerEmail: string, inbox: string | undefined): boolean => isTestStudioName(name) && isOwnerInbox(ownerEmail, inbox);
