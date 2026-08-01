# デッキ渡し

自分のカードゲーム用デッキレシピを、カード画像なしで保全・共有する公開デッキ棚です。

- 本番: https://deck-watashi.yhay81.com
- 実装: Cloudflare Workers / D1、Hono / Hono JSX、Vite+、TypeScript
- 認証: アカウントではなく、デッキごとの高エントロピー管理鍵

## 開発

```powershell
npm install
npx wrangler d1 migrations apply deck-watashi --local
npm test
npm run dev
```

## 公開境界

カード画像、公式ロゴ、ユーザー画像、コメント、連絡先、チャット、決済を扱いません。投稿者本人が権利を持つデッキ表と解説だけを再投稿し、閲覧者の反応は3種類の構造化ボタンに限定します。
