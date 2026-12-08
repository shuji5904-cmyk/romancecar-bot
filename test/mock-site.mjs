// テスト用の偽サイト。ロマンスカー@club のスクリーンショットを元に画面の流れだけ再現したもの。
import http from 'node:http';

export const state = { bought: null, searches: 0, balance: 3620 };
const page = (body) => `<!doctype html><html lang="ja"><meta charset="utf-8"><body>${body}</body></html>`;
const stations = ['新宿', '代々木上原', '町田', '相模大野', '本厚木', '秦野', '小田原', '箱根湯本', '藤沢', '片瀬江ノ島'];
const timetable = [
  ['モーニングウェイ6号 (EXE10)', '07:06', '08:05', { 一般席: 'x' }],
  ['モーニングウェイ10号 (EXE10)', '08:09', '09:05', { 一般席: 'open-later' }],
  ['さがみ90号 (GSE)', '08:44', '09:45', { 一般席: 'x', '前展望席 (0席)': 'x', '後展望席 (11席)': 'o' }],
  ['さがみ92号 (EXE10)', '09:51', '10:48', { 一般席: 'o' }, 'noWindow'],
];

export function start(port = 0) {
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const logged = (req.headers.cookie || '').includes('s=1');
    let body = '';
    for await (const c of req) body += c;
    const send = (html, extra = {}) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...extra }); res.end(page(html)); };
    const redirect = (to, extra = {}) => { res.writeHead(302, { location: to, ...extra }); res.end(); };
    const p = u.pathname.replace(/^\/wsr/, '') || '/';

    if (p === '/login' && req.method === 'POST') {
      const f = new URLSearchParams(body);
      if (f.get('no') === '12345' && f.get('pw') === 'pass') return redirect('/wsr/', { 'set-cookie': 's=1' });
      return redirect('/wsr/login?err=1');
    }
    if (!logged && p === '/') {
      return send('<nav><a href="/wsr/login">ログイン</a><a href="#">新規登録</a></nav><p>トップ</p><a href="/wsr/login" class="btn btn-primary">ログイン</a>');
    }
    if (!logged) {
      return send(`<nav><a href="/wsr/login">ログイン</a><a href="#">新規登録</a></nav><h2>ログイン</h2>${u.searchParams.get('err') ? '<p>会員番号またはパスワードが違います</p>' : ''}<form method="post" action="/wsr/login">
        <label>会員番号<input type="tel" id="memberNo" name="no"></label><label>パスワード<input type="password" id="password" name="pw"></label>
        <button type="submit">ログイン</button></form><a href="#">会員番号やパスワードを忘れた方はこちらへ</a>`);
    }
    if (p === '/') return send('<p>ようこそ</p><nav><a href="/wsr/search">ホーム</a><a href="/wsr/search">新規予約</a><a href="#">予約一覧</a></nav>');
    if (p === '/search') {
      const opts = stations.map((s) => `<option value="${stations.indexOf(s)}">${s}</option>`).join('');
      return send(`<form action="/wsr/results"><h3>日時の指定(24H)</h3>
        <label>乗車日 <input name="date" value="2026/12/07" readonly></label>
        <label>時間 <input name="time" value="10:00" readonly></label> 頃
        <label><input type="radio" name="kind" value="dep" checked>出発時刻で検索</label><label><input type="radio" name="kind" value="arr">到着時刻で検索</label>
        <h3>ご利用区間の指定</h3><label>出発駅<select name="f">${opts}</select></label><button type="button">発着駅名入替</button><label>到着駅<select name="t">${opts}</select></label>
        <h3>発着照会追加</h3><select name="add"><option>無し</option><option>町田</option><option>相模大野</option></select>
        <h3>ご予約人数の指定</h3><label>おとな<select name="a">${[0, 1, 2, 3, 4].map((n) => `<option ${n === 1 ? 'selected' : ''}>${n}</option>`).join('')}</select></label>人
        <label>こども<select name="c">${[0, 1, 2, 3].map((n) => `<option>${n}</option>`).join('')}</select></label>人
        <button>空席照会</button></form>`);
    }
    if (p === '/results') {
      state.searches++;
      const q = u.searchParams;
      const [y, mo, d] = q.get('date').split('/').map(Number);
      const [h, mi] = q.get('time').split(':').map(Number);
      const from = stations[q.get('f')], to = stations[q.get('t')];
      const off = +(q.get('off') || 0);
      const list = timetable.filter((t) => +t[1].slice(0, 2) * 60 + +t[1].slice(3) >= h * 60 + mi - 30).slice(off, off + 3);
      const cards = list.map((t) => {
        const id = timetable.indexOf(t);
        const seats = Object.entries(t[3]).map(([k, v]) => {
          const ok = v === 'o' || (v === 'open-later' && state.searches >= 2);
          return `<span><i class="bi vacant-icon ${ok ? 'vacant-icon-maru' : 'vacant-icon-batsu'}"></i> ${k}</span><br>`;
        }).join('');
        return `<div class="train"><a href="/wsr/detail?id=${id}&${q}" class="btn"><img src="/img/btn_select.png" alt="" width="120" height="120"></a><div class="info"><span>${t[0]}</span><br><span>${t[1]} ${from}</span> <svg width="10" height="10"></svg> <span>${t[2]} ${to}</span><div>${seats}</div></div></div>`;
      }).join('');
      const more = off + 3 < timetable.length ? `<a href="/wsr/results?${new URLSearchParams({ ...Object.fromEntries(q), off: off + 3 })}">後列車 »</a>` : '';
      return send(`<p>乗車日：${mo}月${d}日(日) 発時刻検索： ${list.length}件</p>${cards}${more}`);
    }
    if (p === '/detail') {
      const q = u.searchParams;
      const t = timetable[q.get('id')];
      const [, mo, d] = q.get('date').split('/').map(Number);
      const fee = 700 * (+q.get('a') + +q.get('c'));
      const types = Object.keys(t[3]).filter((k) => !/\(0席\)/.test(k)).map((k) => k.replace(/\s*\(.*$/, ''));
      return send(`<table><tr><th>乗車日</th><td>${String(mo).padStart(2, '0')}月${String(d).padStart(2, '0')}日(日)</td></tr><tr><th>列車名</th><td>${t[0]}</td></tr>
        <tr><th>時間</th><td>${t[1]} ${stations[q.get('f')]} <svg width="10" height="10"></svg> ${t[2]} ${stations[q.get('t')]}</td></tr>
        <tr><th>人数</th><td>おとな: ${q.get('a')} / こども: ${q.get('c')}</td></tr><tr><th>特急料金</th><td>${fee} point</td></tr>
        <tr><th>特急ポイント残額</th><td>${state.balance.toLocaleString()} point</td></tr></table>
        <form action="/wsr/buy"><input type="hidden" name="x" value="${encodeURIComponent(q)}"><h3>座席種別選択</h3>
        ${types.map((k, i) => `<label><input type="radio" name="type" value="${k}" ${i === 0 ? 'checked' : ''}>${k}</label>`).join('')}
        <label><input type="checkbox" name="map" checked>一般席の座席をシートマップで選択する</label>
        <h3>号車</h3><select name="car"><option>指定しない</option><option>1</option><option>2</option></select>
        <h3>窓側指定</h3><label><input type="radio" name="win" value="aisle" checked>通路側を優先</label><label><input type="radio" name="win" value="window">窓側を優先</label><label><input type="radio" name="win" value="only">窓側が取れない場合予約しない</label>
        <h3>購入／予約選択</h3><label><input type="radio" name="mode" value="buy" checked>購入</label><label><input type="radio" name="mode" value="res">予約のみ</label>
        <button type="button" id="button-submit" onclick="document.getElementById('modal').style.display='block'">購入</button>
        <div id="modal" style="display:none">購入しますか？<button type="submit">購入実行</button><button type="button">キャンセル</button></div></form>`);
    }
    if (p === '/buy') {
      if (u.searchParams.get('map')) return send('ご希望の座席を選択してください。');
      const bq = new URLSearchParams(decodeURIComponent(u.searchParams.get('x')));
      if (u.searchParams.get('win') === 'only' && timetable[bq.get('id')][4] === 'noWindow') {
        return send('<p class="err">ご指定の条件の座席はご用意できませんでした。</p><h3>座席種別選択</h3><button>購入</button>');
      }
      state.bought = decodeURIComponent(u.searchParams.get('x')) + '&type=' + u.searchParams.get('type') + '&mode=' + u.searchParams.get('mode') + '&win=' + u.searchParams.get('win');
      return send('購入が完了しました');
    }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => srv.listen(port, () => r(srv)));
}
