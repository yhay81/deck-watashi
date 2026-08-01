(() => {
  "use strict";
  const sessionKey = "deck_watashi_session";
  const visitKey = "deck_watashi_last_visit";
  const automatedQa =
    new URLSearchParams(window.location.search).get("qa") === "1" || navigator.webdriver === true;
  const uuid = () => {
    const current = localStorage.getItem(sessionKey);
    if (/^[0-9a-f-]{36}$/i.test(current || "")) return current;
    const created = crypto.randomUUID();
    localStorage.setItem(sessionKey, created);
    return created;
  };
  const headers = (json = false, token = "") => {
    const result = { "X-Deck-Watashi-Session": uuid() };
    if (json) result["Content-Type"] = "application/json";
    if (token) result.Authorization = `Bearer ${token}`;
    if (automatedQa) result["X-Deck-Watashi-QA"] = "1";
    return result;
  };
  const request = async (path, options = {}) => {
    const response = await fetch(path, {
      ...options,
      headers: { ...headers(Boolean(options.body), options.token || ""), ...options.headers },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "request_failed");
      error.status = response.status;
      throw error;
    }
    return data;
  };
  const event = (name, deckId = "") =>
    request("/api/events", {
      body: JSON.stringify({ deckId, name }),
      keepalive: true,
      method: "POST",
    }).catch(() => undefined);
  window.DeckWatashi = { automatedQa, event, headers, request, uuid };

  const today = new Date().toISOString().slice(0, 10);
  const previous = localStorage.getItem(visitKey);
  event("visited");
  if (previous && previous !== today) event("returned");
  localStorage.setItem(visitKey, today);

  if ("serviceWorker" in navigator && !automatedQa) {
    window.addEventListener("load", () =>
      navigator.serviceWorker.register("/sw.js").catch(() => undefined),
    );
  }
})();
