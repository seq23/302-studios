// The studio's page. index.html is one file for every studio and says <title>Studio</title>: a client opening their
// studio from the invite, or saving it to their phone's home screen, must see their own name, not "Studio". The
// Worker puts the name in the HTML it serves (escaped: a name is data, never markup). The app sets the same title
// once it loads (app/lib/studio.ts); this makes it right before any script runs, and on the home-screen name.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The page with its title (and the iPhone home-screen name) set to the studio's name. Anything that is not the HTML page passes through. */
export async function withStudioTitle(res: Response, appName: string | undefined): Promise<Response> {
  const name = (appName ?? "").trim();
  if (!name || !res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) return res;
  try {
    const html = await res.text();
    const out = html.replace(/<title>[^<]*<\/title>/i, `<meta name="apple-mobile-web-app-title" content="${esc(name)}" /><title>${esc(name)}</title>`);
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    headers.delete("etag");
    return new Response(out, { status: res.status, headers });
  } catch {
    return res;
  }
}
