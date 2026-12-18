# 38R AI運営パートナー 仕様・実装計画

## 1. 目的

38R星陵祭準備サイトに、クラス全体の準備状況を理解し、情報を整理・分析して、次に取るべき行動を提案するAI運営パートナーを追加する。

単なる質問応答ではなく、既存のタスク・予定・お知らせ・台本・会計・提出物などを、利用者本人の権限の範囲で横断的に参照できることを目指す。

AIモデル自身に業務データの直接変更権限は与えない。初期段階では読み取り分析を中心とし、唯一の書き込み操作として、利用者が内容を確認・承認したタスク進捗変更だけをWorkerの固定API経由で実行する。

## 2. 開発方針

- 既存のNuxtアプリとCloudflare Workerを拡張する。
- 認証は既存のHttpOnly Cookieセッションを再利用する。
- 権限判定は `worker/src/lib/authz.ts` の `requireAuth` / `hasPermission` を利用する。
- D1を会話履歴の保存先とし、既存の業務データを複製しない。
- AIモデルにはCloudflare Workers AIを利用する。
- モデルへの入力は、利用者が閲覧可能なデータだけに限定する。
- AIからD1へ直接SQLを実行させない。初期MVPでは、Workerが権限を確認したうえで固定の読み取り専用データを収集し、モデルへコンテキストとして渡す。モデル主導のFunction callingは、初期版の安全性・精度を確認した後に追加する。
- AIの回答には、参照した情報の種類・対象・更新時刻などの根拠を含める。
- AIモデルからの直接変更、承認なしの変更、自由形式の作成・更新・削除は行わない。
- 有料プランへの自動変更、従量課金への自動移行、別プロバイダーへの自動フォールバックは行わない。

## 3. モデルと費用

### 第一候補

`@cf/zai-org/glm-4.7-flash`

採用理由:
- 日本語を含む多言語対話に対応する。
- Function callingと複数ターンのTool callingに対応する。
- Cloudflare Workers AI上で動作し、Workerの既存AI binding `env.AI` を利用できる。
- 2026-07-28時点のCloudflare公式告知では、Workers Freeで利用可能なモデルとして明記されている。

公式資料:
- モデル仕様: https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/
- Function calling: https://developers.cloudflare.com/workers-ai/features/function-calling/
- 無料枠・料金: https://developers.cloudflare.com/workers-ai/platform/pricing/
- 無料枠対象モデルの告知: https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/

### 無料枠の扱い

Cloudflare Workers AIにはアカウント合計で1日10,000 Neuronsの無料割当がある。日次上限を超えた場合、Workers Freeでは推論が失敗する。Workers Paidでは無料割当を超えた分が課金対象となる。既存のAI SearchやOCRなど、同じCloudflareアカウントで動く他のWorkers AI利用もこの割当を共有する。

したがって、次の制御を実装する。
- Workers Freeのまま運用する。
- 課金プランへの変更を前提にしない。
- 利用回数とトークン使用量を記録する。
- 会話履歴を必要最小限だけモデルに渡す。
- 1回の入力文字数・履歴件数・出力長に上限を設ける。
- アプリ側でも利用者ごとにUTC日付単位で1日5回、クラス全体で1日50回の上限を設ける。日本時間では午前9時に日次枠がリセットされる。
- この回数上限は利用集中を抑えるためのもので、10,000 Neuronsの無料枠内に収まることを保証するものではない。
- 無料枠超過やモデル利用不可時は、エラーを表示して停止する。
- 自動的に有料モデルや外部APIへ切り替えない。
- 実際のNeurons消費量は試験運用で計測し、利用上限を調整する。
- Workers Paidでは無料割当を超えた利用が課金される可能性がある。追加料金ゼロを保証するには、Workers Freeで運用し、無料枠超過時に推論が失敗することを前提とする。アカウントのプラン確認前に本番で有効化しない。

「完全無料・無制限」ではない。無料枠の範囲内で使う設計とする。

## 4. アーキテクチャ

```text
Nuxt Web UI
  └─ POST /api/ai/chat
       └─ Cloudflare Worker
            ├─ 既存セッション認証
            ├─ 会話所有者チェック
            ├─ 日次利用上限チェック
            ├─ 会話履歴の取得
            ├─ 利用者権限の確認
            ├─ 固定の読み取り専用データ収集
            │    ├─ タスク一覧・進捗
            │    ├─ 予定一覧
            │    └─ お知らせ
            ├─ Workers AI (env.AI)
            ├─ 回答・参照根拠の保存
            └─ D1
                 ├─ ai_conversations
                 ├─ ai_messages
                 └─ ai_usage_daily
```

既存の `worker/src/index.ts` にあるルーティングとCORS処理を利用する。新しいAPIは `/api/ai/chat` とする。

## 5. 初期API仕様

### POST /api/ai/chat

リクエスト:

```json
{
  "conversation_id": null,
  "message": "今の準備状況と、優先して進めるべきことを教えて"
}
```

レスポンス案:

```json
{
  "conversation_id": "uuid",
  "message": {
    "id": "uuid",
    "role": "assistant",
    "content": "回答本文",
    "created_at": "ISO-8601"
  },
  "sources": [
    {
      "type": "tasks",
      "label": "タスク一覧",
      "updated_at": "ISO-8601"
    }
  ],
  "usage": {
    "model": "@cf/zai-org/glm-4.7-flash"
  }
}
```

仕様:
- POST以外は405。
- 未ログインは401。
- 他人のconversation_idは404として扱う。
- messageは空文字不可、最大文字数を設定する。
- 会話履歴は直近の一定件数に制限する。
- Tool呼び出しはWorker側のallowlistに一致するものだけ実行する。
- Tool引数はサーバー側で再検証する。
- モデルのTool呼び出し結果をそのまま信頼しない。
- エラー応答に内部例外、SQL、Cookie、セッションID、秘密情報を含めない。

## 6. 権限とデータ範囲

Toolごとに既存の権限キーを再確認し、呼び出し直前に `hasPermission` で判定する。

候補:
- タスク: `tasks.view`
- 予定: `schedule.view`
- お知らせ: `news.view`
- 台本: 実際の台本閲覧権限キーをコードから確認して設定する。
- 会計: 実際の会計閲覧権限キーをコードから確認して設定する。

権限がないToolはモデルに提示しない。Tool実行時にも再度権限を確認する。クライアントから渡されたuser_idを認可判断に使わず、必ずセッション利用者を使う。

全体の進捗分析は、必要な個別権限をすべて満たす場合だけ実行する。閲覧権限のない会計情報や個人情報を、集計値に変換して迂回表示することも禁止する。

## 7. D1テーブル案

### ai_conversations
- id TEXT PRIMARY KEY
- user_id TEXT NOT NULL
- title TEXT
- created_at TEXT NOT NULL
- updated_at TEXT NOT NULL

### ai_messages
- id TEXT PRIMARY KEY
- conversation_id TEXT NOT NULL
- role TEXT NOT NULL
- content TEXT NOT NULL
- model TEXT
- created_at TEXT NOT NULL
- FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE

### ai_usage_daily
- user_id TEXT NOT NULL
- usage_date TEXT NOT NULL
- request_count INTEGER NOT NULL DEFAULT 0
- input_tokens INTEGER NOT NULL DEFAULT 0
- output_tokens INTEGER NOT NULL DEFAULT 0
- updated_at TEXT NOT NULL
- PRIMARY KEY (user_id, usage_date)

会話は作成者本人のみ参照・削除できる。会話の削除は会話とメッセージを同時に削除する。利用量は監査・上限管理に必要な最小限を保持する。

※マイグレーション番号は実装開始時に対象ブランチの最新番号を確認する。2026-12-18に確認したブランチでは `0066_add_role_priority.sql` まで存在していた。

## 8. 初期MVPの範囲

### 現在の実装範囲

- `/api/ai/chat` で会話を開始・継続する。
- `/api/ai/conversations` で自分の会話一覧を取得する。
- `/api/ai/conversations/:id` で自分の会話を取得・削除する。
- 会話データと日次利用回数をD1に保存する。
- タスク・予定・お知らせ・議事録・提出物を、各閲覧権限がある場合だけWorker側で取得する。
- タスク一覧は本人への直接割当・所属ロール経由の割当を優先し、40件の上限で本人の担当タスクが欠落しにくいようにする。
- 本人のユーザー情報・ロール・予定出欠をAIコンテキストに含める。
- モデルは `@cf/zai-org/glm-4.7-flash`。出力上限768 tokens、利用者ごとにUTC日付単位で5回まで。
- AIチャット画面を `/ai` に追加する。
- AI bindingをローカルWrangler設定にも追加する。
- `accounting.view` がある場合に限り、個人・レシート明細を除いた会計集計を読み取りコンテキストへ含める。
- `task.status.update` / `task.deadline.update` / `task.assignees.update` を許可する承認制操作APIを追加する。期限変更は `tasks.edit`、直接担当者変更は `tasks.assign` を必要とし、提案作成だけでは変更せず、明示承認後に権限・タスクアクセス・変更前状態を再確認して実行する。
- 操作提案・承認・実行・却下・失敗をD1の監査イベントへ記録する。
- 会話内で明示されたタスク進捗・期限・直接担当者の変更について、本人の直接担当または担当ロールに属するタスクから一意に特定できる場合だけ構造化提案を返す。期限は具体的な日付、担当者は変更先の氏名が明示されている場合に限定し、候補ID・権限・変更値をWorker側で再検証してから既存の承認フローへ渡す。
- AI会話からの担当者変更提案は変更先1名を明示した置き換えのみを許可する。手動の操作パネルは最大10名まで指定でき、担当ロールの割当は維持する。
- 会話メッセージIDと操作提案をD1で関連付け、会話を再読み込みしても提案カードから承認・却下できるようにする。同じメッセージからの提案作成は一意制約で重複を防ぐ。
- Workers AIはローカル開発時もCloudflare側で推論するため、実際の会話テストはアカウントのNeuronsを消費する。

初期MVPとして実装する:
1. AI会話ページ
2. 会話の新規作成・継続
3. 会話履歴の保存
4. Workers AIとの接続
5. 利用者本人の権限に応じた読み取りTool
6. タスク・予定・お知らせの状況分析
7. 回答に参照根拠を表示
8. 利用上限・エラー表示
9. APIテストと権限テスト

初期MVPでは実装しない:
- タスクの新規作成・削除、担当ロール変更、予定変更
- 会計処理・承認・支払い
- 権限変更
- 自動通知・自発的な連絡
- Siri/App Intents
- 音声入出力
- Androidネイティブアプリ

### 初期版で未実装・要検証

- CIの実行結果はPR #171で管理する。Worker/API/UIに変更を加えた場合は、最新コミットに対するWorker tests・Nuxt typecheck・Nuxt buildの結果を確認する。
- 実際のWorkers AI推論、日本語品質、Neurons消費量は未計測。
- モデルにTool callingを実行させる方式はまだ使わず、Worker側で許可済みデータを事前収集する方式。
- 台本・会計情報は初期版ではまだAIに渡さない。議事録・提出物は、それぞれ `minutes.view` / `submissions.view` の権限がある場合に限り読み取りコンテキストへ含める。

## 9. 次段階

### 9.1 運営状況の定量分析（実装済み）

- タスク全件から期限超過・7日以内期限・期限未設定・高優先度・未割当の件数をWorker側で集計する。
- 直接担当とロール経由の担当を区別して、未完了タスクの担当件数を集計する。
- 予定の開始日時から今後7日・30日の予定件数を集計する。
- モデルには集計値と最大40件のタスク抜粋を渡し、事実・懸念点・提案を分けて説明させる。
- 担当件数は作業負荷そのものではないため、能力・負担を断定しない。
- 集計値はタスク・予定の閲覧権限がある場合のみ生成する。
- 議事録は `minutes.view` がある場合のみ直近10件を参照し、議題・議論・決定事項をそれぞれ文字数制限付きで渡す。
- 提出物は `submissions.view` がある場合のみ直近20件を参照し、状態別件数・期限超過・7日以内期限をWorker側で集計する。
- タスク・カレンダー・提出物の集計から、期限超過・期限接近・未割当・期限未設定・直近予定のシグナルをWorker側で抽出する。参照権限のない領域はシグナル生成にも含めず、領域間の単純合算や因果関係の断定を禁止する。
- Workerがシグナルを優先度・理由・根拠・次の行動に変換し、AI応答と一緒にUIへ返す。期限超過を高、期限接近・未割当を中、期限未設定・直近予定を低とする初期ルールであり、担当者の負荷や実際の深刻度を断定するものではない。
- 推奨アクションは読み取り専用の確認手順に限定し、タスク・予定・提出物の更新は行わない。
- すべて読み取り専用で、追加マイグレーションは不要。
- 「未完了」は `status != 'done'` と定義し、期限超過は基準時刻より前、7日以内は基準時刻以上かつ7日後より前の期限とする。
- 未割当は、直接担当者と担当ロールのどちらも設定されていない未完了タスクとする。
- 担当者別件数は、直接担当・ロール経由を区別しつつ同一タスクの重複を除外する。表示は上位10人まで。
- 予定件数は、予定の開始日時が基準時刻から7日・30日以内にあるものを数える。

### 9.2 その後の段階

分析精度・利用量・権限テストを確認してから追加する。
1. 提案者と承認者を分離する複数人承認（運営ルールを確認してから）
2. タスク以外の操作を追加する場合は操作ごとにallowlist・権限・監査設計・テストを追加
3. iOS App IntentsによるSiri連携
4. アプリ内音声入出力

Siri連携では既存のWebセッションCookieを端末にコピーしない。ネイティブ側の認証方式を別途設計し、Keychainで保護する。

## 10. 実装時に確認した既存コード

- `worker/src/index.ts`: APIルーティング、CORS、サイトアクセス制御
- `worker/src/lib/session.ts`: 既存Cookieセッション
- `worker/src/lib/authz.ts`: `requireAuth` / `hasPermission`
- `worker/src/lib/ai-search.ts`: 既存AI Searchとの責務分離
- `worker/src/routes/tasks.ts`: タスク取得と権限
- `worker/src/routes/calendar.ts`: 予定取得と権限
- `worker/src/routes/news.ts`: お知らせ取得と権限
- `worker/wrangler.jsonc`: 本番AI binding
- `worker/wrangler.vitest.jsonc`: Vitest専用設定（AI bindingなし）
- `worker/wrangler.local.jsonc`: ローカル実行用AI bindingを設定済み

## 11. 完了条件

- ログイン済みユーザーが会話を開始・継続できる。
- 会話履歴が他ユーザーから見えない。
- 権限のない情報をTool経由で取得できない。
- AIモデル自身は業務データを直接変更できない。初期の変更操作は、利用者が明示承認したタスク進捗・期限・直接担当者の変更に限定する。会話から生成する操作提案も、許可されたタスクID・操作種別・変更値をWorker側で照合したものだけUIへ返す。
- 参照元のない内容を事実として断定しない。
- Workers Freeで運用し、無料Neurons枠超過時に推論が失敗することを確認する。Workers Paidでは無料割当超過分が課金され得るため、プラン確認なしに追加課金なしとは断定しない。
- Workerテストで認証・認可・会話所有者・入力検証を確認する。
- 本番データベースに対する未確認のマイグレーション適用やデプロイを行わない。


## 会計情報の読み取り専用分析

- `accounting.view` 権限がある利用者に限り、会計集計をAIコンテキストへ含める。
- 予算収入登録額（`budget_sources`）、購入記録合計（`receipts`）、予算項目別の利用額・残額、立替精算状態の集計のみを取得する。レシート明細・店舗・個人名・精算メモなどはAIへ渡さない。
- 予算項目は最大30件。上限を明示し、全件のように扱わない。
- 残額は「登録予算額 − 購入記録額」の管理上の差額であり、銀行残高・現金残高ではない。立替精算は購入記録額に重ねて加算しない。
- 予算超過・未精算の立替申請を確認候補として提示する。会計データの作成・更新・削除・支払処理は行わない。


## 承認制の操作（初期対応）

- 対象はタスクのステータス変更（`todo` / `in_progress` / `review` / `done`）、期限変更（ISO日付・日時または null）、直接担当者変更（既存ユーザーID最大10件）だけ。日付のみの期限はJSTの23:59としてUTC ISO日時に正規化する。担当ロール・タイトル・説明・優先度・関連予定・ファイル等の変更は受け付けない。
- 提案時に現在のステータス・期限・直接担当者一覧を保存し、15分で期限切れにする。提案作成だけでは実データを変更しない。
- 承認時にログイン、操作種別に応じた `tasks.edit` または `tasks.assign`、タスク作成者・直接担当者・担当ロールによるアクセス権を再確認する。
- ステータス・期限・直接担当者のいずれも、提案時の状態と一致する場合だけ実行する。状態が変わっていたら競合として失敗し、再提案を求める。
- 操作提案と監査イベントは `ai_operations` / `ai_operation_events` に保存し、本人の操作履歴だけ返す。
- `/api/ai/operations` は提案作成・一覧、`/api/ai/operations/:id/approve` は明示承認と実行、`/api/ai/operations/:id/reject` は却下、`/api/ai/operations/:id/events` は本人の監査履歴を扱う。
- 監査履歴UIでは提案・承認・実行・却下・期限切れ・失敗を時系列表示し、実行者名と変更前後の進捗・期限・直接担当者を表示する。履歴APIは操作所有者以外には404を返す。
- 音声・AIモデルからの自動承認はできない。タスクの作成・削除・担当ロール変更、予定・会計の変更は対象外。
