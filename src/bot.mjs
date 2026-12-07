// ロマンスカー 空席監視＆自動購入ボット
// 使い方は README.md を参照。環境変数で動作を指定する。
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import cfg from './site.config.mjs';
import { notify, readCommands, waitForCommand } from './notify.mjs';

const env = process.env;
const OUT = env.OUT_DIR || 'out';
await fs.mkdir(OUT, { recursive: true });

// ---------- 入力 ----------
const T = {
  date: (env.TARGET_DATE || '').trim(),
  direction: (env.DIRECTION || '新宿発').trim(),
  station: (env.STATION || '').trim(),
  timeFrom: (env.TIME_FROM || '0000').replace(/\D/g, '').padStart(4, '0'),
  timeTo: (env.TIME_TO || '2359').replace(/\D/g, '').padStart(4, '0'),
  adults: parseInt(env.ADULTS || '1', 10),
  children: parseInt(env.CHILDREN || '0', 10),
  mode: (env.MODE || 'dryrun').trim(), // purchase | dryrun | probe
  interval: Math.max(60, parseInt(env.INTERVAL_SEC || '90', 10)),
  maxMinutes: parseInt(env.MAX_MINUTES || '340', 10),
  generation: parseInt(env.GENERATION || '1', 10),
};
const m = T.date.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
if (!m) fail(`乗車日は YYYY-MM-DD で指定してください（受け取った値: "${T.date}"）`);
if (!T.station || T.station === '新宿') fail('新宿以外の駅を指定してください');
if (!['purchase', 'dryrun', 'probe'].includes(T.mode)) fail(`mode が不正です: ${T.mode}`);
const [Y, M, D] = [+m[1], +m[2], +m[3]];
const FROM = T.direction === '新宿着' ? T.station : '新宿';
const TO = T.direction === '新宿着' ? '新宿' : T.station;
const toMin = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(2);
const WIN_FROM = toMin(T.timeFrom);
const WIN_TO = toMin(T.timeTo);
const pad = (n) => String(n).padStart(2, '0');
const windowEnd = new Date(`${Y}-${pad(M)}-${pad(D)}T${T.timeTo.slice(0, 2)}:${T.timeTo.slice(2)}:00+09:00`);
const LABEL = `${M}/${D} ${FROM}→${TO} ${T.timeFrom.slice(0, 2)}:${T.timeFrom.slice(2)}〜${T.timeTo.slice(0, 2)}:${T.timeTo.slice(2)} 大人${T.adults}${T.children ? ` 小児${T.children}` : ''}`;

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
  await fs.writeFile(`${base}.html`, await page.content().catch(() => '')).catch(() => {});
  return `${base}.png`;
}

async function settle(page) {
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await sleep(500);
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

async function clickAndSettle(page, el) {
  await el.scrollIntoViewIfNeeded().catch(() => {});
  await el.click();
  await settle(page);
}

async function bodyText(page) {
  return (await page.locator('body').innerText().catch(() => '')).replace(/[ \t]+/g, ' ');
}

// ---------- ログイン ----------
async function ensureLoggedIn(page) {
  if (await visible(page.getByText(cfg.text.logout).first())) return;
  const pwSel = cfg.css.loginPw || 'input[type=password]';
  if (!(await visible(page.locator(pwSel).first()))) {
    const link = await findClickable(page, cfg.text.login);
    if (!link) return; // ログイン不要の画面
    await clickAndSettle(page, link);
  }
  if (!env.LOGIN_ID || !env.LOGIN_PW) fail('LOGIN_ID / LOGIN_PW が設定されていません');
  const pw = page.locator(pwSel).first();
  await pw.waitFor({ timeout: 15000 });
  const id = cfg.css.loginId
    ? page.locator(cfg.css.loginId).first()
    : page.locator('input[type=text], input[type=email], input[type=tel], input:not([type])').filter({ visible: true }).first();
  await id.fill(env.LOGIN_ID);
  await pw.fill(env.LOGIN_PW);
  const btn = (await findClickable(page, cfg.text.loginSubmit)) || page.locator('input[type=submit], button[type=submit]').first();
  await clickAndSettle(page, btn);
  if (await visible(page.locator(pwSel).first())) {
    const shot = await snap(page, 'login-failed', true);
    await notify('ログインできませんでした', 'IDかパスワードを確認してください。アカウントロックを避けるため監視を止めました。', { priority: 'high', tags: 'warning', file: shot });
    process.exit(1);
  }
}

// ---------- 検索フォーム ----------
async function selectsInfo(page) {
  return page.$$eval('select', (ss) =>
    ss.map((s, i) => ({
      i,
      visible: !!(s.offsetWidth || s.offsetHeight || s.getClientRects().length),
      ctx: ((s.labels && s.labels[0] && s.labels[0].innerText) || (s.closest('tr,li,dl,p,div') || {}).innerText || '').slice(0, 60),
      opts: [...s.options].map((o) => ({ v: o.value, t: o.textContent.trim() })),
    }))
  );
}

async function pick(page, css, idx, value) {
  const loc = css ? page.locator(css).first() : page.locator('select').nth(idx);
  await loc.selectOption(value);
  await settle(page);
}

function dateMatchers() {
  return [
    `${M}月${D}日`,
    `${Y}/${pad(M)}/${pad(D)}`,
    `${Y}/${M}/${D}`,
    `${Y}-${pad(M)}-${pad(D)}`,
    `${Y}${pad(M)}${pad(D)}`,
    `${M}/${D}(`,
  ];
}
const matchesDate = (s) => dateMatchers().some((p) => s.includes(p)) || new RegExp(`(^|\\D)${M}/${D}(\\D|$)`).test(s);

const stationOpt = (opts, name) =>
  opts.find((o) => o.t.replace(/駅$/, '') === name) || opts.find((o) => o.t.replace(/駅$/, '').startsWith(name));

class NotOnSale extends Error {}

async function fillSearch(page) {
  // 乗車日
  let sel = await selectsInfo(page);
  const dateSel = sel.filter((s) => s.visible && s.opts.some((o) => /\d+月\d+日|\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(o.t + o.v)));
  if (cfg.css.date || dateSel.length) {
    const s = cfg.css.date ? null : dateSel[0];
    const opts = s ? s.opts : await page.locator(cfg.css.date).first().locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
    const opt = opts.find((o) => matchesDate(o.t) || matchesDate(o.v));
    if (!opt) throw new NotOnSale('乗車日がまだ選択肢にありません');
    await pick(page, cfg.css.date, s?.i, opt.v);
  } else {
    const di = page.locator('input[type=date]').first();
    if (await visible(di)) await di.fill(`${Y}-${pad(M)}-${pad(D)}`);
    else {
      const ti = page.locator('input[name*=date i], input[id*=date i]').filter({ visible: true }).first();
      if (!(await visible(ti))) throw new Error('乗車日の入力欄が見つかりません（site.config.mjs の css.date を設定してください）');
      await ti.fill(`${Y}/${pad(M)}/${pad(D)}`);
    }
  }

  // 乗車駅・降車駅
  sel = await selectsInfo(page);
  const st = sel.filter((s) => s.visible && stationOpt(s.opts, '新宿') && stationOpt(s.opts, '小田原'));
  for (const [key, name, n] of [['from', FROM, 0], ['to', TO, 1]]) {
    const s = cfg.css[key] ? null : st[n];
    if (!cfg.css[key] && !s) throw new Error('駅の選択欄が見つかりません（site.config.mjs の css.from / css.to を設定してください）');
    const opts = s ? s.opts : await page.locator(cfg.css[key]).first().locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
    const opt = stationOpt(opts, name);
    if (!opt) throw new Error(`駅「${name}」が選択肢にありません`);
    await pick(page, cfg.css[key], s?.i, opt.v);
    sel = await selectsInfo(page);
    st.splice(0, st.length, ...sel.filter((x) => x.visible && stationOpt(x.opts, '新宿') && stationOpt(x.opts, '小田原')));
  }

  // 出発時刻（任意）
  sel = await selectsInfo(page);
  const timeSel = cfg.css.time ? null : sel.find((s) => s.visible && s.opts.filter((o) => /^\d{1,2}(時|:\d{2})/.test(o.t)).length >= 8);
  if (cfg.css.time || timeSel) {
    const opts = timeSel ? timeSel.opts : await page.locator(cfg.css.time).first().locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
    const hour = Math.floor(WIN_FROM / 60);
    const cands = opts.map((o) => ({ ...o, h: parseInt((o.t.match(/^(\d{1,2})/) || [])[1], 10) })).filter((o) => !isNaN(o.h));
    const opt = cands.filter((o) => o.h <= hour).pop() || cands[0];
    if (opt) await pick(page, cfg.css.time, timeSel?.i, opt.v);
  }

  // 人数
  sel = await selectsInfo(page);
  const numSel = sel.filter((s) => s.visible && s.opts.length && s.opts.every((o) => /^\d{1,2}\s*(名|人)?$/.test(o.t)));
  const adultSel = numSel.find((s) => /大人/.test(s.ctx)) || numSel[0];
  const childSel = numSel.find((s) => /小児|こども|子供|子ども/.test(s.ctx)) || numSel.find((s) => s !== adultSel);
  for (const [key, s, n] of [['adults', adultSel, T.adults], ['children', childSel, T.children]]) {
    if (cfg.css[key]) {
      const opts = await page.locator(cfg.css[key]).first().locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
      const o = opts.find((x) => parseInt(x.t, 10) === n);
      if (o) await pick(page, cfg.css[key], null, o.v);
    } else if (s) {
      const o = s.opts.find((x) => parseInt(x.t, 10) === n);
      if (!o) throw new Error(`人数 ${n} が選択できません`);
      await pick(page, null, s.i, o.v);
    } else if ((key === 'adults' && n !== 1) || (key === 'children' && n > 0)) {
      throw new Error('人数の選択欄が見つかりません（site.config.mjs の css.adults / css.children を設定してください）');
    }
  }
}

// ---------- 検索結果 ----------
async function findCandidates(page) {
  const rowSel = cfg.css.resultRow || 'tr, li';
  const rows = await page.$$eval(rowSel, (els) => els.map((e, i) => ({ i, text: (e.innerText || '').replace(/\s+/g, ' ').trim() })));
  const out = [];
  for (const r of rows) {
    if (r.text.length > 300) continue;
    const tm = r.text.match(/(\d{1,2}):(\d{2})/);
    if (!tm) continue;
    const dep = +tm[1] * 60 + +tm[2];
    const avail = cfg.text.available.test(r.text);
    out.push({ ...r, dep, avail, inWindow: dep >= WIN_FROM && dep <= WIN_TO });
  }
  return { rowSel, all: out, hits: out.filter((r) => r.avail && r.inWindow).sort((a, b) => a.dep - b.dep) };
}

// ---------- 購入手続き ----------
async function fillCardFields(page) {
  const fields = [
    [env.CARD_CVV, 'input[autocomplete="cc-csc"], input[name*=cvv i], input[name*=cvc i], input[name*=csc i], input[name*=security i], input[id*=security i], input[name*=seccode i]'],
    [env.CARD_NUMBER, 'input[autocomplete="cc-number"], input[name*=cardno i], input[name*=card_no i], input[name*=cardnumber i], input[name*=card_number i]'],
    [env.CARD_NAME, 'input[autocomplete="cc-name"], input[name*=holder i]'],
  ];
  let filled = 0;
  for (const f of page.frames()) {
    for (const [val, css] of fields) {
      if (!val) continue;
      const el = f.locator(css).filter({ visible: true }).first();
      if ((await el.count().catch(() => 0)) && !(await el.inputValue().catch(() => 'x'))) {
        await el.fill(val);
        filled++;
      }
    }
    const lab = f.getByLabel(/セキュリティコード/).first();
    if (env.CARD_CVV && (await visible(lab)) && !(await lab.inputValue().catch(() => 'x'))) {
      await lab.fill(env.CARD_CVV);
      filled++;
    }
    for (const [val, css] of [
      [env.CARD_EXP_MONTH, 'select[autocomplete="cc-exp-month"], select[name*=month i], select[name*=exp_m i]'],
      [env.CARD_EXP_YEAR, 'select[autocomplete="cc-exp-year"], select[name*=year i], select[name*=exp_y i]'],
    ]) {
      if (!val) continue;
      const s = f.locator(css).filter({ visible: true }).first();
      if (await s.count().catch(() => 0)) {
        const opts = await s.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
        const o = opts.find((x) => x.v === val || x.t === val || parseInt(x.t, 10) === parseInt(val, 10) || x.t.endsWith(val));
        if (o) await s.selectOption(o.v);
      }
    }
  }
  return filled;
}

function verifyConfirm(text) {
  const problems = [];
  if (!matchesDate(text)) problems.push('乗車日');
  if (!text.includes(FROM) || !text.includes(TO)) problems.push('区間');
  if (T.adults !== 1 && !new RegExp(`大人\\s*[:：]?\\s*${T.adults}\\s*(名|人|枚)`).test(text)) problems.push('大人の人数');
  if (T.children > 0 && !new RegExp(`(小児|こども|子供|子ども)\\s*[:：]?\\s*${T.children}\\s*(名|人|枚)`).test(text)) problems.push('小児の人数');
  return problems;
}

async function find3DS(page) {
  for (const f of page.frames()) {
    if (f !== page.mainFrame() && /acs|3ds|threeds|challenge|authenticat|secure/i.test(f.url())) return f;
  }
  return cfg.text.threeDS.test(await bodyText(page)) ? page.mainFrame() : null;
}

async function handle3DS(page, frame) {
  const since = Math.floor(Date.now() / 1000);
  const shot = await snap(page, '3ds', true);
  await notify(
    '【至急】カード会社の本人認証',
    `${LABEL}\n座席を確保して決済中です。カード会社アプリで承認するか、SMSなどで届いたコードを「ロマンスカー返信」ショートカットで送ってください（5分以内）。`,
    { priority: 'urgent', tags: 'rotating_light', file: shot }
  );
  const end = Date.now() + 5 * 60 * 1000;
  while (Date.now() < end) {
    if (!(await find3DS(page))) return true; // アプリ承認などで画面が進んだ
    const code = await waitForCommand((s) => /^\d{4,8}$/.test(s), 4000, since);
    if (code) {
      const f = (await find3DS(page)) || frame;
      const input = f.locator('input[type=text], input[type=tel], input[type=password], input[type=number], input:not([type])').filter({ visible: true }).first();
      await input.fill(code);
      const btn = (await findClickable(f, /送信|認証|確認|次へ|OK|Submit|Continue|続行/i)) || f.locator('input[type=submit], button[type=submit]').first();
      await btn.click().catch(() => {});
      await settle(page);
      return true;
    }
  }
  return false;
}

async function clickVacantSeats(page, n) {
  const seats = page.locator('[class*=vacant i], [class*=empty i], [class*=available i], [aria-label*="空席"], [title*="空席"]').filter({ visible: true });
  const count = await seats.count().catch(() => 0);
  let done = 0;
  for (let i = 0; i < count && done < n; i++) {
    await seats.nth(i).click().catch(() => {});
    done++;
  }
  return done;
}

async function book(page, row) {
  // 列車を選ぶ
  const rowLoc = page.locator(row.rowSel).nth(row.i);
  const ctrls = rowLoc.locator('a, button, input[type=radio], input[type=submit], input[type=button], [role=button]');
  const n = await ctrls.count();
  let clicked = false;
  for (let k = 0; k < n && !clicked; k++) {
    const c = ctrls.nth(k);
    const t = (await c.innerText().catch(() => '')) + (await c.getAttribute('value').catch(() => '') || '');
    if (cfg.text.soldOut.test(t) && !cfg.text.available.test(t)) continue;
    if ((await visible(c)) && (await c.isEnabled().catch(() => false))) {
      const isRadio = (await c.getAttribute('type').catch(() => '')) === 'radio';
      if (isRadio) await c.check();
      else await clickAndSettle(page, c);
      clicked = true;
    }
  }
  if (!clicked) await clickAndSettle(page, rowLoc);

  const seen = new Map();
  let seatTried = false;
  let threeDSDone = false;
  for (let step = 0; step < 20; step++) {
    await settle(page);
    const text = await bodyText(page);
    const key = page.url() + '|' + text.length;
    seen.set(key, (seen.get(key) || 0) + 1);
    if (seen.get(key) > 3) throw new Error('同じ画面から先に進めません');

    if (cfg.text.done.test(text)) return 'booked';

    const fr = await find3DS(page);
    if (fr && !threeDSDone) {
      threeDSDone = await handle3DS(page, fr);
      if (!threeDSDone) return 'gone';
      continue;
    }

    const finalBtn = await findClickable(page, cfg.text.finalBuy);
    if (!finalBtn && cfg.text.seatGone.test(text)) return 'gone';

    await fillCardFields(page);

    // 同意チェック
    const boxes = page.locator('input[type=checkbox]').filter({ visible: true });
    for (let k = 0; k < (await boxes.count()); k++) {
      const b = boxes.nth(k);
      const lbl = await b.evaluate((e) => (e.labels && e.labels[0] && e.labels[0].innerText) || (e.parentElement && e.parentElement.innerText) || '');
      if (/同意|確認しました|了承/.test(lbl) && !(await b.isChecked())) await b.check().catch(() => {});
    }

    if (finalBtn) {
      const problems = verifyConfirm(text);
      const shot = await snap(page, 'confirm', true);
      if (problems.length) {
        await notify('購入を中止しました', `確認画面の${problems.join('・')}が指定と一致しません。設定を確認してください。\n${LABEL}`, { priority: 'high', tags: 'warning', file: shot });
        return 'verify-failed';
      }
      if (T.mode !== 'purchase') return 'dryrun';
      await clickAndSettle(page, finalBtn);
      continue;
    }

    if (!seatTried) {
      const auto = await findClickable(page, cfg.text.autoSeat);
      const autoRadio = page.getByLabel(cfg.text.autoSeat).first();
      if (auto) {
        seatTried = true;
        await clickAndSettle(page, auto);
        continue;
      }
      if (await visible(autoRadio)) {
        seatTried = true;
        await autoRadio.check().catch(() => {});
      } else if (/座席表|号車|シートマップ/.test(text)) {
        seatTried = true;
        await clickVacantSeats(page, T.adults + T.children);
      }
    }

    const next = await findClickable(page, cfg.text.next);
    if (next) {
      await clickAndSettle(page, next);
      continue;
    }
    throw new Error('次に押すボタンが分かりません（site.config.mjs の text.next / text.finalBuy を調整してください）');
  }
  throw new Error('手続きの画面数が多すぎます');
}

// ---------- 1回分のチェック ----------
async function attempt(page) {
  await page.goto(cfg.startUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await settle(page);
  await snap(page, 'top');
  await ensureLoggedIn(page);
  const entry = await findClickable(page, cfg.text.searchEntry);
  if (entry) await clickAndSettle(page, entry);
  await snap(page, 'search');
  await fillSearch(page);
  const submit = await findClickable(page, cfg.text.searchSubmit);
  if (!submit) throw new Error('空席照会ボタンが見つかりません');
  await clickAndSettle(page, submit);
  const shot = await snap(page, 'results');
  const res = await findCandidates(page);

  if (T.mode === 'probe') {
    const lines = res.all.map((r) => `${r.avail ? '◯' : '×'}${r.inWindow ? '' : '(時間外)'} ${r.text.slice(0, 80)}`);
    console.log('--- 読み取れた列車 ---\n' + (lines.join('\n') || '(なし)'));
    await notify('お試し実行 完了', `${LABEL}\n列車 ${res.all.length}件を読み取り、うち条件に合う空席 ${res.hits.length}件。詳しくは GitHub の実行ログを見てください。`, { file: shot, tags: 'mag' });
    return 'probe';
  }

  for (const row of res.hits.slice(0, 3)) {
    console.log(`空席を発見: ${row.text.slice(0, 80)}`);
    const r = await book(page, { ...row, rowSel: res.rowSel });
    if (r !== 'gone') return { result: r, row };
    console.log('座席が取れませんでした。次の候補へ');
    await page.goto(cfg.startUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await settle(page);
    // 検索をやり直す
    await ensureLoggedIn(page);
    const e2 = await findClickable(page, cfg.text.searchEntry);
    if (e2) await clickAndSettle(page, e2);
    await fillSearch(page);
    const s2 = await findClickable(page, cfg.text.searchSubmit);
    if (!s2) break;
    await clickAndSettle(page, s2);
  }
  return { result: 'none' };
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
        adults: String(T.adults), children: String(T.children),
        mode: T.mode, interval: String(T.interval), generation: String(T.generation + 1),
      },
    }),
  });
  console.log(`監視を引き継ぎました: HTTP ${r.status}`);
  if (!r.ok) await notify('監視の引き継ぎに失敗', `${LABEL}\nもう一度ショートカットから開始してください。`, { priority: 'high', tags: 'warning' });
}

// ---------- メイン ----------
const browser = await chromium.launch({ headless: true, executablePath: env.CHROME_PATH || undefined });
const context = await browser.newContext({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo', viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
page.on('dialog', (d) => d.accept().catch(() => {}));

const startedAt = Date.now();
const startedSec = Math.floor(startedAt / 1000);
let errors = 0;
let tries = 0;
let exitCode = 0;

if (T.generation === 1 && T.mode !== 'probe') {
  await notify('監視を開始しました', `${LABEL}\nモード: ${T.mode === 'purchase' ? '自動購入' : '購入直前まで（テスト）'} / ${T.interval}秒ごと`, { tags: 'eyes' });
}

try {
  while (true) {
    if (Date.now() > windowEnd.getTime()) {
      await notify('監視を終了しました', `${LABEL}\n指定時間帯の列車がすべて発車時刻を過ぎました。`, { tags: 'stop_sign' });
      break;
    }
    if ((await readCommands(startedSec)).some((c) => /^(stop|停止|ストップ)$/i.test(c.message))) {
      await notify('監視を停止しました', LABEL, { tags: 'stop_sign' });
      break;
    }
    tries++;
    try {
      const r = await attempt(page);
      errors = 0;
      if (r === 'probe') break;
      if (r.result === 'booked') {
        const shot = await snap(page, 'booked', true);
        await notify('予約・購入が完了しました', `${LABEL}\n${r.row.text.slice(0, 80)}\n乗車前にマイページで内容を確認してください。`, { priority: 'urgent', tags: 'tada', file: shot, click: cfg.startUrl });
        break;
      }
      if (r.result === 'dryrun') {
        const shot = await snap(page, 'dryrun', true);
        await notify('テスト成功：購入ボタンの直前まで進みました', `${LABEL}\n${r.row.text.slice(0, 80)}\n本番は mode を purchase にして開始してください。`, { priority: 'high', tags: 'white_check_mark', file: shot });
        break;
      }
      if (r.result === 'verify-failed') {
        exitCode = 1;
        break;
      }
      console.log(`[${new Date().toISOString()}] #${tries} 空席なし`);
    } catch (e) {
      if (e instanceof NotOnSale) {
        console.log(`[${new Date().toISOString()}] #${tries} ${e.message}（発売前の可能性）`);
      } else {
        errors++;
        console.log(`[${new Date().toISOString()}] #${tries} エラー: ${e.message}`);
        const shot = await snap(page, `error-${errors}`, true);
        if (T.mode === 'probe' || errors === 5) {
          await notify('エラーが続いています', `${LABEL}\n${e.message}\n画面が変わった可能性があります。監視は続けます。`, { priority: 'high', tags: 'warning', file: shot });
        }
        if (T.mode === 'probe') { exitCode = 1; break; }
        if (errors >= 40) { exitCode = 1; await notify('監視を中止しました', 'エラーが40回続いたため止めました。', { priority: 'high' }); break; }
      }
    }
    if (Date.now() - startedAt > T.maxMinutes * 60 * 1000) {
      await relaunch();
      break;
    }
    await sleep((T.interval + Math.random() * 20) * 1000 * (errors > 3 ? 2 : 1));
  }
} finally {
  await browser.close();
}
process.exit(exitCode);
