// ntfy.sh 経由で iPhone にプッシュ通知を送り、iPhone からの返信（コマンド）を受け取る。
import fs from 'node:fs/promises';
import path from 'node:path';

const BASE = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
const TOPIC = process.env.NTFY_TOPIC;
const CMD_TOPIC = TOPIC ? `${TOPIC}-cmd` : null;

function authHeaders() {
  return process.env.NTFY_TOKEN ? { Authorization: `Bearer ${process.env.NTFY_TOKEN}` } : {};
}

export async function notify(title, message, { priority = 'default', tags, click, file } = {}) {
  // 実行ログは公開リポジトリでは誰でも見られるため、本文（予約内容など）は出さない。テスト時だけ本文も出す
  // 複数日モードの各日は個別に通知せず、最後にまとめて通知する
  if (process.env.NOTIFY_OFF === '1') return console.log(`（通知は省略）${title}`);
  console.log(process.env.TEST_FAST ? `[通知] ${title}: ${message}` : `[通知] ${title}`);
  if (!TOPIC) return;
  const q = new URLSearchParams({ title, message, priority });
  if (tags) q.set('tags', tags);
  if (click) q.set('click', click);
  let body = message;
  let method = 'POST';
  if (file) {
    q.set('filename', path.basename(file));
    body = await fs.readFile(file).catch(() => message);
    method = 'PUT';
  }
  try {
    const r = await fetch(`${BASE}/${TOPIC}?${q}`, { method, headers: authHeaders(), body });
    if (!r.ok) console.log(`通知の送信に失敗: HTTP ${r.status}`);
  } catch (e) {
    console.log(`通知の送信に失敗: ${e.message}`);
  }
}

// 監視画面（GitHub Pages）が読むためのデータを `${TOPIC}-data` に置く（通知は鳴らない）
export async function publishData(kind, json) {
  if (!TOPIC) return console.log(`[data:${kind}] ${json.length}文字`);
  try {
    await fetch(`${BASE}/${TOPIC}-data?${new URLSearchParams({ title: kind, priority: 'min' })}`, { method: 'POST', headers: authHeaders(), body: json });
  } catch (e) {
    console.log(`データの送信に失敗: ${e.message}`);
  }
}

// sinceSec (UNIX秒) 以降に iPhone から送られたコマンドを返す
export async function readCommands(sinceSec) {
  if (!CMD_TOPIC) return [];
  try {
    const r = await fetch(`${BASE}/${CMD_TOPIC}/json?poll=1&since=${sinceSec}`, { headers: authHeaders() });
    if (!r.ok) return [];
    const text = await r.text();
    return text
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((m) => m.event === 'message')
      .map((m) => ({ time: m.time, message: String(m.message || '').trim() }));
  } catch {
    return [];
  }
}

export async function waitForCommand(predicate, timeoutMs, sinceSec) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const hit = (await readCommands(sinceSec)).find((c) => predicate(c.message));
    if (hit) return hit.message;
    await new Promise((r) => setTimeout(r, 3000));
  }
  return null;
}
