# ロマンスカー@club 空席監視＆自動購入ボット

ロマンスカー@club（https://www.web-odakyu.com/wsr/）で、指定した日・区間・時間帯の列車に空席が出たら、自動でログイン → 空席照会 → 座席確保 → **特急ポイントで購入** まで行います。座席はおまかせで「窓側を優先」、一般席が満席で展望席が空いていれば展望席を取ります。特急ポイントが足りない場合は購入せず通知して終わります。
監視は GitHub Actions（無料のクラウド）で動き、iPhone には ntfy アプリでプッシュ通知が届きます。iPhone のショートカットで「日付」と「相手の駅」を選んで開始します（新宿発・新宿着のどちらか固定）。

```
iPhone ショートカット ──開始──▶ GitHub Actions（60〜90秒ごとに空席照会）
        ▲                                │ 空席あり → 購入
        └──── ntfy プッシュ通知 ◀────────┘ 
```

## 先に知っておくこと

- **規約上のリスク**: 小田急の e-Romancecar 規約は第18条で「サービスの運営を妨げる行為」「当社が不適切と判断する行為」を禁止し、第8条で禁止行為により購入した特急券は効力を失うと定めています。ロマンスカー@club でも自動購入が不適切と判断される可能性があります。照会間隔は60秒未満にできないようにしてあります。
- **GitHub の規約**: GitHub Actions は本来ソフトウェア開発用です。長時間の監視用途は規約上グレーで、止められる可能性があります。
- **画面構成は推測で作っています**: 本物のサイトでは未検証です（偽サイトでのテストのみ合格）。必ず `probe` → `dryrun` → `purchase` の順で試してください。
- **安全装置**: 購入ボタンを押す前に、詳細画面の乗車日・区間・人数が指定と一致するか照合し、ずれていたら購入しません。人数は合計4名までです。

## セットアップ（すべて iPhone で可能）

### 1. 通知アプリ ntfy
1. App Store で「ntfy」をインストール。
2. ＋ボタンで、他人に推測されない長いトピック名を購読する（例: `rc-7f3k9q2xw8m4`）。これが `NTFY_TOPIC` になります。

### 2. GitHub リポジトリ
1. Safari で github.com にアカウントを作り、新しいリポジトリを作成。
   - **Public（公開）推奨**: Actions が無料で使い放題。ID・パスワード・カード情報は暗号化された Secrets に入るので公開されません。実行ログ（日付・区間）は他人から見えます。
   - Private（非公開）の場合: 無料枠が月2000分（約33時間分の監視）しかありません。
2. このフォルダの中身をアップロード。
   - `.github/workflows/watch.yml` は「Add file → Create new file」でファイル名欄に `.github/workflows/watch.yml` と入力し、中身を貼り付けるのが確実です。

### 3. Secrets（Settings → Secrets and variables → Actions → New repository secret）

| 名前 | 内容 | 必須 |
|---|---|---|
| `LOGIN_ID` | ロマンスカー@clubの会員番号 | ◯ |
| `LOGIN_PW` | パスワード | ◯ |
| `NTFY_TOPIC` | 手順1のトピック名 | ◯ |

サイトのURLが変わった場合は Variables に `START_URL` を設定してください（既定: `https://www.web-odakyu.com/wsr/`）。

### 4. ショートカット用トークン
GitHub → Settings → Developer settings → Fine-grained personal access tokens → Generate new token
- Repository access: このリポジトリのみ
- Permissions: **Actions = Read and write**

### 5. ショートカット「ロマンスカー監視」を作る
1. 「入力を要求」（日付）… 乗車日
2. 「日付をフォーマット」… カスタム `yyyy-MM-dd`
3. 「リストから選択」… `新宿発` / `新宿着`
4. 「リストから選択」… 箱根湯本, 小田原, 新松田, 秦野, 伊勢原, 本厚木, 海老名, 相模大野, 町田, 新百合ヶ丘, 登戸, 成城学園前, 代々木上原, 中央林間, 大和, 藤沢, 片瀬江ノ島, 唐木田, 小田急多摩センター, 小田急永山
5. 「入力を要求」（数字）… 出発時刻の下限（例 `0900`）、もう一つ上限（例 `1200`）
6. 「リストから選択」… おとなの人数 `1`〜`4`
7. 「リストから選択」… `purchase`（自動購入）/ `dryrun`（購入直前まで）/ `probe`（1回だけ照会）
8. 「URLの内容を取得」
   - URL: `https://api.github.com/repos/ユーザー名/リポジトリ名/actions/workflows/watch.yml/dispatches`
   - 方法: POST
   - ヘッダ: `Authorization` = `Bearer 手順4のトークン`、`Accept` = `application/vnd.github+json`
   - 本文: JSON
     - `ref`（テキスト）= `main`
     - `inputs`（辞書）= `date`, `direction`, `station`, `time_from`, `time_to`, `adults`, `children`（`0`）, `mode`, `interval`（`90`）をそれぞれ上の変数で
9. 「通知を表示」… 監視を依頼しました

### 6. ショートカット「ロマンスカー返信」を作る
1. 「入力を要求」（テキスト）
2. 「URLの内容を取得」… URL `https://ntfy.sh/`、方法 POST、本文 JSON: `topic` = `トピック名-cmd`、`message` = 入力したテキスト

`stop` と送ると、動いている監視をすべて止めます。

## 使い方

1. **probe**: まず1回だけ照会。通知のスクリーンショットと GitHub の実行ログで、列車一覧が読み取れているか確認。
2. **dryrun**: 空席のある列車で、購入ボタンの直前まで進むか確認（座席は一時確保されますが、時間が来れば解放されます）。
3. **purchase**: 本番。空席が出次第購入し、完了を至急通知します。

監視は約5時間40分ごとに自分自身を引き継いで続き、指定時間帯の最終列車の発車時刻を過ぎると自動で終わります。照会できる期間（1か月先まで）より前から開始しておくと、照会できるようになるまで待ちます。

## 動かなかったとき

`src/site.config.mjs` の文言（ボタン名など）や `css` の欄を、実際の画面に合わせて直します。通知のスクリーンショットや、Private リポジトリなら Actions の実行結果に保存される画面記録（png / html）を見ると原因が分かります。

## 開発者向け

```
npm install
npm test   # 偽サイトで probe / dryrun / purchase / 展望席 / ポイント不足 / ログイン失敗 を検証
```
