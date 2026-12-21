// ロマンスカー@club 空席監視＆自動購入ボット（特急ポイント払い）
// 使い方は README.md を参照。環境変数で動作を指定する。
import { chromium } from 'playwright';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import cfg from './site.config.mjs';
import { notify, readCommands, publishData } from './notify.mjs';

const env = process.env;
const OUT = env.OUT_DIR || 'out';
await fsp.mkdir(OUT, { recursive: true });

// ---------- 複数日モード（監視はせず、各日1回だけ照会して空いている日の分を購入・予約する）----------
if (/^multi_(purchase|reserve)$/.test((env.MODE || '').trim())) {
  await runMulti();
  process.exit(0);
}
async function runMulti() {
  const { spawn } = await import('node:child_process');
  const mode = env.MODE.trim() === 'multi_reserve' ? 'reserve' : 'purchase';
  const word = mode === 'reserve' ? '予約' : '購入';
  const dates = [...new Set((env.TARGET_DATE || '').split(/[,\s]+/).filter(Boolean))].sort();
  const runOne = (extra) => new Promise((resolve) => {
    const child = spawn(process.execPath, [new URL(import.meta.url).pathname], { env: { ...env, NOTIFY_OFF: '1', GENERATION: '2', ...extra } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('close', () => {
      const line = out.split('\n').reverse().find((l) => l.startsWith('@@RESULT '));
      resolve(line ? JSON.parse(line.slice(9)) : { result: 'error', message: out.trim().split('\n').pop() || '不明なエラー' });
    });
  });
  const hm = (s) => `${s.slice(0, 2)}:${s.slice(2)}`;
  const tf = (env.TIME_FROM || '0000').replace(/\D/g, '').padStart(4, '0');
  const tt = (env.TIME_TO || '2359').replace(/\D/g, '').padStart(4, '0');
  const sec = env.DIRECTION === '新宿発' ? `新宿→${env.STATION}` : `${env.STATION}→新宿`;
  const lines = [];
  let ok = 0;
  let stopReason = '';
  for (const d of dates) {
    const md = d.slice(5).replace('-', '/').replace(/^0/, '').replace('/0', '/');
    if (stopReason) { lines.push(`${md} － ${stopReason}のため見送り`); continue; }
    // 照会できるのは1か月先まで（それより先の日はまだ発売前）
    const jst = new Date(Date.now() + 9 * 3600e3);
    const limit = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth() + 1, jst.getUTCDate())).toISOString().slice(0, 10);
    if (d > limit) { lines.push(`${md} × まだ発売前（1か月先まで）`); continue; }
    const r = await runOne({ MODE: mode, TARGET_DATE: d, ONESHOT: '1', OUT_DIR: `${OUT}/${d}` });
    const dep = ((r.train || '').match(/(\d{1,2}:\d{2})/) || [])[1] || '';
    const train = (r.train || '').replace(/^列車名/, '').replace(/\s*(時刻)?\s*\d{1,2}:\d{2}.*$/, '').trim();
    if (r.result === 'booked') { ok++; lines.push(`${md} ◯ ${dep}発 ${train} ${r.seat || ''}`); }
    else if (r.result === 'none' || r.result === 'gone') lines.push(`${md} × 条件に合う空席なし`);
    else if (r.result === 'expired') lines.push(`${md} × 時間帯を過ぎています`);
    else if (r.result === 'notonsale') lines.push(`${md} × まだ照会できません（発売前）`);
    else if (r.result === 'no-points') { lines.push(`${md} × ポイント不足`); stopReason = 'ポイント不足'; }
    else if (r.result === 'verify-failed') { lines.push(`${md} ⚠ 照合が合わず中止`); stopReason = '照合エラー'; }
    else if (r.result === 'unknown') { lines.push(`${md} ⚠ 結果不明（予約一覧を確認してください）`); stopReason = '結果不明'; }
    else lines.push(`${md} ⚠ エラー: ${(r.message || r.result || '').slice(0, 60)}`);
  }
  console.log(`複数日の${word}: ${ok}/${dates.length}日`);
  await notify(`複数日の${word}結果：${ok}/${dates.length}日`, `${sec} ${hm(tf)}〜${hm(tt)}\n${lines.join('\n')}`, { priority: ok ? 'high' : 'default', tags: ok ? 'tada' : 'information_source', click: undefined });
  // 買えた日があれば、開始画面のきっぷ一覧も更新しておく
  if (ok) await runOne({ MODE: 'tickets', TARGET_DATE: dates[dates.length - 1], OUT_DIR: `${OUT}/tickets` });
}

// ---------- 入力 ----------
const T = {
  date: (env.TARGET_DATE || '').trim(),
  direction: (env.DIRECTION || '新宿発').trim(),
  station: (env.STATION || '').trim(),
  timeFrom: (env.TIME_FROM || '0000').replace(/\D/g, '').padStart(4, '0'),
  timeTo: (env.TIME_TO || '2359').replace(/\D/g, '').padStart(4, '0'),
  adults: 1, // 1人分（おとな1名）だけを予約する
  children: 0,
  mode: (env.MODE || 'dryrun').trim(), // purchase | dryrun | probe | tickets | change | change_dryrun | explore
  windowSide: /^d/i.test((env.WINDOW_SIDE || 'A').trim()) ? 'D' : 'A', // 窓側の A列/D列 どちらを優先するか
  windowSideRaw: (env.WINDOW_SIDE || 'A').trim(), // 「A_only」「D_only」なら窓側（A・D列）だけを対象にする
  windowOnlyAlways: /_only$/i.test((env.WINDOW_SIDE || '').trim()),
  ticket: (env.TICKET || '').trim(), // 変更するきっぷ「YYYY-MM-DD HHMM」（乗車日と発車時刻）
  interval: Math.max(60, parseInt(env.INTERVAL_SEC || '180', 10)), // 通常時の間隔（秒）
  fastMin: parseInt(env.FAST_MIN_SEC || '5', 10), // 出発1時間前からの間隔（秒）
  fastMax: parseInt(env.FAST_MAX_SEC || '10', 10),
  fastLeadMin: parseInt(env.FAST_LEAD_MIN || '60', 10),
  turboMin: parseInt(env.TURBO_MIN_SEC || '3', 10), // 出発20分前からの間隔（秒）
  turboMax: parseInt(env.TURBO_MAX_SEC || '5', 10),
  turboLeadMin: parseInt(env.TURBO_LEAD_MIN || '20', 10),
  maxMinutes: parseInt(env.MAX_MINUTES || '340', 10),
  generation: parseInt(env.GENERATION || '1', 10),
};
// 乗車日は「12/20」「1220」「2026-12-20」「2026/12/20」などを受け付ける。年を省略したら直近の未来の日付にする
function parseDate(s) {
  const z = s.replace(/[０-９／－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\s/g, '');
  let r = z.match(/^(\d{4})[-/.年]?(\d{1,2})[-/.月]?(\d{1,2})日?$/);
  if (r && z.length >= 8) return [r[1], r[2], r[3]];
  r = z.match(/^(\d{1,2})[-/.月](\d{1,2})日?$/) || z.match(/^(\d{2})(\d{2})$/);
  if (!r) return null;
  const jst = new Date(Date.now() + 9 * 3600e3);
  let y = jst.getUTCFullYear();
  const today = Date.UTC(y, jst.getUTCMonth(), jst.getUTCDate());
  if (Date.UTC(y, +r[1] - 1, +r[2]) < today) y++;
  return [String(y), r[1], r[2]];
}
const m = parseDate(T.date) && [null, ...parseDate(T.date)];
if (!m) fail(`乗車日を読み取れませんでした（例: 12/20）。受け取った値: "${T.date}"`);
T.date = `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
if (!T.station || T.station === '新宿') fail('新宿以外の駅を指定してください');
if (!['purchase', 'reserve', 'dryrun', 'probe', 'explore', 'tickets', 'change', 'change_dryrun'].includes(T.mode)) fail(`mode が不正です: ${T.mode}`);
const [Y, M, D] = [+m[1], +m[2], +m[3]];
const IS_CHANGE = T.mode === 'change' || T.mode === 'change_dryrun';
const IS_REAL = T.mode === 'purchase' || T.mode === 'change' || T.mode === 'reserve'; // 実際に購入・予約・変更する
const IS_RESERVE = T.mode === 'reserve'; // 「予約のみ」（支払いは後で）
// 予約のみは発車の一定時間前まで（サイトの表示では45分前）。監視の速さ・窓側ルールの切替もこの締切を基準にする
const RESERVE_LEAD_MIN = IS_RESERVE ? parseInt(env.RESERVE_LEAD_MIN || '45', 10) : 0;
const tk = T.ticket.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):?(\d{2})$/);
if (IS_CHANGE && !tk) fail(`変更するきっぷの指定が不正です: "${T.ticket}"（例: 2026-12-14 0838）`);
const TICKET = tk ? { date: `${tk[1]}-${tk[2]}-${tk[3]}`, dep: `${tk[4]}:${tk[5]}` } : null;
const FROM = T.direction === '新宿着' ? T.station : '新宿';
const TO = T.direction === '新宿着' ? '新宿' : T.station;
const toMin = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(2);
const WIN_FROM = toMin(T.timeFrom);
const WIN_TO = toMin(T.timeTo);
const pad = (n) => String(n).padStart(2, '0');
const windowStart = new Date(new Date(`${Y}-${pad(M)}-${pad(D)}T${T.timeFrom.slice(0, 2)}:${T.timeFrom.slice(2)}:00+09:00`).getTime() - RESERVE_LEAD_MIN * 60000);
const fastFrom = windowStart.getTime() - T.fastLeadMin * 60 * 1000; // ここから高頻度チェック
const turboFrom = windowStart.getTime() - T.turboLeadMin * 60 * 1000; // ここからさらに高頻度
const windowEnd = new Date(new Date(`${Y}-${pad(M)}-${pad(D)}T${T.timeTo.slice(0, 2)}:${T.timeTo.slice(2)}:00+09:00`).getTime() - RESERVE_LEAD_MIN * 60000);
const depTime = (depMin) => new Date(`${Y}-${pad(M)}-${pad(D)}T${pad(Math.floor(depMin / 60))}:${pad(depMin % 60)}:00+09:00`).getTime();
let reserveClosedBefore = 0; // 「予約のみ」が選べなかった列車の、発車までの残り分（これより発車が近い列車は開かない）
const LABEL = `${IS_CHANGE ? `変更(${TICKET.date.slice(5).replace('-', '/')} ${TICKET.dep}発のきっぷ) → ` : ''}${M}/${D} ${FROM}→${TO} ${T.timeFrom.slice(0, 2)}:${T.timeFrom.slice(2)}〜${T.timeTo.slice(0, 2)}:${T.timeTo.slice(2)} 大人${T.adults}${T.children ? ` 小児${T.children}` : ''}`;

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, env.TEST_FAST && ms > 5000 ? 50 : ms));

// ---------- 小道具 ----------
let snapNo = 0;
async function snap(page, name, keep = T.mode === 'probe') {
  const base = keep ? `${OUT}/${pad(++snapNo)}-${name}` : `${OUT}/last-${name}`;
  await page.screenshot({ path: `${base}.png`, fullPage: true }).catch(() => {});
  await fsp.writeFile(`${base}.html`, await page.content().catch(() => '')).catch(() => {});
  return `${base}.png`;
}

async function settle(page) {
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  // このサイトは読み込みが少なく、表示から約0.5秒で通信が落ち着く。待ちすぎないよう上限を短くする
  await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {});
  await sleep(100);
}

async function visible(loc) {
  return loc.isVisible().catch(() => false);
}

// 文言に一致する、表示中で押せるボタン/リンクを探す
async function findClickable(scope, re) {
  const loc = scope.getByRole('button', { name: re }).or(scope.getByRole('link', { name: re }));
  const n = await loc.count().catch(() => 0);
  for (let i = 0; i < n; i++) {
    const el = loc.nth(i);
    if ((await visible(el)) && (await el.isEnabled().catch(() => false))) return el;
  }
  return null;
}

// クリックで画面の移動が始まったら、次の画面が表示されるまで待つ（サイトの応答は数秒かかるため、
// 前の画面のまま読み取ってしまわないように）。移動しないクリック（ダイアログ等）は少し待つだけ
async function clickAndSettle(page, el, clickFn) {
  let navStarted = false;
  const onReq = (r) => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navStarted = true; };
  page.on('request', onReq);
  const committed = page.waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame(), timeout: 45000 }).catch(() => null);
  await el.scrollIntoViewIfNeeded().catch(() => {});
  if (clickFn) await clickFn();
  else await el.click();
  const t0 = Date.now();
  while (!navStarted && Date.now() - t0 < 700) await sleep(30);
  page.off('request', onReq);
  if (navStarted) {
    await committed;
    await page.waitForLoadState('domcontentloaded').catch(() => {});
  }
  await settle(page);
}

async function bodyText(page) {
  return (await page.locator('body').innerText().catch(() => '')).replace(/[ \t]+/g, ' ');
}

// ---------- 画面構造の記録（お試し実行用。値や個人情報は出さない）----------
async function dumpDom(page, label) {
  if (T.mode !== 'probe') return;
  const info = await page
    .evaluate(() => {
      const mask = (s) => String(s || '').replace(/[A-Za-z0-9_\-]{16,}/g, '…');
      const out = [];
      for (const e of document.querySelectorAll('input, select, button, a, textarea, label, [role=button], [onclick]')) {
        const r = e.getBoundingClientRect();
        const vis = !!(r.width || r.height);
        const tag = e.tagName.toLowerCase();
        const type = e.getAttribute('type') || '';
        if (type === 'hidden') { out.push(`hidden name=${e.name}`); continue; }
        const v = String(e.value || '');
        const val = /[/:]/.test(v) && v.length < 12 ? ` val=${v}` : '';
        const img = e.querySelector && e.querySelector('img');
        const txt = (e.innerText || e.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        const opts = tag === 'select' ? ` opts=[${[...e.options].slice(0, 6).map((o) => o.textContent.trim()).join('|')}…${e.options.length}]` : '';
        const cls = typeof e.className === 'string' ? e.className.slice(0, 50) : '';
        out.push(`${vis ? '' : '(非表示)'}<${tag} type=${type} id=${mask(e.id)} name=${mask(e.name || '')} class=${cls}${e.readOnly ? ' readonly' : ''}${e.checked ? ' checked' : ''}${e.disabled ? ' disabled' : ''}${val}${opts}${img ? ` img=${mask(img.getAttribute('alt') || (img.getAttribute('src') || '').split('/').pop())}` : ''}> ${txt}`);
      }
      return out.slice(0, 160).join('\n');
    })
    .catch((e) => `dump失敗: ${e.message}`);
  console.log(`\n===== 画面構造: ${label} (${page.url().replace(/[?#].*/, '')}) =====\n${info}\n`);
}

async function dumpHtml(page, css, label, max = 5000) {
  if (T.mode !== 'probe') return;
  const html = await page
    .locator(css)
    .first()
    .evaluate((e) => e.outerHTML)
    .catch(() => '');
  const clean = html.replace(/\s+/g, ' ').replace(/[A-Za-z0-9_\-]{24,}/g, '…').slice(0, max);
  console.log(`\n===== HTML: ${label} =====\n${clean}\n`);
}

// ---------- ログイン ----------
async function ensureLoggedIn(page) {
  const pwSel = cfg.css.loginPw || 'input[type=password]';
  if (!(await visible(page.locator(pwSel).first()))) {
    if (await visible(page.getByText(cfg.text.logout).first())) return;
    if (!(await findClickable(page, /ログイン/))) return;
    const tl0 = Date.now();
    await page.goto(new URL('login', cfg.startUrl).toString(), { waitUntil: 'domcontentloaded', timeout: 45000 });
    await settle(page);
    console.log(`  ログイン画面へ: ${Date.now() - tl0}ms → ${page.url().replace(/\d/g, '9')}`);
    if (!(await visible(page.locator(pwSel).first()))) return;
  }
  await dumpDom(page, 'ログイン画面');
  if (!env.LOGIN_ID || !env.LOGIN_PW) fail('LOGIN_ID / LOGIN_PW が設定されていません');
  const id = cfg.css.loginId
    ? page.locator(cfg.css.loginId).first()
    : page.getByPlaceholder('会員番号').or(page.getByLabel('会員番号')).first();
  const idLoc = (await visible(id))
    ? id
    : page.locator('input[type=text], input[type=tel], input[type=number], input:not([type])').filter({ visible: true }).first();
  await idLoc.fill(env.LOGIN_ID);
  await page.locator(pwSel).first().fill(env.LOGIN_PW);
  // ヘッダーにも「ログイン」リンクがあるため、フォームの送信ボタン（赤いログインボタン）を押す
  const form = page.locator(pwSel).first().locator('xpath=ancestor::form[1]');
  const btn = cfg.css.loginSubmit && (await visible(page.locator(cfg.css.loginSubmit).first()))
    ? page.locator(cfg.css.loginSubmit).first()
    : (await form.count()) ? form.locator('button[type=submit], input[type=submit], button:not([type])').first() : page.locator('button[type=submit], input[type=submit]').first();
  const tl = Date.now();
  await btn.click();
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  console.log(`  ログインボタン→画面表示: ${Date.now() - tl}ms`);
  await settle(page);
  console.log(`  ログイン後の表示待ち: ${Date.now() - tl}ms → ${page.url().replace(/\d/g, '9')}`);
  if (await visible(page.locator(pwSel).first())) {
    const shot = await snap(page, 'login-failed', true);
    await notify('ログインできませんでした', '会員番号かパスワードを確認してください。アカウントロックを避けるため監視を止めました。', { priority: 'high', tags: 'warning', file: shot });
    process.exit(1);
  }
  await saveSession(page.context()); // 次回はログインを省けるように保存
}

// ---------- 検索フォーム ----------
async function setInputValue(loc, value) {
  await loc.evaluate((el, v) => {
    el.removeAttribute('readonly');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, v);
    for (const t of ['input', 'change', 'blur']) el.dispatchEvent(new Event(t, { bubbles: true }));
  }, value);
}

async function findInputByValue(page, re) {
  const inputs = page.locator('input:not([type=hidden])');
  const n = await inputs.count();
  for (let i = 0; i < n; i++) {
    const el = inputs.nth(i);
    if ((await visible(el)) && re.test(await el.inputValue().catch(() => ''))) return el;
  }
  return null;
}

async function selectsInfo(page) {
  return page.$$eval('select', (ss) =>
    ss.map((s, i) => ({
      i,
      visible: !!(s.offsetWidth || s.offsetHeight || s.getClientRects().length),
      opts: [...s.options].map((o) => ({ v: o.value, t: o.textContent.trim() })),
    }))
  );
}


class NotOnSale extends Error {}

async function openSearch(page) {
  if (await visible(page.getByText(/ご利用区間の指定|出発駅/).first())) return;
  const nr = await findClickable(page, cfg.text.newReserve);
  if (!nr) throw new Error('「新規予約」が見つかりません');
  await clickAndSettle(page, nr);
}

// 駅名の表記ゆれ（ヶ/ケ、新松田/松田 など）を吸収
const norm = (s) => s.replace(/駅$/, '').replace(/ヶ/g, 'ケ').replace(/\s/g, '');
const ALIAS = { 新松田: '松田' };
const findStationName = (n) => ALIAS[n] || n;
function findStation(opts, name) {
  const n = norm(name);
  return opts.find((o) => norm(o.t) === n) || opts.find((o) => norm(o.t) === norm(ALIAS[name] || '')) || opts.find((o) => norm(o.t).startsWith(n));
}

async function optionsOf(loc) {
  return loc.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
}

// 「空席照会」ボタン。画面上部に「新規空席照会」というリンクもあるので、検索フォームの中のボタンだけを探す
async function findSearchSubmit(page) {
  const form = page.locator('#s_eki_cod').first().locator('xpath=ancestor::form[1]');
  if (await form.count()) {
    const b = await findClickable(form, /^\s*空席照会\s*$/);
    if (b) return b;
    const sub = form.locator('button[type=submit], input[type=submit]').filter({ visible: true }).first();
    if (await sub.count()) return sub;
  }
  return findClickable(page, /^\s*空席照会\s*$/);
}

async function fillSearch(page) {
  await dumpDom(page, '検索画面');
  const iso = `${Y}-${pad(M)}-${pad(D)}`;
  // 当日で出発時刻を過ぎている場合は、今の時刻で照会する（過ぎた時刻ではサイトが列車を出さないため）
  const jstNow = new Date(Date.now() + 9 * 3600e3);
  const isToday = jstNow.getUTCFullYear() === Y && jstNow.getUTCMonth() + 1 === M && jstNow.getUTCDate() === D;
  const qFrom = isToday ? Math.max(WIN_FROM, jstNow.getUTCHours() * 60 + jstNow.getUTCMinutes()) : WIN_FROM;
  const hhmm = `${pad(Math.floor(qFrom / 60))}:${pad(qFrom % 60)}`;

  // 乗車日・時間（<input type=date/time> は fill、文字入力欄なら値を直接入れる）
  for (const [css, isoVal, textVal, re, label] of [
    [cfg.css.date, iso, `${Y}/${pad(M)}/${pad(D)}`, /^\d{4}\/\d{1,2}\/\d{1,2}$/, '乗車日'],
    [cfg.css.time, hhmm, `${Math.floor(qFrom / 60)}:${pad(qFrom % 60)}`, /^\d{1,2}:\d{2}$/, '時間'],
  ]) {
    let loc = css ? page.locator(css).first() : null;
    if (!loc || !(await loc.count())) loc = (await findInputByValue(page, re)) || page.getByLabel(label).first();
    const type = await loc.getAttribute('type').catch(() => '');
    if (type === 'date' || type === 'time') await loc.fill(isoVal);
    else await setInputValue(loc, textVal);
  }
  if (cfg.css.depMode && (await page.locator(cfg.css.depMode).count())) await page.locator(cfg.css.depMode).check({ force: true }).catch(() => {});

  if (T.mode === 'probe' && cfg.css.from && (await page.locator(cfg.css.from).count())) {
    console.log('駅の選択肢: ' + (await optionsOf(page.locator(cfg.css.from).first())).map((o) => o.t).join('、'));
  }
  // 出発駅・到着駅
  const stSelects = async () => {
    const all = (await selectsInfo(page)).filter((s) => s.visible && findStation(s.opts, '新宿') && findStation(s.opts, '小田原'));
    return all.map((s) => page.locator('select').nth(s.i));
  };
  const stationLoc = async (key, n) => {
    let loc = cfg.css[key] ? page.locator(cfg.css[key]).first() : null;
    if (!loc || !(await loc.count())) loc = (await stSelects())[n];
    if (!loc) throw new Error('駅のプルダウンが見つかりません');
    return loc;
  };
  const selectedText = (loc) => loc.evaluate((e) => (e.options[e.selectedIndex] ? e.options[e.selectedIndex].text : '').trim()).catch(() => '');
  // 出発駅を変えると、サイト側で到着駅の選択肢が読み込み直される（遅いと選んだ到着駅が上書きされる）。
  // 選んだ後に両方の値を確かめ、違っていれば選び直す
  for (let tryNo = 0; tryNo < 4; tryNo++) {
    for (const [key, n, name] of [['from', 0, FROM], ['to', 1, TO]]) {
      const loc = await stationLoc(key, n);
      const opt = findStation(await optionsOf(loc), name);
      if (!opt) throw new Error(`駅「${name}」が選択肢にありません（${(await optionsOf(loc)).map((o) => o.t).join('、')}）`);
      if (norm(await selectedText(loc)) !== norm(opt.t)) {
        await loc.selectOption(opt.v);
        await settle(page);
      }
    }
    await sleep(tryNo === 0 ? 300 : 1000);
    const f = norm(await selectedText(await stationLoc('from', 0)));
    const t = norm(await selectedText(await stationLoc('to', 1)));
    if (f === norm(findStationName(FROM)) && t === norm(findStationName(TO))) break;
    console.log(`  駅の選択が変わっていたので選び直します（出発:${f} 到着:${t}）`);
    if (tryNo === 3) throw new Error(`駅を正しく選べませんでした（出発:${f} 到着:${t}）`);
  }

  // おとな・こども
  const nums = (await selectsInfo(page)).filter((s) => s.visible && s.opts.length && s.opts.every((o) => /^\d{1,2}$/.test(o.t)));
  for (const [key, idx, n, what] of [['adults', 0, T.adults, 'おとな'], ['children', 1, T.children, 'こども']]) {
    let loc = cfg.css[key] ? page.locator(cfg.css[key]).first() : null;
    if (!loc || !(await loc.count())) loc = nums[idx] ? page.locator('select').nth(nums[idx].i) : null;
    if (loc && (await loc.isDisabled().catch(() => false))) continue; // 列車変更では人数は変えられない
    if (!loc) {
      if ((what === 'おとな' && n !== 1) || (what === 'こども' && n > 0)) throw new Error(`${what}の人数欄が見つかりません`);
      continue;
    }
    const o = (await optionsOf(loc)).find((x) => parseInt(x.t, 10) === n);
    if (!o) throw new Error(`${what} ${n}人 は選択できません`);
    await loc.selectOption(o.v);
  }
  await dumpDom(page, '検索条件を入れた後');
}

// ---------- 検索結果 ----------
// 「07:06 秦野 → 08:05 新宿」を含むカードごとに、選択ボタンと席種ごとの空き状況を読む
async function readTrains(page) {
  return page.evaluate(() => {
    const timeRe = /(\d{1,2}):(\d{2})\s*[^\d\s:]+\s*[→⇒➞➔>]?\s*(\d{1,2}):(\d{2})/;
    const clickSel = 'a, button, input[type=image], input[type=submit], input[type=button], [onclick], [role=button]';
    const seen = new Set();
    const cards = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    const leaves = [];
    while (walker.nextNode()) {
      const e = walker.currentNode;
      if (timeRe.test(e.innerText || '') && ![...e.children].some((c) => timeRe.test(c.innerText || ''))) leaves.push(e);
    }
    for (const leaf of leaves) {
      let card = leaf;
      while (card.parentElement && !card.querySelector(clickSel)) card = card.parentElement;
      // 1つのカードに列車が1本だけ含まれる範囲にとどめる
      if (!card || seen.has(card)) continue;
      const count = (card.innerText.match(new RegExp(timeRe.source, 'g')) || []).length;
      if (count > 1) continue;
      seen.add(card);
      const idx = cards.length;
      const btn = card.querySelector(clickSel);
      btn.setAttribute('data-rcbot', String(idx));
      const tm = (leaf.innerText || '').match(timeRe);
      // 席種ごとの記号: テキストの ○× と、画像の alt / src / class を合わせて判定材料にする
      const seats = [];
      for (const el of card.querySelectorAll('*')) {
        const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
        if (!/一般席|展望席|スーパーシート|サルーン|シート/.test(own)) continue;
        const scope = el.querySelector('img, i, svg') ? el : el.parentElement || el;
        const marks = [...scope.querySelectorAll('img, i, span, svg')].map((x) => [x.getAttribute('alt'), x.getAttribute('src'), typeof x.className === 'string' ? x.className : x.getAttribute('class'), x.textContent && x.textContent.length < 3 ? x.textContent : ''].join(' ')).join(' ');
        seats.push({ name: own, around: ((scope.innerText || '') + ' ' + marks).replace(/\s+/g, ' ').slice(0, 200) });
      }
      cards.push({
        idx,
        text: (card.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160),
        dep: +tm[1] * 60 + +tm[2],
        disabled: !!(btn.disabled || /disabled/.test(btn.className || '')),
        seats,
      });
    }
    return cards;
  });
}

function seatAvailable(s) {
  const a = s.around;
  const n = a.match(/\((\d+)\s*席\)/);
  if (n) return +n[1] > 0;
  if (/[×✕✖]|batsu|cross|full|soldout|満席/i.test(a)) return false;
  if (/[○◯〇△]|maru|sankaku|triangle|circle|空席|残/i.test(a)) return true;
  return null; // 判定不能
}

// 一般席だけを対象にする（展望席などは買わない）
const isGeneral = (s) => /^\s*一般席/.test(s.name);
function trainAvailable(t) {
  if (t.disabled) return false;
  const g = t.seats.filter(isGeneral);
  if (!g.length) return false;
  return seatAvailable(g[0]);
}

// 照会結果の列車一覧（選択ボタン）が表示されるまで待つ。列車が無い場合の案内が出たらすぐ戻る
async function waitTrainList(page) {
  await page.waitForFunction(() => !!document.querySelector('a[href*="seatReservation"], a[href*="vacantSeatInquiry/page"] img, a img[src*="sentaku"]') || /\s0件|ありません|該当する列車/.test(document.body ? document.body.innerText : ''), null, { timeout: 8000 }).catch(() => {});
}

let lastSearchPaged = false; // 「後列車」で次のページへ進んだか（進んだ場合は再読み込みでの照会を使わない）
async function searchAll(page) {
  const all = [];
  lastSearchPaged = false;
  for (let p = 0; p < 6; p++) {
    await waitTrainList(page);
    const text = await bodyText(page);
    if (cfg.text.notOnSale.test(text) && !/→/.test(text)) throw new NotOnSale('乗車日がまだ照会できません');
    const trains = await readTrains(page);
    all.push(...trains.map((t) => ({ ...t, page: p })));
    const last = trains[trains.length - 1];
    if (!trains.length || !last || last.dep >= WIN_TO) break;
    const more = await findClickable(page, cfg.text.nextTrains);
    if (!more) break;
    // 次のページで空席が見つかった場合に備え、今のページで候補があればここで止める
    if (T.mode !== 'probe' && trains.some((t) => t.dep >= WIN_FROM && t.dep <= WIN_TO && trainAvailable(t))) break;
    lastSearchPaged = true;
    await clickAndSettle(page, more);
  }
  return all;
}

// ---------- 購入 ----------
function parsePoints(text) {
  const num = (re) => {
    const m = text.match(re);
    return m ? parseInt(m[1].replace(/,/g, ''), 10) : null;
  };
  return {
    fee: num(/特急料金\s*([\d,]+)\s*point/i),
    balance: num(/特急ポイント\s*残額\s*([\d,]+)\s*point/i),
  };
}

function verifyDetail(text) {
  const problems = [];
  // 「12月08日」のように0埋めされる場合と「12月8日」の両方に対応
  if (!new RegExp(`(^|\\D)0?${M}月0?${D}日`).test(text)) problems.push('乗車日');
  const sec = text.match(/(\d{1,2}):(\d{2})\s*([^\d\s:]+)\s*[→⇒➞➔>]?\s*(\d{1,2}):(\d{2})\s*([^\d\s:]+)/);
  if (!sec || norm(sec[3]) !== norm(findStationName(FROM)) || norm(sec[6]) !== norm(findStationName(TO))) problems.push('区間');
  if (!new RegExp(`おとな\\s*[:：]\\s*${T.adults}\\b`).test(text)) problems.push('おとなの人数');
  if (!new RegExp(`こども\\s*[:：]\\s*${T.children}\\b`).test(text)) problems.push('こどもの人数');
  return problems;
}

// ---------- 座席の選び方（シートマップ）----------
// 号車の優先順。存在しない号車は飛ばす
// 新宿着（→新宿へ）と新宿発（新宿から→）で優先順を変える
const CAR_ORDER = T.direction === '新宿発' ? [8, 9, 10, 7, 5, 6, 4, 3, 2, 1] : [5, 8, 9, 10, 4, 6, 7, 3, 2, 1];
// 号車の中での座席番号（列）の優先順。ここに無い番号は最後に、小さい順で
const ROW_ORDER = T.direction === '新宿発'
  ? [17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
  : [4, 6, 8, 10, 5, 7, 9, 11, 12, 13, 14, 15, 16, 17, 3, 2, 1];
const COLS_WINDOW = T.windowSide === 'D' ? ['D', 'A'] : ['A', 'D'];
const COLS_AISLE = T.windowSide === 'D' ? ['C', 'B'] : ['B', 'C'];




// 規則: 1) A/D列の空き席を号車の優先順に探す 2) 無ければ B/C列を同じ号車順で（allowAisle のときだけ）
// current を渡すと、それより良い席のときだけ選ぶ（同じ列車での席の変更用）
async function pickSeat(page, opts) {
  const t0 = Date.now();
  let r;
  for (let k = 0; ; k++) {
    try {
      r = await pickSeatInner(page, opts);
      break;
    } catch (e) {
      // シートマップの切り替えで画面が読み込み直された場合は、読み込みを待ってやり直す
      if (k >= 2 || !/Execution context was destroyed|navigation|Target closed/i.test(e.message)) throw e;
      console.log('  画面が読み込み直されたので、座席選びをやり直します');
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      await settle(page);
    }
  }
  console.log(`座席選び: ${Date.now() - t0}ms（号車を${r.scanned ?? '?'}両確認）`);
  return r;
}
// 号車の切り替え・空席の読み取り・座席のクリックを、ブラウザの中でまとめて行う（やり取りの待ち時間を減らすため）
async function pickSeatInner(page, { allowAisle, current = null }) {
  if (!(await page.locator('#seatmap_choice_id').count())) return { error: 'シートマップの選択欄が見つかりません' };
  const r = await page.evaluate(async ({ order, rowOrder, colsW, colsA, allowAisle, current }) => {
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const curCar = () => parseInt(document.querySelector('.seat_map_gousha_label')?.textContent || '', 10);
    const waitFor = async (fn, ms, what) => {
      const t0 = performance.now();
      while (!fn()) {
        if (performance.now() - t0 > ms) throw new Error(`${what}の表示を待ちきれませんでした`);
        await sleep(25);
      }
    };
    const times = [];
    let t0 = performance.now();
    const cb = document.querySelector('#seatmap_choice_id');
    if (!cb.checked) cb.click();
    await waitFor(() => !Number.isNaN(curCar()), 10000, 'シートマップ');
    times.push(`表示${Math.round(performance.now() - t0)}`);
    const exist = [...new Set([...document.querySelectorAll('label[for^="carriage-"]')].map((l) => parseInt((l.getAttribute('for') || '').split('-')[1], 10)).filter((n) => n > 0))];
    const cars = [...order.filter((c) => exist.includes(c)), ...exist.filter((c) => !order.includes(c))];
    const show = async (n) => {
      if (curCar() === n) return true;
      const lab = [...document.querySelectorAll(`label[for^="carriage-${String(n).padStart(2, '0')}-"]`)].find((l) => l.offsetParent !== null);
      if (!lab) return false;
      t0 = performance.now();
      lab.click();
      await waitFor(() => curCar() === n, 8000, `${n}号車`);
      times.push(`${n}号車${Math.round(performance.now() - t0)}`);
      return true;
    };
    const read = () => [...document.querySelectorAll('input.seat_checkbox')].map((e) => {
      const lab = e.nextElementSibling;
      const m = (lab?.textContent || '').trim().match(/^(\d{1,2})([A-D])$/);
      if (!m) return null;
      // 優先シート（車いす席・介助者席。5・8号車にある）は、同じ号車の普通の席より後回しにする
      const priority = e.getAttribute('data-wheelchair') === 'true' || !!lab.querySelector('.icon-wc-seat, .icon-care-seat, .icon-seatmap-wheelchair');
      return { id: e.id, row: +m[1], col: m[2], priority, free: !e.disabled && !/disabled_seat/.test(e.className) };
    }).filter(Boolean);
    const rank = (car, col, priority) => {
      const ci = cars.indexOf(car);
      const tier = colsW.includes(col) ? 0 : 1;
      return tier * 10000 + (ci < 0 ? 999 : ci) * 10 + (priority ? 2 : 0) + (tier === 0 ? colsW.indexOf(col) : colsA.indexOf(col));
    };
    const rowRank = (r) => (rowOrder.includes(r) ? rowOrder.indexOf(r) : 100 + r);
    // 同じ号車の中では、普通の席 → 優先シート。その中で列（A/D など）の優先順 → 座席番号の優先順
    const pickIn = (seats, cols) => {
      for (const pr of [false, true]) for (const col of cols) {
        const st = seats.filter((x) => x.free && x.col === col && x.priority === pr).sort((a, b) => rowRank(a.row) - rowRank(b.row))[0];
        if (st) return st;
      }
      return null;
    };
    const cache = {};
    let best = null;
    for (const car of cars) {
      if (!(await show(car))) continue;
      const seats = read();
      cache[car] = seats;
      const st = pickIn(seats, colsW);
      if (st) { best = { car, ...st }; break; }
    }
    if (!best && allowAisle) {
      for (const car of cars) {
        const st = pickIn(cache[car] || [], colsA);
        if (st) { best = { car, ...st }; break; }
      }
    }
    const scanned = Object.keys(cache).length;
    if (!best) return { none: true, scanned, times };
    best.rank = rank(best.car, best.col, best.priority);
    if (current && best.rank >= rank(current.car, current.col, current.priority)) return { none: true, notBetter: true, scanned, times };
    await show(best.car);
    const input = document.getElementById(best.id);
    if (!input.checked) document.querySelector(`label[for="${best.id}"]`)?.click();
    if (!input.checked) input.click();
    if (!input.checked) return { error: '座席を選べませんでした', scanned, times };
    return { seat: best, scanned, times };
  }, { order: CAR_ORDER, rowOrder: ROW_ORDER, colsW: COLS_WINDOW, colsA: COLS_AISLE, allowAisle, current: current && current.car ? { car: current.car, col: current.col } : null });
  if (r.times?.length) console.log(`  内訳(ms): ${r.times.join(' / ')}`);
  if (r.seat) r.seat.label = `${r.seat.car}号車 ${r.seat.row}${r.seat.col}席${r.seat.priority ? '（優先シート）' : ''}`;
  return r;
}

const windowOnlyNow = () => Date.now() < turboFrom;
// 詳細画面: 一般席・シートマップから座席を選ぶ・購入
async function prepareDetail(page, train, current) {
  const tog = page.getByLabel(/^\s*一般席\s*$/).first();
  if ((await tog.count()) && !(await tog.isChecked().catch(() => true))) {
    await tog.check({ force: true }).catch(() => {});
    await settle(page);
  }
  // 「窓側だけ」のオプションなら、出発20分前を過ぎても通路側（B・C列）は選ばない
  const r = await pickSeat(page, { allowAisle: !windowOnlyNow() && !T.windowOnlyAlways, current });
  if (r.error) throw new Error(r.error);
  if (r.none) return null;
  if (IS_RESERVE) {
    // 予約のみ: 選べなければ（締切を過ぎていれば）何もしない
    const res = page.getByLabel(cfg.text.reserveToggle).first();
    if (!(await res.count())) throw new Error('「予約のみ」の選択欄が見つかりません');
    if (await res.isDisabled().catch(() => true)) return { reserveClosed: true };
    if (!(await res.isChecked().catch(() => false))) await res.check({ force: true }).catch(() => {});
    if (!(await res.isChecked().catch(() => false))) throw new Error('「予約のみ」を選べませんでした');
    return r.seat;
  }
  const buyTog = page.getByLabel(cfg.text.purchaseToggle).first();
  if ((await buyTog.count()) && !(await buyTog.isChecked().catch(() => true)) && !(await buyTog.isDisabled().catch(() => true))) await buyTog.check({ force: true }).catch(() => {});
  return r.seat;
}

// 列車の詳細（座席選び・購入）は別のタブで開く。照会結果のタブはそのまま残し、次の照会は再読み込みだけで済ませる
let detailTab = null;
let lastPage = null;
class LoggedOut extends Error {}
async function book(listPage, train, current = null) {
  const tb = Date.now();
  const sel = listPage.locator(`[data-rcbot="${train.idx}"]`).first();
  const href = await sel.getAttribute('href').catch(() => null);
  // 列車の詳細は、照会結果の画面からそのまま開く（別のタブで開くとサイトにログアウト扱いされるため）
  const page = listPage;
  resultsReady = false; // 照会結果の画面から離れるので、次の照会は検索からやり直す
  void href;
  await clickAndSettle(page, sel, () => sel.click({ timeout: 8000 }).catch(() => sel.evaluate((e) => e.click())));
  lastPage = page;
  console.log(`詳細画面を開く: ${Date.now() - tb}ms`);
  if (/\/login/.test(page.url())) {
    // 保存したログイン状態では、照会はできても購入画面の前でログインを求められることがある。
    // その場でログインすると、サイトが列車の詳細画面に戻してくれる
    console.log('  詳細画面の前でログインを求められたので、ログインします');
    await ensureLoggedIn(page);
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    if (/\/login/.test(page.url()) || !/座席種別|seatReservation/.test(page.url() + (await bodyText(page)))) throw new LoggedOut('ログインが切れていました');
    console.log(`  ログインして詳細画面に戻りました: ${Date.now() - tb}ms`);
  }
  let text = await bodyText(page);
  await dumpDom(page, '列車の詳細画面');
  if (cfg.text.seatGone.test(text) && !/座席種別/.test(text)) return 'gone';
  // 変更モードでは、必ず「列車変更」の画面であることを確かめる（新規購入になってしまうのを防ぐ）
  if (IS_CHANGE && !/列車変更/.test(text)) throw new Error('列車変更の画面ではありません。安全のため中止します');
  if (!IS_CHANGE && /列車変更/.test(text)) throw new Error('新規購入のはずが列車変更の画面です。安全のため中止します');

  const problems = verifyDetail(text);
  const { fee, balance } = parsePoints(text);
  if (problems.length) {
    const shot = await snap(page, 'verify', true);
    if (T.mode === 'probe') return { probe: true, problems, fee, balance };
    await notify(`${IS_CHANGE ? '変更' : '購入'}を中止しました`, `詳細画面の${problems.join('・')}が指定と一致しません。\n${LABEL}`, { priority: 'high', tags: 'warning', file: shot });
    return 'verify-failed';
  }
  if (!IS_CHANGE && !IS_RESERVE && fee != null && balance != null && fee > balance) {
    const shot = await snap(page, 'points', true);
    await notify('ポイント不足のため購入しません', `${LABEL}\n${train.text.slice(0, 60)}\n特急料金 ${fee} point / 残高 ${balance} point\nポイントをチャージしてから監視を開始し直してください。`, { priority: 'high', tags: 'warning', file: shot });
    return 'no-points';
  }

  const seat = await prepareDetail(page, train, current);
  await dumpDom(page, '座席を選んだ後');
  if (seat && seat.reserveClosed) {
    const left = Math.floor((depTime(train.dep) - Date.now()) / 60000);
    reserveClosedBefore = Math.max(reserveClosedBefore, left + 1);
    console.log(`「予約のみ」の受付が終わっています（発車${left}分前）。この列車は見送ります`);
    return 'gone';
  }
  if (!seat) {
    if (windowOnlyNow() && !IS_CHANGE && T.mode !== 'probe') await windowFail(page, train);
    else console.log('条件に合う座席がありませんでした');
    return 'gone';
  }
  train.seat = seat.label;
  if (T.mode === 'probe') return { probe: true, problems, fee, balance, seat: seat.label };

  const btnRe = IS_CHANGE ? cfg.text.changeButton : cfg.text.buyButton;
  const btn = await findClickable(page, btnRe);
  if (!btn) throw new Error(`「${IS_CHANGE ? '変更' : '購入'}」ボタンが見つかりません`);
  if (!IS_REAL) return { dry: true, shot: await snap(page, 'before-buy', true), fee, balance };
  // 本番は記録用の画面写真を撮らずにすぐ実行する（写真は後で撮る）

  await clickAndSettle(page, btn);
  // 普通の席は「購入」だけで次の画面へ進む。優先シートなどは確認画面（購入実行／予約実行／変更実行）が出るので押す。
  // ※ 画面上部の「予約/購入 完了」という手順表示を完了と誤認しないよう、ここでは完了の判定をしない
  for (let step = 0; step < 3; step++) {
    const c = await waitConfirmOrLeave(page, step === 0 ? 8000 : 1500);
    if (!c) break;
    await clickAndSettle(page, c);
  }
  text = await bodyText(page);
  if (cfg.text.pointShort.test(text)) return 'no-points';
  // まだ座席を選ぶ画面のままなら、確定していない（先に取られた等）ので監視を続ける
  if (/座席種別選択/.test(text) && (await findClickable(page, btnRe))) {
    console.log('座席を確保できませんでした（先に取られた可能性）。監視を続けます');
    return 'gone';
  }
  // 座席を選ぶ画面から次の画面へ進んだので、完了として通知する（結果は本人が予約一覧で確認する）
  if (cfg.text.seatGone.test(text) && !cfg.text.done.test(text)) {
    console.log('座席を確保できませんでした（先に取られた可能性）。監視を続けます');
    return 'gone';
  }
  return 'booked';
}

// 確認画面のボタンが出たらそれを返す。座席を選ぶ画面から離れた（次の画面へ進んだ）ら null を返す
async function waitConfirmOrLeave(page, ms) {
  const end = Date.now() + ms;
  do {
    const el = await findClickable(page, cfg.text.confirmButton);
    if (el) return el;
    const still = await page.locator('#seatmap_choice_id').count().catch(() => 0);
    if (!still) {
      await settle(page);
      return null;
    }
    await sleep(150);
  } while (Date.now() < end);
  return null;
}


async function windowFail(page, train) {
  {
    console.log('窓側の席が取れませんでした。監視を続けます');
    if (!windowFailNotified) {
      windowFailNotified = true;
      const s1 = await snap(page, 'window-fail', true);
      await notify('窓側が取れず見送りました', `${LABEL}
${train.text.slice(0, 60)}
空きはありますが窓側（A・D列）ではありませんでした。出発${T.turboLeadMin}分前からは通路側（B・C列）でも購入します。`, { tags: 'information_source', file: s1 });
    }
    return 'gone';
  }
}

// ---------- 1回分のチェック ----------
// 前回の照会結果のタブを再読み込みして、もう一度照会する（検索画面を開き直すより約半分の時間で済む）
let resultsReady = false;
async function reloadResults(page) {
  if (!resultsReady) return null;
  resultsReady = false;
  const t0 = Date.now();
  const ok = await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }).then(() => true).catch(() => false);
  if (!ok || /\/login/.test(page.url()) || !/空席状況/.test(await page.title().catch(() => ''))) return null;
  if (IS_CHANGE && !/列車変更/.test(await bodyText(page))) return null;
  await waitTrainList(page);
  const trains = await readTrains(page);
  if (!trains.length) return null;
  resultsReady = true;
  console.log(`  照会（再読み込み）: ${Date.now() - t0}ms`);
  return trains;
}

// 検索画面（新規予約）のURL。トップを経由せず直接開く。ログインが切れていればログイン画面に飛ばされ、
// ログイン後にサイトが検索画面へ戻してくれる
let searchUrl = new URL(cfg.searchPath, cfg.startUrl).toString();
const onSearchPage = async (page) => (await visible(page.locator('#s_eki_cod').first())) || (await visible(page.getByText(/ご利用区間の指定/).first()));
async function attempt(page) {
  if (IS_CHANGE) return attemptChange(page);
  if (T.mode !== 'probe') {
    const quick = await reloadResults(page);
    if (quick) return tryCandidates(page, quick, null);
  }
  let ready = false;
  if (searchUrl) {
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await settle(page);
    // 空席照会はログインしなくても使えてしまうため、ログイン画面に飛ばされなくても
    // 画面上部に「ログイン」が出ていれば（ログインが切れていれば）ここでログインしておく。
    // そうしないと、購入の直前でログインを求められて遅くなる
    const needLogin = (await visible(page.locator('input[type=password]').first())) || !(await visible(page.getByText(cfg.text.logout).first()));
    if (needLogin) {
      await ensureLoggedIn(page);
      if (!(await onSearchPage(page))) {
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        await settle(page);
      }
    }
    ready = (await onSearchPage(page)) && !(await visible(page.locator('input[type=password]').first()));
  }
  if (!ready) {
    await page.goto(cfg.startUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await settle(page);
    await dumpDom(page, 'トップ画面');
    await ensureLoggedIn(page);
    await dumpDom(page, 'ログイン後');
    await openSearch(page);
    searchUrl = page.url();
  }
  await fillSearch(page);
  const submit = await findSearchSubmit(page);
  if (!submit) throw new Error('「空席照会」ボタンが見つかりません');
  const netlog = [];
  const onResp = (r) => { if (r.request().resourceType() === 'document' || r.request().method() === 'POST') netlog.push(`${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '').replace(/\d/g, '9')} → ${r.status()}${r.headers().location ? ' ' + r.headers().location.replace(/^https?:\/\/[^/]+/, '') : ''}`); };
  if (T.mode === 'probe') {
    page.on('response', onResp);
    const before = await page.$$eval('input:not([type=hidden]), select', (es) => es.filter((e) => e.offsetParent !== null).map((e) => `${e.id || e.name}=${e.tagName === 'SELECT' ? e.options[e.selectedIndex]?.text : e.value}`).slice(0, 10));
    console.log(`照会前の入力値: ${before.join(', ')}`);
  }
  await clickAndSettle(page, submit);
  if (T.mode === 'probe') { page.off('response', onResp); console.log(`照会の通信: ${netlog.join(' | ')}`); }
  await dumpDom(page, '検索結果');
  const trains = await searchAll(page);
  const shot = T.mode === 'probe' ? await snap(page, 'results') : null;

  if (T.mode === 'probe') {
    if (!trains.length) {
      // 列車が読めないときは、照会結果の画面に出ている案内文を記録する（氏名などは出さない）
      const lines = (await page.locator('body').innerText().catch(() => '')).split('\n').map((l) => l.trim()).filter((l) => /列車|件|ありません|できません|時刻|発車|照会|エラー|選択/.test(l) && !/様/.test(l));
      console.log(`照会結果の画面: ${page.url().replace(/\d/g, '9')} / ${lines.slice(0, 15).join(' | ').slice(0, 800)}`);
      const errs = await page.$$eval('[class*=error], [class*=invalid], [class*=alert], .text-danger, [class*=warning], .modal.show', (es) => es.filter((e) => e.offsetParent !== null).map((e) => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 8));
      const vals = await page.$$eval('input:not([type=hidden]), select', (es) => es.filter((e) => e.offsetParent !== null).map((e) => `${e.id || e.name}=${e.tagName === 'SELECT' ? e.options[e.selectedIndex]?.text : e.value}`).slice(0, 12));
      console.log(`エラー表示: ${errs.join(' | ')} / 入力値: ${vals.join(', ')}`);
      const card = await page.evaluate(() => {
        const leaf = [...document.querySelectorAll('body *')].find((e) => /\d{1,2}:\d{2}/.test(e.textContent || '') && e.children.length === 0);
        let c = leaf;
        for (let i = 0; i < 6 && c && c.parentElement; i++) c = c.parentElement;
        return c ? c.outerHTML.replace(/\s+/g, ' ').slice(0, 3000) : '(なし)';
      });
      console.log(`列車カードのHTML: ${card}`);
    }
    console.log('--- 読み取れた列車 ---');
    for (const t of trains) {
      console.log(`${{ true: '◯', false: '×', null: '？' }[String(trainAvailable(t))]} ${t.text}`);
      for (const s of t.seats) console.log(`    ${s.name}: ${{ true: '空き', false: 'なし', null: '判定不能' }[String(seatAvailable(s))]} | ${s.around}`);
    }
    // 時間帯内の列車の空き状況と、最初に空いている列車で今取れそうな座席を通知する（購入はしない）
    const hm = (x) => `${pad(Math.floor(x / 60))}:${pad(x % 60)}`;
    const nm = (t) => t.text.replace(/^列車名/, '').replace(/\s*(時刻)?\s*\d{1,2}:\d{2}.*$/, '').trim();
    const inWin = trains.filter((t) => t.dep >= WIN_FROM && t.dep <= WIN_TO).sort((x, y) => x.dep - y.dep);
    const lines = inWin.map((t) => `${trainAvailable(t) ? '◯' : '×'} ${hm(t.dep)}発 ${nm(t)}`);
    const t = inWin.find((x) => trainAvailable(x));
    let seatLine = '';
    if (t) {
      // 一覧の後ろのページまで読んだので、照会し直してその列車を探してから詳細を開く
      let target = (await readTrains(page)).find((x) => x.dep === t.dep && x.text === t.text);
      if (!target) {
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await settle(page);
        await fillSearch(page);
        await clickAndSettle(page, await findSearchSubmit(page));
        for (let p = 0; p < 6 && !target; p++) {
          await waitTrainList(page);
          target = (await readTrains(page)).find((x) => x.dep === t.dep && x.text === t.text);
          if (target) break;
          const more = await findClickable(page, cfg.text.nextTrains);
          if (!more) break;
          await clickAndSettle(page, more);
        }
      }
      const r = target ? await book(page, target).catch((e) => ({ error: e.message })) : null;
      console.log(`詳細の結果: ${typeof r === 'string' ? r : JSON.stringify({ problems: r?.problems, seat: r?.seat, error: r?.error, fee: r?.fee, balance: r?.balance })} / ${(lastPage || page).url().replace(/\d/g, '9')}`);
      if (r && r.seat) seatLine = `\n→ ${hm(t.dep)}発で今取れそうな席: ${r.seat}`;
      else if (r === 'gone') seatLine = `\n→ ${hm(t.dep)}発は、条件（${windowOnlyNow() ? '窓側のA・D列' : '座席の条件'}）に合う席がありません`;
    }
    await notify('空席照会の結果', `${LABEL}\n${lines.join('\n') || '時間帯内の列車はありません'}${seatLine}`, { tags: 'mag' });
    return 'probe';
  }

  resultsReady = !lastSearchPaged;
  return tryCandidates(page, trains, null);
}

// 時間帯内で一般席が空いている列車を早い順に、条件に合う座席が取れるまで試す（最大3本）
async function tryCandidates(page, trains, current) {
  const hits = trains
    .filter((t) => t.dep >= WIN_FROM && t.dep <= WIN_TO && trainAvailable(t))
    // 予約のみ: 受付が終わった列車（発車が近すぎる列車）は開かない
    .filter((t) => !IS_RESERVE || depTime(t.dep) - Date.now() > Math.max(reserveClosedBefore, 0) * 60000)
    .sort((a, b) => a.dep - b.dep);
  for (let i = 0; i < Math.min(3, hits.length); i++) {
    let row = hits[i];
    if (i > 0 && lastPage === page) {
      // 同じタブで詳細を開いた場合だけ、結果一覧に戻って同じ列車をもう一度探す
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await settle(page);
      const again = (await readTrains(page)).find((t) => t.dep === row.dep && t.text === row.text);
      if (!again) break;
      row = again;
    }
    const same = current && current.dep === row.dep && current.date === T.date;
    // 今のきっぷの列車が対象の時間帯に入っているときは、どの列車でも「今の席より良い席」のときだけ変更する
    // （良い席が無いのに、近くの別の列車へ移ってしまわないように）
    const mustBeBetter = current && current.date === T.date && current.dep >= WIN_FROM && current.dep <= WIN_TO;
    console.log(`空席を発見: ${row.text}${same ? '（今のきっぷと同じ列車）' : ''}`);
    const r = await book(page, row, mustBeBetter ? current : null);
    if (r && r.dry) return { result: 'dryrun', row };
    if (r === 'gone') continue;
    return { result: r, row };
  }
  return { result: 'none' };
}

// ---------- 購入済みきっぷ ----------
const LIST_URL = () => new URL('reservationList/', cfg.startUrl).toString();
function yearFor(mo, d) {
  const jst = new Date(Date.now() + 9 * 3600e3);
  let y = jst.getUTCFullYear();
  if (Date.UTC(y, mo - 1, d) < Date.UTC(y, jst.getUTCMonth(), jst.getUTCDate()) - 60 * 86400e3) y++;
  return y;
}
async function readTickets(page) {
  const t0 = Date.now();
  const lap = (what) => console.log(`  ${what}: ${Date.now() - t0}ms`);
  await page.goto(LIST_URL(), { waitUntil: 'domcontentloaded', timeout: 45000 });
  lap(`予約一覧を開く → ${page.url().replace(/\d/g, '9')}`);
  await settle(page);
  lap('表示待ち');
  // ログインしていなければ（ログイン画面やトップに飛ばされたら）ログインしてから開き直す
  if (!page.url().includes('reservationList') || (await visible(page.locator('input[type=password]').first()))) {
    await ensureLoggedIn(page);
    // ログイン後に元の予約一覧へ自動で戻る場合は、開き直さない
    if (!page.url().includes('reservationList')) {
      await page.goto(LIST_URL(), { waitUntil: 'domcontentloaded', timeout: 45000 });
      await settle(page);
    }
    if (!page.url().includes('reservationList')) throw new Error('予約一覧を開けませんでした');
    lap('ログインして開き直す');
  }
  const raw = [];
  for (let p = 0; p < 10; p++) {
    raw.push(...(await page.$$eval('.accordion-item', (its) => its.map((it) => {
      const kv = {};
      for (const dt of it.querySelectorAll('dt')) kv[dt.textContent.trim()] = (dt.nextElementSibling?.innerText || '').replace(/\s+/g, ' ').trim();
      const a = (re) => [...it.querySelectorAll('a')].find((x) => re.test(x.innerText || ''))?.getAttribute('href') || '';
      return { kv, chg: a(/変更/), ref: a(/払戻/) };
    }))));
    lap(`${p + 1}ページ目を読む`);
    const next = page.locator('a:not(.disabled)').filter({ hasText: /次頁/ }).first();
    if (!(await next.count())) break;
    await clickAndSettle(page, next);
  }
  return raw.map(({ kv, chg }) => {
    const dm = (kv['乗車日'] || '').match(/(\d{1,2})月(\d{1,2})日/);
    const tm = (kv['時間'] || '').match(/(\d{1,2}):(\d{2})\s*([^\d\s:]+)\s*[→⇒➞➔>]?\s*(\d{1,2}):(\d{2})\s*([^\d\s:]+)/);
    const sm = (kv['座席'] || '').match(/(\d{1,2})号車\s*(\d{1,2})([A-D])席/);
    const date = dm ? `${yearFor(+dm[1], +dm[2])}-${pad(dm[1])}-${pad(dm[2])}` : '';
    return {
      date, dep: tm ? `${pad(tm[1])}:${tm[2]}` : '', from: tm?.[3] || '', arr: tm ? `${pad(tm[4])}:${tm[5]}` : '', to: tm?.[6] || '',
      train: (kv['列車名'] || '').replace(/\s+/g, ''), status: kv['購入履歴'] || '', seatType: kv['座席種別'] || '', seat: kv['座席'] || '',
      car: sm ? +sm[1] : null, row: sm ? +sm[2] : null, col: sm ? sm[3] : null, price: kv['購入額'] || '', changeUrl: chg,
    };
  });
}

async function publishTickets(tickets) {
  const jst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const upcoming = tickets.filter((t) => t.date >= jst);
  const compact = upcoming.map((t) => ({ d: t.date, dep: t.dep, arr: t.arr, f: t.from, t: t.to, tr: t.train, st: t.status, s: t.seat.replace(/\s*大人.*$/, ''), ty: t.seatType, c: !!t.changeUrl }));
  await publishData('tickets', JSON.stringify({ at: Date.now(), list: compact }));
  const lines = upcoming.map((t) => `${t.date.slice(5).replace('-', '/')} ${t.dep} ${t.from}→${t.to} ${t.train} ${t.seat.replace(/\s*大人.*$/, '')}（${t.status}）`);
  return lines;
}

// ---------- 変更 ----------
let changeTarget = null; // { url, dep, car, col }
async function findTicketToChange(page) {
  const tickets = await readTickets(page);
  const t = tickets.find((x) => x.date === TICKET.date && x.dep === TICKET.dep && x.changeUrl);
  if (!t) return null;
  return { url: new URL(t.changeUrl, cfg.startUrl).toString(), date: t.date, dep: toMin(t.dep.replace(':', '')), car: t.car, col: t.col, seat: t.seat, train: t.train };
}

async function attemptChange(page) {
  if (changeTarget) {
    const quick = await reloadResults(page);
    if (quick) return tryCandidates(page, quick, changeTarget);
  }
  let ready = false;
  if (changeTarget) {
    await page.goto(changeTarget.url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await settle(page);
    ready = /列車変更/.test(await bodyText(page)) && (await visible(page.locator('#s_eki_cod').first()));
  }
  if (!ready) {
    await page.goto(cfg.startUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await settle(page);
    await ensureLoggedIn(page);
    changeTarget = await findTicketToChange(page);
    if (!changeTarget) return { result: 'ticket-missing' };
    await page.goto(changeTarget.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await settle(page);
    if (!/列車変更/.test(await bodyText(page))) throw new Error('列車変更の入力画面が開けませんでした');
  }
  await fillSearch(page);
  const submit = await findSearchSubmit(page);
  if (!submit) throw new Error('「空席照会」ボタンが見つかりません');
  await clickAndSettle(page, submit);
  const trains = await searchAll(page);
  resultsReady = !lastSearchPaged;
  return tryCandidates(page, trains, changeTarget);
}


// ---------- 画面構造の調査（読み取りのみ。個人情報になりうる文字は伏せて記録する）----------
const SAFE_TEXT = /^(\d{1,2}[A-D]|\d{1,2}|[◀▶◁▷]?\s*(新宿|秦野|小田原|箱根湯本|相模大野)\s*[◀▶◁▷]?|.*号車.*|変更|変更する|変更実行|購入|購入実行|払戻|空席照会|予約一覧|選\s*択|前頁|次頁|戻る|一般席|後展望席|前展望席|シートマップ.*|窓側.*|通路側.*|指定しない|キャンセル|乗降口|進行方向|新宿方面|.*方面|座席.*|号車|購入履歴|購入済|乗車日|列車名|時間|人数|座席種別|購入額|予約リストは以上です。)$/;
async function maskedHtml(page, finder, label, max = 7000, marker = null) {
  const html = await page.evaluate(([src, safe]) => {
    const el = new Function('return (' + src + ')')()();
    if (!el) return '(見つかりません)';
    const c = el.cloneNode(true);
    const re = new RegExp(safe);
    const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const t = w.currentNode.textContent.replace(/\s+/g, ' ').trim();
      if (t && !re.test(t)) w.currentNode.textContent = '…';
    }
    for (const e of c.querySelectorAll('*')) {
      for (const a of [...e.attributes]) {
        if (/^(href|action|onclick|formaction)$/.test(a.name)) e.setAttribute(a.name, a.value.replace(/\d/g, '9'));
        else if (/^(value|data-.*|id|name|for)$/.test(a.name) && /[A-Za-z0-9_\-]{20,}/.test(a.value)) e.setAttribute(a.name, '…');
      }
    }
    return c.outerHTML.replace(/\s+/g, ' ');
  }, [finder.toString(), SAFE_TEXT.source]).catch((e) => `失敗: ${e.message}`);
  const at = marker ? Math.max(0, html.indexOf(marker)) : 0;
  console.log(`\n===== HTML(伏せ字): ${label} (${page.url().replace(/[?#].*/, '').replace(/\d/g, '9')}) =====\n${html.slice(at, at + max)}\n`);
}

async function explore(page) {
  // ページごとの通信の内訳と、表示完了までの時間を測る（読み取りのみ）
  const reqs = [];
  page.on('requestfinished', (r) => reqs.push({ t: r.resourceType(), h: new URL(r.url()).host, ms: r.timing().responseEnd }));
  page.on('requestfailed', (r) => reqs.push({ t: r.resourceType(), h: new URL(r.url()).host, ms: -1 }));
  const measure = async (label, fn) => {
    reqs.length = 0;
    const t0 = Date.now();
    await fn();
    const tDom = Date.now() - t0;
    await page.waitForLoadState('load').catch(() => {});
    const tLoad = Date.now() - t0;
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    const tIdle = Date.now() - t0;
    const by = {};
    for (const r of reqs) { const k = `${r.h === 'www.web-odakyu.com' ? '自サイト' : r.h} ${r.t}`; by[k] = (by[k] || 0) + 1; }
    console.log(`${label}: DOM ${tDom}ms / load ${tLoad}ms / 通信が落ち着く ${tIdle}ms / 通信${reqs.length}件 ${JSON.stringify(by)}`);
  };
  await measure('検索画面', () => page.goto(new URL(cfg.searchPath, cfg.startUrl).toString(), { waitUntil: 'domcontentloaded' }));
  if (await visible(page.locator('input[type=password]').first())) { await ensureLoggedIn(page); await measure('検索画面(ログイン後)', () => page.goto(new URL(cfg.searchPath, cfg.startUrl).toString(), { waitUntil: 'domcontentloaded' })); }
  await fillSearch(page);
  await measure('検索結果', async () => { const b = await findSearchSubmit(page); await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), b.click()]); });
  console.log(`検索結果のURL: ${page.url().replace(/\d/g, '9')}`);
  for (let k = 1; k <= 3; k++) {
    await measure(`検索結果の再読み込み${k}`, () => page.reload({ waitUntil: 'domcontentloaded' }));
    const tr = await readTrains(page);
    console.log(`  → 列車${tr.length}件 / URL ${page.url().replace(/\d/g, '9')} / ${(await page.title()).slice(0, 30)}`);
  }
  const hrefs = await page.$$eval('a', (as) => as.filter((a) => a.querySelector('img[src*="sentaku"]')).map((a) => `${a.getAttribute('href') || ''} onclick=${(a.getAttribute('onclick') || '').slice(0, 80)}`));
  console.log('選択ボタン: ' + hrefs.slice(0, 2).map((h) => h.replace(/\d/g, '9')).join(' | '));
  const trains = await readTrains(page);
  const t = trains.find((x) => trainAvailable(x));
  if (t) await measure('詳細画面', async () => { const el = page.locator(`[data-rcbot="${t.idx}"]`).first(); await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), el.evaluate((e) => e.click())]); });
}

async function dumpDomMasked(page, label) {
  const info = await page.evaluate((safe) => {
    const re = new RegExp(safe);
    return [...document.querySelectorAll('input, select, button, a, label')].map((e) => {
      const t = (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 30);
      const cls = typeof e.className === 'string' ? e.className.slice(0, 40) : '';
      const v = String(e.value || '');
      return `<${e.tagName.toLowerCase()} type=${e.getAttribute('type') || ''} id=${(e.id || '').slice(0, 30)} name=${e.name || ''} class=${cls}${e.disabled ? ' disabled' : ''}${e.checked ? ' checked' : ''}${/^[\d/:-]{4,10}$/.test(v) ? ' val=' + v : ''}> ${re.test(t) ? t : t ? '…' : ''}`;
    }).filter((l) => !/^<a .*dropdown/.test(l)).slice(0, 120).join('\n');
  }, SAFE_TEXT.source).catch((e) => e.message);
  console.log(`\n===== 画面構造(伏せ字): ${label} (${page.url().replace(/[?#].*/, '')}) =====\n${info}\n`);
}

// ---------- 自分自身を再起動（GitHub Actions の6時間制限対策）----------
async function relaunch() {
  const repo = env.GITHUB_REPOSITORY;
  const token = env.GITHUB_TOKEN;
  if (!repo || !token) return console.log('再起動情報がないため終了します');
  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${env.WORKFLOW_FILE || 'watch.yml'}/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    body: JSON.stringify({
      ref: env.GITHUB_REF_NAME || 'main',
      inputs: {
        date: T.date, direction: T.direction, station: T.station,
        time_from: T.timeFrom, time_to: T.timeTo,
        mode: T.mode, interval: String(T.interval), generation: String(T.generation + 1),
        window_side: T.windowSideRaw, ticket: T.ticket,
      },
    }),
  });
  console.log(`監視を引き継ぎました: HTTP ${r.status}`);
  if (!r.ok) await notify('監視の引き継ぎに失敗', `${LABEL}\nもう一度ショートカットから開始してください。`, { priority: 'high', tags: 'warning' });
}

// ---------- メイン ----------
// ---------- ログイン状態の保存・使い回し ----------
// GitHub の保存領域（キャッシュ）に置くため、会員番号とパスワードから作った鍵で暗号化する。
// 鍵になるパスワードは GitHub の Secrets にしか無いので、保存領域だけを見ても中身は読めない。
const SESSION_FILE = env.SESSION_FILE || 'session/state.enc';
const sessKey = () => crypto.createHash('sha256').update(`${env.LOGIN_ID}\n${env.LOGIN_PW}\nromancecar-session`).digest();
function loadSession() {
  try {
    const buf = fs.readFileSync(SESSION_FILE);
    const d = crypto.createDecipheriv('aes-256-gcm', sessKey(), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    const st = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString());
    console.log('  保存済みのログイン状態を使います');
    return st;
  } catch {
    return undefined;
  }
}
async function saveSession(ctx) {
  try {
    const st = await ctx.storageState();
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', sessKey(), iv);
    const enc = Buffer.concat([c.update(JSON.stringify(st)), c.final()]);
    fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
    fs.writeFileSync(SESSION_FILE, Buffer.concat([iv, c.getAuthTag(), enc]));
  } catch (e) {
    console.log(`ログイン状態の保存に失敗: ${e.message}`);
  }
}

// GitHub の実行環境に最初から入っている Chrome を使う（ブラウザのダウンロード時間を省くため）
const tLaunch = Date.now();
const browser = await chromium.launch({ headless: true, executablePath: env.CHROME_PATH && fs.existsSync(env.CHROME_PATH) ? env.CHROME_PATH : undefined });
const context = await browser.newContext({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo', viewport: { width: 1280, height: 900 }, storageState: loadSession() });
context.setDefaultTimeout(15000);
// 表示に不要な通信（フォント・動画）を省いて速くする
await context.route('**/*', (route) => {
  const t = route.request().resourceType();
  if (t === 'font' || t === 'media') return route.abort();
  return route.continue();
});
const page = await context.newPage();
console.log(`  ブラウザ起動: ${Date.now() - tLaunch}ms`);
page.on('dialog', (d) => d.accept().catch(() => {}));
if (T.mode === 'tickets') {
  let code = 0;
  try {
    // 予約一覧を直接開いて読み、開始画面用のデータだけを送る（ntfy の通知は鳴らさない）
    const lines = await publishTickets(await readTickets(page));
    console.log(`きっぷ一覧を更新しました（${lines.length}件）`);
  } catch (e) {
    code = 1;
    const shot = await snap(page, 'tickets-error', true);
    await notify('きっぷ一覧を読めませんでした', e.message, { priority: 'high', tags: 'warning', file: shot });
  }
  await saveSession(context);
  await browser.close();
  process.exit(code);
}
if (T.mode === 'explore') {
  try { await explore(page); } catch (e) { console.log('調査エラー: ' + e.message); }
  await browser.close();
  process.exit(0);
}

const startedAt = Date.now();
const startedSec = Math.floor(startedAt / 1000);
let errors = 0;
let announcedFast = 0;
let windowFailNotified = false;
let loggedOutStreak = 0; // 続けてログインが切れた回数（多すぎるときは通常のエラーとして間隔をあける）
let tries = 0;
let exitCode = 0;
// 開始画面の「停止」は、GitHub の停止（10〜15秒かかる）と同時に ntfy で「stop <実行番号>」を送ってくる。
// 待ち時間の間も2秒ごとにそれを確かめ、すぐに止まる
let stopNow = false;
async function stopRequested() {
  const me = String(env.GITHUB_RUN_ID || '');
  const hit = (await readCommands(startedSec)).some((c) => /^(stop|停止|ストップ)$/i.test(c.message) || (me && c.message === `stop ${me}`));
  if (hit) stopNow = true;
  return hit;
}
async function stoppableSleep(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end && !stopNow) {
    await sleep(Math.min(2000, end - Date.now()));
    if (env.NTFY_TOPIC && Date.now() < end) await stopRequested();
  }
}
const ONESHOT = env.ONESHOT === '1'; // 複数日モードの各日: 1回だけ照会して結果を返す
let oneshotResult = { result: 'error', message: '未実行' };

if (T.generation === 1 && T.mode !== 'probe') {
  const modeName = { purchase: '自動購入', reserve: '自動予約（予約のみ・支払いは後で）', dryrun: '購入直前まで（テスト）', change: '自動変更', change_dryrun: '変更直前まで（テスト）' }[T.mode];
  await notify(IS_CHANGE ? '変更の監視を開始しました' : '監視を開始しました', `${LABEL}\nモード: ${modeName}  / 窓側は${T.windowSide}列優先${T.windowOnlyAlways ? '（窓側が空いた時だけ）' : ''} / 通常${Math.round(T.interval / 60)}分ごと、出発${T.fastLeadMin}分前から${T.fastMin}〜${T.fastMax}秒、${T.turboLeadMin}分前から${T.turboMin}〜${T.turboMax}秒ごと`, { tags: 'eyes' });
}

try {
  while (true) {
    if (Date.now() > windowEnd.getTime()) {
      oneshotResult = { result: 'expired' };
      await notify('監視を終了しました', `${LABEL}\n${IS_RESERVE ? `指定時間帯の列車がすべて「予約のみ」の受付時間（発車${RESERVE_LEAD_MIN}分前）を過ぎました。` : '指定時間帯の列車がすべて発車時刻を過ぎました。'}`, { tags: 'stop_sign' });
      break;
    }
    if (stopNow || (await stopRequested())) {
      await notify('監視を停止しました', LABEL, { tags: 'stop_sign' });
      break;
    }
    tries++;
    const checkStarted = Date.now();
    try {
      const r = await attempt(page);
      loggedOutStreak = 0;
      oneshotResult = { result: (r && r.result) || r, train: r?.row?.text, seat: r?.row?.seat };
      errors = 0;
      if (r === 'probe') break;
      if (r.result === 'booked') {
        // 文字の通知を先に送り、画面写真は後から送る（通知を少しでも早く届けるため）
        await notify(IS_CHANGE ? '変更が完了しました' : IS_RESERVE ? '予約が完了しました（支払いはまだです）' : '予約・購入が完了しました', `${LABEL}\n${r.row.text.slice(0, 80)}\n座席: ${r.row.seat || '-'}\n乗車前に予約一覧で内容を確認してください。`, { priority: 'urgent', tags: 'tada', click: cfg.startUrl });
        const shot = await snap(lastPage || page, 'booked', true);
        await notify('完了時の画面', LABEL, { priority: 'low', file: shot });
        if (!ONESHOT) await publishTickets(await readTickets(page)).catch(() => {});
        break;
      }
      if (r.result === 'dryrun') {
        const shot = await snap(lastPage || page, 'dryrun', true);
        await notify(`テスト成功：${IS_CHANGE ? '変更' : '購入'}ボタンの直前まで進みました`, `${LABEL}\n${r.row.text.slice(0, 80)}\n選んだ座席: ${r.row.seat || '-'}\n本番は「${IS_CHANGE ? '自動変更' : '自動購入'}」で開始してください。`, { priority: 'high', tags: 'white_check_mark', file: shot });
        break;
      }
      if (r.result === 'ticket-missing') {
        await notify('変更するきっぷが見つかりません', `${LABEL}\n予約一覧に、変更できる状態のきっぷがありませんでした（変更済み・払戻済み・変更期限切れの可能性）。`, { priority: 'high', tags: 'warning' });
        break;
      }
      if (r.result === 'verify-failed' || r.result === 'unknown') {
        exitCode = 1;
        break;
      }
      if (r.result === 'no-points') break;
      console.log(`[${new Date().toISOString()}] #${tries} 空席なし`);
    } catch (e) {
      if (e instanceof LoggedOut && !ONESHOT && ++loggedOutStreak <= 3) {
        // 途中でログインが切れた（ほかの端末でログインした等）: すぐにログインし直してやり直す
        console.log(`[${new Date().toISOString()}] #${tries} ${e.message}。すぐにやり直します`);
        resultsReady = false;
        changeTarget = null;
        continue;
      }
      oneshotResult = { result: e instanceof NotOnSale ? 'notonsale' : 'error', message: e.message };
      if (ONESHOT) { if (!(e instanceof NotOnSale)) await snap(page, 'error', true); break; }
      if (e instanceof NotOnSale) {
        console.log(`[${new Date().toISOString()}] #${tries} ${e.message}（発売前の可能性）`);
      } else {
        errors++;
        const where = `${page.url().replace(/[?#].*/, '').replace(/\d/g, '9')} 「${(await page.title().catch(() => '')).slice(0, 40)}」 ${((await bodyText(page).catch(() => '')).match(/(メンテナンス|サービス時間|利用時間|時間外|ご利用いただけません)[^\n]{0,40}/) || [''])[0]}`;
        console.log(`[${new Date().toISOString()}] #${tries} エラー: ${e.message} @ ${where}`);
        const shot = await snap(lastPage || page, `error-${errors}`, true);
        if (T.mode === 'probe' || errors === 5) {
          await notify('エラーが続いています', `${LABEL}\n${e.message}\n画面が変わった可能性があります。監視は続けます。`, { priority: 'high', tags: 'warning', file: shot });
        }
        if (T.mode === 'probe') { exitCode = 1; break; }
        if (errors >= 40) { exitCode = 1; await notify('監視を中止しました', 'エラーが40回続いたため止めました。', { priority: 'high' }); break; }
      }
    }
    if (ONESHOT) break;
    const now = Date.now();
    const fast = now >= fastFrom;
    // 高頻度の時間帯の途中で引き継ぎが起きないよう、残り時間が足りなければ手前で引き継ぐ
    const jobEndsAt = startedAt + T.maxMinutes * 60 * 1000;
    const needUntil = windowEnd.getTime();
    if (!fast && fastFrom - now < 15 * 60 * 1000 && jobEndsAt < needUntil && now - startedAt > 30 * 60 * 1000) {
      console.log('高頻度チェックの前に監視を引き継ぎます');
      await relaunch();
      break;
    }
    if (now >= jobEndsAt) {
      await relaunch();
      break;
    }
    if (fast) {
      const tier = Date.now() >= turboFrom ? 2 : 1;
      if (announcedFast < tier) {
        announcedFast = tier;
        console.log(tier === 2
          ? `出発${T.turboLeadMin}分前になったので、${T.turboMin}〜${T.turboMax}秒ごとのチェックに切り替えます`
          : `出発${T.fastLeadMin}分前になったので、${T.fastMin}〜${T.fastMax}秒ごとのチェックに切り替えます`);
      }
      // 照会にかかった時間を差し引き、照会の開始間隔が5〜10秒になるようにする
      const [lo, hi] = Date.now() >= turboFrom ? [T.turboMin, T.turboMax] : [T.fastMin, T.fastMax];
      const target = (errors > 3 ? 15 : lo + Math.random() * (hi - lo)) * 1000;
      await stoppableSleep(Math.max(500, target - (Date.now() - checkStarted)));
    } else {
      // 通常は3分ごと。高頻度の時間帯に入る時刻を過ぎて待たないようにする
      const wait = (T.interval + Math.random() * 10) * 1000 * (errors > 3 ? 2 : 1);
      await stoppableSleep(Math.max(1000, Math.min(wait, fastFrom - Date.now())));
    }
  }
} finally {
  if (ONESHOT) console.log('@@RESULT ' + JSON.stringify(oneshotResult));
  await saveSession(context);
  await browser.close();
}
process.exit(exitCode);
