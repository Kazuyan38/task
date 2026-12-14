# task

期限を忘れず、先延ばしを防ぐ ToDo・スケジュール・支出期限アプリ（iPhone 向け PWA）。
設計書: Google ドキュメント「完了型todo兼スケジュールアプリ」。

- 公開 URL: https://kazuyan38.github.io/task/
- リポジトリ: https://github.com/Kazuyan38/task

## 構成

| 部分 | 場所 | 役割 |
|---|---|---|
| アプリ本体 | `index.html` `logic.js` `sw.js` `manifest.webmanifest` アイコン | 画面。データは端末に保存し、オンライン時に Supabase と同期（オフラインでも全操作可） |
| DB | Supabase プロジェクト `task`（`ltnjzeirssmjtxoyusqt`、東京） | `items`（タスクと支出）/ `push_subs`（通知の宛先）/ `app_config`（サーバー内部用） |
| 通知 | Edge Function `notify` + pg_cron（毎時） | 日本時間 7 時台に「今日のまとめ」、保留 3 日で通知 |
| MCP | Edge Function `mcp` | AI エージェントからタスク・支出を読み書き |
| 秘密値 | `.secrets.json`（git 管理外） | VAPID 鍵・MCP トークン |

## 初回セットアップ（Supabase ダッシュボードで 1 回だけ）

1. **ログイン用ユーザーを作る**: Authentication → Users → Add user → Create new user
   - Email: `好きなユーザーネーム@task.app`（アプリではユーザーネーム部分だけ入力すればよい）
   - Password: 好きなもの / **Auto Confirm User にチェック**
2. **新規登録を閉じる**: Authentication → Sign In / Providers → 「Allow new users to sign up」をオフ
3. **シークレットを登録**: Edge Functions → Secrets に次の 3 つを追加（値は `.secrets.json` の同名キー）
   - `VAPID_PUBLIC` ← `vapid_public`
   - `VAPID_PRIVATE` ← `vapid_private`
   - `MCP_TOKEN` ← `mcp_token`

## iPhone で使う

1. https://kazuyan38.github.io/task/ を Safari で開く → 共有ボタン →「ホーム画面に追加」
2. ホーム画面の task を開いてログイン
3. 右上の丸ボタン（設定）→「毎朝7時の通知をオンにする」→ 許可 →「テスト通知を送る」で届くか確認

iPhone の Web 通知はホーム画面に追加したアプリからしか届かない（iOS 16.4 以降）。

## MCP（AI エージェントから使う）

- URL: `https://ltnjzeirssmjtxoyusqt.supabase.co/functions/v1/mcp`
- 認証: ヘッダー `Authorization: Bearer <MCP_TOKEN>`。ヘッダーを設定できないクライアントは URL 末尾に `?key=<MCP_TOKEN>`
- 方式: Streamable HTTP（JSON 応答）
- ツール: `get_overview` `list_items` `add_task` `update_item` `complete_task` `hold_task` `reschedule` `delete_item` `restore_item` `add_expense` `pay_expense` `move_task`（並べ替え） `suggest_day`

Claude Code に登録する例:

```
claude mcp add --transport http task https://ltnjzeirssmjtxoyusqt.supabase.co/functions/v1/mcp --header "Authorization: Bearer <MCP_TOKEN>"
```

## 開発

- ロジックのテスト: `node --test tests/logic.test.js`
- ローカル表示: `python -m http.server 8931` → http://localhost:8931/
- アイコン再生成: `python tools/make_icons.py .`
- Edge Function の正本は `supabase/functions/*/index.ts`、DB は `supabase/migrations/*.sql`
- `sw.js` の `CACHE` 名を上げると、端末のキャッシュが更新される

## 設計書から補った既定値

- 「予定の数」= その日に入っている未完了の項目数（取り組む日があればその日、無ければ期限日）
- 期限なしで自動配置したタスクが、取り組む日を過ぎても未完了なら、リスケ画面に出さず黙って配置し直す
- 定期支出の間隔は「毎月 / 毎年 / N 日ごと」から選ぶ。支出画面の期間は月単位（‹ › で移動）
- 完了履歴は ToDo 上部のプルダウンに「完了履歴」として置いた
