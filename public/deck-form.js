(() => {
  "use strict";
  const form = document.querySelector("#deck-form");
  if (!form) return;
  const status = document.querySelector("#form-status");
  const explain = form.elements.explanation;
  const explainCount = document.querySelector("#explanation-count");
  const countList = (value) =>
    value
      .split(/\r?\n/)
      .map((line) => /^([1-3])\s+/.exec(line.trim()))
      .reduce((sum, match) => sum + (match ? Number(match[1]) : 0), 0);
  const updateCounts = () => {
    for (const [name, target] of [
      ["mainDeck", "#main-count"],
      ["extraDeck", "#extra-count"],
      ["sideDeck", "#side-count"],
    ]) {
      document.querySelector(target).textContent = String(countList(form.elements[name].value));
    }
    explainCount.textContent = String(explain.value.length);
  };
  form.addEventListener("input", updateCounts);
  updateCounts();

  const messages = {
    daily_limit: "この端末からの作成は1日3件までです。明日またお試しください。",
    invalid_deck: "表面の入力を確認してください。連絡先やURLは解説へ書けません。",
    invalid_deck_count: "MAINは40〜60枚、EXTRAとSIDEは各15枚以内にしてください。",
    invalid_deck_list: "各行を「1 カード名」「2 カード名」「3 カード名」の形で入力してください。",
    invalid_source: "元投稿URLは yugioh-list.com のデッキ詳細URLだけを入力できます。",
    payload_too_large: "入力が長すぎます。",
  };
  const payload = () => ({
    authorAlias: form.elements.authorAlias.value,
    category: form.elements.category.value,
    explanation: form.elements.explanation.value,
    extraDeck: form.elements.extraDeck.value,
    format: form.elements.format.value,
    mainDeck: form.elements.mainDeck.value,
    sideDeck: form.elements.sideDeck.value,
    sourceUrl: form.elements.sourceUrl.value,
    style: form.elements.style.value,
    title: form.elements.title.value,
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "";
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const body = {
        ...payload(),
        attested: form.elements.attested.checked,
        website: form.elements.website.value,
      };
      const result = await window.DeckWatashi.request("/api/decks", {
        body: JSON.stringify(body),
        method: "POST",
      });
      const management = new URL(result.manageUrl, window.location.origin).toString();
      const saved = JSON.parse(localStorage.getItem("deck_watashi_managed") || "[]");
      localStorage.setItem(
        "deck_watashi_managed",
        JSON.stringify([...new Set([management, ...saved])].slice(0, 20)),
      );
      await window.DeckWatashi.event("deck_created", result.id);
      window.location.assign(result.manageUrl);
    } catch (error) {
      status.textContent =
        messages[error.message] || "公開できませんでした。入力を見直してください。";
      status.scrollIntoView({ behavior: "smooth", block: "center" });
    } finally {
      submit.disabled = false;
    }
  });
})();
