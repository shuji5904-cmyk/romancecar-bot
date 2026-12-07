// テスト用の偽予約サイト（本物の画面構成とは異なる）。ボットの流れを検証するためだけに使う。
import http from 'node:http';

let searches = 0;
export const state = { bought: null };
const page = (body) => `<!doctype html><html lang="ja"><meta charset="utf-8"><body>${body}</body></html>`;
const stations = ['新宿', '町田', '本厚木', '小田原', '箱根湯本', '藤沢', '片瀬江ノ島'];

export function start(port = 0) {
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const logged = (req.headers.cookie || '').includes('s=1');
    let body = '';
    for await (const c of req) body += c;
    const send = (html, extra = {}) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...extra }); res.end(page(html)); };
    const redirect = (to, extra = {}) => { res.writeHead(302, { location: to, ...extra }); res.end(); };

    if (u.pathname === '/') return send(logged ? '<a href="/logout">ログアウト</a> <a href="/search">空席照会・予約・購入</a>' : '<a href="/login">ログイン</a>');
    if (u.pathname === '/login' && req.method === 'GET') return send('<form method="post"><label>会員ID<input name="id"></label><label>パスワード<input type="password" name="pw"></label><button>ログイン</button></form>');
    if (u.pathname === '/login') {
      const p = new URLSearchParams(body);
      if (p.get('id') === 'user' && p.get('pw') === 'pass') return redirect('/', { 'set-cookie': 's=1' });
      return send('IDまたはパスワードが正しくありません<form method="post"><input name="id"><input type="password" name="pw"><button>ログイン</button></form>');
    }
    if (!logged) return redirect('/');
    if (u.pathname === '/search') {
      const opts = (arr) => arr.map((s) => `<option value="${s}">${s}</option>`).join('');
      return send(`<form action="/results">
        <dl><dt>乗車日</dt><dd><select name="d"><option value="20261223">12月23日(水)</option><option value="20261224">12月24日(木)</option></select></dd></dl>
        <dl><dt>乗車駅</dt><dd><select name="f">${opts(stations)}</select></dd></dl>
        <dl><dt>降車駅</dt><dd><select name="t">${opts(stations)}</select></dd></dl>
        <dl><dt>時刻</dt><dd><select name="h">${Array.from({ length: 18 }, (_, i) => `<option value="${i + 6}">${i + 6}時</option>`).join('')}</select></dd></dl>
        <dl><dt>大人</dt><dd><select name="a">${[0, 1, 2, 3].map((n) => `<option ${n === 1 ? 'selected' : ''}>${n}</option>`).join('')}</select></dd></dl>
        <dl><dt>小児</dt><dd><select name="c">${[0, 1, 2, 3].map((n) => `<option>${n}</option>`).join('')}</select></dd></dl>
        <button>空席照会</button></form>`);
    }
    if (u.pathname === '/results') {
      searches++;
      const q = u.searchParams;
      const open = searches >= 2; // 2回目の照会で空席が出る
      const rows = [
        ['はこね11号', '08:30', '×'],
        ['はこね21号', '10:00', open ? '○' : '×'],
        ['はこね35号', '13:00', '○'], // 時間外
      ].map(([n, t, s]) => `<tr><td>${n}</td><td>${t}発</td><td>${s === '○' ? `<a href="/seat?train=${encodeURIComponent(n)}&${q}">${s}</a>` : s}</td></tr>`);
      return send(`<p>${q.get('f')}→${q.get('t')}</p><table><tr><th>列車</th><th>発車</th><th>空席</th></tr>${rows.join('')}</table>`);
    }
    if (u.pathname === '/seat') return send(`<p>座席表 1号車</p><a href="/pay?${u.searchParams}">おまかせで座席を選ぶ</a>`);
    if (u.pathname === '/pay') return send(`<form action="/confirm"><input type="hidden" name="q" value="${encodeURIComponent(u.searchParams)}"><label>セキュリティコード<input name="sec"></label><label><input type="checkbox" name="ok" required>規約に同意する</label><button>確認画面へ</button></form>`);
    if (u.pathname === '/confirm') {
      const q = new URLSearchParams(decodeURIComponent(u.searchParams.get('q')));
      if (u.searchParams.get('sec') !== '123') return send('セキュリティコードが違います');
      const d = q.get('d');
      return send(`<p>乗車日 ${+d.slice(4, 6)}月${+d.slice(6)}日</p><p>${q.get('train')} ${q.get('f')} → ${q.get('t')}</p><p>大人 ${q.get('a')}名 小児 ${q.get('c')}名</p><form action="/done"><input type="hidden" name="x" value="${encodeURIComponent(q)}"><button>購入する</button></form>`);
    }
    if (u.pathname === '/done') { state.bought = decodeURIComponent(u.searchParams.get('x')); return send('購入が完了しました'); }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => srv.listen(port, () => r(srv)));
}
