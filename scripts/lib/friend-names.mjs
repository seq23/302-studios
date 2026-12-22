// The names this PUBLIC repo must never carry in a current file: the first names of the hosts and friends whose studios
// were once built from this code, and the host's old sending domain. The list lives here, once, and is stored REVERSED
// so this file itself never contains them (the validator no-friend-names, the demo persona check and the owner-identifier
// scan all read it from here; none of them types a name). Git history is not rewritten (it still holds them).
const REVERSED = ["hayidah", "aliehs", "ylhsa", "sedecrem", "eirelav", "soevitucexeyrps"];
export const FRIEND_NAMES = Object.freeze(REVERSED.map((s) => [...s].reverse().join("")));
/** One case-insensitive pattern over every name (a name inside a longer word counts: a slug, a hostname, a handle). */
export const FRIEND_NAMES_RE = new RegExp(FRIEND_NAMES.join("|"), "i");
/** The first name found in `text`, as written there, or null. Pure. */
export function friendNameIn(text) {
  const m = String(text ?? "").match(FRIEND_NAMES_RE);
  return m ? m[0] : null;
}
