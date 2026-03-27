const express = require('express');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const https = require('https');
const http = require('http');

// ─── Load .env (zero-dependency) ─────────────────────────────────────────────
function loadDotEnv(envPath) {
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx < 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      // Strip surrounding quotes
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {
    // .env not found — that's fine
  }
}
loadDotEnv(path.join(__dirname, '.env'));

// ─── Configuration ───────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT, 10) || 3020;

function resolveWorkspace() {
  if (process.env.WORKSPACE) return process.env.WORKSPACE;
  // Auto-detect: common OpenClaw workspace locations
  const home = process.env.HOME || process.env.USERPROFILE || '';
  const candidates = [
    path.join(home, '.openclaw', 'workspace'),
    path.join(home, '.clawd', 'workspace'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  console.warn('⚠️  WORKSPACE not set and auto-detect failed. Set WORKSPACE in .env or environment.');
  console.warn('   Using current directory as workspace:', __dirname);
  return __dirname;
}

const WORKSPACE = resolveWorkspace();
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK_URL || '';
const DISCORD_USER_ID = process.env.DISCORD_USER_ID || '';
const BRAIN_ENTRIES_PATH = process.env.BRAIN_ENTRIES_PATH || path.join(WORKSPACE, 'brain', 'entries.json');

const app = express();
app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// ─── Helpers ─────────────────────────────────────────────────────────────────

function readFile(filePath) {
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return null; }
}

function readJSON(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch { return null; }
}

function writeJSON(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function listDir(dirPath) {
  try { return fs.readdirSync(dirPath); } catch { return []; }
}

function listDirWithStats(dirPath) {
  try {
    return fs.readdirSync(dirPath).map(name => {
      const full = path.join(dirPath, name);
      const stat = fs.statSync(full);
      return { name, isDir: stat.isDirectory(), size: stat.size, mtime: stat.mtime };
    });
  } catch { return []; }
}

function extractSection(content, sectionTitle) {
  if (!content) return '';
  const lines = content.split('\n');
  let inSection = false;
  let depth = 0;
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hMatch = line.match(/^(#{1,6})\s+(.+)/);
    if (hMatch) {
      const d = hMatch[1].length;
      const t = hMatch[2].trim();
      if (t.includes(sectionTitle) || sectionTitle.includes(t)) {
        inSection = true; depth = d; continue;
      }
      if (inSection && d <= depth) break;
    }
    if (inSection) result.push(line);
  }
  return result.join('\n').trim();
}

function extractKeywords(text, topN = 20) {
  if (!text) return [];
  const stopWords = new Set(['の','を','に','は','が','で','と','た','て','し','も','な','い','う','え','お',
    'an','the','is','in','it','of','to','a','and','or','for','as','by','that','this','are','was','be','from','at','have','with']);
  const words = text.match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]{2,}|[a-zA-Z]{4,}/g) || [];
  const freq = {};
  words.forEach(w => { if (!stopWords.has(w)) freq[w] = (freq[w] || 0) + 1; });
  return Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, topN).map(([word, count]) => ({ word, count }));
}

function getDirSize(dirPath) {
  try {
    let total = 0;
    for (const item of fs.readdirSync(dirPath)) {
      const full = path.join(dirPath, item);
      const stat = fs.statSync(full);
      total += stat.isDirectory() ? getDirSize(full) : stat.size;
    }
    return total;
  } catch { return 0; }
}

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
}

// ─── Cron Cache ──────────────────────────────────────────────────────────────

let cronCache = { data: [], lastUpdated: null };

function normalizeCronJob(job) {
  const state = job.state || {};
  const sched = job.schedule || {};
  let scheduleStr = '';
  if (typeof sched === 'string') {
    scheduleStr = sched;
  } else if (sched.kind === 'every' && sched.everyMs) {
    const hrs = Math.round(sched.everyMs / 3600000);
    const mins = Math.round(sched.everyMs / 60000);
    scheduleStr = hrs >= 1 ? `every ${hrs}h` : `every ${mins}m`;
  } else if (sched.kind === 'cron' && sched.expr) {
    scheduleStr = `cron ${sched.expr}${sched.tz ? ' @ ' + sched.tz : ''}`;
  }
  function relativeTime(ms) {
    if (!ms) return '—';
    const diff = ms - Date.now();
    const abs = Math.abs(diff);
    if (abs < 60000) return diff > 0 ? 'now' : 'just now';
    if (abs < 3600000) return (diff > 0 ? 'in ' : '') + Math.round(abs / 60000) + 'm' + (diff < 0 ? ' ago' : '');
    if (abs < 86400000) return (diff > 0 ? 'in ' : '') + Math.round(abs / 3600000) + 'h' + (diff < 0 ? ' ago' : '');
    return (diff > 0 ? 'in ' : '') + Math.round(abs / 86400000) + 'd' + (diff < 0 ? ' ago' : '');
  }
  return {
    id: job.id || '',
    name: job.name || job.id || '—',
    schedule: scheduleStr,
    next: relativeTime(state.nextRunAtMs),
    last: relativeTime(state.lastRunAtMs),
    status: state.lastRunStatus || state.lastStatus || 'unknown',
    error: state.lastError || null,
    consecutiveErrors: state.consecutiveErrors || 0,
  };
}

function parseCronTextOutput(raw) {
  const lines = raw.split('\n');
  const results = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('─') || trimmed.startsWith('ID') ||
        trimmed.startsWith('┌') || trimmed.startsWith('└') || trimmed.startsWith('│─') ||
        trimmed.startsWith('Name') || trimmed.startsWith('Schedule')) continue;
    const uuidMatch = trimmed.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+(.+)/i);
    if (uuidMatch) {
      const id = uuidMatch[1];
      const rest = uuidMatch[2].trim();
      const statusMatch = rest.match(/\b(ok|error|fail(?:ed)?|running|pending|unknown)\s*$/i);
      const status = statusMatch ? statusMatch[1].toLowerCase() : 'unknown';
      let withoutStatus = statusMatch ? rest.slice(0, rest.lastIndexOf(statusMatch[0])).trim() : rest;
      const lastMatch = withoutStatus.match(/(\d+[smhd]\s+ago|just\s+now|never|-)\s*$/i);
      const last = lastMatch ? lastMatch[1] : '—';
      let withoutLast = lastMatch ? withoutStatus.slice(0, withoutStatus.lastIndexOf(lastMatch[0])).trim() : withoutStatus;
      const nextMatch = withoutLast.match(/(in\s+\d+[smhd]|in\s+\d+h\s+\d+m|now|overdue|-)\s*$/i);
      const next = nextMatch ? nextMatch[1] : '—';
      let withoutNext = nextMatch ? withoutLast.slice(0, withoutLast.lastIndexOf(nextMatch[0])).trim() : withoutLast;
      const scheduleMatch = withoutNext.match(/(every\s+\S+(?:\s+\S+)?|\d+\s+[\d*\/,-]+\s+[\d*\/,-]+\s+[\d*\/,-]+\s+[\d*\/,-]+)\s*$/i);
      const schedule = scheduleMatch ? scheduleMatch[1] : '';
      let name = scheduleMatch ? withoutNext.slice(0, withoutNext.lastIndexOf(scheduleMatch[0])).trim() : withoutNext;
      if (!schedule && name) {
        const parts = name.split(/\s{2,}/);
        if (parts.length >= 2) name = parts[0];
      }
      if (name || id) results.push({ id, name: name || id, schedule, next, last, status });
    }
  }
  return results;
}

function updateCronCache() {
  try {
    const raw = execSync('openclaw cron list --json', { timeout: 10000, encoding: 'utf8' });
    const parsed = JSON.parse(raw);
    const rawList = Array.isArray(parsed) ? parsed : (parsed.jobs || parsed.data || Object.values(parsed) || []);
    cronCache.data = rawList.map(job => (job.state || (job.schedule && typeof job.schedule === 'object')) ? normalizeCronJob(job) : job);
  } catch {
    try {
      const raw = execSync('openclaw cron list', { timeout: 10000, encoding: 'utf8' });
      cronCache.data = parseCronTextOutput(raw);
    } catch {
      cronCache.data = [];
    }
  }
  if (!Array.isArray(cronCache.data)) cronCache.data = [];
  cronCache.lastUpdated = new Date().toISOString();
}

// Try to load cron data (will silently fail if openclaw CLI not available)
try { updateCronCache(); } catch {}
setInterval(() => { try { updateCronCache(); } catch {} }, 5 * 60 * 1000);

// ─── Brain entries helper ────────────────────────────────────────────────────

function getBrainEntries() {
  try {
    const raw = fs.readFileSync(BRAIN_ENTRIES_PATH, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch { return []; }
}

function saveBrainEntries(entries) {
  const dir = path.dirname(BRAIN_ENTRIES_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(BRAIN_ENTRIES_PATH, JSON.stringify(entries, null, 2), 'utf8');
}

// ─── Discord Webhook helper ───────────────────────────────────────────────────

function postToDiscord(payload) {
  if (!DISCORD_WEBHOOK) return Promise.resolve({ status: 200, body: 'Discord not configured' });
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const url = new URL(DISCORD_WEBHOOK);
    const options = {
      hostname: url.hostname,
      path: url.pathname + url.search,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    };
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ─── API Routes ──────────────────────────────────────────────────────────────

// GET /api/overview
app.get('/api/overview', (req, res) => {
  const memoryContent = readFile(path.join(WORKSPACE, 'MEMORY.md'));
  const prefContent = readFile(path.join(WORKSPACE, 'knowledge', 'tacit', 'preferences.md'));
  const lessonsContent = readFile(path.join(WORKSPACE, 'knowledge', 'tacit', 'lessons.md'));

  const neverForget = extractSection(memoryContent, 'NEVER FORGET');
  const mindStateItems = neverForget
    .split('\n')
    .filter(l => l.trim().startsWith('-') || l.trim().startsWith('*'))
    .map(l => l.replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim())
    .filter(l => l.length > 5)
    .slice(0, 8);

  let brainEntries = [];
  try { brainEntries = getBrainEntries(); } catch {}
  const pending = brainEntries
    .filter(e => e.approval === 'pending')
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 6);

  // Search for agent sessions
  const agentsDir = path.join(WORKSPACE, 'agents');
  let sessionMeta = [];
  try {
    const agents = listDir(agentsDir);
    agents.forEach(agentName => {
      const sessDir = path.join(agentsDir, agentName, 'sessions');
      const sessFiles = listDir(sessDir).filter(f => f.endsWith('.jsonl'));
      sessFiles.forEach(f => {
        const full = path.join(sessDir, f);
        try {
          const stat = fs.statSync(full);
          sessionMeta.push({ agent: agentName, file: f, size: stat.size, mtime: stat.mtime });
        } catch {}
      });
    });
  } catch {}

  const activeSessions = sessionMeta.sort((a, b) => new Date(b.mtime) - new Date(a.mtime)).slice(0, 10);
  const cronJobs = cronCache.data.slice(0, 10);
  const prefKeywords = extractKeywords(prefContent, 15);
  const lessonKeywords = extractKeywords(lessonsContent, 10);

  res.json({
    mindState: mindStateItems,
    activePending: pending,
    sessions: { total: sessionMeta.length, recent: activeSessions },
    cronJobs,
    cronLastUpdated: cronCache.lastUpdated,
    knowledgeKeywords: { preferences: prefKeywords, lessons: lessonKeywords },
  });
});

// GET /api/knowledge
app.get('/api/knowledge', (req, res) => {
  const memoryContent = readFile(path.join(WORKSPACE, 'MEMORY.md'));
  const toolsContent = readFile(path.join(WORKSPACE, 'TOOLS.md'));

  const memDir = path.join(WORKSPACE, 'memory');
  const memFiles = listDirWithStats(memDir)
    .filter(f => !f.isDir && f.name.endsWith('.md'))
    .sort((a, b) => b.name.localeCompare(a.name))
    .slice(0, 20)
    .map(f => {
      const content = readFile(path.join(memDir, f.name));
      const titleMatch = content && content.match(/^#\s+(.+)/m);
      const title = titleMatch ? titleMatch[1] : f.name.replace('.md', '');
      const preview = content ? content.replace(/^#.*\n/gm, '').replace(/\n{2,}/g, '\n').trim().substring(0, 300) : '';
      const sections = content ? (content.match(/^##\s+.+/gm) || []).map(s => s.replace(/^##\s+/, '').trim()).slice(0, 8) : [];
      return { date: f.name.replace('.md', ''), title, size: f.size, mtime: f.mtime, preview, sections };
    });

  const clientsDir = path.join(WORKSPACE, 'agents', 'writer', 'clients');
  const clients = listDirWithStats(clientsDir)
    .filter(f => f.isDir)
    .map(f => {
      const clientPath = path.join(clientsDir, f.name);
      const files = listDirWithStats(clientPath).filter(c => !c.isDir);
      const totalSize = files.reduce((s, c) => s + c.size, 0);
      return { name: f.name, fileCount: files.length, totalSize, lastUpdated: f.mtime };
    })
    .sort((a, b) => b.totalSize - a.totalSize);

  const skillsSection = extractSection(toolsContent, 'Active Skills');
  const skillLines = skillsSection.split('\n').filter(l => l.includes('|') && !l.includes('---') && !l.includes('スキル'));
  const skills = skillLines.map(l => {
    const parts = l.split('|').map(p => p.trim()).filter(p => p);
    return { name: parts[0], purpose: parts[1], path: parts[2] };
  }).filter(s => s.name);

  const lessonsSection = extractSection(memoryContent, 'Lessons Learned');
  const lessons = lessonsSection.split('\n')
    .filter(l => l.trim().startsWith('-') || l.trim().startsWith('*'))
    .map(l => l.replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim())
    .filter(l => l.length > 10)
    .slice(0, 8);

  res.json({ memoryTimeline: memFiles, clients, skills, lessonsLearned: lessons });
});

// GET /api/actions
app.get('/api/actions', (req, res) => {
  const memoryContent = readFile(path.join(WORKSPACE, 'MEMORY.md'));
  let entries = [];
  try { entries = getBrainEntries(); } catch {}

  const pending = entries.filter(e => e.approval === 'pending').sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const implemented = entries.filter(e => e.approval === 'implemented')
    .sort((a, b) => new Date(b.implementedAt || b.createdAt) - new Date(a.implementedAt || a.createdAt)).slice(0, 8);

  const queueDir = path.join(WORKSPACE, '.queue', 'pending');
  const pendingTasks = listDir(queueDir).filter(f => f.endsWith('.json')).map(f => {
    const data = readJSON(path.join(queueDir, f));
    return { file: f, ...(data || { title: f }) };
  });

  const neverForget = extractSection(memoryContent, 'NEVER FORGET');
  const urgentItems = neverForget.split('\n')
    .filter(l => l.trim().startsWith('-'))
    .map(l => l.replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim())
    .filter(l => l.length > 10).slice(0, 3);
  const suggestedActions = urgentItems.length > 0 ? urgentItems : [
    'Review pending brain proposals',
    'Check cron job health',
    'Consolidate memory files',
  ];

  res.json({ pendingProposals: pending, taskQueue: pendingTasks, implemented, suggestedActions });
});

// GET /api/bottlenecks
app.get('/api/bottlenecks', (req, res) => {
  const memoryContent = readFile(path.join(WORKSPACE, 'MEMORY.md'));
  const cronFailures = cronCache.data.filter(j =>
    (j.status || '').toLowerCase().includes('error') || (j.status || '').toLowerCase().includes('fail'));

  const failedDir = path.join(WORKSPACE, '.queue', 'failed');
  const failedTasks = listDir(failedDir).filter(f => f.endsWith('.json')).map(f => {
    const data = readJSON(path.join(failedDir, f));
    return { file: f, ...(data || { title: f }) };
  });

  const issuesSection = extractSection(memoryContent, '要対応') || extractSection(memoryContent, 'Issues') || extractSection(memoryContent, 'TASK');
  const knownIssues = issuesSection.split('\n')
    .filter(l => l.trim().startsWith('-') || l.trim().startsWith('*') || l.trim().startsWith('⚠'))
    .map(l => l.replace(/^[-*⚠️]\s*/, '').trim())
    .filter(l => l.length > 5).slice(0, 8);

  const resolvedPath = path.join(WORKSPACE, 'data', 'resolved-issues.json');
  const resolvedIssues = readJSON(resolvedPath) || [];

  const hsDir = path.join(WORKSPACE, 'reports', 'health-scores');
  const hsFiles = listDir(hsDir).filter(f => f.endsWith('.json')).sort().reverse();
  let healthScores = null;
  if (hsFiles.length > 0) healthScores = readJSON(path.join(hsDir, hsFiles[0]));

  res.json({
    cronFailures, failedTasks,
    knownIssues: knownIssues.length > 0 ? knownIssues : ['No known issues'],
    resolvedIssues, healthScores, healthScoreFile: hsFiles[0] || null,
  });
});

// GET /api/vitals
app.get('/api/vitals', (req, res) => {
  const agentsContent = readFile(path.join(WORKSPACE, 'AGENTS.md'));
  const rosterSection = extractSection(agentsContent, 'Agent Roster');
  const rosterLines = rosterSection.split('\n').filter(l => l.includes('|') && !l.includes('---') && !l.includes('Agent'));
  const agents = rosterLines.map(l => {
    const parts = l.split('|').map(p => p.trim()).filter(p => p);
    return { agentId: parts[0], name: parts[1], role: parts[2], spawnAuth: parts[3] };
  }).filter(a => a.name);

  const folders = ['memory', 'brain', 'knowledge', 'agents', 'reports', '.queue', 'apps'];
  const diskUsage = folders.map(folder => ({ folder, bytes: getDirSize(path.join(WORKSPACE, folder)) }));

  const memDir = path.join(WORKSPACE, 'memory');
  const memFiles = listDir(memDir).filter(f => f.endsWith('.md')).sort();
  let uptimeDays = 0, startDate = null;
  if (memFiles.length > 0) {
    const dateMatch = memFiles[0].match(/(\d{4}-\d{2}-\d{2})/);
    if (dateMatch) {
      startDate = dateMatch[1];
      uptimeDays = Math.floor((Date.now() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24));
    }
  }

  res.json({ agents, diskUsage, uptimeDays, startDate, workspaceRoot: WORKSPACE });
});

// ─── Brain CRUD ──────────────────────────────────────────────────────────────

app.post('/api/brain/:id/approve', (req, res) => {
  try {
    let entries = getBrainEntries();
    const idx = entries.findIndex(e => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Entry not found' });
    entries[idx].approval = 'approved';
    entries[idx].approvedAt = new Date().toISOString();
    saveBrainEntries(entries);
    res.json({ ok: true, entry: entries[idx] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/brain/:id/reject', (req, res) => {
  try {
    let entries = getBrainEntries();
    const idx = entries.findIndex(e => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Entry not found' });
    entries[idx].approval = 'rejected';
    entries[idx].rejectedAt = new Date().toISOString();
    saveBrainEntries(entries);
    res.json({ ok: true, entry: entries[idx] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/brain/:id/comment', (req, res) => {
  try {
    const { comment } = req.body;
    if (!comment) return res.status(400).json({ error: 'comment required' });
    let entries = getBrainEntries();
    const idx = entries.findIndex(e => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Entry not found' });
    entries[idx].response = comment;
    entries[idx].respondedAt = new Date().toISOString();
    saveBrainEntries(entries);
    res.json({ ok: true, entry: entries[idx] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/brain/add', (req, res) => {
  try {
    const { content, tags, title } = req.body;
    if (!content) return res.status(400).json({ error: 'content required' });
    let entries = getBrainEntries();
    const newEntry = {
      id: generateId(),
      type: 'idea',
      approval: 'pending',
      content: title ? `${title}\n\n${content}` : content,
      tags: Array.isArray(tags) ? tags : (typeof tags === 'string' ? tags.split(',').map(t => t.trim()).filter(Boolean) : []),
      createdAt: new Date().toISOString(),
    };
    entries.unshift(newEntry);
    saveBrainEntries(entries);
    res.json({ ok: true, entry: newEntry });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/memo', (req, res) => {
  try {
    const { content } = req.body;
    if (!content) return res.status(400).json({ error: 'content required' });
    let entries = getBrainEntries();
    const newEntry = {
      id: generateId(),
      type: 'note',
      approval: 'pending',
      content,
      tags: ['memo'],
      createdAt: new Date().toISOString(),
    };
    entries.unshift(newEntry);
    saveBrainEntries(entries);
    res.json({ ok: true, entry: newEntry });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/execute-action
app.post('/api/execute-action', async (req, res) => {
  try {
    const { action } = req.body;
    if (!action) return res.status(400).json({ error: 'action required' });
    if (!DISCORD_WEBHOOK) {
      return res.json({ ok: true, message: 'Action logged (Discord not configured)' });
    }
    const mention = DISCORD_USER_ID ? `<@${DISCORD_USER_ID}> ` : '';
    const payload = {
      content: `${mention}🎯 **Neural Observatory Action**\n\n${action}\n\n*Sent from Neural Observatory UI*`,
    };
    const result = await postToDiscord(payload);
    if (result.status >= 200 && result.status < 300) {
      res.json({ ok: true, message: 'Sent via Discord' });
    } else {
      res.status(500).json({ error: `Discord returned ${result.status}`, body: result.body });
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/issues/resolve
app.post('/api/issues/resolve', (req, res) => {
  try {
    const { issue } = req.body;
    if (!issue) return res.status(400).json({ error: 'issue required' });
    const resolvedPath = path.join(WORKSPACE, 'data', 'resolved-issues.json');
    const existing = readJSON(resolvedPath) || [];
    if (!existing.find(r => r.issue === issue)) {
      existing.push({ issue, resolvedAt: new Date().toISOString() });
      writeJSON(resolvedPath, existing);
    }
    res.json({ ok: true, total: existing.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/feedback
app.post('/api/feedback', async (req, res) => {
  try {
    const { section, target, comment, type } = req.body;
    if (!comment) return res.status(400).json({ error: 'comment required' });
    let entries = getBrainEntries();
    const newEntry = {
      id: 'fb-' + generateId(),
      type: 'ceo-feedback',
      section: section || 'general',
      target: target || null,
      content: comment,
      feedbackType: type || 'comment',
      tags: ['feedback', section || 'general'].filter(Boolean),
      createdAt: new Date().toISOString(),
      status: 'open',
      approval: 'pending',
    };
    entries.unshift(newEntry);
    saveBrainEntries(entries);

    if (DISCORD_WEBHOOK) {
      const typeEmoji = { comment: '💬', improve: '💡', fix: '🔧', question: '❓' };
      const emoji = typeEmoji[type] || '💬';
      const mention = DISCORD_USER_ID ? `<@${DISCORD_USER_ID}> ` : '';
      const discordPayload = {
        username: '🧠 Neural Observatory',
        content: `${mention}${emoji} **Feedback [${section || 'General'}]**\n\n> ${comment}\n\n*Sent from Neural Observatory*`,
      };
      postToDiscord(discordPayload).catch(() => {});
    }

    res.json({ ok: true, entry: newEntry });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/feedback', (req, res) => {
  try {
    const entries = getBrainEntries();
    const feedbacks = entries.filter(e => e.type === 'ceo-feedback').sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ ok: true, feedbacks });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/feedback/:id', (req, res) => {
  try {
    let entries = getBrainEntries();
    const idx = entries.findIndex(e => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'not found' });
    const { status, response } = req.body;
    if (status) entries[idx].status = status;
    if (response) {
      entries[idx].jackResponse = response;
      entries[idx].respondedAt = new Date().toISOString();
    }
    entries[idx].updatedAt = new Date().toISOString();
    saveBrainEntries(entries);
    res.json({ ok: true, entry: entries[idx] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/config — expose non-sensitive config for the frontend
app.get('/api/config', (req, res) => {
  res.json({
    workspace: WORKSPACE,
    discordConfigured: !!DISCORD_WEBHOOK,
    port: PORT,
  });
});

// ─── Start ───────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`🧠 Neural Observatory running at http://localhost:${PORT}`);
  console.log(`   Workspace: ${WORKSPACE}`);
  if (DISCORD_WEBHOOK) console.log('   Discord webhook: configured ✓');
  else console.log('   Discord webhook: not configured (set DISCORD_WEBHOOK_URL in .env)');
});
