(() => {
  "use strict";
  const params = new URLSearchParams(window.location.search);
  if (params.get("q") || params.get("format") || params.get("style")) {
    window.DeckWatashi.event("searched");
  }
})();
