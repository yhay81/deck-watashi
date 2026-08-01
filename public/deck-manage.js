(() => {
  "use strict";
  const page = document.querySelector("[data-deck-id]");
  const form = document.querySelector("#deck-form");
  if (!page || !form) return;
  const deckId = page.dataset.deckId;
  const key = new URLSearchParams(window.location.hash.slice(1)).get("key") || "";
  const status = document.querySelector("#form-status");
  const messages = {
    access_denied: "管理鍵を確認できません。このデッキを作成したときの管理URLを開いてください。",
    invalid_deck: "入力を確認してください。連絡先やURLは解説へ書けません。",
    invalid_deck_count: "MAINは40〜60枚、EXTRAとSIDEは各15枚以内にしてください。",
    invalid_deck_list: "各行を「枚数 カード名」の形で入力してください。",
    invalid_source: "元投稿URLを確認してください。",
  };
  const setCounts = () => {
    const count = (value) =>
      value
        .split(/\r?\n/)
        .map((line) => /^([1-3])\s+/.exec(line.trim()))
        .reduce((sum, match) => sum + (match ? Number(match[1]) : 0), 0);
    for (const [name, selector] of [
      ["mainDeck", "#main-count"],
      ["extraDeck", "#extra-count"],
      ["sideDeck", "#side-count"],
    ])
      document.querySelector(selector).textContent = String(count(form.elements[name].value));
    document.querySelector("#explanation-count").textContent = String(
      form.elements.explanation.value.length,
    );
  };
  form.addEventListener("input", setCounts);
  const load = async () => {
    if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error("access_denied");
    const result = await window.DeckWatashi.request(`/api/decks/${deckId}/manage`, { token: key });
    for (const name of [
      "authorAlias",
      "category",
      "explanation",
      "extraDeck",
      "format",
      "mainDeck",
      "sideDeck",
      "sourceUrl",
      "style",
      "title",
    ])
      form.elements[name].value = result.deck[name] || "";
    setCounts();
    status.replaceChildren();
    const strong = document.createElement("b");
    strong.textContent = "管理URLを保存してください。";
    const note = document.createTextNode(" このページのURLだけで変更・削除できます。 ");
    const copy = document.createElement("button");
    copy.className = "copy-manage";
    copy.type = "button";
    copy.textContent = "URLをコピー";
    status.append(strong, note, copy);
    copy.addEventListener("click", async (event) => {
      await navigator.clipboard.writeText(window.location.href);
      event.currentTarget.textContent = "コピーしました";
    });
  };
  load().catch((error) => {
    status.textContent = messages[error.message] || "公開札を読み込めませんでした。";
    for (const control of form.elements) control.disabled = true;
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    const body = Object.fromEntries(
      [
        "authorAlias",
        "category",
        "explanation",
        "extraDeck",
        "format",
        "mainDeck",
        "sideDeck",
        "sourceUrl",
        "style",
        "title",
      ].map((name) => [name, form.elements[name].value]),
    );
    try {
      const result = await window.DeckWatashi.request(`/api/decks/${deckId}`, {
        body: JSON.stringify(body),
        method: "PUT",
        token: key,
      });
      window.location.assign(result.publicUrl);
    } catch (error) {
      status.textContent = messages[error.message] || "変更を保存できませんでした。";
      status.scrollIntoView({ behavior: "smooth", block: "center" });
    } finally {
      submit.disabled = false;
    }
  });

  document.querySelector("#delete-deck")?.addEventListener("click", async (event) => {
    if (!window.confirm("このデッキを削除します。反応も消え、元に戻せません。よろしいですか？"))
      return;
    event.currentTarget.disabled = true;
    try {
      await window.DeckWatashi.request(`/api/decks/${deckId}`, { method: "DELETE", token: key });
      window.location.assign("/decks");
    } catch {
      status.textContent = "削除できませんでした。";
      event.currentTarget.disabled = false;
    }
  });
})();
