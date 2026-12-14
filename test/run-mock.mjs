// 偽サイトに対してボットを実行し、流れが最後まで通るか確認する
import { spawn } from 'node:child_process';
import { start, state } from './mock-site.mjs';

const srv = await start();
const url = `http://127.0.0.1:${srv.address().port}/wsr/`;
let ok = true;

// 10日後（日本時間）
const d10 = new Date(Date.now() + 9 * 3600e3 + 10 * 86400e3).toISOString().slice(0, 10);

function run(mode, extra = {}) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      START_URL: url, LOGIN_ID: '12345', LOGIN_PW: 'pass',
      TARGET_DATE: '2099-12-08', DIRECTION: '新宿着', STATION: '秦野',
      TIME_FROM: '0800', TIME_TO: '0830',
      MODE: mode, INTERVAL_SEC: '60', OUT_DIR: `test/out-${mode}`, NTFY_TOPIC: '', TEST_FAST: '1', SESSION_FILE: 'test/out-session/state.enc',
      ...extra,
    };
    const child = spawn(process.execPath, ['src/bot.mjs'], { env });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function check(name, pass, r) {
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`);
  if (!pass && r) console.log(r.stdout.slice(-3000), r.stderr.slice(-2000));
}

let r = await run('probe');
check('空席照会（時間帯内の列車の空き状況を通知、購入はしない）', r.status === 0 && /空席照会の結果/.test(r.stdout) && /× 08:09発 モーニングウェイ10号/.test(r.stdout) && !state.bought, r);

r = await run('dryrun');
check('dryrun（空いた列車で、シートマップから 8号車4A を選んで購入直前で止まる）', r.status === 0 && /テスト成功/.test(r.stdout) && /モーニングウェイ10号/.test(r.stdout) && /8号車 4A席/.test(r.stdout) && !state.bought, r);

r = await run('purchase');
let b = new URLSearchParams(state.bought || '');
check('purchase（A列優先: 5号車のA/Dが満席なので 8号車4A を購入）', r.status === 0 && /予約・購入が完了/.test(r.stdout) && b.get('id') === '1' && b.get('seat') === '804A' && b.get('mode') === 'buy', r);

state.bought = null;
r = await run('purchase', { WINDOW_SIDE: 'D', OUT_DIR: 'test/out-d' });
b = new URLSearchParams(state.bought || '');
check('purchase（D列優先なら 8号車9D）', r.status === 0 && b.get('seat') === '809D', r);

state.bought = null;
r = await run('purchase', { TIME_FROM: '0815', TIME_TO: '0825', OUT_DIR: 'test/out-dir1' });
check('新宿着は 5号車が先。普通の席（3A）を優先シート（2A）より先に選ぶ', new URLSearchParams(state.bought || '').get('seat') === '503A', r);
state.bought = null;
r = await run('purchase', { TIME_FROM: '0815', TIME_TO: '0825', DIRECTION: '新宿発', OUT_DIR: 'test/out-dir2' });
check('新宿発は 8号車が先（8号車6A）', new URLSearchParams(state.bought || '').get('seat') === '806A', r);
state.bought = null;
r = await run('purchase', { TIME_FROM: '0835', TIME_TO: '0837', OUT_DIR: 'test/out-row1' });
check('号車の中の座席番号: 新宿着は 4→6→8… の順（5号車4A）', new URLSearchParams(state.bought || '').get('seat') === '504A', r);
state.bought = null;
r = await run('purchase', { TIME_FROM: '0835', TIME_TO: '0837', DIRECTION: '新宿発', OUT_DIR: 'test/out-row2' });
check('号車の中の座席番号: 新宿発は 17→16→… の順（5号車13A）', new URLSearchParams(state.bought || '').get('seat') === '513A', r);

state.bought = null;
r = await run('purchase', { TIME_FROM: '0828', TIME_TO: '0832', OUT_DIR: 'test/out-prio' });
check('5号車に普通の席が無ければ、8号車より先に 5号車の優先シート（5号車2A）', new URLSearchParams(state.bought || '').get('seat') === '502A' && /優先シート/.test(r.stdout), r);

state.bought = null;
r = await run('purchase', { TIME_FROM: '0840', TIME_TO: '0850', MAX_MINUTES: '0', OUT_DIR: 'test/out-tenbo' });
check('一般席が満席なら（展望席が空いていても）買わない', !state.bought && /空席なし/.test(r.stdout), r);

state.bought = null;
r = await run('purchase', { TIME_FROM: '0950', TIME_TO: '1000', MAX_MINUTES: '0', OUT_DIR: 'test/out-window' });
check('20分前より前は A/D列のみ。B/C列しか空いていなければ買わずに監視を続ける', !state.bought && /窓側の席が取れませんでした/.test(r.stdout) && r.status === 0, r);

state.bought = null;
r = await run('purchase', { TIME_FROM: '0950', TIME_TO: '1000', TURBO_LEAD_MIN: '99999999', FAST_LEAD_MIN: '99999999', OUT_DIR: 'test/out-aisle' });
b = new URLSearchParams(state.bought || '');
check('20分前からは A/D列が無ければ B/C列（号車の優先順で 9号車）を購入', r.status === 0 && /^9\d\dB$/.test(b.get('seat') || ''), r);

state.bought = null;
r = await run('reserve', { OUT_DIR: 'test/out-reserve' });
b = new URLSearchParams(state.bought || '');
check('予約のみ（座席を選んで「予約のみ」で確定）', r.status === 0 && b.get('mode') === 'res' && b.get('seat') === '804A' && /予約が完了しました/.test(r.stdout), r);

state.bought = null;
r = await run('reserve', { TIME_FROM: '0828', TIME_TO: '0832', MAX_MINUTES: '0', OUT_DIR: 'test/out-reserve2' });
check('予約のみの受付が終わった列車は何もしない', !state.bought && /受付が終わっています/.test(r.stdout), r);

state.bought = null;
const d11 = new Date(Date.now() + 9 * 3600e3 + 11 * 86400e3).toISOString().slice(0, 10);
const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
r = await run('multi_purchase', { TARGET_DATE: `${d10},${d11},2020-01-01,2099-12-08`, OUT_DIR: 'test/out-multi' });
check('複数日モード（監視せず各日1回。空いている2日分を購入し、過去の日は見送り、まとめて1回通知）',
  r.status === 0 && /複数日の購入結果：2\/4日/.test(r.stdout) && r.stdout.includes(`${md(d10)} ◯ 08:09発 モーニングウェイ10号 (EXE10) 8号車 4A席`) && /12\/8 × まだ発売前/.test(r.stdout) && /1\/1 × 時間帯を過ぎています/.test(r.stdout) && (r.stdout.match(/\[通知\]/g) || []).length === 1 && /きっぷ一覧を更新しました/.test(r.stdout), r);

state.bought = null;
state.balance = 500;
r = await run('purchase', { OUT_DIR: 'test/out-nopoints' });
check('ポイント不足なら買わずに終了', r.status === 0 && /ポイント不足のため購入しません/.test(r.stdout) && !state.bought, r);
state.balance = 3620;

state.tickets = [{ date: d10, id: 1, f: 5, t: 0, car: 4, seat: '11B' }];
r = await run('tickets', { OUT_DIR: 'test/out-tickets' });
check('購入済みきっぷの一覧を読む（通知は送らず、画面用のデータだけ送る）', r.status === 0 && /きっぷ一覧を更新しました（1件）/.test(r.stdout) && /\[data:tickets\]/.test(r.stdout) && !/\[通知\]/.test(r.stdout), r);

const chg = { MODE: 'change_dryrun', TARGET_DATE: d10, TICKET: `${d10} 0809`, TIME_FROM: '0809', TIME_TO: '0809' };
r = await run('change_dryrun', { ...chg, OUT_DIR: 'test/out-chgdry' });
check('変更テスト（同じ列車の 4号車11B → 8号車4A を選び、変更直前で止まる）', r.status === 0 && /テスト成功：変更ボタン/.test(r.stdout) && /8号車 4A席/.test(r.stdout) && !state.changed, r);

r = await run('change', { ...chg, MODE: 'change', OUT_DIR: 'test/out-chg' });
check('変更（同じ列車の 8号車4A に変更）', r.status === 0 && /変更が完了しました/.test(r.stdout) && state.changed === 'id=1&seat=804A' && state.tickets[0].car === 8 && !state.bought, r);

state.changed = null;
r = await run('change', { ...chg, MODE: 'change', MAX_MINUTES: '0', OUT_DIR: 'test/out-chg2' });
check('今の席（8号車4A）より良い席が無ければ変更しない', !state.changed && /条件に合う座席がありませんでした/.test(r.stdout) && !state.bought, r);

// 出発時刻から30分の範囲に今の列車が入っているときは、別の列車でも今より良い席のときだけ変更する
state.tickets = [{ date: d10, id: 1, f: 5, t: 0, car: 5, seat: '4A' }];
state.changed = null;
r = await run('change', { ...chg, MODE: 'change', TIME_TO: '0839', MAX_MINUTES: '0', OUT_DIR: 'test/out-chg4' });
check('30分の範囲に別の列車があっても、今の席（5号車4A）より良くなければ変更しない', !state.changed && !state.bought, r);
state.tickets = [{ date: d10, id: 1, f: 5, t: 0, car: 9, seat: '4A' }];
r = await run('change', { ...chg, MODE: 'change', TIME_TO: '0839', OUT_DIR: 'test/out-chg5' });
check('今の席（9号車）より良い席が別の列車にあれば変更する', /変更が完了しました/.test(r.stdout) && !!state.changed, r);

// 窓側だけのオプション: 20分前を過ぎた扱いでも、通路側（9号車の B/C）には変更しない
state.tickets = [{ date: d10, id: 3, f: 5, t: 0, car: 4, seat: '11B' }];
state.changed = null;
const chg92 = { ...chg, MODE: 'change', TICKET: `${d10} 0951`, TIME_FROM: '0951', TIME_TO: '0951', TURBO_LEAD_MIN: '99999999', FAST_LEAD_MIN: '99999999', MAX_MINUTES: '0' };
r = await run('change', { ...chg92, WINDOW_SIDE: 'A_only', OUT_DIR: 'test/out-chgwin1' });
check('「窓側が空いた時だけ」なら、通路側の良い席があっても変更しない', !state.changed && /条件に合う座席がありませんでした/.test(r.stdout), r);
r = await run('change', { ...chg92, WINDOW_SIDE: 'A', OUT_DIR: 'test/out-chgwin2' });
check('オプションなしなら、20分前からは通路側（4号車B → 9号車B）にも変更する', /^id=3&seat=9\d\dB$/.test(state.changed || ''), r);

state.changed = null;
r = await run('change', { ...chg, MODE: 'change', TICKET: `${d10} 0706`, OUT_DIR: 'test/out-chg3' });
check('変更するきっぷが無ければ止まる', /変更するきっぷが見つかりません/.test(r.stdout) && !state.changed, r);

r = await run('tickets', { OUT_DIR: 'test/out-sess1' });
const r2 = await run('tickets', { OUT_DIR: 'test/out-sess2' });
check('ログイン状態の使い回し（2回目はログインせずに一覧を読む）', r2.status === 0 && /保存済みのログイン状態を使います/.test(r2.stdout) && !/ログインボタン/.test(r2.stdout) && /きっぷ一覧を更新しました/.test(r2.stdout), r2);

r = await run('purchase', { LOGIN_PW: 'wrong', OUT_DIR: 'test/out-badlogin' });
check('ログイン失敗で停止（保存済みのログイン状態はパスワードが違うと読めない）', r.status === 1 && /ログインできませんでした/.test(r.stdout) && !/保存済みのログイン状態を使います/.test(r.stdout), r);

srv.close();
process.exit(ok ? 0 : 1);
