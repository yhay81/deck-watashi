(() => {
  "use strict";
  const page = document.querySelector("[data-deck-id]");
  if (!page) return;
  const deckId = page.dataset.deckId;
  window.DeckWatashi.event("deck_opened", deckId);

  document.querySelector("#copy-list")?.addEventListener("click", async (event) => {
    const blocks = [...document.querySelectorAll(".deck-list")].map((section) => {
      const label = section.querySelector("header span").textContent;
      const lines = [...section.querySelectorAll("li")].map(
        (item) =>
          `${item.querySelector("b").textContent} ${item.querySelector("span").textContent}`,
      );
      return `${label}\n${lines.join("\n") || "なし"}`;
    });
    await navigator.clipboard.writeText(blocks.join("\n\n"));
    event.currentTarget.textContent = "コピーしました";
    window.DeckWatashi.event("list_copied", deckId);
  });

  document.querySelector("[data-source-link]")?.addEventListener("click", () => {
    window.DeckWatashi.event("source_opened", deckId);
  });

  const reactionStatus = document.querySelector("#reaction-status");
  for (const button of document.querySelectorAll("[data-reaction]")) {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        const result = await window.DeckWatashi.request(`/api/decks/${deckId}/reactions`, {
          body: JSON.stringify({ kind: button.dataset.reaction }),
          method: "POST",
        });
        button.setAttribute("aria-pressed", "true");
        button.querySelector("b").textContent = String(result.total);
        reactionStatus.textContent = "札を添えました。";
        window.DeckWatashi.event("reacted", deckId);
      } catch {
        reactionStatus.textContent = "反応を送れませんでした。";
      } finally {
        button.disabled = false;
      }
    });
  }

  const report = document.querySelector("#report-form");
  report?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const status = document.querySelector("#report-status");
    const reason = new FormData(report).get("reason");
    try {
      await window.DeckWatashi.request(`/api/decks/${deckId}/reports`, {
        body: JSON.stringify({ reason }),
        method: "POST",
      });
      report.querySelector("button").disabled = true;
      status.textContent = "報告を受け付けました。";
    } catch {
      status.textContent = "報告を送れませんでした。";
    }
  });
})();
