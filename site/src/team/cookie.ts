// The session cookie's name and reader, shared by the team area and the TEST walk of /start.
/** The strict `__Host-` form everywhere except plain-http localhost (dev). */
export const cookieName = (local: boolean) => (local ? "team" : "__Host-team");

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}
