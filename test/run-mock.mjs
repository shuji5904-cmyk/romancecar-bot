// 偽サイトに対してボットを実行し、流れが最後まで通るか確認する
import { spawn } from 'node:child_process';
import { start, state } from './mock-site.mjs';

const srv = await start();
const url = `http://127.0.0.1:${srv.address().port}/`;
let ok = true;

function run(mode, extra = {}) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      START_URL: url, LOGIN_ID: 'user', LOGIN_PW: 'pass', CARD_CVV: '123',
      TARGET_DATE: '2099-12-24', DIRECTION: '新宿発', STATION: '箱根湯本',
      TIME_FROM: '0900', TIME_TO: '1200', ADULTS: '2', CHILDREN: '0',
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

for (const [mode, expect] of [['probe', /読み取れた列車/], ['dryrun', /テスト成功/], ['purchase', /予約・購入が完了/]]) {
  const r = await run(mode);
  const pass = r.status === 0 && expect.test(r.stdout);
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${mode}`);
  if (!pass) console.log(r.stdout, r.stderr);
}
const bought = new URLSearchParams(state.bought || '');
const pass = bought.get('train') === 'はこね21号' && bought.get('a') === '2' && bought.get('t') === '箱根湯本';
ok &&= pass;
console.log(`${pass ? 'PASS' : 'FAIL'} 購入内容 ${state.bought}`);

const bad = await run('purchase', { LOGIN_PW: 'wrong', OUT_DIR: 'test/out-badlogin' });
const p2 = bad.status === 1 && /ログインできませんでした/.test(bad.stdout);
ok &&= p2;
console.log(`${p2 ? 'PASS' : 'FAIL'} ログイン失敗で停止`);

srv.close();
process.exit(ok ? 0 : 1);
