/** @jsxImportSource hono/jsx */
import { Hono } from "hono";
import type { Context } from "hono";
import type { Child } from "hono/jsx";
import { jsxRenderer } from "hono/jsx-renderer";
import { requestId } from "hono/request-id";

export type Bindings = { ASSETS: Fetcher; DB: D1Database };
type Variables = { requestId: string };
type AppContext = Context<{ Bindings: Bindings; Variables: Variables }>;
type DeckFormat = "master-duel" | "ocg";
type DeckStyle = "competitive" | "control" | "fan" | "one-turn" | "theme";
type ReactionKind = "like" | "reference" | "try";
type DeckRow = {
  author_alias: string;
  category: string;
  created_at: number;
  edit_token_hash?: string;
  explanation: string;
  extra_count: number;
  extra_deck: string;
  format: DeckFormat;
  id: string;
  is_qa: number;
  main_count: number;
  main_deck: string;
  side_count: number;
  side_deck: string;
  source_url: string;
  status: "active" | "hidden";
  style: DeckStyle;
  title: string;
  updated_at: number;
};
type DeckInput = {
  authorAlias: string;
  category: string;
  explanation: string;
  extraCount: number;
  extraDeck: string;
  format: DeckFormat;
  mainCount: number;
  mainDeck: string;
  sideCount: number;
  sideDeck: string;
  sourceUrl: string;
  style: DeckStyle;
  title: string;
};

class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 429,
  ) {
    super(code);
  }
}

export const canonicalOrigin = "https://deck-watashi.yhay81.com";
export const eventNames = new Set([
  "visited",
  "searched",
  "deck_created",
  "deck_opened",
  "list_copied",
  "reacted",
  "source_opened",
  "returned",
]);
const formats = new Set<DeckFormat>(["master-duel", "ocg"]);
const styles = new Set<DeckStyle>(["competitive", "control", "fan", "one-turn", "theme"]);
const reactions = new Set<ReactionKind>(["like", "reference", "try"]);
const reportReasons = new Set(["copied", "personal", "spam", "unsafe"]);
const formatLabels: Record<DeckFormat, string> = {
  "master-duel": "マスターデュエル",
  ocg: "OCG",
};
const styleLabels: Record<DeckStyle, string> = {
  competitive: "勝ちにいく",
  control: "じっくり制御",
  fan: "好きで組む",
  "one-turn": "一気に展開",
  theme: "テーマで遊ぶ",
};
const reactionLabels: Record<ReactionKind, { icon: string; label: string }> = {
  like: { icon: "✦", label: "好きな構築" },
  reference: { icon: "▤", label: "参考になった" },
  try: { icon: "↻", label: "回してみたい" },
};
const idPattern = /^[0-9a-f]{32}$/i;
const tokenPattern = /^[0-9a-f]{64}$/i;
const sessionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const blockedContent =
  /(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:line|discord)\s*(?:id|[:：])|(?:電話|メール|住所)\s*[:：])/iu;
const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const randomHex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
const sha256 = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
};
const sameHash = (left: string, right: string) => {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
};
const jstDay = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const isQa = (c: AppContext) => c.req.header("x-deck-watashi-qa") === "1";
const exactObject = (value: unknown, keys: string[]) =>
  Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("|") === [...keys].sort().join("|"),
  );
const cleanSingle = (value: unknown, maximum: number) => {
  if (typeof value !== "string") return "";
  return Array.from(value.normalize("NFKC"))
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? " " : character;
    })
    .join("")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, maximum);
};
const cleanParagraph = (value: unknown, maximum: number) => {
  if (typeof value !== "string") return "";
  return Array.from(value.normalize("NFKC").replaceAll(/\r\n?/g, "\n"))
    .map((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && character !== "\n") || code === 127 ? " " : character;
    })
    .join("")
    .replaceAll(/[^\S\n]+/g, " ")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maximum);
};
const parseSourceUrl = (value: unknown) => {
  if (value === "" || value === null || value === undefined) return "";
  if (typeof value !== "string" || value.length > 120) throw new ApiError("invalid_source", 400);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ApiError("invalid_source", 400);
  }
  if (
    url.protocol !== "https:" ||
    url.hostname.toLowerCase() !== "yugioh-list.com" ||
    !/^\/decks\/dtl\/\d{1,10}$/.test(url.pathname) ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new ApiError("invalid_source", 400);
  }
  return `https://yugioh-list.com${url.pathname}`;
};
const parseDeckList = (value: unknown, kind: "extra" | "main" | "side") => {
  const text = cleanParagraph(value, kind === "main" ? 6000 : 1800);
  if (!text && kind !== "main") return { count: 0, text: "" };
  const lines = text.split("\n").filter(Boolean);
  const maximumLines = kind === "main" ? 60 : 15;
  if (lines.length === 0 || lines.length > maximumLines)
    throw new ApiError("invalid_deck_list", 400);
  let count = 0;
  const normalized: string[] = [];
  for (const line of lines) {
    const match = /^([1-3])\s+(.{1,80})$/u.exec(line);
    if (!match) throw new ApiError("invalid_deck_list", 400);
    const copies = Number(match[1]);
    const cardName = cleanSingle(match[2], 80);
    if (!cardName || blockedContent.test(cardName)) throw new ApiError("invalid_deck_list", 400);
    count += copies;
    normalized.push(`${copies}\t${cardName}`);
  }
  const valid = kind === "main" ? count >= 40 && count <= 60 : count <= 15;
  if (!valid) throw new ApiError("invalid_deck_count", 400);
  return { count, text: normalized.join("\n") };
};
const parseDeckInput = (value: unknown): DeckInput => {
  const keys = [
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
  ];
  if (!exactObject(value, keys)) throw new ApiError("invalid_deck", 400);
  const input = value as Record<string, unknown>;
  const title = cleanSingle(input.title, 60);
  const authorAlias = cleanSingle(input.authorAlias, 24) || "名もなき構築者";
  const category = cleanSingle(input.category, 30);
  const explanation = cleanParagraph(input.explanation, 1600);
  const format = input.format;
  const style = input.style;
  if (
    title.length < 3 ||
    category.length < 1 ||
    explanation.length < 20 ||
    [title, authorAlias, category, explanation].some((text) => blockedContent.test(text)) ||
    typeof format !== "string" ||
    !formats.has(format as DeckFormat) ||
    typeof style !== "string" ||
    !styles.has(style as DeckStyle)
  ) {
    throw new ApiError("invalid_deck", 400);
  }
  const main = parseDeckList(input.mainDeck, "main");
  const extra = parseDeckList(input.extraDeck, "extra");
  const side = parseDeckList(input.sideDeck, "side");
  return {
    authorAlias,
    category,
    explanation,
    extraCount: extra.count,
    extraDeck: extra.text,
    format: format as DeckFormat,
    mainCount: main.count,
    mainDeck: main.text,
    sideCount: side.count,
    sideDeck: side.text,
    sourceUrl: parseSourceUrl(input.sourceUrl),
    style: style as DeckStyle,
    title,
  };
};
const enforceBoundary = (c: AppContext) => {
  const fetchSite = c.req.header("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") throw new ApiError("cross_site_request", 403);
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) throw new ApiError("cross_site_request", 403);
};
const parseJson = async (c: AppContext, maximum = 12_000) => {
  const contentType = c.req.header("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new ApiError("unsupported_media_type", 415);
  }
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > maximum) throw new ApiError("payload_too_large", 413);
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).byteLength > maximum) {
    throw new ApiError("payload_too_large", 413);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiError("invalid_json", 400);
  }
};
const sessionHash = async (c: AppContext) => {
  const session = c.req.header("x-deck-watashi-session") ?? "";
  if (!sessionPattern.test(session)) throw new ApiError("invalid_session", 400);
  return sha256(session.toLowerCase());
};
const bearer = (c: AppContext) => {
  const authorization = c.req.header("authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!tokenPattern.test(token)) throw new ApiError("access_denied", 403);
  return token;
};
const getDeck = (db: D1Database, id: string, includeQa = false) =>
  db
    .prepare(
      `SELECT id,title,author_alias,format,style,category,main_deck,extra_deck,side_deck,
        main_count,extra_count,side_count,explanation,source_url,status,is_qa,created_at,updated_at
       FROM decks WHERE id=? AND status='active' AND (is_qa=0 OR ?=1)`,
    )
    .bind(id, includeQa ? 1 : 0)
    .first<DeckRow>();
const getOwnedDeck = (db: D1Database, id: string) =>
  db
    .prepare(
      `SELECT id,edit_token_hash,title,author_alias,format,style,category,main_deck,extra_deck,
        side_deck,main_count,extra_count,side_count,explanation,source_url,status,is_qa,created_at,updated_at
       FROM decks WHERE id=?`,
    )
    .bind(id)
    .first<DeckRow>();
const requireOwner = async (c: AppContext, id: string) => {
  const token = bearer(c);
  const deck = await getOwnedDeck(c.env.DB, id);
  if (!deck?.edit_token_hash || !sameHash(await sha256(token), deck.edit_token_hash)) {
    throw new ApiError("access_denied", 403);
  }
  return deck;
};
const listEntries = (text: string) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [copies = "", ...name] = line.split("\t");
      return { copies, name: name.join("\t") };
    });
const publicDeckJson = (deck: DeckRow) => ({
  authorAlias: deck.author_alias,
  category: deck.category,
  createdAt: Number(deck.created_at),
  explanation: deck.explanation,
  extraCount: Number(deck.extra_count),
  extraDeck: listEntries(deck.extra_deck)
    .map((entry) => `${entry.copies} ${entry.name}`)
    .join("\n"),
  format: deck.format,
  id: deck.id,
  mainCount: Number(deck.main_count),
  mainDeck: listEntries(deck.main_deck)
    .map((entry) => `${entry.copies} ${entry.name}`)
    .join("\n"),
  sideCount: Number(deck.side_count),
  sideDeck: listEntries(deck.side_deck)
    .map((entry) => `${entry.copies} ${entry.name}`)
    .join("\n"),
  sourceUrl: deck.source_url,
  status: deck.status,
  style: deck.style,
  title: deck.title,
  updatedAt: Number(deck.updated_at),
});

const Layout = ({
  canonical = "/",
  children,
  description,
  noindex = false,
  script,
  title,
}: {
  canonical?: string;
  children: Child;
  description: string;
  noindex?: boolean;
  script?: string;
  title: string;
}) => (
  <html lang="ja">
    <head>
      <meta charset="utf-8" />
      <meta content="width=device-width, initial-scale=1" name="viewport" />
      <meta content={description} name="description" />
      {noindex ? <meta content="noindex,nofollow" name="robots" /> : null}
      <meta content={description} property="og:description" />
      <meta content={`${canonicalOrigin}/og.png`} property="og:image" />
      <meta
        content="デッキ表が三つのトレーから保管棚へ渡されるデッキ渡し"
        property="og:image:alt"
      />
      <meta content="ja_JP" property="og:locale" />
      <meta content={title} property="og:title" />
      <meta content="website" property="og:type" />
      <meta content={`${canonicalOrigin}${canonical}`} property="og:url" />
      <meta content="summary_large_image" name="twitter:card" />
      <link href={`${canonicalOrigin}${canonical}`} rel="canonical" />
      <link href="/favicon.svg" rel="icon" type="image/svg+xml" />
      <link href="/manifest.webmanifest" rel="manifest" />
      <link href="/styles.css?v=20260801" rel="stylesheet" />
      <title>{title}</title>
      {script ? <script defer src={script}></script> : null}
      <script defer src="/common.js?v=20260801"></script>
    </head>
    <body>
      <a class="skip-link" href="#main">
        本文へ
      </a>
      <header class="site-header">
        <a class="brand" href="/" aria-label="デッキ渡し ホーム">
          <span class="brand-mark" aria-hidden="true">
            <i></i>
            <b></b>
          </span>
          <span>デッキ渡し</span>
        </a>
        <nav aria-label="主なページ">
          <a href="/decks">デッキ棚</a>
          <a href="/new">レシピを渡す</a>
          <a href="/guide">使い方</a>
        </nav>
      </header>
      {children}
      <footer>
        <span>デッキ渡し</span>
        <nav aria-label="フッター">
          <a href="/guide">使い方</a>
          <a href="/privacy">プライバシー</a>
          <a href="/healthz">稼働状態</a>
        </nav>
        <small>
          非公式のファン向けサービスです。各ゲームの権利者・公式サービスとは関係ありません。
        </small>
      </footer>
    </body>
  </html>
);

const HandoffBoard = () => (
  <div class="handoff-board" aria-label="メイン、エクストラ、サイドの三つの束を保管棚へ渡す図">
    <div class="deck-tray tray-main">
      <span>MAIN</span>
      <i></i>
      <i></i>
      <i></i>
      <b>40–60</b>
    </div>
    <div class="deck-tray tray-extra">
      <span>EXTRA</span>
      <i></i>
      <i></i>
      <b>0–15</b>
    </div>
    <div class="deck-tray tray-side">
      <span>SIDE</span>
      <i></i>
      <b>0–15</b>
    </div>
    <div class="handoff-rail" aria-hidden="true">
      <i></i>
    </div>
    <div class="archive-drawer">
      <span>OPEN DECK SHELF</span>
      <i></i>
      <i></i>
      <i></i>
    </div>
  </div>
);

const DeckCard = ({ deck }: { deck: DeckRow }) => (
  <article class="deck-card">
    <a href={`/decks/${deck.id}`}>
      <div class="card-topline">
        <span class={`format-chip format-${deck.format}`}>{formatLabels[deck.format]}</span>
        <time datetime={new Date(Number(deck.created_at) * 1000).toISOString()}>
          {new Date(Number(deck.created_at) * 1000).toLocaleDateString("ja-JP", {
            timeZone: "Asia/Tokyo",
          })}
        </time>
      </div>
      <h2>{deck.title}</h2>
      <p class="category-line">
        <b>{deck.category}</b>
        <span>{styleLabels[deck.style]}</span>
      </p>
      <div
        class="mini-trays"
        aria-label={`メイン${deck.main_count}枚、エクストラ${deck.extra_count}枚、サイド${deck.side_count}枚`}
      >
        <span>
          <i></i>MAIN <b>{deck.main_count}</b>
        </span>
        <span>
          <i></i>EXTRA <b>{deck.extra_count}</b>
        </span>
        <span>
          <i></i>SIDE <b>{deck.side_count}</b>
        </span>
      </div>
      <p class="author-line">by {deck.author_alias}</p>
    </a>
  </article>
);

const DeckShelf = ({ decks }: { decks: DeckRow[] }) =>
  decks.length ? (
    <div class="deck-grid">
      {decks.map((deck) => (
        <DeckCard deck={deck} />
      ))}
    </div>
  ) : (
    <div class="empty-shelf">
      <div aria-hidden="true">
        <i></i>
        <i></i>
        <i></i>
      </div>
      <p>この棚はまだ空いています。</p>
      <a class="button primary" href="/new">
        最初のレシピを渡す
      </a>
    </div>
  );

const DeckForm = ({ manage = false }: { manage?: boolean }) => (
  <form class="deck-form" data-mode={manage ? "manage" : "create"} id="deck-form">
    <div class="form-status" id="form-status" role="status"></div>
    <fieldset>
      <legend>札の表</legend>
      <div class="field-pair">
        <label>
          デッキ名
          <input maxlength={60} minlength={3} name="title" required />
        </label>
        <label>
          作者名（ハンドルネーム）
          <input maxlength={24} name="authorAlias" placeholder="名もなき構築者" />
        </label>
      </div>
      <div class="field-grid three">
        <label>
          遊ぶ場所
          <select name="format" required>
            <option value="ocg">OCG</option>
            <option value="master-duel">マスターデュエル</option>
          </select>
        </label>
        <label>
          組み方
          <select name="style" required>
            <option value="theme">テーマで遊ぶ</option>
            <option value="fan">好きで組む</option>
            <option value="competitive">勝ちにいく</option>
            <option value="control">じっくり制御</option>
            <option value="one-turn">一気に展開</option>
          </select>
        </label>
        <label>
          カテゴリ
          <input maxlength={30} name="category" placeholder="例：水属性" required />
        </label>
      </div>
    </fieldset>
    <fieldset>
      <legend>三つの束</legend>
      <p class="field-help">
        1行を「枚数 カード名」で入力します。例：<code>3 カード名</code>
      </p>
      <div class="list-fields">
        <label class="main-list">
          <span>
            MAIN <b id="main-count">0</b> / 40–60
          </span>
          <textarea
            maxlength={6000}
            name="mainDeck"
            required
            rows={14}
            spellcheck={false}
          ></textarea>
        </label>
        <label>
          <span>
            EXTRA <b id="extra-count">0</b> / 0–15
          </span>
          <textarea maxlength={1800} name="extraDeck" rows={8} spellcheck={false}></textarea>
        </label>
        <label>
          <span>
            SIDE <b id="side-count">0</b> / 0–15
          </span>
          <textarea maxlength={1800} name="sideDeck" rows={8} spellcheck={false}></textarea>
        </label>
      </div>
    </fieldset>
    <fieldset>
      <legend>回し方のメモ</legend>
      <label>
        構築の狙い・動かし方
        <textarea maxlength={1600} minlength={20} name="explanation" required rows={8}></textarea>
        <small>
          <span id="explanation-count">0</span> / 1600
        </small>
      </label>
      <label>
        元の自分のデッキURL（任意）
        <input
          maxlength={120}
          name="sourceUrl"
          placeholder="https://yugioh-list.com/decks/dtl/…"
          type="url"
        />
        <small>yugioh-list.com のデッキ詳細URLだけを受け付けます。内容は自動取得しません。</small>
      </label>
    </fieldset>
    {!manage ? (
      <label class="attestation">
        <input name="attested" required type="checkbox" />
        このデッキ表と解説は自分で作成し、公開する権利があります。ほかの人の投稿をコピーしていません。
      </label>
    ) : null}
    <label class="honeypot" aria-hidden="true">
      Webサイト
      <input autocomplete="off" name="website" tabindex={-1} />
    </label>
    <div class="form-actions">
      <button class="button primary" type="submit">
        {manage ? "変更を保存" : "このレシピを渡す"}
      </button>
      {manage ? (
        <button class="button danger" id="delete-deck" type="button">
          デッキを削除
        </button>
      ) : null}
    </div>
  </form>
);

const DeckColumns = ({ deck }: { deck: DeckRow }) => (
  <div class="deck-columns">
    {(
      [
        ["MAIN", deck.main_count, deck.main_deck],
        ["EXTRA", deck.extra_count, deck.extra_deck],
        ["SIDE", deck.side_count, deck.side_deck],
      ] as const
    ).map(([label, count, text]) => (
      <section class={`deck-list deck-list-${label.toLowerCase()}`}>
        <header>
          <span>{label}</span>
          <b>{count}</b>
        </header>
        {text ? (
          <ol>
            {listEntries(text).map((entry) => (
              <li>
                <b>{entry.copies}</b>
                <span>{entry.name}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p class="no-cards">なし</p>
        )}
      </section>
    ))}
  </div>
);

app.use("*", requestId());
app.use("*", async (c, next) => {
  await next();
  c.header(
    "Content-Security-Policy",
    "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self'; upgrade-insecure-requests",
  );
  c.header("Cross-Origin-Opener-Policy", "same-origin");
  c.header("Cross-Origin-Resource-Policy", "same-origin");
  c.header("Permissions-Policy", "camera=(), geolocation=(), microphone=(), payment=()");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
});
app.use(
  "*",
  jsxRenderer(({ children }) => <>{children}</>),
);

app.get("/", async (c) => {
  const result = await c.env.DB.prepare(
    `SELECT id,title,author_alias,format,style,category,main_count,extra_count,side_count,
      created_at,updated_at,source_url,explanation,main_deck,extra_deck,side_deck,status,is_qa
     FROM decks WHERE status='active' AND is_qa=0 ORDER BY created_at DESC LIMIT 6`,
  ).all<DeckRow>();
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    applicationCategory: "UtilitiesApplication",
    description: "自分のデッキレシピを、画像なしで保全・共有する公開デッキ棚。",
    isAccessibleForFree: true,
    name: "デッキ渡し",
    operatingSystem: "Any",
    url: `${canonicalOrigin}/`,
  };
  c.header("Cache-Control", "public, max-age=60, s-maxage=120");
  return c.html(
    <Layout
      description="自分のデッキレシピを、カード画像なしで保全・共有する公開デッキ棚。"
      title="デッキ渡し｜レシピを、次の卓へ。"
    >
      <main id="main">
        <section class="hero">
          <div class="hero-copy">
            <p class="eyebrow">OPEN DECK SHELF</p>
            <h1>レシピを、次の卓へ。</h1>
            <p>メイン、エクストラ、サイド。自分の構築と回し方を、軽い公開札にして残せます。</p>
            <div class="hero-actions">
              <a class="button primary" href="/new">
                レシピを渡す
              </a>
              <a class="button secondary" href="/decks">
                デッキを探す
              </a>
            </div>
            <ul class="promise-row">
              <li>カード画像なし</li>
              <li>登録なし</li>
              <li>管理鍵で編集・削除</li>
            </ul>
          </div>
          <HandoffBoard />
        </section>
        <section class="how-strip" aria-label="使い方">
          <article>
            <span>1</span>
            <b>三つの束を記す</b>
            <p>カード名と枚数を行ごとに。</p>
          </article>
          <i aria-hidden="true"></i>
          <article>
            <span>2</span>
            <b>回し方を添える</b>
            <p>狙いと動きを自分の言葉で。</p>
          </article>
          <i aria-hidden="true"></i>
          <article>
            <span>3</span>
            <b>公開札を渡す</b>
            <p>URLを共有し、反応を受け取る。</p>
          </article>
        </section>
        <section class="latest-section">
          <div class="section-heading">
            <div>
              <p class="eyebrow">LATEST DECKS</p>
              <h2>新しく届いたレシピ</h2>
            </div>
            <a href="/decks">棚をすべて見る →</a>
          </div>
          <DeckShelf decks={result.results} />
        </section>
      </main>
      <script type="application/ld+json">{JSON.stringify(jsonLd)}</script>
    </Layout>,
  );
});

app.get("/decks", async (c) => {
  const query = cleanSingle(c.req.query("q"), 60);
  const format = cleanSingle(c.req.query("format"), 20);
  const style = cleanSingle(c.req.query("style"), 20);
  const clauses = ["status='active'", "is_qa=0"];
  const values: string[] = [];
  if (formats.has(format as DeckFormat)) {
    clauses.push("format=?");
    values.push(format);
  }
  if (styles.has(style as DeckStyle)) {
    clauses.push("style=?");
    values.push(style);
  }
  if (query) {
    clauses.push(
      "(title LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' OR main_deck LIKE ? ESCAPE '\\')",
    );
    const escaped = `%${query.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    values.push(escaped, escaped, escaped);
  }
  const result = await c.env.DB.prepare(
    `SELECT id,title,author_alias,format,style,category,main_count,extra_count,side_count,
      created_at,updated_at,source_url,explanation,main_deck,extra_deck,side_deck,status,is_qa
     FROM decks WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT 60`,
  )
    .bind(...values)
    .all<DeckRow>();
  c.header("Cache-Control", "public, max-age=30");
  return c.html(
    <Layout
      canonical="/decks"
      description="公開されたデッキレシピを、遊ぶ場所、組み方、カテゴリ、カード名から探せます。"
      script="/shelf.js?v=20260801"
      title="デッキ棚｜デッキ渡し"
    >
      <main class="shelf-page" id="main">
        <section class="shelf-intro">
          <div>
            <p class="eyebrow">DECK SHELF</p>
            <h1>構築から、次の一手を探す</h1>
          </div>
          <div class="shelf-cabinet" aria-hidden="true">
            <i></i>
            <i></i>
            <i></i>
          </div>
        </section>
        <form action="/decks" class="filter-panel" method="get">
          <label class="search-field">
            デッキ名・カテゴリ・カード名
            <input name="q" value={query} />
          </label>
          <label>
            遊ぶ場所
            <select name="format">
              <option value="">すべて</option>
              <option selected={format === "ocg"} value="ocg">
                OCG
              </option>
              <option selected={format === "master-duel"} value="master-duel">
                マスターデュエル
              </option>
            </select>
          </label>
          <label>
            組み方
            <select name="style">
              <option value="">すべて</option>
              {Object.entries(styleLabels).map(([value, label]) => (
                <option selected={style === value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button class="button primary" type="submit">
            棚を絞る
          </button>
          {query || format || style ? (
            <a class="clear-link" href="/decks">
              条件を外す
            </a>
          ) : null}
        </form>
        <div class="result-heading">
          <p>
            <b>{result.results.length}</b>件の公開レシピ
          </p>
          <a class="button secondary compact" href="/new">
            自分のレシピを渡す
          </a>
        </div>
        <DeckShelf decks={result.results} />
      </main>
    </Layout>,
  );
});

app.get("/new", (c) => {
  c.header("Cache-Control", "no-store");
  return c.html(
    <Layout
      canonical="/new"
      description="メイン、エクストラ、サイドのデッキ表と回し方を記して公開します。"
      script="/deck-form.js?v=20260801"
      title="レシピを渡す｜デッキ渡し"
    >
      <main class="form-page" id="main">
        <header class="form-hero">
          <div>
            <p class="eyebrow">PASS A RECIPE</p>
            <h1>三つの束と、回し方を記す</h1>
            <p>カード画像は不要です。自分で作ったデッキ表と解説だけを公開してください。</p>
          </div>
          <div class="form-deck-symbol" aria-hidden="true">
            <i></i>
            <i></i>
            <i></i>
            <b>→</b>
          </div>
        </header>
        <DeckForm />
      </main>
    </Layout>,
  );
});

app.get("/decks/:id", async (c) => {
  const id = c.req.param("id");
  if (!idPattern.test(id)) return c.notFound();
  const deck = await getDeck(c.env.DB, id, isQa(c));
  if (!deck) return c.notFound();
  const counts = await c.env.DB.prepare(
    `SELECT kind,COUNT(*) AS total FROM reactions WHERE deck_id=? AND is_qa=0 GROUP BY kind`,
  )
    .bind(id)
    .all<{ kind: ReactionKind; total: number }>();
  const reactionCounts = new Map(counts.results.map((row) => [row.kind, Number(row.total)]));
  c.header("Cache-Control", "public, max-age=30");
  return c.html(
    <Layout
      canonical={`/decks/${id}`}
      description={`${deck.category}「${deck.title}」のデッキ表と回し方。`}
      script="/deck-detail.js?v=20260801"
      title={`${deck.title}｜デッキ渡し`}
    >
      <main class="detail-page" data-deck-id={id} id="main">
        <header class="detail-header">
          <div>
            <div class="card-topline">
              <span class={`format-chip format-${deck.format}`}>{formatLabels[deck.format]}</span>
              <span>{styleLabels[deck.style]}</span>
            </div>
            <h1>{deck.title}</h1>
            <p class="detail-meta">
              <b>{deck.category}</b>
              <span>by {deck.author_alias}</span>
              <time>
                {new Date(Number(deck.created_at) * 1000).toLocaleDateString("ja-JP", {
                  timeZone: "Asia/Tokyo",
                })}
              </time>
            </p>
          </div>
          <div class="detail-stack" aria-hidden="true">
            <i></i>
            <i></i>
            <i></i>
            <span>OPEN RECIPE</span>
          </div>
        </header>
        <DeckColumns deck={deck} />
        <section class="explanation-card">
          <header>
            <span>PLAY NOTE</span>
            <b>回し方</b>
          </header>
          {deck.explanation
            .split("\n")
            .map((paragraph) => (paragraph ? <p>{paragraph}</p> : <br />))}
        </section>
        <div class="detail-actions">
          <button class="button primary" id="copy-list" type="button">
            デッキ表をコピー
          </button>
          {deck.source_url ? (
            <a
              class="button secondary"
              data-source-link
              href={deck.source_url}
              rel="nofollow noopener noreferrer"
              target="_blank"
            >
              元の自分の投稿を見る ↗
            </a>
          ) : null}
        </div>
        <section class="reaction-panel">
          <div>
            <p class="eyebrow">REACTION TOKENS</p>
            <h2>ひとつ、札を添える</h2>
          </div>
          <div class="reaction-buttons">
            {Object.entries(reactionLabels).map(([kind, item]) => (
              <button data-reaction={kind} type="button">
                <i>{item.icon}</i>
                <span>{item.label}</span>
                <b>{reactionCounts.get(kind as ReactionKind) ?? 0}</b>
              </button>
            ))}
          </div>
          <p class="reaction-status" id="reaction-status" role="status"></p>
        </section>
        <details class="report-panel">
          <summary>この公開札を報告する</summary>
          <form id="report-form">
            <label>
              <input name="reason" type="radio" value="copied" required />
              他人の投稿をコピーしている
            </label>
            <label>
              <input name="reason" type="radio" value="personal" />
              個人情報・連絡先がある
            </label>
            <label>
              <input name="reason" type="radio" value="spam" />
              宣伝・迷惑投稿
            </label>
            <label>
              <input name="reason" type="radio" value="unsafe" />
              そのほか安全上の問題
            </label>
            <button class="button secondary compact" type="submit">
              報告する
            </button>
            <p id="report-status" role="status"></p>
          </form>
        </details>
      </main>
    </Layout>,
  );
});

app.get("/decks/:id/manage", (c) => {
  const id = c.req.param("id");
  if (!idPattern.test(id)) return c.notFound();
  c.header("Cache-Control", "no-store");
  return c.html(
    <Layout
      canonical={`/decks/${id}/manage`}
      description="管理鍵を使ってデッキを編集または削除します。"
      noindex
      script="/deck-manage.js?v=20260801"
      title="公開札を管理｜デッキ渡し"
    >
      <main class="form-page" data-deck-id={id} id="main">
        <header class="form-hero compact-hero">
          <div>
            <p class="eyebrow">MANAGE RECIPE</p>
            <h1>公開札を整える</h1>
            <p>この端末の管理鍵で、内容の変更と削除ができます。</p>
          </div>
        </header>
        <DeckForm manage />
      </main>
    </Layout>,
  );
});

app.get("/guide", (c) =>
  c.html(
    <Layout
      canonical="/guide"
      description="デッキ渡しの投稿形式、管理鍵、権利と安全のルールを説明します。"
      title="使い方｜デッキ渡し"
    >
      <main class="text-page" id="main">
        <header>
          <p class="eyebrow">GUIDE</p>
          <h1>自分のレシピだけを、軽く渡す</h1>
        </header>
        <section>
          <h2>入力するもの</h2>
          <div class="guide-diagram">
            <div>
              <b>MAIN</b>
              <span>40–60</span>
            </div>
            <i>＋</i>
            <div>
              <b>EXTRA</b>
              <span>0–15</span>
            </div>
            <i>＋</i>
            <div>
              <b>SIDE</b>
              <span>0–15</span>
            </div>
            <i>→</i>
            <div class="note">
              <b>PLAY NOTE</b>
              <span>20–1600字</span>
            </div>
          </div>
          <p>
            各行は「枚数
            カード名」の順で入力します。カード名は確認用の文字として保存し、カード画像・効果文・公式データは複製しません。
          </p>
        </section>
        <section>
          <h2>残せるのは自分の構築</h2>
          <p>
            投稿できるのは、自分で作ったデッキ表と自分で書いた解説だけです。他人の投稿やコメントをコピーしないでください。元の自分の投稿がある場合は、対応する
            yugioh-list.com のURLを添えられます。
          </p>
        </section>
        <section>
          <h2>管理鍵</h2>
          <p>
            公開後に表示される管理URLを保存してください。鍵はURLの <code>#</code>{" "}
            より後ろにあり、サーバーへそのまま保存されません。紛失すると編集・削除できません。
          </p>
        </section>
        <section>
          <h2>公開反応と報告</h2>
          <p>
            閲覧者は「参考になった」「回してみたい」「好きな構築」の三つだけを送れます。自由コメントはありません。異なる3人から権利・安全報告を受けた札は自動で非表示になります。
          </p>
        </section>
        <aside>
          <b>非公式サービスです</b>
          <p>
            遊戯王OCG、マスターデュエルその他の権利者・公式サービスとは関係ありません。実際に使用できるカードや制限は、各公式情報を確認してください。
          </p>
        </aside>
      </main>
    </Layout>,
  ),
);

app.get("/privacy", (c) =>
  c.html(
    <Layout
      canonical="/privacy"
      description="デッキ渡しが保存する公開情報と匿名利用記録を説明します。"
      title="プライバシー｜デッキ渡し"
    >
      <main class="text-page" id="main">
        <header>
          <p class="eyebrow">PRIVACY</p>
          <h1>公開するものを、最小限に</h1>
        </header>
        <section>
          <h2>公開される情報</h2>
          <p>
            デッキ名、作者用ハンドルネーム、形式、組み方、カテゴリ、カード名と枚数、解説、任意の元投稿URL、作成日、反応数を公開します。氏名、メール、電話、住所、SNS連絡先は入力しないでください。
          </p>
        </section>
        <section>
          <h2>保存する運用情報</h2>
          <p>
            管理鍵のSHA-256ハッシュ、ブラウザで作る匿名IDのハッシュ、投稿・反応・報告・利用イベントをD1へ保存します。IPアドレス、User-Agent、Cookie、位置情報、画像は保存しません。匿名利用イベントは45日で削除します。
          </p>
        </section>
        <section>
          <h2>端末に残るもの</h2>
          <p>
            匿名IDと、自分が作ったデッキの管理URLをブラウザ内に保存します。管理鍵はURL
            fragmentに置かれ、通常のHTTPリクエストやRefererには含まれません。
          </p>
        </section>
        <section>
          <h2>削除</h2>
          <p>
            管理URLからデッキを削除すると、関連する反応と報告も削除されます。管理鍵を紛失した場合はGitHub
            Issueへ公開情報だけを添えて相談してください。秘密の管理URLは貼らないでください。
          </p>
        </section>
      </main>
    </Layout>,
  ),
);

app.get("/healthz", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT COUNT(*) AS decks FROM decks WHERE status='active' AND is_qa=0",
  ).first<{ decks: number }>();
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, decks: Number(row?.decks ?? 0) });
});

app.get("/sitemap.xml", async (c) => {
  const rows = await c.env.DB.prepare(
    "SELECT id FROM decks WHERE status='active' AND is_qa=0 ORDER BY created_at DESC LIMIT 5000",
  ).all<{ id: string }>();
  const paths = [
    "/",
    "/decks",
    "/new",
    "/guide",
    "/privacy",
    ...rows.results.map((row) => `/decks/${row.id}`),
  ];
  c.header("Cache-Control", "public, max-age=300");
  c.header("Content-Type", "application/xml; charset=UTF-8");
  return c.body(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((path) => `  <url><loc>${canonicalOrigin}${path}</loc></url>`).join("\n")}\n</urlset>`,
  );
});

const withApi = async (c: AppContext, action: () => Promise<Response>) => {
  try {
    enforceBoundary(c);
    return await action();
  } catch (error) {
    if (error instanceof ApiError) return c.json({ error: error.code }, error.status);
    return c.json({ error: "request_failed" }, 400);
  }
};

app.post("/api/decks", (c) =>
  withApi(c, async () => {
    const input = await parseJson(c);
    if (
      !exactObject(input, [
        "attested",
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
        "website",
      ])
    )
      throw new ApiError("invalid_deck", 400);
    const raw = input as Record<string, unknown>;
    if (raw.attested !== true || raw.website !== "") throw new ApiError("invalid_deck", 400);
    const deck = parseDeckInput(
      Object.fromEntries(
        Object.entries(raw).filter(([key]) => !["attested", "website"].includes(key)),
      ),
    );
    const creatorHash = await sessionHash(c);
    const recent = await c.env.DB.prepare(
      "SELECT COUNT(*) AS total FROM decks WHERE creator_session_hash=? AND created_at > unixepoch()-86400",
    )
      .bind(creatorHash)
      .first<{ total: number }>();
    if (Number(recent?.total ?? 0) >= 3) throw new ApiError("daily_limit", 429);
    const id = randomHex(16);
    const editToken = randomHex(32);
    await c.env.DB.prepare(
      `INSERT INTO decks(id,edit_token_hash,creator_session_hash,title,author_alias,format,style,category,
      main_deck,extra_deck,side_deck,main_count,extra_count,side_count,explanation,source_url,is_qa)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
      .bind(
        id,
        await sha256(editToken),
        creatorHash,
        deck.title,
        deck.authorAlias,
        deck.format,
        deck.style,
        deck.category,
        deck.mainDeck,
        deck.extraDeck,
        deck.sideDeck,
        deck.mainCount,
        deck.extraCount,
        deck.sideCount,
        deck.explanation,
        deck.sourceUrl,
        isQa(c) ? 1 : 0,
      )
      .run();
    return c.json(
      {
        editToken,
        id,
        manageUrl: `/decks/${id}/manage#key=${editToken}`,
        ok: true,
        publicUrl: `/decks/${id}`,
      },
      201,
    );
  }),
);

app.get("/api/decks/:id/manage", (c) =>
  withApi(c, async () => {
    const id = c.req.param("id");
    if (!idPattern.test(id)) throw new ApiError("not_found", 404);
    const deck = await requireOwner(c, id);
    c.header("Cache-Control", "no-store");
    return c.json({ deck: publicDeckJson(deck), ok: true });
  }),
);

app.put("/api/decks/:id", (c) =>
  withApi(c, async () => {
    const id = c.req.param("id");
    if (!idPattern.test(id)) throw new ApiError("not_found", 404);
    await requireOwner(c, id);
    const deck = parseDeckInput(await parseJson(c));
    await c.env.DB.prepare(
      `UPDATE decks SET title=?,author_alias=?,format=?,style=?,category=?,main_deck=?,extra_deck=?,side_deck=?,
      main_count=?,extra_count=?,side_count=?,explanation=?,source_url=?,status='active',updated_at=unixepoch() WHERE id=?`,
    )
      .bind(
        deck.title,
        deck.authorAlias,
        deck.format,
        deck.style,
        deck.category,
        deck.mainDeck,
        deck.extraDeck,
        deck.sideDeck,
        deck.mainCount,
        deck.extraCount,
        deck.sideCount,
        deck.explanation,
        deck.sourceUrl,
        id,
      )
      .run();
    return c.json({ ok: true, publicUrl: `/decks/${id}` });
  }),
);

app.delete("/api/decks/:id", (c) =>
  withApi(c, async () => {
    const id = c.req.param("id");
    if (!idPattern.test(id)) throw new ApiError("not_found", 404);
    await requireOwner(c, id);
    await c.env.DB.prepare("DELETE FROM decks WHERE id=?").bind(id).run();
    return c.json({ ok: true });
  }),
);

app.post("/api/decks/:id/reactions", (c) =>
  withApi(c, async () => {
    const id = c.req.param("id");
    if (!idPattern.test(id) || !(await getDeck(c.env.DB, id, isQa(c))))
      throw new ApiError("not_found", 404);
    const input = await parseJson(c, 500);
    if (!exactObject(input, ["kind"])) throw new ApiError("invalid_reaction", 400);
    const kind = (input as { kind: unknown }).kind;
    if (typeof kind !== "string" || !reactions.has(kind as ReactionKind))
      throw new ApiError("invalid_reaction", 400);
    await c.env.DB.prepare(
      "INSERT OR IGNORE INTO reactions(deck_id,session_hash,kind,is_qa) VALUES(?,?,?,?)",
    )
      .bind(id, await sessionHash(c), kind, isQa(c) ? 1 : 0)
      .run();
    const row = await c.env.DB.prepare(
      "SELECT COUNT(*) AS total FROM reactions WHERE deck_id=? AND kind=? AND is_qa=0",
    )
      .bind(id, kind)
      .first<{ total: number }>();
    return c.json({ ok: true, total: Number(row?.total ?? 0) });
  }),
);

app.post("/api/decks/:id/reports", (c) =>
  withApi(c, async () => {
    const id = c.req.param("id");
    if (!idPattern.test(id) || !(await getDeck(c.env.DB, id, isQa(c))))
      throw new ApiError("not_found", 404);
    const input = await parseJson(c, 500);
    if (!exactObject(input, ["reason"])) throw new ApiError("invalid_report", 400);
    const reason = (input as { reason: unknown }).reason;
    if (typeof reason !== "string" || !reportReasons.has(reason))
      throw new ApiError("invalid_report", 400);
    const qa = isQa(c) ? 1 : 0;
    await c.env.DB.prepare(
      "INSERT OR IGNORE INTO reports(deck_id,reporter_hash,reason,is_qa) VALUES(?,?,?,?)",
    )
      .bind(id, await sessionHash(c), reason, qa)
      .run();
    if (!qa) {
      const count = await c.env.DB.prepare(
        "SELECT COUNT(*) AS total FROM reports WHERE deck_id=? AND is_qa=0",
      )
        .bind(id)
        .first<{ total: number }>();
      if (Number(count?.total ?? 0) >= 3)
        await c.env.DB.prepare("UPDATE decks SET status='hidden',updated_at=unixepoch() WHERE id=?")
          .bind(id)
          .run();
    }
    return c.json({ ok: true }, 202);
  }),
);

app.post("/api/events", (c) =>
  withApi(c, async () => {
    const input = await parseJson(c, 600);
    if (!exactObject(input, ["deckId", "name"])) throw new ApiError("invalid_event", 400);
    const { deckId, name } = input as { deckId: unknown; name: unknown };
    if (
      typeof name !== "string" ||
      !eventNames.has(name) ||
      typeof deckId !== "string" ||
      (deckId !== "" && !idPattern.test(deckId))
    )
      throw new ApiError("invalid_event", 400);
    await c.env.DB.prepare(
      "INSERT INTO product_events(name,session_hash,deck_id,day,is_qa) VALUES(?,?,?,?,?)",
    )
      .bind(name, await sessionHash(c), deckId || null, jstDay(), isQa(c) ? 1 : 0)
      .run();
    return c.json({ ok: true }, 202);
  }),
);

app.notFound((c) => {
  if (c.req.path.startsWith("/api/")) return c.json({ error: "not_found" }, 404);
  c.status(404);
  return c.html(
    <Layout
      canonical={c.req.path}
      description="指定された公開札は見つかりません。"
      noindex
      title="見つかりません｜デッキ渡し"
    >
      <main class="not-found" id="main">
        <div class="fallen-cards" aria-hidden="true">
          <i></i>
          <i></i>
          <i></i>
        </div>
        <p class="eyebrow">EMPTY SLOT</p>
        <h1>その札は、棚から外れています</h1>
        <p>作者が削除したか、安全確認のため非表示になった可能性があります。</p>
        <a class="button primary" href="/decks">
          ほかのデッキを見る
        </a>
      </main>
    </Layout>,
  );
});

export const scheduled = async (_controller: ScheduledController, env: Bindings) => {
  await env.DB.prepare(
    "DELETE FROM product_events WHERE created_at < unixepoch() - (45 * 86400)",
  ).run();
};

export { app };
export default { fetch: app.fetch, scheduled };
