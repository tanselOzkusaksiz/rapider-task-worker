#!/usr/bin/env node

/**
 * send-daily-slack-task-summary.js
 *
 * Aggregates all Rapider tasks completed on the target NYC calendar day
 * (default: previous calendar day in America/New_York) across:
 *   1. Workspace Isolated Async Tasks (`rapider-task-worker` API history + local ledgers)
 *   2. Microapplication & Workflow Tasks (`rapider-apps-development` daily ledgers)
 *   3. Isolated Single-Page Builder Pages (`rapider-apps-development/page-build-queue.json`)
 *
 * Computes exact completion counts and per-model usage totals, builds a
 * Slack Block Kit payload (strictly <= 2800 chars per mrkdwn section), and posts
 * it to `SLACK_TASK_ALERT_WEBHOOK_URL` (loaded from env / gitignored .env files;
 * NEVER printed or echoed anywhere).
 *
 * Usage:
 *   node scripts/send-daily-slack-task-summary.js                  # Previous NYC day
 *   node scripts/send-daily-slack-task-summary.js --today          # Current NYC day
 *   node scripts/send-daily-slack-task-summary.js --date=YYYY-MM-DD
 *   node scripts/send-daily-slack-task-summary.js --dry-run [--offline]
 */

const fs = require('fs');
const path = require('path');
const {
  parseEnvFile,
  authenticateBase,
  fetchWithRetry,
} = require('./rapider-api-auth');

const WORKER_ROOT = path.resolve(__dirname, '..');
const MONOREPO_ROOT = path.resolve(WORKER_ROOT, '..');
const DEFAULT_WORKER_EXEC_DIR = path.join(
  WORKER_ROOT,
  '_process-logs/execution/daily-task-executions'
);
const DEFAULT_APPS_EXEC_DIR = path.join(
  MONOREPO_ROOT,
  'rapider-apps/rapider-apps-development/_process-logs/execution/daily-task-executions'
);
const DEFAULT_PAGE_QUEUE_FILE = path.join(
  MONOREPO_ROOT,
  'rapider-apps/rapider-apps-development/page-build-queue.json'
);

const NYC_TIMEZONE = 'America/New_York';
const MAX_SECTION_CHARS = 2800;

const MODEL_LABELS = {
  'gemini-4-hydrogen-high': 'Gemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-medium': 'Gemini 4 Hydrogen (Medium)',
  'gemini-4-hydrogen-low': 'Gemini 4 Hydrogen (Low)',
  'gemini-4-hydrogen-xhigh': 'Gemini 4 Hydrogen (XHigh)',
  'gemini-4-carbon-high': 'Gemini 4 Carbon (High)',
  'gemini-4-carbon-medium': 'Gemini 4 Carbon (Medium)',
  'gemini-4-carbon-low': 'Gemini 4 Carbon (Low)',
  'gemini-4-neon-high': 'Gemini 4 Neon (High)',
  'gemini-4-neon-medium': 'Gemini 4 Neon (Medium)',
  'gemini-4-neon-low': 'Gemini 4 Neon (Low)',
  'gemini-4-neon-xhigh': 'Gemini 4 Neon (XHigh)',
  'gemini-pro-orchestrator': 'Orchestrator (Carbon)',
  'gemini-pro-orchestrator-neon': 'Orchestrator (Neon)',
  'gemini-pro-orchestrator-argon': 'Orchestrator (Argon)',
  'claude-sonnet-5-5-high': 'Claude Sonnet 5.5 (High)',
  'claude-sonnet-5-5-medium': 'Claude Sonnet 5.5 (Medium)',
  'claude-sonnet-5-5-low': 'Claude Sonnet 5.5 (Low)',
  'claude-opus-5-5-high': 'Claude Opus 5.5 (High)',
  'claude-opus-5-5-medium': 'Claude Opus 5.5 (Medium)',
  'claude-opus-5-5-low': 'Claude Opus 5.5 (Low)',
};

function formatModelLabel(modelId) {
  const clean = String(modelId || '').trim();
  if (!clean || clean === 'unspecified') return 'Unspecified Model';
  if (MODEL_LABELS[clean]) return MODEL_LABELS[clean];
  return clean;
}

/**
 * Formats any timestamp/Date into an exact `YYYY-MM-DD` calendar date in `America/New_York`.
 *
 * @param {string|number|Date} dateOrIso
 * @returns {string|null}
 */
function getNycDateString(dateOrIso) {
  if (!dateOrIso) return null;
  const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: NYC_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/**
 * Returns the exact previous calendar day (`YYYY-MM-DD`) relative to `now` in `America/New_York`,
 * safe across DST transitions.
 *
 * @param {Date|string|number} [now=new Date()]
 * @returns {string}
 */
function getPreviousNycDateString(now = new Date()) {
  const todayNyc = getNycDateString(now);
  const [y, m, d] = todayNyc.split('-').map((n) => parseInt(n, 10));
  const prevUtc = new Date(Date.UTC(y, m - 1, d - 1));
  return prevUtc.toISOString().slice(0, 10);
}

/**
 * Formats a Date in `America/New_York` for footer display.
 *
 * @param {Date} [now=new Date()]
 * @returns {string}
 */
function formatNycTimestamp(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: NYC_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} ${get('dayPeriod')}`;
}

/**
 * Loads `SLACK_TASK_ALERT_WEBHOOK_URL` dynamically from process.env or gitignored `.env` files.
 * Never logs or exposes the URL.
 *
 * @returns {string}
 */
function loadSlackWebhookUrl() {
  if (process.env.SLACK_TASK_ALERT_WEBHOOK_URL && process.env.SLACK_TASK_ALERT_WEBHOOK_URL.trim()) {
    return process.env.SLACK_TASK_ALERT_WEBHOOK_URL.trim();
  }
  const candidateEnvFiles = [
    path.resolve(WORKER_ROOT, '.env'),
    path.resolve(MONOREPO_ROOT, 'rapider-app-harness/.env'),
    path.resolve(MONOREPO_ROOT, 'rapider-apps/rapider-apps-development/.env'),
    path.resolve(MONOREPO_ROOT, '.env'),
  ];
  for (const fp of candidateEnvFiles) {
    const vars = parseEnvFile(fp);
    if (vars.SLACK_TASK_ALERT_WEBHOOK_URL && vars.SLACK_TASK_ALERT_WEBHOOK_URL.trim()) {
      return vars.SLACK_TASK_ALERT_WEBHOOK_URL.trim();
    }
  }
  return '';
}

function readDailyExecutionFiles(execDir) {
  if (!execDir || !fs.existsSync(execDir)) return [];
  const files = fs
    .readdirSync(execDir)
    .filter((f) => /^task-executions-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  const rows = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(execDir, file), 'utf8'));
      if (Array.isArray(parsed.executions)) {
        for (const item of parsed.executions) {
          if (item && typeof item === 'object') {
            rows.push(item);
          }
        }
      }
    } catch (_) {}
  }
  return rows;
}

async function fetchOrchestratorHistorySafe() {
  try {
    const { token, creds } = await authenticateBase();
    const res = await fetchWithRetry(
      `${creds.backendUrl}/admin/task-orchestrator/history?limit=200`,
      {
        headers: {
          Accept: 'application/json',
          Authorization: token,
        },
      }
    );
    if (!res.ok) {
      return { items: [], warning: `Orchestrator history HTTP ${res.status}` };
    }
    const data = await res.json().catch(() => ({}));
    return { items: Array.isArray(data.history) ? data.history : [], warning: null };
  } catch (err) {
    return { items: [], warning: err.message };
  }
}

function recordModelStat(byModel, modelId, isCompleted) {
  const key = String(modelId || '').trim() || 'unspecified';
  if (!byModel[key]) {
    byModel[key] = {
      modelId: key,
      label: formatModelLabel(key),
      completed: 0,
      nonCompleted: 0,
      totalRuns: 0,
    };
  }
  byModel[key].totalRuns++;
  if (isCompleted) {
    byModel[key].completed++;
  } else {
    byModel[key].nonCompleted++;
  }
}

/**
 * Collects and aggregates completed tasks, non-completed outcomes, and AI model usage
 * for `targetDate` (an `America/New_York` `YYYY-MM-DD` date).
 *
 * @param {{
 *   targetDate?: string,
 *   offline?: boolean,
 *   workerExecDir?: string,
 *   appsExecDir?: string,
 *   pageQueueFile?: string,
 *   historyItems?: Array<Record<string, any>> | null,
 *   fetchHistoryFn?: () => Promise<{ items: Array<Record<string, any>>, warning?: string | null }>
 * }} [options]
 */
async function collectDailyTaskSummary(options = {}) {
  const targetDate = options.targetDate || getPreviousNycDateString();
  const workerExecDir = options.workerExecDir || DEFAULT_WORKER_EXEC_DIR;
  const appsExecDir = options.appsExecDir || DEFAULT_APPS_EXEC_DIR;
  const pageQueueFile = options.pageQueueFile || DEFAULT_PAGE_QUEUE_FILE;

  const warnings = [];
  const byModel = {};

  // ── Stream A: Workspace Isolated Async Tasks (WorkItem) ────────────────────
  let apiHistory = [];
  if (Array.isArray(options.historyItems)) {
    apiHistory = options.historyItems;
  } else if (!options.offline) {
    const histResult = options.fetchHistoryFn
      ? await options.fetchHistoryFn()
      : await fetchOrchestratorHistorySafe();
    apiHistory = Array.isArray(histResult?.items) ? histResult.items : [];
    if (histResult?.warning) {
      warnings.push(histResult.warning);
    }
  }

  const workspaceMap = new Map();

  // 1. Seed from local worker daily ledgers
  for (const ex of readDailyExecutionFiles(workerExecDir)) {
    const id = ex.workItemId || ex.id;
    if (!id) continue;
    const nycDate = getNycDateString(ex.completedAt);
    if (nycDate !== targetDate) continue;
    workspaceMap.set(String(id), {
      id: String(id),
      stream: 'workspace',
      context: ex.workspaceName || ex.projectId || 'Workspace',
      title: ex.title || 'Workspace Task',
      status: String(ex.status || '').toLowerCase(),
      modelId: ex.model || ex.resolvedModel || 'unspecified',
      completedAt: ex.completedAt,
    });
  }

  // 2. Overlay authoritative API orchestrator history (carries execution.resolvedModel)
  for (const h of apiHistory) {
    if (!h || !h.id) continue;
    const ts = h.execution?.finishedAt || h.execution?.updatedDate || h.updatedDate;
    const nycDate = getNycDateString(ts);
    if (nycDate !== targetDate) continue;
    const status = String(h.status || h.execution?.status || '').toLowerCase();
    const modelId =
      h.execution?.resolvedModel ||
      h.preferredModel ||
      workspaceMap.get(String(h.id))?.modelId ||
      'unspecified';

    workspaceMap.set(String(h.id), {
      id: String(h.id),
      stream: 'workspace',
      context: h.workspaceName || h.projectId || 'Workspace',
      title: h.title || 'Workspace Task',
      status,
      modelId,
      completedAt: ts,
    });
  }

  let workspaceCompleted = 0;
  const otherOutcomes = { failed: 0, pending: 0, rejected: 0, cancelled: 0, other: 0 };
  const completedItems = [];

  for (const item of workspaceMap.values()) {
    const isCompleted = item.status === 'resolved' || item.status === 'completed';
    recordModelStat(byModel, item.modelId, isCompleted);
    if (isCompleted) {
      workspaceCompleted++;
      completedItems.push(item);
    } else if (item.status === 'failed') {
      otherOutcomes.failed++;
    } else if (item.status === 'pending') {
      otherOutcomes.pending++;
    } else if (item.status === 'rejected') {
      otherOutcomes.rejected++;
    } else if (item.status === 'cancelled' || item.status === 'canceled') {
      otherOutcomes.cancelled++;
    } else {
      otherOutcomes.other++;
    }
  }

  // ── Stream B: Microapplication & Workflow Tasks (rapider-apps-development) ─
  const COMPLETED_APP_TASK_STATUSES = new Set([
    'in review',
    'ready for release',
    'released',
    'confirmed',
    'completed',
    'resolved',
  ]);
  const appTasksMap = new Map();
  for (const ex of readDailyExecutionFiles(appsExecDir)) {
    const id = ex.taskId || ex.id;
    if (!id) continue;
    const nycDate = getNycDateString(ex.completedAt);
    if (nycDate !== targetDate) continue;
    appTasksMap.set(String(id), {
      id: String(id),
      stream: 'app_task',
      context: ex.appName || ex.repoFolder || 'Microapp',
      title:
        (ex.content || ex.solution || '').split('\n')[0].trim().slice(0, 90) ||
        ex.targetFile ||
        'App Task',
      status: String(ex.status || '').toLowerCase(),
      modelId: ex.model || ex.preferredModel || 'gemini-4-hydrogen-high',
      completedAt: ex.completedAt,
    });
  }

  let appTasksCompleted = 0;
  for (const item of appTasksMap.values()) {
    const isCompleted = COMPLETED_APP_TASK_STATUSES.has(item.status);
    recordModelStat(byModel, item.modelId, isCompleted);
    if (isCompleted) {
      appTasksCompleted++;
      completedItems.push(item);
    }
  }

  // ── Stream C: Isolated Single-Page Builder Completions ─────────────────────
  let pagesCompleted = 0;
  if (pageQueueFile && fs.existsSync(pageQueueFile)) {
    try {
      const pq = JSON.parse(fs.readFileSync(pageQueueFile, 'utf8'));
      for (const app of pq.apps || []) {
        for (const page of app.pages || []) {
          if (page.status !== 'completed' || !page.completedAt) continue;
          const nycDate = getNycDateString(page.completedAt);
          if (nycDate !== targetDate) continue;
          const modelId = page.model || app.model || 'gemini-pro-orchestrator';
          recordModelStat(byModel, modelId, true);
          pagesCompleted++;
          completedItems.push({
            id: `${app.appKey}:${page.route}`,
            stream: 'page_builder',
            context: app.appName || app.appKey || 'App Builder',
            title: `Page #/${page.route}${page.name ? ` (${page.name})` : ''}`,
            status: 'completed',
            modelId,
            completedAt: page.completedAt,
          });
        }
      }
    } catch (err) {
      warnings.push(`Could not parse page-build-queue.json: ${err.message}`);
    }
  }

  completedItems.sort(
    (a, b) => new Date(a.completedAt || 0).getTime() - new Date(b.completedAt || 0).getTime()
  );

  const models = Object.values(byModel).sort(
    (a, b) => b.completed - a.completed || b.totalRuns - a.totalRuns || a.modelId.localeCompare(b.modelId)
  );

  const totalCompleted = workspaceCompleted + appTasksCompleted + pagesCompleted;
  const totalNonCompleted =
    otherOutcomes.failed +
    otherOutcomes.pending +
    otherOutcomes.rejected +
    otherOutcomes.cancelled +
    otherOutcomes.other;

  return {
    targetDate,
    timezone: NYC_TIMEZONE,
    counts: {
      totalCompleted,
      workspaceCompleted,
      appTasksCompleted,
      pagesCompleted,
      totalNonCompleted,
      otherOutcomes,
    },
    models,
    completedItems,
    warnings,
  };
}

function sanitizeSlackText(str) {
  return String(str || '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateToSlackBlockLimit(lines, suffix = '') {
  const result = [];
  let len = 0;
  const reserve = suffix ? suffix.length + 1 : 0;
  for (const line of lines) {
    const nextLen = len + (result.length ? 1 : 0) + line.length;
    if (nextLen + reserve > MAX_SECTION_CHARS) {
      break;
    }
    result.push(line);
    len = nextLen;
  }
  if (suffix && result.length < lines.length) {
    result.push(suffix);
  }
  return result.join('\n');
}

/**
 * Builds a Slack Block Kit message payload respecting Slack's 3000-char mrkdwn block limit.
 *
 * @param {ReturnType<typeof collectDailyTaskSummary> extends Promise<infer T> ? T : never} summary
 * @param {{ now?: Date }} [options]
 */
function buildSlackPayload(summary, options = {}) {
  const { targetDate, counts, models, completedItems } = summary;
  const generatedNyc = formatNycTimestamp(options.now || new Date());

  const overviewLines = [
    `*Completed Total:* *${counts.totalCompleted}* (${counts.workspaceCompleted} Workspace Tasks • ${counts.appTasksCompleted} App/Workflow Tasks • ${counts.pagesCompleted} App Pages Built)`,
  ];

  if (counts.totalNonCompleted > 0) {
    const parts = [];
    if (counts.otherOutcomes.failed > 0) parts.push(`${counts.otherOutcomes.failed} failed`);
    if (counts.otherOutcomes.pending > 0) parts.push(`${counts.otherOutcomes.pending} pending user input`);
    if (counts.otherOutcomes.rejected > 0) parts.push(`${counts.otherOutcomes.rejected} guardrail-rejected`);
    if (counts.otherOutcomes.cancelled > 0) parts.push(`${counts.otherOutcomes.cancelled} cancelled`);
    if (counts.otherOutcomes.other > 0) parts.push(`${counts.otherOutcomes.other} other`);
    if (parts.length > 0) {
      overviewLines.push(`*Other Workspace Runs:* ${parts.join(' • ')}`);
    }
  }

  const modelLines =
    models.length > 0
      ? models.map(
          (m) =>
            `• *${sanitizeSlackText(m.label)}* (\`${sanitizeSlackText(m.modelId)}\`): *${m.completed}* completed (${m.totalRuns} total run${m.totalRuns === 1 ? '' : 's'})`
        )
      : [`_No AI task runs recorded on ${targetDate} (America/New_York)._`];

  const blocks = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `Rapider Daily Tasks Summary — ${targetDate} (NYC)`,
        emoji: true,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: truncateToSlackBlockLimit(overviewLines),
      },
    },
    { type: 'divider' },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: truncateToSlackBlockLimit([`*Models Used (${targetDate})*`, ...modelLines]),
      },
    },
  ];

  if (completedItems.length > 0) {
    const maxHighlightCount = 12;
    const shown = completedItems.slice(0, maxHighlightCount);
    const remaining = completedItems.length - shown.length;
    const itemLines = shown.map((item) => {
      const ctx = sanitizeSlackText(item.context).slice(0, 40);
      const title = sanitizeSlackText(item.title).slice(0, 80);
      const mdl = sanitizeSlackText(item.modelId);
      return `• *[${ctx}]* ${title} — \`${mdl}\``;
    });
    const suffix = remaining > 0 ? `_...and ${remaining} more completed item(s)._` : '';
    const highlightsText = truncateToSlackBlockLimit(
      ['*Completed Items Highlights*', ...itemLines],
      suffix
    );
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: highlightsText,
      },
    });
  }

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `Generated at ${generatedNyc} America/New_York • Rapider Automation Monitor`,
      },
    ],
  });

  const fallbackText = `Rapider Daily Tasks Summary (${targetDate} NYC): ${counts.totalCompleted} completed (${counts.workspaceCompleted} Workspace, ${counts.appTasksCompleted} App/Workflow, ${counts.pagesCompleted} Pages). Models: ${
    models.length > 0
      ? models.map((m) => `${m.modelId}: ${m.completed}/${m.totalRuns}`).join(', ')
      : 'none'
  }`;

  return {
    text: fallbackText,
    blocks,
  };
}

/**
 * Posts a Slack payload to the Incoming Webhook URL. Never logs or leaks the URL.
 *
 * @param {string} webhookUrl
 * @param {Record<string, any>} payload
 */
async function sendSlackWebhook(webhookUrl, payload) {
  if (!webhookUrl || typeof webhookUrl !== 'string') {
    throw new Error('Missing SLACK_TASK_ALERT_WEBHOOK_URL.');
  }
  const trimmed = webhookUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error(
      'SLACK_TASK_ALERT_WEBHOOK_URL must be an HTTP(S) Incoming Webhook URL.'
    );
  }
  const res = await fetchWithRetry(trimmed, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    throw new Error(
      `Slack webhook delivery failed with HTTP ${res.status}${bodyText ? `: ${bodyText.slice(0, 120)}` : ''}`
    );
  }
  return { ok: true, status: res.status };
}

async function runCli() {
  const args = process.argv.slice(2);
  const hasFlag = (name) => args.includes(`--${name}`);
  const getArg = (name) => {
    const prefix = `--${name}=`;
    const hit = args.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : null;
  };

  let targetDate = getArg('date');
  if (!targetDate) {
    targetDate = hasFlag('today')
      ? getNycDateString(new Date())
      : getPreviousNycDateString(new Date());
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    throw new Error(`Invalid target date "${targetDate}". Expected YYYY-MM-DD.`);
  }

  const dryRun = hasFlag('dry-run');
  const offline = hasFlag('offline');

  const summary = await collectDailyTaskSummary({ targetDate, offline });
  const payload = buildSlackPayload(summary);

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          targetDate: summary.targetDate,
          timezone: summary.timezone,
          counts: summary.counts,
          models: summary.models,
          warnings: summary.warnings,
          payload,
        },
        null,
        2
      )
    );
    return;
  }

  const webhookUrl = loadSlackWebhookUrl();
  const delivery = await sendSlackWebhook(webhookUrl, payload);
  console.log(
    `[DailySlackSummary] Sent summary for ${summary.targetDate} (NYC) | ` +
      `completed=${summary.counts.totalCompleted} | models=${summary.models.length} | status=${delivery.status}`
  );
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error(`[DailySlackSummary] Error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  NYC_TIMEZONE,
  MAX_SECTION_CHARS,
  formatModelLabel,
  getNycDateString,
  getPreviousNycDateString,
  loadSlackWebhookUrl,
  collectDailyTaskSummary,
  buildSlackPayload,
  sendSlackWebhook,
};
