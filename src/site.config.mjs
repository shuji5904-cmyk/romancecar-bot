// サイトの画面構成に合わせて調整する設定ファイル。
// 画面の文言が変わって動かなくなったら、まずここを直す。
// css: に CSS セレクタを書くと、自動推測より優先して使われる。

export default {
  startUrl: process.env.START_URL || 'https://www.web-odakyu.com/e-romancecar/',

  text: {
    login: /ログイン/,
    logout: /ログアウト/,
    loginSubmit: /^\s*ログイン(する)?\s*$/,
    searchEntry: /空席(照会|紹介)|予約・購入|予約\/購入/,
    searchSubmit: /空席(照会|紹介)|検索する|^\s*検索\s*$/,
    available: /[○◯〇△]|空席あり|残りわずか/,
    soldOut: /[×✕]|満席|発売終了|受付終了/,
    autoSeat: /おまかせ|座席を指定しない|自動で(座席を)?選/,
    next: /^\s*(次へ|次に進む|進む|確認画面へ|購入手続き(へ|に進む)?|お支払い(へ|方法の選択へ)?|この座席で(予約|購入)|座席を確定|確認する)\s*$/,
    finalBuy: /^\s*(購入する|購入を確定する|購入確定|この内容で購入する|決済する|支払う)\s*$/,
    done: /購入(が)?完了|予約(が)?完了|ご購入ありがとう/,
    seatGone: /既に.{0,10}(予約|購入)|選択できません|空席がありません|時間切れ|タイムアウト/,
    threeDS: /本人認証|ワンタイムパスワード|認証コード|3-?D\s?セキュア/,
  },

  css: {
    loginId: null,
    loginPw: null,
    date: null,
    time: null,
    from: null,
    to: null,
    adults: null,
    children: null,
    resultRow: null, // 例: 'table.result tr'
  },
};
