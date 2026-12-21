// my302studio.com front page: static files, plus www -> bare domain. No data is collected here.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.my302studio.com") {
      url.hostname = "my302studio.com";
      return Response.redirect(url.toString(), 301);
    }
    return env.ASSETS.fetch(request);
  },
};
