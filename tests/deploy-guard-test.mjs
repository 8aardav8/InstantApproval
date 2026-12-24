// Guard (Aaron 2026-12-24: "Never deploy with a modified copy of deploy-worker.sh again"): the deploy script refuses
// to run as a copy, under another name, or with uncommitted edits. Run: node tests/deploy-guard-test.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fails++; };
const script = path.resolve(import.meta.dirname, '../scripts/deploy-worker.sh');
const repo = mkdtempSync(path.join(tmpdir(), 'deploy-guard-'));
const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
git('init', '-q'); mkdirSync(path.join(repo, 'scripts'));
copyFileSync(script, path.join(repo, 'scripts/deploy-worker.sh'));
git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'script');
const run = (rel, from = '.') => { const r = spawnSync('bash', [rel], { cwd: path.join(repo, from), encoding: 'utf8' }); return { code: r.status, err: r.stderr }; };
const guardFired = (r) => r.code === 1 && /^REFUSING: (run scripts|scripts\/deploy-worker\.sh is untracked)/m.test(r.err);

check(!guardFired(run('scripts/deploy-worker.sh')), 'the committed script passes the guard (it stops later, at the missing origin)');
copyFileSync(path.join(repo, 'scripts/deploy-worker.sh'), path.join(repo, 'scripts/deploy-local-tmp.sh'));
check(guardFired(run('scripts/deploy-local-tmp.sh')), 'a copy under another name refuses');
appendFileSync(path.join(repo, 'scripts/deploy-worker.sh'), '\n# edited\n');
const edited = run('scripts/deploy-worker.sh');
check(guardFired(edited) && /uncommitted/.test(edited.err), 'an edited script refuses');
git('checkout', '--', 'scripts/deploy-worker.sh');
mkdirSync(path.join(repo, 'admin'));
copyFileSync(path.join(repo, 'scripts/deploy-worker.sh'), path.join(repo, 'admin/deploy-worker.sh'));
check(guardFired(run('./deploy-worker.sh', 'admin')), 'a copy that keeps the name but sits in another folder refuses');
check(!guardFired(run('./deploy-worker.sh', 'scripts')), 'the committed script started from inside scripts/ passes');
check(!guardFired(run('../scripts/deploy-worker.sh', 'admin')), 'the committed script started by a relative path from another folder passes');
rmSync(repo, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
