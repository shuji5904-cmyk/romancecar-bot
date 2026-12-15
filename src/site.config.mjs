// ロマンスカー@club（https://www.web-odakyu.com/wsr/）の画面に合わせた設定。
// 画面の文言が変わって動かなくなったら、まずここを直す。

export default {
  startUrl: process.env.START_URL || 'https://www.web-odakyu.com/wsr/',
  searchPath: 'vacantSeatInquiry/reset', // 新規予約（空席照会）の画面

  text: {
    logout: /ログアウト/,
    loginSubmit: /ログイン/,
    newReserve: /新規予約/,
    searchSubmit: /^\s*空席照会\s*$/,
    nextTrains: /後列車/,
    notOnSale: /1\s*ヶ月先まで|まだ発売|発売前|照会できません/,
    purchaseToggle: /^\s*購入\s*$/,
    seatMapCheckbox: /シートマップで選択/,
    windowPref: /^\s*窓側を優先\s*$/,
    windowOnly: /^\s*窓側が取れない場合(予約|購入)しない\s*$/,
    buyButton: /^\s*(購入|予約)\s*$/,
    reserveToggle: /^\s*予約のみ\s*$/,
    changeButton: /^\s*変更\s*$/,
    confirmButton: /^\s*(購入実行|予約実行|変更実行|変更する|購入する|購入を確定する|確定|確定する|OK|はい)\s*$/,
    // 完了の判定は予約一覧で行う（画面の「予約/購入 完了」という手順表示と取り違えないため）。これは補助的な表示確認用
    done: /(購入|予約|変更)(が|を)完了|(購入|予約|変更)しました|ご購入ありがとう/,
    seatGone: /満席|選択できません|空席がありません|既に.{0,10}(予約|購入)|お取りできません|ご用意できません|窓側.{0,10}(ありません|お取り|確保)/,
    pointShort: /ポイント.{0,10}(不足|足りません)|残高.{0,6}不足/,
  },

  css: {
    loginId: '#memberNo',
    loginPw: '#password',
    loginSubmit: 'button[type=submit]',
    date: '#req_date', // <input type=date>
    time: '#req_time', // <input type=time>
    depMode: '#s_e_kbn_1', // 出発時刻で検索
    from: '#s_eki_cod',
    to: '#e_eki_cod',
    adults: '#adult_num',
    children: '#child_num',
  },
};
