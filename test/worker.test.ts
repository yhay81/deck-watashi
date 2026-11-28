import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, canonicalOrigin, eventNames, scheduled, type Bindings } from "../src/worker";

const pathOf = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const session = "a2d0e2f2-66fd-4fd4-8e87-b0ef67ad194a";
let miniflare: Miniflare;
let bindings: Bindings;
const mainDeck = Array.from({ length: 14 }, (_, index) => `3 テストカード${index + 1}`).join("\n");
const validDeck = {
  authorAlias: "構築する人",
  category: "水属性",
  explanation: "三つの束を使い分けながら、二手目まで安定して動くことを目指した自分の構築です。",
  extraDeck: "2 エクストラカードA\n1 エクストラカードB",
  format: "ocg",
  mainDeck,
  sideDeck: "3 サイドカードA\n2 サイドカードB",
  sourceUrl: "https://yugioh-list.com/decks/dtl/77539?ignored=yes#part",
  style: "theme",
  title: "水のテストデッキ",
};
const request = (
  body: unknown,
  options: {
    length?: number;
    method?: "DELETE" | "GET" | "POST" | "PUT";
    origin?: string;
    qa?: boolean;
    session?: string;
    token?: string;
    type?: string;
  } = {},
) => {
  const raw =
    body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = {
    origin: options.origin ?? "http://localhost",
    "x-deck-watashi-qa": options.qa ? "1" : "0",
    "x-deck-watashi-session": options.session ?? session,
  };
  if (raw !== undefined) {
    headers["content-length"] = String(options.length ?? new TextEncoder().encode(raw).byteLength);
    headers["content-type"] = options.type ?? "application/json";
  }
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  return { body: raw, headers, method: options.method ?? "POST" } satisfies RequestInit;
};
const createDeck = async (overrides: Record<string, unknown> = {}, qa = false) => {
  const response = await app.request(
    "/api/decks",
    request({ ...validDeck, ...overrides, attested: true, website: "" }, { qa }),
    bindings,
  );
  return { response, result: await response.clone().json<{ editToken: string; id: string }>() };
};

beforeAll(async () => {
  miniflare = new Miniflare({
    workers: [
      {
        config: {
          name: "",
          compatibilityDate: "2026-07-29",
          env: { DB: { type: "d1", id: "deck-watashi-test" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default { fetch() { return new Response('test') } }",
              },
            },
          },
        },
      },
    ],
  });
  const database = await miniflare.getD1Database("DB");
  const migration = await readFile(pathOf("../migrations/0001_product.sql"), "utf8");
  for (const statement of migration
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean))
    await database.prepare(statement).run();
  bindings = {
    ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
    DB: database as unknown as D1Database,
  };
});

beforeEach(async () => {
  await bindings.DB.batch([
    bindings.DB.prepare("DELETE FROM reactions"),
    bindings.DB.prepare("DELETE FROM reports"),
    bindings.DB.prepare("DELETE FROM product_events"),
    bindings.DB.prepare("DELETE FROM decks"),
  ]);
});
afterAll(async () => miniflare.dispose());

describe("public pages", () => {
  it.each([
    ["/", 'class="handoff-board"', `${canonicalOrigin}/`],
    ["/decks", "件の公開レシピ", `${canonicalOrigin}/decks`],
    ["/new", "三つの束と、回し方を記す", `${canonicalOrigin}/new`],
    ["/guide", "自分のレシピだけを、軽く渡す", `${canonicalOrigin}/guide`],
    ["/privacy", "公開するものを、最小限に", `${canonicalOrigin}/privacy`],
  ])("renders %s", async (path, marker, canonical) => {
    const response = await app.request(path, undefined, bindings);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain(marker);
    expect(body).toContain(`href="${canonical}" rel="canonical"`);
    expect(response.headers.get("content-security-policy")).toContain("style-src 'self'");
    expect(response.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    expect(response.headers.get("permissions-policy")).toContain("geolocation=()");
    expect(body).not.toMatch(/成功条件|市場スコア|公開実験|収益性|仮説/);
  });

  it("communicates the handoff with physical deck forms", async () => {
    const body = await (await app.request("/", undefined, bindings)).text();
    for (const marker of [
      'class="deck-tray tray-main"',
      'class="deck-tray tray-extra"',
      'class="deck-tray tray-side"',
      'class="handoff-rail"',
      'class="archive-drawer"',
      "MAIN",
      "EXTRA",
      "SIDE",
    ])
      expect(body).toContain(marker);
  });

  it("has an empty health baseline and five sitemap URLs", async () => {
    expect(await (await app.request("/healthz", undefined, bindings)).json()).toEqual({
      decks: 0,
      ok: true,
    });
    const sitemap = await (await app.request("/sitemap.xml", undefined, bindings)).text();
    expect([...sitemap.matchAll(/<loc>/g)]).toHaveLength(5);
    expect(sitemap).not.toContain("/manage");
  });

  it("returns a noindex branded 404", async () => {
    const response = await app.request("/missing", undefined, bindings);
    const body = await response.text();
    expect(response.status).toBe(404);
    expect(body).toContain("その札は、棚から外れています");
    expect(body).toContain('content="noindex,nofollow"');
  });
});

describe("deck lifecycle", () => {
  it("creates, publishes, searches, edits, and deletes a deck", async () => {
    const { response, result } = await createDeck();
    expect(response.status).toBe(201);
    expect(result.id).toMatch(/^[0-9a-f]{32}$/);
    expect(result.editToken).toMatch(/^[0-9a-f]{64}$/);

    const detail = await app.request(`/decks/${result.id}`, undefined, bindings);
    const html = await detail.text();
    expect(detail.status).toBe(200);
    expect(html).toContain("水のテストデッキ");
    expect(html).toContain("テストカード1");
    expect(html).not.toContain(result.editToken);
    expect(html).toContain("https://yugioh-list.com/decks/dtl/77539");

    const search = await app.request(
      "/decks?q=テストカード1&format=ocg&style=theme",
      undefined,
      bindings,
    );
    expect(await search.text()).toContain("水のテストデッキ");
    const sitemap = await (await app.request("/sitemap.xml", undefined, bindings)).text();
    expect(sitemap).toContain(`${canonicalOrigin}/decks/${result.id}`);

    const managed = await app.request(
      `/api/decks/${result.id}/manage`,
      request(undefined, { method: "GET", token: result.editToken }),
      bindings,
    );
    expect(managed.status).toBe(200);
    expect((await managed.json<{ deck: { sourceUrl: string } }>()).deck.sourceUrl).toBe(
      "https://yugioh-list.com/decks/dtl/77539",
    );

    const updated = await app.request(
      `/api/decks/${result.id}`,
      request(
        { ...validDeck, title: "更新したテストデッキ" },
        { method: "PUT", token: result.editToken },
      ),
      bindings,
    );
    expect(updated.status).toBe(200);
    expect(await (await app.request(`/decks/${result.id}`, undefined, bindings)).text()).toContain(
      "更新したテストデッキ",
    );

    const deleted = await app.request(
      `/api/decks/${result.id}`,
      request(undefined, { method: "DELETE", token: result.editToken }),
      bindings,
    );
    expect(deleted.status).toBe(200);
    expect((await app.request(`/decks/${result.id}`, undefined, bindings)).status).toBe(404);
  });

  it("escapes public user text", async () => {
    const { result } = await createDeck({ title: "<b>強い構築</b>" });
    const html = await (await app.request(`/decks/${result.id}`, undefined, bindings)).text();
    expect(html).toContain("&lt;b&gt;強い構築&lt;/b&gt;");
    expect(html).not.toContain("<h1><b>強い構築</b></h1>");
  });

  it("keeps QA decks outside public inventory", async () => {
    const { result } = await createDeck({}, true);
    expect((await app.request(`/decks/${result.id}`, undefined, bindings)).status).toBe(404);
    expect(
      (
        await app.request(
          `/decks/${result.id}`,
          { headers: { "x-deck-watashi-qa": "1" } },
          bindings,
        )
      ).status,
    ).toBe(200);
    expect(await (await app.request("/healthz", undefined, bindings)).json()).toEqual({
      decks: 0,
      ok: true,
    });
    expect(await (await app.request("/decks", undefined, bindings)).text()).not.toContain(
      "水のテストデッキ",
    );
  });

  it("requires the exact management key", async () => {
    const { result } = await createDeck();
    for (const token of ["", "a".repeat(64)]) {
      const response = await app.request(
        `/api/decks/${result.id}/manage`,
        request(undefined, { method: "GET", token }),
        bindings,
      );
      expect(response.status).toBe(403);
    }
  });
});

describe("input boundaries", () => {
  it.each([
    ["short main", { mainDeck: "3 カードA" }, "invalid_deck_count"],
    ["bad line", { mainDeck: "カードA" }, "invalid_deck_list"],
    ["external source", { sourceUrl: "https://example.com/deck/1" }, "invalid_source"],
    [
      "contact",
      { explanation: "連絡は me@example.com へ送ってください。十分な説明です。" },
      "invalid_deck",
    ],
  ])("rejects %s", async (_name, overrides, code) => {
    const { response } = await createDeck(overrides);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: code });
  });

  it("rejects extra fields and missing attestation", async () => {
    const extra = await app.request(
      "/api/decks",
      request({ ...validDeck, attested: true, extra: true, website: "" }),
      bindings,
    );
    expect(extra.status).toBe(400);
    const noAttestation = await app.request(
      "/api/decks",
      request({ ...validDeck, attested: false, website: "" }),
      bindings,
    );
    expect(noAttestation.status).toBe(400);
  });

  it("enforces content type, size, origin, and session", async () => {
    const body = { ...validDeck, attested: true, website: "" };
    expect(
      (await app.request("/api/decks", request(body, { type: "text/plain" }), bindings)).status,
    ).toBe(415);
    expect(
      (await app.request("/api/decks", request(body, { length: 20_000 }), bindings)).status,
    ).toBe(413);
    expect(
      (await app.request("/api/decks", request(body, { origin: "https://evil.example" }), bindings))
        .status,
    ).toBe(403);
    expect(
      (await app.request("/api/decks", request(body, { session: "invalid" }), bindings)).status,
    ).toBe(400);
  });

  it("limits creation to three per session per day", async () => {
    for (let index = 0; index < 3; index += 1)
      expect((await createDeck({ title: `テストデッキ${index}` })).response.status).toBe(201);
    const fourth = await createDeck({ title: "四つ目のデッキ" });
    expect(fourth.response.status).toBe(429);
    expect(await fourth.response.json()).toEqual({ error: "daily_limit" });
  });
});

describe("reactions and reports", () => {
  it("deduplicates reactions and excludes QA from public counts", async () => {
    const { result } = await createDeck();
    for (let index = 0; index < 2; index += 1) {
      const response = await app.request(
        `/api/decks/${result.id}/reactions`,
        request({ kind: "reference" }),
        bindings,
      );
      expect((await response.json<{ total: number }>()).total).toBe(1);
    }
    const qa = await app.request(
      `/api/decks/${result.id}/reactions`,
      request({ kind: "reference" }, { qa: true, session: "d310a31c-93b5-4c03-a71d-9fe86f855ed5" }),
      bindings,
    );
    expect((await qa.json<{ total: number }>()).total).toBe(1);
    expect(await bindings.DB.prepare("SELECT COUNT(*) AS total FROM reactions").first()).toEqual({
      total: 2,
    });
  });

  it("hides a deck after three independent non-QA reports", async () => {
    const { result } = await createDeck();
    const sessions = [
      "d310a31c-93b5-4c03-a71d-9fe86f855ed5",
      "0aa79ead-eaa9-43b8-bf8f-949a3d9893ec",
      "b43dc41c-5634-49f5-8e73-2dd3eb3022ab",
    ];
    for (const reportSession of sessions) {
      expect(
        (
          await app.request(
            `/api/decks/${result.id}/reports`,
            request({ reason: "copied" }, { session: reportSession }),
            bindings,
          )
        ).status,
      ).toBe(202);
    }
    expect((await app.request(`/decks/${result.id}`, undefined, bindings)).status).toBe(404);
    const row = await bindings.DB.prepare("SELECT status FROM decks WHERE id=?")
      .bind(result.id)
      .first();
    expect(row).toEqual({ status: "hidden" });
  });

  it("does not let QA reports hide a deck", async () => {
    const { result } = await createDeck();
    for (const reportSession of [
      "d310a31c-93b5-4c03-a71d-9fe86f855ed5",
      "0aa79ead-eaa9-43b8-bf8f-949a3d9893ec",
      "b43dc41c-5634-49f5-8e73-2dd3eb3022ab",
    ])
      await app.request(
        `/api/decks/${result.id}/reports`,
        request({ reason: "unsafe" }, { qa: true, session: reportSession }),
        bindings,
      );
    expect((await app.request(`/decks/${result.id}`, undefined, bindings)).status).toBe(200);
  });
});

describe("measurement", () => {
  it("accepts all eight strict events and separates QA", async () => {
    expect([...eventNames]).toHaveLength(8);
    for (const name of eventNames) {
      const response = await app.request(
        "/api/events",
        request({ deckId: "", name }, { qa: name === "returned" }),
        bindings,
      );
      expect(response.status).toBe(202);
    }
    expect(
      await bindings.DB.prepare(
        "SELECT SUM(CASE WHEN is_qa=0 THEN 1 ELSE 0 END) AS real,SUM(is_qa) AS qa FROM product_events",
      ).first(),
    ).toEqual({ qa: 1, real: 7 });
  });

  it("rejects unknown or expanded event payloads", async () => {
    for (const body of [
      { deckId: "", name: "unknown" },
      { deckId: "", extra: true, name: "visited" },
      { deckId: "not-an-id", name: "deck_opened" },
    ])
      expect((await app.request("/api/events", request(body), bindings)).status).toBe(400);
  });

  it("removes events after forty-five days", async () => {
    await app.request("/api/events", request({ deckId: "", name: "visited" }), bindings);
    await bindings.DB.prepare("UPDATE product_events SET created_at=unixepoch()-(46*86400)").run();
    await scheduled({} as ScheduledController, bindings);
    expect(
      await bindings.DB.prepare("SELECT COUNT(*) AS total FROM product_events").first(),
    ).toEqual({ total: 0 });
  });
});

describe("release assets", () => {
  it("keeps privacy, presentation, and service-worker contracts aligned", async () => {
    const [worker, scripts, styles, sw, manifest, og, metrics] = await Promise.all([
      readFile(pathOf("../src/worker.tsx"), "utf8"),
      Promise.all(
        ["common.js", "deck-detail.js", "deck-form.js", "deck-manage.js", "shelf.js", "sw.js"].map(
          (name) => readFile(pathOf(`../public/${name}`), "utf8"),
        ),
      ).then((files) => files.join("\n")),
      readFile(pathOf("../public/styles.css"), "utf8"),
      readFile(pathOf("../public/sw.js"), "utf8"),
      readFile(pathOf("../public/manifest.webmanifest"), "utf8"),
      readFile(pathOf("../public/og.png")),
      readFile(pathOf("../ops/product-metrics.sql"), "utf8"),
    ]);
    expect(`${worker}\n${scripts}`).not.toMatch(/\son[a-z]+\s*=/i);
    expect(`${worker}\n${scripts}`).not.toMatch(/navigator\.geolocation|innerHTML|eval\(/);
    expect(styles).toContain("clamp(1.75rem, 3.3vw, 2.2rem)");
    expect(styles).not.toMatch(/gradient/i);
    expect(styles).toContain("@media print");
    const shell = sw.slice(sw.indexOf("const shell"), sw.indexOf("];", sw.indexOf("const shell")));
    expect(shell).not.toContain('"/decks"');
    expect(shell).not.toContain('"/new"');
    expect(JSON.parse(manifest).name).toBe("デッキ渡し");
    expect(og.byteLength).toBeGreaterThan(50_000);
    expect(metrics).toContain("WHERE is_qa = 0");
  });
});
