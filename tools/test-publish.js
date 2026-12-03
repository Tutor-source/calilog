#!/usr/bin/env node
/*
 * tools/test-publish.js  -  does tools/publish.js refuse to put a commit online that carries a local time zone?
 *
 *   node tools/test-publish.js
 *
 * The repository is public. Commits are made in UTC on purpose, so that the public history does not show where its
 * author lives; a commit made without that carries the local offset (for example +0700). This test works in a
 * throw-away clone of this repository in the system's temp folder: it never pushes, never contacts GitHub and
 * changes nothing here. The clone gets the publish script as it is in this folder now (committed or not).
 * No dependencies. Needs git and Node 18 or newer.
 */
'use strict';
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let checks = 0, failures = 0;
function check(label, cond, detail) {
  checks++;
  if (cond) { console.log('ok   ' + label); return; }
  failures++;
  console.log('FAIL ' + label + (detail === undefined ? '' : '  -> ' + String(detail).trim().split(/\r?\n/).slice(0, 4).join(' | ').slice(0, 400)));
}
const run = (cwd, cmd, args, env) => cp.spawnSync(cmd, args, { cwd, encoding: 'utf8', env: Object.assign({}, process.env, env || {}), maxBuffer: 64 * 1024 * 1024 });
const git = (cwd, args, env) => { const r = run(cwd, 'git', args, env); if (r.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + (r.stderr || r.stdout)); return (r.stdout || '').trim(); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'calilog-publish-test-'));
const clone = path.join(tmp, 'repo');
try {
  git(ROOT, ['clone', '--quiet', '--no-hardlinks', ROOT, clone]);
  // the identity of the last commit here (the relay identity the publish script asks for), and commits in UTC
  const who = git(ROOT, ['log', '-1', '--format=%an%n%ae']).split(/\r?\n/);
  git(clone, ['config', 'user.name', who[0]]);
  git(clone, ['config', 'user.email', who[1]]);
  git(clone, ['config', 'commit.gpgsign', 'false']);
  const at = (offset, n) => { const stamp = (1796300000 + n * 60) + ' ' + offset; return { GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp }; };
  git(clone, ['checkout', '--quiet', '-B', 'main']);
  fs.copyFileSync(path.join(ROOT, 'tools', 'publish.js'), path.join(clone, 'tools', 'publish.js'));
  git(clone, ['add', 'tools/publish.js']);
  git(clone, ['commit', '--quiet', '--allow-empty', '-m', 'the publish script under test'], at('+0000', 0));
  const publish = (args) => run(clone, process.execPath, ['tools/publish.js', '--no-push'].concat(args || []));
  // a change to a file of the site (in the clone only), so that a publish would have something new to build
  const touchSite = () => fs.appendFileSync(path.join(clone, 'js', 'library.js'), '\n');
  const pages = () => { const r = run(clone, 'git', ['rev-parse', '-q', '--verify', 'refs/heads/gh-pages']); return r.status === 0 ? r.stdout.trim() : null; };

  // 1. commits in UTC: the site is built (nothing is pushed)
  const utc = publish();
  check('commits made in UTC are published', utc.status === 0 && /Not pushed/.test(utc.stdout), utc.stdout + utc.stderr);
  const builtAt = pages();

  // 2. one more commit, made with a local offset: the script stops, says which offset, and builds nothing
  touchSite();
  git(clone, ['commit', '--quiet', '-am', 'a commit made in local time'], at('+0700', 1));
  const local = publish();
  const said = local.stdout + local.stderr;
  check('a commit that carries a local time zone stops the publish', local.status !== 0 && !/Not pushed/.test(said), said);
  check('the message names the offset and how to publish anyway', /\+0700/.test(said) && /--allow-timezone/.test(said) && /UTC/.test(said), said);
  check('nothing was built for it', pages() === builtAt, [builtAt, pages()].join(' '));

  // 3. the committer date counts as well (an amended or rebased commit keeps its author date)
  git(clone, ['reset', '--quiet', '--hard', 'HEAD~1']);
  touchSite();
  git(clone, ['commit', '--quiet', '-am', 'author in UTC, committed in local time'], { GIT_AUTHOR_DATE: at('+0000', 2).GIT_AUTHOR_DATE, GIT_COMMITTER_DATE: at('-0500', 2).GIT_COMMITTER_DATE });
  const committer = publish();
  check('a local time zone in the committer date stops it too', committer.status !== 0 && /-0500/.test(committer.stdout + committer.stderr) && pages() === builtAt, committer.stdout + committer.stderr);

  // 4. the other way round, which is what "TZ=UTC git commit --amend" or a rebase in UTC leaves behind: the author
  //    date keeps the local offset while the committer date is in UTC
  git(clone, ['reset', '--quiet', '--hard', 'HEAD~1']);
  touchSite();
  git(clone, ['commit', '--quiet', '-am', 'made in local time, committed again in UTC'], { GIT_AUTHOR_DATE: at('+0700', 3).GIT_AUTHOR_DATE, GIT_COMMITTER_DATE: at('+0000', 3).GIT_COMMITTER_DATE });
  const author = publish();
  check('a local time zone in the author date alone stops it', author.status !== 0 && /\+0700/.test(author.stdout + author.stderr) && pages() === builtAt, author.stdout + author.stderr);

  // 5. the commit in local time is not the newest one: a commit in UTC on top of it does not hide it
  fs.writeFileSync(path.join(clone, 'README.md'), fs.readFileSync(path.join(clone, 'README.md'), 'utf8') + '\n');
  git(clone, ['commit', '--quiet', '-am', 'a later commit in UTC'], at('+0000', 4));
  const under = publish();
  check('a commit in local time below a newer one in UTC stops it too', under.status !== 0 && /\+0700/.test(under.stdout + under.stderr) && pages() === builtAt, under.stdout + under.stderr);

  // 6. on purpose: --allow-timezone publishes anyway
  const allowed = publish(['--allow-timezone']);
  check('--allow-timezone publishes anyway', allowed.status === 0 && /Not pushed/.test(allowed.stdout) && pages() !== builtAt, allowed.stdout + allowed.stderr);
} catch (e) {
  failures++;
  console.log('FAIL the test could not run: ' + ((e && e.message) || e));
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* a leftover temp folder is harmless */ }
}
console.log('\n' + checks + ' checks, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
