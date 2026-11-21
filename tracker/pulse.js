/*!
 * Pulse tracker. Add to any site:
 *   <script defer src="https://YOUR-CDN/pulse.js" data-endpoint="https://YOUR-COLLECTOR/collect"></script>
 * No cookies, no personal data. Sends one small event per page view (also on SPA navigation).
 */
(function () {
  var script = document.currentScript;
  if (!script) return;
  var endpoint = script.getAttribute("data-endpoint");
  var site = script.getAttribute("data-site") || location.hostname;
  if (!endpoint || navigator.webdriver) return;
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && !script.hasAttribute("data-allow-localhost")) return;

  var lastPath = null;

  function send(event) {
    var payload = JSON.stringify({
      site: site,
      path: location.pathname,
      event: event || "pageview",
      referrer: document.referrer || undefined,
      screen_w: window.innerWidth,
    });
    // text/plain avoids a CORS preflight request; the collector parses it as JSON.
    var blob = new Blob([payload], { type: "text/plain" });
    if (!(navigator.sendBeacon && navigator.sendBeacon(endpoint, blob))) {
      fetch(endpoint, { method: "POST", body: payload, keepalive: true, headers: { "Content-Type": "text/plain" } });
    }
  }

  function pageview() {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    send("pageview");
  }

  // Single-page apps (Next.js, React Router) change URL without reloading.
  var push = history.pushState;
  history.pushState = function () {
    push.apply(this, arguments);
    pageview();
  };
  window.addEventListener("popstate", pageview);

  // Custom events: window.pulse("signup")
  window.pulse = function (name) {
    send(name);
  };

  pageview();
})();
