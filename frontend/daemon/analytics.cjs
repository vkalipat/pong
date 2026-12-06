// Async hardened local repository & multi-agent analytics collector for Pong's Dither Overview.
// Resolves real .git metadata via fs reads (blocking iCloud ~/Documents, ~/Desktop, and ancestors),
// runs git with non-executing config flags + GIT_OPTIONAL_LOCKS=0 + AbortSignal, and computes
// calendar-day DST-safe commit, tool, and audit telemetry.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { isUnsafeIcloudPath, readGitBranchQuick } = require('./discovery.cjs');
const { resolveUserPath } = require('./pathResolver.cjs');
const { makeProjectId } = require('./stateStore.cjs');

const SERIES_COLORS = ['#2dd4bf', '#f08a3c', '#9d8df5', '#34d27b', '#38bdf8'];
const OTHER_SERIES_COLOR = '#64748b';
const CACHE_TTL_MS = 15_000;
const MAX_INSPECTED_REPOS = 14;

const HARDENED_GIT_FLAGS = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'gpg.program=false',
  '-c', 'diff.external=false',
  '-c', 'core.pager=cat',
  '-c', 'protocol.file.allow=never',
];

const EXT_LANG = {
  '.ts': { name: 'TypeScript', color: '#3178c6' },
  '.tsx': { name: 'TypeScript', color: '#3178c6' },
  '.js': { name: 'JavaScript', color: '#f1e05a' },
  '.jsx': { name: 'JavaScript', color: '#f1e05a' },
  '.py': { name: 'Python', color: '#3572a5' },
  '.rs': { name: 'Rust', color: '#dea584' },
  '.go': { name: 'Go', color: '#00add8' },
  '.swift': { name: 'Swift', color: '#f05138' },
  '.mm': { name: 'Objective-C++', color: '#6866fb' },
  '.cpp': { name: 'C++', color: '#f34b7d' },
  '.c': { name: 'C', color: '#8b949e' },
  '.rb': { name: 'Ruby', color: '#cc342d' },
  '.java': { name: 'Java', color: '#b07219' },
  '.sh': { name: 'Shell', color: '#89e051' },
};

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addLocalDays(date, deltaDays) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + deltaDays);
  return d;
}

/** Integer local calendar day index (DST-immune). */
function localDayNumber(tsMs) {
  const d = new Date(tsMs);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

async function safeRealpath(rawPath) {
  const abs = path.resolve(rawPath);
  try {
    return fsp.realpath.native ? await fsp.realpath.native(abs) : await fsp.realpath(abs);
  } catch {
    return abs;
  }
}

/** Rejects any path that is itself unsafe iCloud OR is an ancestor of ~/Documents or ~/Desktop (e.g. ~ or /). */
function isUnsafeOrAncestorOfIcloud(targetPath, homeDir = os.homedir()) {
  if (!targetPath) return true;
  if (isUnsafeIcloudPath(targetPath, homeDir)) return true;
  const normTarget = path.resolve(targetPath);
  const cmpTarget = process.platform === 'darwin' || process.platform === 'win32'
    ? normTarget.toLowerCase()
    : normTarget;
  for (const folder of ['Documents', 'Desktop']) {
    const icloudDir = path.resolve(homeDir, folder);
    const cmpIcloud = process.platform === 'darwin' || process.platform === 'win32'
      ? icloudDir.toLowerCase()
      : icloudDir;
    if (cmpTarget === cmpIcloud) return true;
    const prefix = cmpTarget.endsWith(path.sep) ? cmpTarget : `${cmpTarget}${path.sep}`;
    if (cmpIcloud.startsWith(prefix)) return true;
  }
  return false;
}

async function resolveGitLayout(startPath, homeDir = os.homedir()) {
  if (!startPath) return null;
  if (isUnsafeOrAncestorOfIcloud(startPath, homeDir)) return null;
  let cur = await safeRealpath(startPath);
  if (isUnsafeOrAncestorOfIcloud(cur, homeDir)) return null;

  for (let depth = 0; depth < 32; depth += 1) {
    if (isUnsafeOrAncestorOfIcloud(cur, homeDir)) return null;
    const dotGit = path.join(cur, '.git');
    let st;
    try {
      st = await fsp.lstat(dotGit);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      cur = parent;
      continue;
    }

    const repoRoot = cur;
    let gitDir;
    if (st.isDirectory()) {
      gitDir = await safeRealpath(dotGit);
    } else if (st.isFile() || st.isSymbolicLink()) {
      if (st.isSymbolicLink()) {
        const linkTarget = await safeRealpath(dotGit);
        if (isUnsafeOrAncestorOfIcloud(linkTarget, homeDir)) return null;
        try {
          const targetStat = await fsp.stat(linkTarget);
          if (targetStat.isDirectory()) {
            gitDir = linkTarget;
          }
        } catch {
          return null;
        }
      }
      if (!gitDir) {
        try {
          const text = await fsp.readFile(dotGit, 'utf8');
          const m = /^gitdir:\s*(.+)$/im.exec(text);
          if (!m) return null;
          const rawTarget = path.resolve(repoRoot, m[1].trim());
          gitDir = await safeRealpath(rawTarget);
        } catch {
          return null;
        }
      }
    } else {
      return null;
    }

    if (isUnsafeOrAncestorOfIcloud(gitDir, homeDir)) return null;

    let commonDir = gitDir;
    try {
      const commonTxt = (await fsp.readFile(path.join(gitDir, 'commondir'), 'utf8')).trim();
      if (commonTxt) {
        commonDir = await safeRealpath(path.resolve(gitDir, commonTxt));
      }
    } catch {
      // Standard repo without commondir indirection
    }
    if (isUnsafeOrAncestorOfIcloud(commonDir, homeDir)) return null;

    // Detect [filter "..."] in git config so status never invokes custom clean filters
    let hasCleanFilter = false;
    for (const cfgPath of new Set([path.join(commonDir, 'config'), path.join(gitDir, 'config')])) {
      try {
        const cfg = await fsp.readFile(cfgPath, 'utf8');
        if (/^\s*\[filter\b/im.test(cfg)) {
          hasCleanFilter = true;
          break;
        }
      } catch {
        // Ignore unreadable config
      }
    }

    return { repoRoot, gitDir, commonDir, hasCleanFilter };
  }
  return null;
}

function runGitAsync(args, cwd, { timeout = 3000, signal } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, stdout: '', aborted: true });
      return;
    }
    execFile(
      'git',
      [...HARDENED_GIT_FLAGS, ...args],
      {
        cwd,
        env: {
          ...process.env,
          PATH: resolveUserPath(),
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_CONFIG_NOSYSTEM: '1',
        },
        timeout,
        signal,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout) => {
        if (err) resolve({ ok: false, stdout: '', aborted: Boolean(signal?.aborted) });
        else resolve({ ok: true, stdout: stdout || '', aborted: false });
      },
    );
  });
}

async function detectRepoLanguage(repoPath, homeDir = os.homedir()) {
  const relSubdirs = ['', 'frontend', 'src', 'bin'];
  for (const sub of relSubdirs) {
    const candidate = sub ? path.join(repoPath, sub) : repoPath;
    try {
      const real = await safeRealpath(candidate);
      if (isUnsafeOrAncestorOfIcloud(real, homeDir)) continue;
      const entries = await fsp.readdir(real, { withFileTypes: true });
      if (entries.some((e) => e.name === 'tsconfig.json')) return { name: 'TypeScript', color: '#3178c6' };
      if (entries.some((e) => e.name === 'Cargo.toml')) return { name: 'Rust', color: '#dea584' };
      if (entries.some((e) => e.name === 'go.mod')) return { name: 'Go', color: '#00add8' };
      if (entries.some((e) => e.name === 'pyproject.toml' || e.name === 'requirements.txt')) {
        return { name: 'Python', color: '#3572a5' };
      }
      if (entries.some((e) => e.name === 'Package.swift')) return { name: 'Swift', color: '#f05138' };
      if (entries.some((e) => e.name === 'package.json')) return { name: 'TypeScript', color: '#3178c6' };
      for (const e of entries) {
        if (!e.isFile()) continue;
        const hit = EXT_LANG[path.extname(e.name).toLowerCase()];
        if (hit) return hit;
      }
    } catch {
      // Ignore missing or unreadable subdir
    }
  }
  return { name: 'Code', color: '#2dd4bf' };
}

function parseGitLogStream(raw, repoName, repoPath, repoId = makeProjectId(repoPath)) {
  const commits = [];
  let current = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('@@PONG_COMMIT@@')) {
      const parts = line.slice('@@PONG_COMMIT@@'.length).split('\x1f');
      const fullHash = parts[0] || '';
      const tsSec = Number(parts[1]) || 0;
      const author = parts[2] || 'Local';
      const subject = parts[3] || '';
      if (fullHash && tsSec > 0) {
        current = {
          fullHash,
          hash: fullHash.slice(0, 7),
          timestampMs: tsSec * 1000,
          author,
          subject,
          repoId,
          repoName,
          repoPath,
          additions: 0,
          deletions: 0,
        };
        commits.push(current);
      }
      continue;
    }
    if (current) {
      const cols = line.split('\t');
      if (cols.length >= 2) {
        const add = Number(cols[0]);
        const del = Number(cols[1]);
        if (Number.isFinite(add)) current.additions += add;
        if (Number.isFinite(del)) current.deletions += del;
      }
    }
  }
  return commits;
}

function parseNumstatMap(raw) {
  const map = new Map();
  let curHash = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('@@PONG_NUMSTAT@@')) {
      curHash = line.slice('@@PONG_NUMSTAT@@'.length).trim();
      if (curHash && !map.has(curHash)) {
        map.set(curHash, { additions: 0, deletions: 0 });
      }
      continue;
    }
    if (curHash) {
      const cols = line.split('\t');
      if (cols.length >= 2) {
        const add = Number(cols[0]);
        const del = Number(cols[1]);
        const rec = map.get(curHash);
        if (rec) {
          if (Number.isFinite(add)) rec.additions += add;
          if (Number.isFinite(del)) rec.deletions += del;
        }
      }
    }
  }
  return map;
}

function parsePorcelainStatus(raw, fallbackBranch) {
  const lines = raw ? raw.split(/\r?\n/).filter(Boolean) : [];
  let branch = fallbackBranch || 'main';
  let dirtyCount = lines.length;
  if (lines[0] && lines[0].startsWith('## ')) {
    dirtyCount = Math.max(0, lines.length - 1);
    const header = lines[0].slice(3).trim();
    if (/^HEAD\s*\(no branch\)/i.test(header)) {
      branch = 'HEAD';
    } else {
      const localPart = header.split('...')[0].trim();
      const unborn = /^(?:No commits yet on|Initial commit on)\s+(.+)$/.exec(localPart);
      if (unborn) {
        branch = unborn[1].trim();
      } else if (localPart) {
        branch = localPart;
      }
    }
  }
  return { branch, dirtyCount };
}

async function inspectOneRepo(candidate, nowMs, { signal, homeDir = os.homedir() } = {}) {
  if (signal?.aborted) return null;
  const layout = candidate.layout || (await resolveGitLayout(candidate.path, homeDir));
  if (!layout) return null;

  const repoPath = layout.repoRoot;
  const repoId = candidate.id || makeProjectId(repoPath);
  const repoName = candidate.name || path.basename(repoPath);

  // Fetch back to the start of the previous 28-day month comparison window (56 calendar days)
  const monthSpec = buildRangeSpec('month', nowMs);
  const sinceIso = new Date(monthSpec.prevStartMs).toISOString();
  const canRunStatus = Boolean(candidate.trusted) && !layout.hasCleanFilter;

  // Use --glob=refs/heads/<branch> for extra worktree tips so deleted branches never fail git log
  const safeExtraGlobs = (candidate.extraRefs || [])
    .filter((r) => typeof r === 'string' && r.trim() && !r.startsWith('-') && !/[*?[\]\r\n\0]/.test(r))
    .map((r) => `--glob=refs/heads/${r.trim()}`);
  const logRefs = ['HEAD', ...safeExtraGlobs];
  const baseLogFlags = ['--no-show-signature', '--no-ext-diff', '--no-textconv', '--no-mailmap'];

  const [statusRes, metaRes, numstatRes, lang] = await Promise.all([
    canRunStatus
      ? runGitAsync(['status', '--porcelain=v1', '-b'], repoPath, { timeout: 2500, signal })
      : Promise.resolve({ ok: false, stdout: '', skipped: true }),
    runGitAsync(
      ['log', ...logRefs, `--since=${sinceIso}`, ...baseLogFlags, '--format=@@PONG_COMMIT@@%H%x1f%ct%x1f%an%x1f%s'],
      repoPath,
      { timeout: 3500, signal },
    ),
    runGitAsync(
      ['log', ...logRefs, `--since=${sinceIso}`, '--max-count=200', '--numstat', ...baseLogFlags, '--format=@@PONG_NUMSTAT@@%H'],
      repoPath,
      { timeout: 3500, signal },
    ),
    detectRepoLanguage(repoPath, homeDir),
  ]);

  if (signal?.aborted) return null;

  const quickBranch = readGitBranchQuick(repoPath) || candidate.branch || 'main';
  let branch = quickBranch;
  let dirtyCount = null;
  let statusFailed = false;
  if (canRunStatus) {
    if (statusRes.ok) {
      const parsed = parsePorcelainStatus(statusRes.stdout, quickBranch);
      branch = parsed.branch;
      dirtyCount = parsed.dirtyCount;
    } else {
      statusFailed = true;
    }
  }

  const stale = !metaRes.ok || statusFailed;
  const rawCommits = metaRes.ok ? parseGitLogStream(metaRes.stdout, repoName, repoPath, repoId) : [];
  const numstatMap = numstatRes.ok ? parseNumstatMap(numstatRes.stdout) : new Map();

  // Deduplicate commits by full hash within this repository and merge numstat counts
  const dedupedByHash = new Map();
  for (const c of rawCommits) {
    if (c.timestampMs > nowMs) continue; // Guard against future-dated commits
    if (dedupedByHash.has(c.fullHash)) continue;
    const ns = numstatMap.get(c.fullHash);
    if (ns) {
      c.additions = ns.additions;
      c.deletions = ns.deletions;
    }
    dedupedByHash.set(c.fullHash, c);
  }
  const commits = [...dedupedByHash.values()].sort((a, b) => b.timestampMs - a.timestampMs);

  // If the repo had no commits in the last 56 days, read the latest single commit so lastCommitAt stays truthful
  let latest = commits[0];
  if (!latest && metaRes.ok && !signal?.aborted) {
    const headRes = await runGitAsync(
      ['log', '-n', '1', ...baseLogFlags, '--format=@@PONG_COMMIT@@%H%x1f%ct%x1f%an%x1f%s'],
      repoPath,
      { timeout: 1500, signal },
    );
    if (headRes.ok) {
      latest = parseGitLogStream(headRes.stdout, repoName, repoPath, repoId)[0];
    }
  }

  // 14-day local calendar-day activity bars (oldest -> newest, DST-safe)
  const todayDayNum = localDayNumber(nowMs);
  const dailyActivity = Array.from({ length: 14 }, () => 0);

  const weekStartMs = buildRangeSpec('week', nowMs).startMs;
  const monthStartMs = monthSpec.startMs;
  let commitsWeek = 0;
  let commitsMonth = 0;
  let additionsWeek = 0;
  let deletionsWeek = 0;

  for (const c of commits) {
    if (c.timestampMs >= monthStartMs) {
      commitsMonth += 1;
    }
    if (c.timestampMs >= weekStartMs) {
      commitsWeek += 1;
      additionsWeek += c.additions;
      deletionsWeek += c.deletions;
    }
    const daysAgo = todayDayNum - localDayNumber(c.timestampMs);
    if (daysAgo >= 0 && daysAgo < 14) {
      dailyActivity[13 - daysAgo] += 1;
    }
  }

  return {
    repo: {
      id: repoId,
      name: repoName,
      path: repoPath,
      branch,
      isGitRepo: true,
      dirtyCount,
      stale,
      trusted: Boolean(candidate.trusted),
      commitsWeek,
      commitsMonth,
      additionsWeek,
      deletionsWeek,
      lastCommitAt: latest ? new Date(latest.timestampMs).toISOString() : undefined,
      lastCommitSubject: latest?.subject,
      language: lang.name,
      languageColor: lang.color,
      dailyActivity,
      recentCommits: commits.slice(0, 5).map((c) => ({
        hash: c.hash,
        subject: c.subject,
        author: c.author,
        repoName: c.repoName,
        repoPath: c.repoPath,
        timestamp: new Date(c.timestampMs).toISOString(),
        additions: c.additions,
        deletions: c.deletions,
      })),
    },
    commits,
  };
}

async function runPool(items, concurrency, fn, signal) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function buildRangeSpec(rangeId, nowMs) {
  const now = new Date(nowMs);
  const todayStart = startOfLocalDay(now);
  const todayDayNum = localDayNumber(nowMs);
  const fmtMonthDay = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const fmtWeekday = (d) => d.toLocaleDateString('en-US', { weekday: 'short' });

  if (rangeId === 'today') {
    const startMs = todayStart.getTime();
    const prevStart = addLocalDays(todayStart, -1);
    const prevStartMs = prevStart.getTime();
    const elapsed = Math.max(0, nowMs - startMs);
    const labels = ['00h', '04h', '08h', '12h', '16h', '20h'];
    return {
      id: 'today',
      label: 'Today',
      caption: `${fmtMonthDay(now)}, ${now.getFullYear()}`,
      startMs,
      prevStartMs,
      prevEndMs: Math.min(startMs, prevStartMs + elapsed),
      bucketCount: 6,
      labels,
      bucketOf: (ts) => Math.max(0, Math.min(5, Math.floor(new Date(ts).getHours() / 4))),
    };
  }

  if (rangeId === 'month') {
    const start = addLocalDays(todayStart, -27);
    const prevStart = addLocalDays(todayStart, -55);
    const startDayNum = localDayNumber(start.getTime());
    const labels = ['Wk 1', 'Wk 2', 'Wk 3', 'Wk 4'];
    return {
      id: 'month',
      label: 'Month',
      caption: `${fmtMonthDay(start)} – ${fmtMonthDay(now)}, ${now.getFullYear()}`,
      startMs: start.getTime(),
      prevStartMs: prevStart.getTime(),
      prevEndMs: start.getTime(),
      bucketCount: 4,
      labels,
      bucketOf: (ts) => Math.max(0, Math.min(3, Math.floor((localDayNumber(ts) - startDayNum) / 7))),
    };
  }

  // Default: 'week' (last 7 local calendar days, DST-safe)
  const start = addLocalDays(todayStart, -6);
  const prevStart = addLocalDays(todayStart, -13);
  const startDayNum = todayDayNum - 6;
  const labels = Array.from({ length: 7 }, (_, i) => fmtWeekday(addLocalDays(start, i)));
  return {
    id: 'week',
    label: 'Week',
    caption: `${fmtMonthDay(start)} – ${fmtMonthDay(now)}, ${now.getFullYear()}`,
    startMs: start.getTime(),
    prevStartMs: prevStart.getTime(),
    prevEndMs: start.getTime(),
    bucketCount: 7,
    labels,
    bucketOf: (ts) => Math.max(0, Math.min(6, localDayNumber(ts) - startDayNum)),
  };
}

/** Exact percentage delta, or null when previous baseline is 0 so UI does not fabricate "+100%". */
function pctDelta(current, previous) {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

function buildRangeBundle(rangeId, allCommits, auditTrail, sessions, nowMs) {
  const spec = buildRangeSpec(rangeId, nowMs);
  const inRange = allCommits.filter((c) => c.timestampMs >= spec.startMs && c.timestampMs <= nowMs);
  const inPrev = allCommits.filter((c) => c.timestampMs >= spec.prevStartMs && c.timestampMs < spec.prevEndMs);

  // Rank repositories by commits in this range, keyed safely by repoId (never repoName)
  const repoTotals = new Map();
  for (const c of inRange) {
    const id = c.repoId || makeProjectId(c.repoPath);
    const rec = repoTotals.get(id) || { id, name: c.repoName, path: c.repoPath, commits: 0, added: 0, removed: 0 };
    rec.commits += 1;
    rec.added += c.additions;
    rec.removed += c.deletions;
    repoTotals.set(id, rec);
  }
  const rankedRepos = [...repoTotals.values()].sort((a, b) => b.commits - a.commits);
  const topRepos = rankedRepos.slice(0, 4);
  const overflowRepos = rankedRepos.slice(4);

  const seriesMeta = topRepos.map((r, i) => ({
    key: r.id,
    label: r.name,
    color: SERIES_COLORS[i % SERIES_COLORS.length],
    path: r.path,
  }));
  if (overflowRepos.length > 0) {
    seriesMeta.push({
      key: '__other__',
      label: `Other (${overflowRepos.length})`,
      color: OTHER_SERIES_COLOR,
      path: '',
    });
  }

  const series = Object.create(null);
  const lines = Object.create(null);
  for (const m of seriesMeta) {
    series[m.key] = Array.from({ length: spec.bucketCount }, () => 0);
    lines[m.key] = { added: 0, removed: 0 };
  }

  const topKeySet = new Set(topRepos.map((r) => r.id));
  const commitSpark = Array.from({ length: spec.bucketCount }, () => 0);
  for (const c of inRange) {
    const bi = spec.bucketOf(c.timestampMs);
    commitSpark[bi] += 1;
    const id = c.repoId || makeProjectId(c.repoPath);
    const targetKey = topKeySet.has(id) ? id : overflowRepos.length > 0 ? '__other__' : null;
    if (targetKey) {
      series[targetKey][bi] += 1;
      lines[targetKey].added += c.additions;
      lines[targetKey].removed += c.deletions;
    }
  }

  // Real Pong tool completions & audit activity in this range (tool-ok / tool-error only, no approval double-count)
  const toolSpark = Array.from({ length: spec.bucketCount }, () => 0);
  const auditSpark = Array.from({ length: spec.bucketCount }, () => 0);
  let toolCount = 0;
  let prevToolCount = 0;
  let toolOkCount = 0;
  for (const entry of auditTrail) {
    const ts = Date.parse(entry.timestamp);
    if (!Number.isFinite(ts) || ts > nowMs) continue;
    if (ts >= spec.startMs) {
      auditSpark[spec.bucketOf(ts)] += 1;
    }
    const isToolCompletion = entry.decision === 'tool-ok' || entry.decision === 'tool-error';
    if (!isToolCompletion) continue;
    if (ts >= spec.startMs) {
      toolCount += 1;
      if (entry.decision === 'tool-ok') toolOkCount += 1;
      toolSpark[spec.bucketOf(ts)] += 1;
    } else if (ts >= spec.prevStartMs && ts < spec.prevEndMs) {
      prevToolCount += 1;
    }
  }

  // Aggregate real session token usage (avoid double-counting cached inside Codex input)
  const totalTokens = sessions.reduce((sum, s) => {
    const u = s.tokenUsage;
    if (!u) return sum;
    const input = u.input || 0;
    const cached = u.cached || 0;
    const output = u.output || 0;
    const inputPlusCache = s.provider === 'codex' ? Math.max(input, cached) : input + cached;
    return sum + inputPlusCache + output;
  }, 0);
  const totalCostUsd = sessions.reduce((sum, s) => sum + (typeof s.costUsd === 'number' ? s.costUsd : 0), 0);

  return {
    id: spec.id,
    label: spec.label,
    caption: spec.caption,
    commitsTotal: inRange.length,
    commitsDelta: pctDelta(inRange.length, inPrev.length),
    commitSpark,
    toolCount,
    toolDelta: pctDelta(toolCount, prevToolCount),
    toolSuccessRate: toolCount > 0 ? Math.round((toolOkCount / toolCount) * 100) : 100,
    toolSpark,
    auditSpark,
    totalTokens,
    totalCostUsd,
    labels: spec.labels,
    seriesMeta,
    series,
    lines,
  };
}

function normalizePathKey(p) {
  return process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p;
}

class LocalAnalyticsService {
  constructor(options = {}) {
    this.homeDir = options.homeDir || os.homedir();
    this.cache = null;
    this.cacheAt = 0;
    this.cacheKey = '';
    this.generation = 0;
    this.inFlight = null;
    this.inFlightKey = '';
    this.abortController = new AbortController();
  }

  invalidate() {
    this.generation += 1;
    this.cache = null;
    this.cacheAt = 0;
  }

  shutdown() {
    this.invalidate();
    try {
      this.abortController.abort();
    } catch {
      // Ignore double-abort
    }
    this.abortController = new AbortController();
  }

  async compute({ state, discovery, force = false }) {
    const nowMs = Date.now();
    const signal = this.abortController.signal;

    // Fast signature check before touching disk when cache is warm
    const rawInputs = [
      ...(state.projects || []).map((p) => `P:${p.path || ''}`),
      ...(state.sessions || []).map((s) => `S:${s.repoRoot || s.cwd || ''}:${s.branch || ''}`),
      ...(discovery?.discoveredProjects || []).map((p) => `D:${p.path || ''}`),
    ];
    const tokenSig = (state.sessions || []).reduce(
      (sum, s) =>
        sum +
        (s.tokenUsage?.input || 0) +
        (s.tokenUsage?.cached || 0) +
        (s.tokenUsage?.output || 0) +
        Math.round((s.costUsd || 0) * 10_000),
      0,
    );
    const key = `${rawInputs.join('|')}::${(state.sessions || []).length}::${(state.auditTrail || []).length}::${tokenSig}`;

    if (!force && this.cache && this.cacheKey === key && nowMs - this.cacheAt < CACHE_TTL_MS) {
      return this.cache;
    }
    if (this.inFlight && this.inFlightKey === key) {
      return this.inFlight;
    }

    const genAtStart = this.generation;

    const work = (async () => {
      // Collect raw candidates with trust flag (pinned projects & active sessions are trusted)
      const rawCandidates = [];
      for (const p of state.projects || []) {
        if (p?.path && p.isGitRepo !== false) {
          rawCandidates.push({ id: p.id, name: p.name, path: p.path, branch: p.branch, trusted: true });
        }
      }
      for (const s of state.sessions || []) {
        const root = s.repoRoot || s.cwd;
        if (root) {
          rawCandidates.push({
            name: s.projectName || path.basename(root),
            path: root,
            branch: s.branch,
            trusted: true,
            worktreeBranch: s.worktreePath && s.branch ? s.branch : undefined,
          });
        }
      }
      for (const p of discovery?.discoveredProjects || []) {
        if (p?.path && p.isGitRepo !== false) {
          rawCandidates.push({ id: p.id, name: p.name, path: p.path, branch: p.branch, trusted: false });
        }
      }

      // Resolve .git layouts asynchronously and deduplicate by commonDir (merges subdirs & linked worktrees)
      const byCommonDir = new Map();
      const agentCountByCommon = new Map();

      for (const cand of rawCandidates) {
        if (signal.aborted) break;
        const layout = await resolveGitLayout(cand.path, this.homeDir);
        if (!layout) continue;
        const commonKey = normalizePathKey(layout.commonDir);
        const existing = byCommonDir.get(commonKey);
        if (existing) {
          if (cand.trusted) existing.trusted = true;
          if (cand.worktreeBranch && !existing.extraRefs.includes(cand.worktreeBranch)) {
            existing.extraRefs.push(cand.worktreeBranch);
          }
          continue;
        }
        byCommonDir.set(commonKey, {
          id: makeProjectId(layout.repoRoot),
          name: cand.name || path.basename(layout.repoRoot),
          path: layout.repoRoot,
          branch: cand.branch,
          trusted: cand.trusted,
          layout,
          extraRefs: cand.worktreeBranch ? [cand.worktreeBranch] : [],
        });
      }

      for (const s of state.sessions || []) {
        const root = s.repoRoot || s.cwd;
        if (!root) continue;
        const layout = await resolveGitLayout(root, this.homeDir);
        if (!layout) continue;
        const ck = normalizePathKey(layout.commonDir);
        agentCountByCommon.set(ck, (agentCountByCommon.get(ck) || 0) + 1);
      }

      const targets = [...byCommonDir.values()].slice(0, MAX_INSPECTED_REPOS);
      const inspected = await runPool(
        targets,
        6,
        (proj) => inspectOneRepo(proj, nowMs, { signal, homeDir: this.homeDir }),
        signal,
      );

      const repos = [];
      const allCommits = [];

      for (let i = 0; i < inspected.length; i += 1) {
        const item = inspected[i];
        const target = targets[i];
        if (!item || !target) continue;
        const ck = normalizePathKey(target.layout.commonDir);
        repos.push({
          ...item.repo,
          activeAgents: agentCountByCommon.get(ck) || 0,
        });
        allCommits.push(...item.commits);
      }

      allCommits.sort((a, b) => b.timestampMs - a.timestampMs);
      repos.sort((a, b) => {
        const aTs = a.lastCommitAt ? Date.parse(a.lastCommitAt) : 0;
        const bTs = b.lastCommitAt ? Date.parse(b.lastCommitAt) : 0;
        return bTs - aTs;
      });

      const auditTrail = state.auditTrail || [];
      const sessions = state.sessions || [];
      const ranges = {
        today: buildRangeBundle('today', allCommits, auditTrail, sessions, nowMs),
        week: buildRangeBundle('week', allCommits, auditTrail, sessions, nowMs),
        month: buildRangeBundle('month', allCommits, auditTrail, sessions, nowMs),
      };

      const result = {
        generatedAt: new Date(nowMs).toISOString(),
        repos,
        ranges,
        recentCommits: allCommits.slice(0, 10).map((c) => ({
          hash: c.hash,
          subject: c.subject,
          author: c.author,
          repoName: c.repoName,
          repoPath: c.repoPath,
          timestamp: new Date(c.timestampMs).toISOString(),
          additions: c.additions,
          deletions: c.deletions,
        })),
      };

      if (!signal.aborted && this.generation === genAtStart) {
        this.cache = result;
        this.cacheAt = Date.now();
        this.cacheKey = key;
      }
      return result;
    })();

    this.inFlight = work;
    this.inFlightKey = key;
    try {
      return await work;
    } finally {
      if (this.inFlight === work) {
        this.inFlight = null;
        this.inFlightKey = '';
      }
    }
  }
}

module.exports = {
  LocalAnalyticsService,
  parseGitLogStream,
  parsePorcelainStatus,
  buildRangeBundle,
  buildRangeSpec,
  pctDelta,
  resolveGitLayout,
  isUnsafeOrAncestorOfIcloud,
};
