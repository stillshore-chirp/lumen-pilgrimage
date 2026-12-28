import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function requireCondition(ok, reason) {
  if (!ok) throw new Error(reason);
}

export function checkAcceptance(body, previous, complete, children = []) {
  const sections = body.replaceAll('\r', '').replace(/<!--[\s\S]*?-->/g, '').split(/^## 成果と受入 *$/m);
  requireCondition(sections.length === 2, '成果と受入の節を一つ指定してください');
  const lines = sections[1].split(/^## /m)[0].split('\n').map(line => line.trim());
  const goals = new Map();
  const evidence = new Map();
  const checked = new Set();
  for (const line of lines) {
    const task = /^- \[([ xX])\] (R[1-9]\d*) (.+)$/.exec(line);
    if (task) {
      const [, mark, id, text] = task;
      requireCondition(!goals.has(id) && text !== '利用者が確認できる結果', id + ' 重複または未記入');
      goals.set(id, text);
      if (mark !== ' ') checked.add(id);
    } else if (line.startsWith('- R')) {
      const entry = /^- (R[1-9]\d*) (実証|合意変更) (.+)$/.exec(line);
      requireCondition(entry && !evidence.has(entry[1]), '証拠の形式または重複を確認してください');
      evidence.set(entry[1], entry[2]);
    } else {
      requireCondition(!/^[-*+] \[/.test(line), '成果番号またはチェック欄が不正です');
    }
  }
  requireCondition(goals.size > 0, '成果がありません');
  for (const [id, text] of Object.entries(previous)) {
    requireCondition(goals.get(id) === text, id + ' が消失または変更されています');
  }
  for (const id of evidence.keys()) requireCondition(goals.has(id), id + ' の条件がありません');
  if (complete) {
    for (const id of goals.keys()) {
      requireCondition(id in previous, id + ' は未登録です。依頼と照合して resume してください');
      requireCondition(evidence.get(id) === (checked.has(id) ? '実証' : '合意変更'), id + ' 未達または証拠不足');
    }
    requireCondition(!lines.some(line => line.startsWith('- 再開待ち')), '再開待ちがあります');
    requireCondition(lines.some(line => /^- 統合 \S/.test(line)), '統合結果がありません');
    requireCondition(children.every(c => c.state === 'closed' && c.state_reason === 'completed'), '未完の子Issueがあります');
  }
  return Object.fromEntries(goals);
}

function run(mode, number) {
  requireCondition(['start', 'resume', 'complete'].includes(mode) && /^[1-9]\d*$/.test(number),
    'start|resume|complete と Issue 番号を指定してください');
  const directory = join(execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(), 'lumen-acceptance');
  const file = join(directory, number + '.json');
  const api = suffix => JSON.parse(execFileSync('gh', ['api', 'repos/stillshore-chirp/lumen-pilgrimage/issues/' + number + suffix],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const issue = api('');
  requireCondition(!issue.pull_request && issue.number === Number(number), '対象Issueを確認してください');
  const children = [];
  if (mode === 'complete') {
    const total = issue.sub_issues_summary?.total;
    requireCondition(Number.isInteger(total), '子Issue数を取得できません');
    for (let page = 1; children.length < total; page++) {
      const batch = api('/sub_issues?per_page=100&page=' + page);
      requireCondition(batch.length, '子Issue一覧が不完全です');
      children.push(...batch);
    }
    requireCondition(children.length === total && new Set(children.map(c => c.id)).size === total, '子Issue一覧に差があります');
  }
  const previous = mode === 'start' ? {} : JSON.parse(readFileSync(file, 'utf8'));
  const goals = checkAcceptance(issue.body, previous, mode === 'complete', children);
  if (mode !== 'complete') {
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, JSON.stringify(goals), { flag: mode === 'start' ? 'wx' : 'w' });
  }
  console.log('#' + number, mode, Object.keys(goals).join(' '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    run(...process.argv.slice(2));
  } catch (error) {
    const reason = error.code === 'EEXIST' ? '登録済みです。resume を使用してください'
      : error.code || error.status || error instanceof SyntaxError ? 'gh、Git、保存済み条件を確認してください' : error.message;
    console.error(reason);
    process.exitCode = 1;
  }
}
