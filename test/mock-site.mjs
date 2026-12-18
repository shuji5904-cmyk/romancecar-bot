// テスト用の偽サイト。ロマンスカー@club の画面と HTML 構造（実際に調べたもの）を元に流れだけ再現したもの。
import http from 'node:http';

export const state = { bought: null, changed: null, searches: 0, balance: 3620, tickets: [] };
const page = (body) => `<!doctype html><html lang="ja"><meta charset="utf-8"><body>${body}</body></html>`;
const stations = ['新宿', '代々木上原', '町田', '相模大野', '本厚木', '秦野', '小田原', '箱根湯本', '藤沢', '片瀬江ノ島'];
const COLS = ['D', 'C', 'B', 'A'];
// [列車名, 発, 着, 席種の空き, 号車数, 埋まっている席を決める関数(car,row,col)=>true なら埋まり]
const timetable = [
  ['モーニングウェイ6号 (EXE10)', '07:06', '08:05', { 一般席: 'x' }, 10, () => true],
  // 5号車は A/D 列が満席、8号車は 4A と 9D だけ空き → A優先なら 8号車4A、D優先なら 8号車9D
  ['モーニングウェイ10号 (EXE10)', '08:09', '09:05', { 一般席: 'open-later' }, 10,
    (car, row, col) => (car === 5 ? col === 'A' || col === 'D' : car === 8 ? !((row === 4 && col === 'A') || (row === 9 && col === 'D')) : true)],
  ['さがみ90号 (GSE)', '08:44', '09:45', { 一般席: 'x', '前展望席 (0席)': 'x', '後展望席 (11席)': 'o' }, 7, () => true],
  // 窓側（A/D）は全部埋まり、9号車の B/C だけ空き
  ['さがみ92号 (EXE10)', '09:51', '10:48', { 一般席: 'o' }, 10, (car, row, col) => !(car === 9 && (col === 'B' || col === 'C'))],
  // 5号車の 3A と 8号車の 6A だけ空き → 新宿着（5号車が先）なら 5号車3A、新宿発（8号車が先）なら 8号車6A
  // 5号車は普通の 3A と優先シートの 2A が空き → 普通の席が先なので 5号車3A
  ['はこね20号 (EXE10)', '08:20', '09:20', { 一般席: 'o' }, 10, (car, row, col) => !((car === 5 && row === 3 && col === 'A') || (car === 5 && row === 2 && col === 'A') || (car === 8 && row === 6 && col === 'A'))],
  // 5号車は優先シートの 2A だけ空き、8号車は普通の 6A が空き → 同じ号車の中で後回しなので 5号車2A（優先シート）
  ['はこね22号 (EXE10)', '08:30', '09:30', { 一般席: 'o' }, 10, (car, row, col) => !((car === 5 && row === 2 && col === 'A') || (car === 8 && row === 6 && col === 'A'))],
  // 5号車の A列 4・6・13 番だけ空き → 新宿着（4,6,8…の順）なら 5号車4A、新宿発（17,16,…の順）なら 5号車13A
  ['はこね24号 (EXE10)', '08:36', '09:36', { 一般席: 'o' }, 10, (car, row, col) => !(car === 5 && col === 'A' && [4, 6, 13].includes(row))],
];
// 実サイトと同じく 5・8号車の前方に優先シート（車いす席・介助者席）がある
const PRIORITY = ['1A', '2A', '2B', '2D', '3C', '3D'];

function seatMapScript(trainId) {
  const t = timetable[trainId];
  const data = {};
  for (let car = 1; car <= t[4]; car++) {
    data[car] = [];
    for (let row = 14; row >= 1; row--) for (const col of COLS) data[car].push([row, col, t[5](car, row, col), (car === 5 || car === 8) && PRIORITY.includes(row + col)]);
  }
  return `<script>
  const DATA = ${JSON.stringify(data)};
  function render(car){
    const code = (r, c) => (car === 10 ? 'A' : String(car)) + String(r).padStart(2, '0') + c;
    const rows = DATA[car].map(([r, c, taken, pr]) => '<td><div class="seat"><input class="custom-control-input seat_checkbox' + (taken ? ' disabled_seat' : '') + '" type="checkbox" name="seat_no" value="' + code(r, c) + '" id="checkbox_' + code(r, c) + '" data-wheelchair="' + (pr && !taken ? 'true' : 'false') + '"' + (taken ? ' disabled' : '') + '><label class="custom-control-label" for="checkbox_' + code(r, c) + '">' + (pr ? '<img src="/images/icon-care-seat.svg" class="icon-seatmap-wheelchair icon-care-seat">' : '') + '<span>' + r + c + '</span></label></div></td>').join('');
    setTimeout(() => { document.getElementById('divInputSeatMap').innerHTML = '<div class="seat_map"><div class="seat_map_gousha_label">' + car + '号車 一般席</div><table><tr>' + rows + '</tr></table></div>'; }, 150);
  }
  document.getElementById('seatmap_choice_id').addEventListener('change', (e) => {
    document.getElementById('cars').style.display = e.target.checked ? 'block' : 'none';
    const first = document.querySelector('.carriage_radio');
    if (e.target.checked && first) render(+first.value);
  });
  document.querySelectorAll('.carriage_radio').forEach((r) => r.addEventListener('change', () => render(+r.value)));
  </script>`;
}

function detailPage(q, change) {
  const t = timetable[q.get('id')];
  const [, mo, d] = q.get('date').split('/').map(Number);
  const fee = 700 * (+q.get('a') + +q.get('c'));
  const cars = Array.from({ length: t[4] }, (_, i) => i + 1)
    .filter((c) => Array.from({ length: 14 }, (_, r) => COLS.some((col) => !t[5](c, r + 1, col))).some(Boolean))
    .map((c) => `<input type="radio" name="changeCarriage-1" value="${c}" id="carriage-${String(c).padStart(2, '0')}-1" class="carriage_radio" style="display:none"><label for="carriage-${String(c).padStart(2, '0')}-1" class="changeCarriage btn"><span class="carriage-number">${c}</span></label>`).join(' ');
  const btn = change ? '変更' : '購入';
  // 実サイトと同じ手順表示（「予約/購入完了」の文字があるが、まだ完了していない）
  return `<h2>${change ? '列車変更 条件入力' : '新規購入 条件入力'}</h2><ol class="breadcrumb"><li>空席照会</li><li>空席状況</li><li>予約/購入 条件入力</li><li>予約/購入完了</li></ol><table><tr><th>乗車日</th><td>${String(mo).padStart(2, '0')}月${String(d).padStart(2, '0')}日(日)</td></tr><tr><th>列車名</th><td>${t[0]}</td></tr>
    <tr><th>時間</th><td>${t[1]} ${stations[q.get('f')]} <svg width="10" height="10"></svg> ${t[2]} ${stations[q.get('t')]}</td></tr>
    <tr><th>人数</th><td>おとな: ${q.get('a')} / こども: ${q.get('c')}</td></tr><tr><th>特急料金</th><td>${fee} point</td></tr>
    <tr><th>特急ポイント残額</th><td>${state.balance.toLocaleString()} point</td></tr></table>
    <form action="/wsr/${change ? 'change' : 'buy'}"><input type="hidden" name="x" value="${encodeURIComponent(q)}"><h3>座席種別選択</h3>
    <label><input type="radio" name="special_kbn" id="special_kbn01" value="01" checked>一般席</label>
    <label><input type="checkbox" name="seatmap_choice" id="seatmap_choice_id">一般席の座席をシートマップで選択する</label>
    <div id="cars" style="display:none">${cars}<div id="divInputSeatMap"></div></div>
    <h3>購入／予約選択</h3><label><input type="radio" name="mode" value="buy" checked>購入</label><label><input type="radio" name="mode" value="res" ${change || q.get('id') === '5' ? 'disabled' : ''}>予約のみ</label>${q.get('id') === '5' ? '<p>発車時刻まで45分以内です。予約のみのお取扱いはできません。</p>' : ''}
    <button type="button" id="button-submit" onclick="const s=document.querySelector('input.seat_checkbox:checked');if(s&&s.dataset.wheelchair==='true'){document.getElementById('wcmodal').style.display='block'}else{setTimeout(()=>this.form.submit(),300)}">${btn}</button>
    <div id="modal" style="display:none">${btn}しますか？<button type="submit">${btn}実行</button><button type="button">キャンセル</button></div>
    <div id="wcmodal" style="display:none">車いす席、介護席を選択しています。車いす席をご利用の方、介護される方などのためにご用意した座席ですので、ご配慮いただくようお願いいたします。<button type="submit">${btn}実行</button><button type="button">キャンセル</button></div></form>${seatMapScript(q.get('id'))}`;
}

function searchForm(change, date, time, f, t, extra = '') {
  const opts = (sel) => stations.map((s, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${s}</option>`).join('');
  return `<h2>${change ? '列車変更 入力' : '新規予約'}</h2><form action="/wsr/results">${extra}<h3>日時の指定(24H)</h3>
    <label>乗車日 <input name="date" value="${date}" readonly></label>
    <label>時間 <input name="time" value="${time}" readonly></label> 頃
    <label><input type="radio" name="kind" value="dep" checked>出発時刻で検索</label><label><input type="radio" name="kind" value="arr">到着時刻で検索</label>
    <h3>ご利用区間の指定</h3><label>出発駅<select name="f">${opts(f)}</select></label><button type="button">発着駅名入替</button><label>到着駅<select name="t">${opts(t)}</select></label>
    <h3>ご予約人数の指定</h3><label>おとな<select name="a" ${change ? 'disabled' : ''}>${[0, 1, 2, 3, 4].map((n) => `<option ${n === 1 ? 'selected' : ''}>${n}</option>`).join('')}</select></label>人
    <label>こども<select name="c" ${change ? 'disabled' : ''}>${[0, 1, 2, 3].map((n) => `<option>${n}</option>`).join('')}</select></label>人
    ${change ? '<input type="hidden" name="a" value="1"><input type="hidden" name="c" value="0">' : ''}
    <button>空席照会</button></form>`;
}

function listPage() {
  const items = state.tickets.map((tk, i) => {
    const t = timetable[tk.id];
    const [, mo, d] = tk.date.split('-').map(Number);
    return `<div class="accordion card-accordion"><div class="accordion-item"><div class="accordion-header"><button type="button" class="accordion-button">${tk.date.slice(5).replace('-', '/')} ${t[1]}${stations[tk.f]}<svg width="9" height="9"></svg>${t[2]}${stations[tk.t]} <span class="badge">購入済</span></button></div>
      <div class="accordion-collapse collapse show"><div class="accordion-body"><dl class="row">
      <dt>購入履歴</dt><dd> 購入済 </dd><dt>乗車日</dt><dd>${String(mo).padStart(2, '0')}月${String(d).padStart(2, '0')}日(月)</dd><dt>列車名</dt><dd>${t[0]}</dd>
      <dt>時間</dt><dd>${t[1]} ${stations[tk.f]} <svg width="9" height="9"></svg> <span>${t[2]} ${stations[tk.t]}</span></dd><dt>人数</dt><dd><div>おとな: 1 / こども: 0</div></dd>
      <dt>座席種別</dt><dd>一般席</dd><dt>座席</dt><dd> ${String(tk.car).padStart(2, '0')}号車 ${tk.seat}席 大人<br></dd><dt>購入額</dt><dd>450 point</dd></dl>
      <div><a href="/wsr/seatCancellation/K/H/${tk.date.replace(/-/g, '')}/${tk.id}/0069${i}">払戻</a> <a href="/wsr/reservationChange/K/K/${tk.date.replace(/-/g, '')}/${tk.id}/0069${i}">変更</a></div></div></div></div></div>`;
  });
  return `<h2>予約一覧</h2>${items.join('')}<a class="btn disabled" href="?page_no=0">前頁</a><a class="btn disabled" href="?page_no=2">次頁</a><p>予約リストは以上です。</p>`;
}

export function start(port = 0) {
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const logged = (req.headers.cookie || '').includes('s=1');
    let body = '';
    for await (const c of req) body += c;
    // 本物のサイトのように応答を遅らせる（画面の読み込みを待たずに読んでしまう不具合を見つけるため）
    if (process.env.MOCK_DELAY_MS) await new Promise((r) => setTimeout(r, +process.env.MOCK_DELAY_MS));
    const send = (html, extra = {}) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...extra }); res.end(page(html)); };
    const redirect = (to, extra = {}) => { res.writeHead(302, { location: to, ...extra }); res.end(); };
    const p = u.pathname.replace(/^\/wsr/, '') || '/';

    if (p === '/login' && req.method === 'POST') {
      const f = new URLSearchParams(body);
      if (f.get('no') === '12345' && f.get('pw') === 'pass') return redirect('/wsr/', { 'set-cookie': 's=1; Path=/' });
      return redirect('/wsr/login?err=1');
    }
    if (!logged && p === '/') {
      return send('<nav><a href="/wsr/login">ログイン</a><a href="#">新規登録</a></nav><p>トップ</p><a href="/wsr/login" class="btn btn-primary">ログイン</a>');
    }
    if (!logged) {
      return send(`<nav><a href="/wsr/login">ログイン</a><a href="#">新規登録</a></nav><h2>ログイン</h2>${u.searchParams.get('err') ? '<p>会員番号またはパスワードが違います</p>' : ''}<form method="post" action="/wsr/login">
        <label>会員番号<input type="tel" id="memberNo" name="no"></label><label>パスワード<input type="password" id="password" name="pw"></label>
        <button type="submit">ログイン</button></form>`);
    }
    const nav = '<nav><a href="/wsr/logout">ログアウト</a><a href="/wsr/vacantSeatInquiry/reset">新規空席照会</a><a href="/wsr/vacantSeatInquiry/reset">新規予約</a><a href="/wsr/reservationList/">予約一覧</a></nav>';
    if (p === '/') return send(`<p>ようこそ</p>${nav}`);
    if (p === '/search' || p === '/vacantSeatInquiry/reset') return send(nav + searchForm(false, '2026/12/07', '10:00', 0, 0));
    if (p === '/reservationList/') return send(nav + listPage());
    const cm = p.match(/^\/reservationChange\/K\/K\/(\d{8})\/(\d+)\/(\d+)$/);
    if (cm) {
      const tk = state.tickets.find((x) => x.id === +cm[2] && x.date.replace(/-/g, '') === cm[1]);
      if (!tk) return send('<p>対象の予約がありません</p>');
      const t = timetable[tk.id];
      return send(nav + searchForm(true, `${cm[1].slice(0, 4)}/${cm[1].slice(4, 6)}/${cm[1].slice(6)}`, t[1].replace(/^0/, ''), tk.f, tk.t, `<input type="hidden" name="chg" value="${tk.id}">`));
    }
    if (p === '/results') {
      state.searches++;
      const q = u.searchParams;
      const [, mo, d] = q.get('date').split('/').map(Number);
      const [h, mi] = q.get('time').split(':').map(Number);
      const from = stations[q.get('f')], to = stations[q.get('t')];
      const off = +(q.get('off') || 0);
      const mins = (t) => +t[1].slice(0, 2) * 60 + +t[1].slice(3);
      const list = timetable.filter((t) => mins(t) >= h * 60 + mi - 30).sort((a, b) => mins(a) - mins(b)).slice(off, off + 3);
      const cards = list.map((t) => {
        const id = timetable.indexOf(t);
        const seats = Object.entries(t[3]).map(([k, v]) => {
          const ok = v === 'o' || (v === 'open-later' && state.searches >= 2);
          return `<span><i class="bi vacant-icon ${ok ? 'vacant-icon-maru' : 'vacant-icon-batsu'}"></i> ${k}</span><br>`;
        }).join('');
        return `<div class="train"><a href="/wsr/detail?id=${id}&${q}" class="btn"><img src="/img/btn_select.png" alt="" width="120" height="120"></a><div class="info"><span>${t[0]}</span><br><span>${t[1]} ${from}</span> <svg width="10" height="10"></svg> <span>${t[2]} ${to}</span><div>${seats}</div></div></div>`;
      }).join('');
      const more = off + 3 < timetable.length ? `<a href="/wsr/results?${new URLSearchParams({ ...Object.fromEntries(q), off: off + 3 })}">後列車 »</a>` : '';
      // 実サイトのように、列車の一覧は表示から少し遅れて出る
      return send(`<title>空席照会／予約／購入 空席状況</title><h2>${q.get('chg') ? '列車変更 空席状況' : '空席状況'}</h2><p>乗車日：${mo}月${d}日(日) 発時刻検索： ${list.length}件</p><div id="list"></div>${more}<script>setTimeout(() => { document.getElementById('list').innerHTML = ${JSON.stringify(cards)}; }, 400);</script>`);
    }
    if (p === '/detail') return send(detailPage(u.searchParams, !!u.searchParams.get('chg')));
    if (p === '/buy' || p === '/change') {
      const seat = u.searchParams.get('seat_no');
      if (!seat) return send('ご希望の座席を選択してください。<h3>座席種別選択</h3>');
      const bq = new URLSearchParams(decodeURIComponent(u.searchParams.get('x')));
      if (p === '/change') {
        const tk = state.tickets.find((x) => x.id === +bq.get('chg'));
        const car = seat[0] === 'A' ? 10 : +seat[0];
        Object.assign(tk, { id: +bq.get('id'), car, seat: `${+seat.slice(1, 3)}${seat[3]}` });
        state.changed = `id=${bq.get('id')}&seat=${seat}`;
        return send('列車変更が完了しました');
      }
      state.bought = decodeURIComponent(u.searchParams.get('x')) + '&mode=' + u.searchParams.get('mode') + '&seat=' + seat;
      const [y, mo, dd] = bq.get('date').split('/');
      state.tickets.push({ date: `${y}-${mo.padStart(2, '0')}-${dd.padStart(2, '0')}`, id: +bq.get('id'), f: +bq.get('f'), t: +bq.get('t'), car: seat[0] === 'A' ? 10 : +seat[0], seat: `${+seat.slice(1, 3)}${seat[3]}` });
      return send(u.searchParams.get('mode') === 'res' ? '予約が完了しました' : '購入が完了しました');
    }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => srv.listen(port, () => r(srv)));
}
