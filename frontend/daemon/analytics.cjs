// Async local repository & multi-agent analytics collector for Pong's Dither Command Overview.
// Reads real git commit velocity, numstat line counts, dirty counts, and recent commits across
// local repositories (strictly excluding iCloud ~/Documents and ~/Desktop) without blocking the event loop.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isUnsafeIcloudPath } = require('./discovery.cjs');
const { resolveUserPath } = require('./pathResolver.cjs');
const { makeProjectId } = require('./stateStore.cjs');

const SERIES_COLORS = ['#2dd4bf', '#f08a3c', '#9d8df5', '#34d27b', '#38bdf8'];
const CACHE_TTL_MS = 15_000;
const MAX_REPOS = 14;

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

function runGitAsync(args, cwd, timeout = 3000) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        env: { ...process.env, PATH: resolveUserPath(), GIT_TERMINAL_PROMPT: '0' },
        timeout,
        encoding: 'utf8',
        maxBuffer: 2 * 1024 * 1024,
      },
      (err, stdout) => {
        if (err) resolve('');
        else resolve(stdout || '');
      },
    );
  });
}

function detectRepoLanguage(repoPath) {
  const dirsToCheck = [repoPath, path.join(repoPath, 'frontend'), path.join(repoPath, 'src'), path.join(repoPath, 'bin')];
  for (const dir of dirsToCheck) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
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
  return { name: 'Shell', color: '#2dd4bf' };
}

function parseGitLogStream(raw, repoName, repoPath) {
  const commits = [];
  let current = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('@@PONG_COMMIT@@')) {
      const parts = line.slice('@@PONG_COMMIT@@'.length).split('\x1f');
      const hash = parts[0] || '';
      const tsSec = Number(parts[1]) || 0;
      const author = parts[2] || 'Local';
      const subject = parts[3] || '';
      if (hash && tsSec > 0) {
        current = {
          hash: hash.slice(0, 7),
          timestampMs: tsSec * 1000,
          author,
          subject,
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

function parsePorcelainStatus(raw, fallbackBranch) {
  const lines = raw ? raw.split(/\r?\n/).filter(Boolean) : [];
  let branch = fallbackBranch || 'main';
  let dirtyCount = lines.length;
  if (lines[0] && lines[0].startsWith('## ')) {
    dirtyCount = Math.max(0, lines.length - 1);
    const header = lines[0].slice(3).trim();
    const unborn = /^(?:No commits yet on|Initial commit on)\s+(.+)$/.exec(header);
    if (unborn) {
      branch = unborn[1].trim();
    } else if (header.startsWith('HEAD')) {
      branch = 'HEAD';
    } else {
      const headName = header.split('...')[0].trim();
      if (headName) branch = headName;
    }
  }
  return { branch, dirtyCount };
}

function canonicalRepoPath(rawPath) {
  const abs = path.resolve(rawPath);
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function repoDedupKey(rawPath) {
  const canonical = canonicalRepoPath(rawPath);
  return process.platform === 'darwin' || process.platform === 'win32'
    ? canonical.toLowerCase()
    : canonical;
}

async function inspectOneRepo(proj, nowMs) {
  const repoPath = canonicalRepoPath(proj.path);
  if (isUnsafeIcloudPath(repoPath) || !fs.existsSync(repoPath)) return null;

  const since30d = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
  const [statusOut, logOut] = await Promise.all([
    runGitAsync(['status', '--porcelain=v1', '-b'], repoPath, 2500),
    runGitAsync(
      ['log', `--since=${since30d}`, '--max-count=120', '--numstat', '--format=@@PONG_COMMIT@@%H%x1f%ct%x1f%an%x1f%s'],
      repoPath,
      3000,
    ),
  ]);

  const { branch, dirtyCount } = parsePorcelainStatus(statusOut, proj.branch);
  const commits = parseGitLogStream(logOut, proj.name, repoPath);

  // 14-day daily activity spark bars (oldest -> newest)
  const dayMs = 24 * 60 * 60 * 1000;
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const todayAnchor = startOfToday.getTime();
  const dailyActivity = Array.from({ length: 14 }, () => 0);

  const weekCutoff = nowMs - 7 * dayMs;
  let commitsWeek = 0;
  let additionsWeek = 0;
  let deletionsWeek = 0;

  for (const c of commits) {
    if (c.timestampMs >= weekCutoff) {
      commitsWeek += 1;
      additionsWeek += c.additions;
      deletionsWeek += c.deletions;
    }
    const daysAgo = Math.floor((todayAnchor + dayMs - 1 - c.timestampMs) / dayMs);
    if (daysAgo >= 0 && daysAgo < 14) {
      dailyActivity[13 - daysAgo] += 1;
    }
  }

  const latest = commits[0];
  const lang = detectRepoLanguage(repoPath);

  return {
    repo: {
      id: proj.id || makeProjectId(repoPath),
      name: proj.name || path.basename(repoPath),
      path: repoPath,
      branch,
      isGitRepo: true,
      dirtyCount,
      commitsWeek,
      commitsMonth: commits.length,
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

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function buildRangeSpec(rangeId, nowMs) {
  const now = new Date(nowMs);
  const fmtMonthDay = (d) =>
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const fmtWeekday = (d) =>
    d.toLocaleDateString('en-US', { weekday: 'short' });

  if (rangeId === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const startMs = start.getTime();
    const bucketMs = 4 * 60 * 60 * 1000;
    const labels = ['00h', '04h', '08h', '12h', '16h', '20h'];
    return {
      id: 'today',
      label: 'Today',
      caption: `${fmtMonthDay(now)}, ${now.getFullYear()}`,
      startMs,
      prevStartMs: startMs - 24 * 60 * 60 * 1000,
      bucketCount: 6,
      labels,
      bucketOf: (ts) => Math.max(0, Math.min(5, Math.floor((ts - startMs) / bucketMs))),
    };
  }

  if (rangeId === 'month') {
    const dayMs = 24 * 60 * 60 * 1000;
    const start = new Date(nowMs - 27 * dayMs);
    start.setHours(0, 0, 0, 0);
    const startMs = start.getTime();
    const bucketMs = 7 * dayMs;
    const labels = ['Wk 1', 'Wk 2', 'Wk 3', 'Wk 4'];
    return {
      id: 'month',
      label: 'Month',
      caption: `${fmtMonthDay(start)} – ${fmtMonthDay(now)}, ${now.getFullYear()}`,
      startMs,
      prevStartMs: startMs - 28 * dayMs,
      bucketCount: 4,
      labels,
      bucketOf: (ts) => Math.max(0, Math.min(3, Math.floor((ts - startMs) / bucketMs))),
    };
  }

  // Default: 'week' (last 7 days)
  const dayMs = 24 * 60 * 60 * 1000;
  const start = new Date(nowMs - 6 * dayMs);
  start.setHours(0, 0, 0, 0);
  const startMs = start.getTime();
  const labels = Array.from({ length: 7 }, (_, i) => fmtWeekday(new Date(startMs + i * dayMs)));
  return {
    id: 'week',
    label: 'Week',
    caption: `${fmtMonthDay(start)} – ${fmtMonthDay(now)}, ${now.getFullYear()}`,
    startMs,
    prevStartMs: startMs - 7 * dayMs,
    bucketCount: 7,
    labels,
    bucketOf: (ts) => Math.max(0, Math.min(6, Math.floor((ts - startMs) / dayMs))),
  };
}

function pctDelta(current, previous) {
  if (previous <= 0) return current > 0 ? 100 : 0;
  return Math.max(-99, Math.min(999, Math.round(((current - previous) / previous) * 100)));
}

function buildRangeBundle(rangeId, allCommits, auditTrail, sessions, nowMs) {
  const spec = buildRangeSpec(rangeId, nowMs);
  const inRange = allCommits.filter((c) => c.timestampMs >= spec.startMs);
  const inPrev = allCommits.filter((c) => c.timestampMs >= spec.prevStartMs && c.timestampMs < spec.startMs);

  // Rank top 4 repositories by commits in this range
  const repoTotals = new Map();
  for (const c of inRange) {
    const rec = repoTotals.get(c.repoName) || { name: c.repoName, path: c.repoPath, commits: 0, added: 0, removed: 0 };
    rec.commits += 1;
    rec.added += c.additions;
    rec.removed += c.deletions;
    repoTotals.set(c.repoName, rec);
  }
  const topRepos = [...repoTotals.values()]
    .sort((a, b) => b.commits - a.commits)
    .slice(0, 4);

  const seriesMeta = topRepos.map((r, i) => ({
    key: r.name,
    label: r.name,
    color: SERIES_COLORS[i % SERIES_COLORS.length],
    path: r.path,
  }));

  const series = {};
  const lines = {};
  for (const m of seriesMeta) {
    series[m.key] = Array.from({ length: spec.bucketCount }, () => 0);
    lines[m.key] = { added: 0, removed: 0 };
  }

  const commitSpark = Array.from({ length: spec.bucketCount }, () => 0);
  for (const c of inRange) {
    const bi = spec.bucketOf(c.timestampMs);
    commitSpark[bi] += 1;
    if (series[c.repoName]) {
      series[c.repoName][bi] += 1;
      lines[c.repoName].added += c.additions;
      lines[c.repoName].removed += c.deletions;
    }
  }

  // Real Pong tool activity from audit trail in this range
  const toolSpark = Array.from({ length: spec.bucketCount }, () => 0);
  let toolCount = 0;
  let prevToolCount = 0;
  let toolOkCount = 0;
  for (const entry of auditTrail) {
    const ts = Date.parse(entry.timestamp);
    if (!Number.isFinite(ts)) continue;
    const isTool = entry.decision === 'tool-ok' || entry.decision === 'tool-error' || entry.decision === 'approved';
    if (!isTool) continue;
    if (ts >= spec.startMs) {
      toolCount += 1;
      if (entry.decision !== 'tool-error') toolOkCount += 1;
      toolSpark[spec.bucketOf(ts)] += 1;
    } else if (ts >= spec.prevStartMs) {
      prevToolCount += 1;
    }
  }

  // Aggregate real session token usage
  const totalTokens = sessions.reduce(
    (sum, s) => sum + (s.tokenUsage?.input || 0) + (s.tokenUsage?.cached || 0) + (s.tokenUsage?.output || 0),
    0,
  );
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
    totalTokens,
    totalCostUsd,
    labels: spec.labels,
    seriesMeta,
    series,
    lines,
  };
}

class LocalAnalyticsService {
  constructor() {
    this.cache = null;
    this.cacheAt = 0;
    this.cacheKey = '';
    this.inFlight = null;
    this.inFlightKey = '';
  }

  invalidate() {
    this.cache = null;
    this.cacheAt = 0;
  }

  async compute({ state, discovery, force = false }) {
    const nowMs = Date.now();
    const candidateMap = new Map();
    const pushCandidate = (p) => {
      if (!p || !p.path || isUnsafeIcloudPath(p.path)) return;
      const canonical = canonicalRepoPath(p.path);
      const dedupKey = repoDedupKey(canonical);
      if (candidateMap.has(dedupKey)) return;
      if (p.isGitRepo === false) return;
      candidateMap.set(dedupKey, {
        id: p.id || makeProjectId(canonical),
        name: p.name || path.basename(canonical),
        path: canonical,
        branch: p.branch,
      });
    };

    for (const p of state.projects || []) pushCandidate(p);
    for (const s of state.sessions || []) {
      const root = s.repoRoot || (!s.worktreePath ? s.cwd : null);
      if (root) pushCandidate({ path: root, name: s.projectName || path.basename(root), branch: s.branch, isGitRepo: true });
    }
    for (const p of discovery?.discoveredProjects || []) pushCandidate(p);

    const targets = [...candidateMap.values()].slice(0, MAX_REPOS);
    const tokenSig = (state.sessions || []).reduce(
      (sum, s) => sum + (s.tokenUsage?.input || 0) + (s.tokenUsage?.output || 0),
      0,
    );
    const key = `${targets.map((t) => t.path).join('|')}::${(state.sessions || []).length}::${(state.auditTrail || []).length}::${tokenSig}`;
    if (!force && this.cache && this.cacheKey === key && nowMs - this.cacheAt < CACHE_TTL_MS) {
      return this.cache;
    }
    if (!force && this.inFlight && this.inFlightKey === key) {
      return this.inFlight;
    }

    const work = (async () => {
      const inspected = await runPool(targets, 6, (proj) => inspectOneRepo(proj, nowMs));
    const repos = [];
    const allCommits = [];

    const agentCountByRepo = new Map();
    for (const s of state.sessions || []) {
      const root = s.repoRoot || s.cwd || '';
      if (!root) continue;
      const k = repoDedupKey(root);
      agentCountByRepo.set(k, (agentCountByRepo.get(k) || 0) + 1);
    }

    for (const item of inspected) {
      if (!item) continue;
      repos.push({
        ...item.repo,
        activeAgents: agentCountByRepo.get(repoDedupKey(item.repo.path)) || 0,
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

      this.cache = result;
      this.cacheAt = Date.now();
      this.cacheKey = key;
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
  buildRangeBundle,
};
