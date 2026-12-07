// 偽サイトに対してボットを実行し、流れが最後まで通るか確認する
import { spawn } from 'node:child_process';
import { start, state } from './mock-site.mjs';

const srv = await start();
const url = `http://127.0.0.1:${srv.address().port}/wsr/`;
let ok = true;

function run(mode, extra = {}) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      START_URL: url, LOGIN_ID: '12345', LOGIN_PW: 'pass',
      TARGET_DATE: '2099-12-20', DIRECTION: '新宿着', STATION: '秦野',
      TIME_FROM: '0800', TIME_TO: '0830', ADULTS: '1', CHILDREN: '0',
      MODE: mode, INTERVAL_SEC: '60', OUT_DIR: `test/out-${mode}`, NTFY_TOPIC: '', TEST_FAST: '1',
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
check('probe（列車を読み取り、詳細画面まで進む）', r.status === 0 && /読み取れた列車/.test(r.stdout) && /照合NG=なし/.test(r.stdout), r);

r = await run('dryrun');
check('dryrun（2回目の照会で空いた列車の購入直前で止まる）', r.status === 0 && /テスト成功/.test(r.stdout) && /モーニングウェイ10号/.test(r.stdout) && !state.bought, r);

r = await run('purchase');
const b = new URLSearchParams(state.bought || '');
check('purchase（時間帯内の列車をポイントで購入）', r.status === 0 && /予約・購入が完了/.test(r.stdout) && b.get('id') === '1' && b.get('mode') === 'buy' && b.get('win') === 'only' && b.get('a') === '1', r);

state.bought = null;
r = await run('purchase', { TIME_FROM: '0840', TIME_TO: '0850', MAX_MINUTES: '0', OUT_DIR: 'test/out-tenbo' });
check('一般席が満席なら（展望席が空いていても）買わない', !state.bought && /空席なし/.test(r.stdout), r);

state.bought = null;
r = await run('purchase', { TIME_FROM: '0950', TIME_TO: '1000', MAX_MINUTES: '0', OUT_DIR: 'test/out-window' });
check('20分前より前は窓側限定。窓側が無ければ買わずに監視を続ける', !state.bought && /窓側の席が取れませんでした/.test(r.stdout) && r.status === 0, r);

state.bought = null;
state.balance = 500;
r = await run('purchase', { OUT_DIR: 'test/out-nopoints' });
check('ポイント不足なら買わずに終了', r.status === 0 && /ポイント不足のため購入しません/.test(r.stdout) && !state.bought, r);

r = await run('purchase', { LOGIN_PW: 'wrong', OUT_DIR: 'test/out-badlogin' });
check('ログイン失敗で停止', r.status === 1 && /ログインできませんでした/.test(r.stdout), r);

srv.close();
process.exit(ok ? 0 : 1);
