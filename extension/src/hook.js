// Runs in x.com's own page context, before X's scripts. It wraps fetch and
// XMLHttpRequest only to *read* the GraphQL responses X's own client receives,
// and hands each one to the extension's content script. It sends nothing,
// changes no request, and never reads cookies or tokens.
(() => {
  if (window.__xhistHooked) return;
  window.__xhistHooked = true;

  const GRAPHQL = "/i/api/graphql/";
  const buffer = [];
  let seq = 0;

  const opName = url => {
    try {
      const p = new URL(url, location.href).pathname;
      const i = p.indexOf(GRAPHQL);
      return i < 0 ? null : p.slice(i + GRAPHQL.length).split("/")[1] || null;
    } catch { return null; }
  };

  const emit = (url, status, text) => {
    const op = opName(url);
    if (!op) return;
    let json;
    try { json = JSON.parse(text); } catch { return; }
    const msg = { source: "xhist-hook", seq: ++seq, op, status, json };
    buffer.push(msg);
    if (buffer.length > 400) buffer.shift();
    window.postMessage(msg, location.origin);
  };

  const realFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await realFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : args[0]?.url;
      if (url && url.includes(GRAPHQL)) res.clone().text().then(t => emit(url, res.status, t), () => {});
    } catch { /* never break the page */ }
    return res;
  };

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xhistUrl = String(url);
    return open.call(this, method, url, ...rest);
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__xhistUrl?.includes(GRAPHQL)) {
      this.addEventListener("load", () => {
        try {
          const text = this.responseType === "" || this.responseType === "text" ? this.responseText
            : this.responseType === "json" ? JSON.stringify(this.response) : null;
          if (text != null) emit(this.__xhistUrl, this.status, text);
        } catch { /* never break the page */ }
      });
    }
    return send.apply(this, args);
  };

  // The content script may attach after early responses: replay on request.
  window.addEventListener("message", e => {
    if (e.source !== window || e.data?.source !== "xhist-relay" || e.data.type !== "ready") return;
    for (const m of buffer) window.postMessage(m, location.origin);
  });
})();
