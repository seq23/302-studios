// my302studio.com front page: static files, plus www and http -> https bare domain. No data is collected here.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (!local && (url.hostname === "www.my302studio.com" || url.protocol === "http:")) {
      url.hostname = "my302studio.com";
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    return env.ASSETS.fetch(request);
  },
};
