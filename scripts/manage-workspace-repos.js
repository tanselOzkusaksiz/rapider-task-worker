#!/usr/bin/env node

/**
 * manage-workspace-repos.js
 *
 * Implements the Orphan `idle` Branch Workspace Repo Isolation Protocol for
 * rapider-task-worker (ISOLATED-TASK-WORKER):
 *
 *   - All Workspace checkouts live under `rapider-task-worker/WORKSPACES/<projectId>/`.
 *   - At most ONE Workspace repository is checked out on `main` at any moment.
 *   - All other Workspace repositories are parked on an orphan `idle` branch
 *     containing ONLY a minimal `README.md` (<500 bytes) so inactive workspaces
 *     cannot leak context or bloat search/indexing tools.
 *   - Upon `--activate=<projectId>`, pulls remote git repo (if configured via
 *     `/git-infos`) AND synchronizes a sanitized read-only Workspace Context
 *     Snapshot (`models/`, `schemas/`, `templates/`, `apps/`, `mcp/`,
 *     `WORKSPACE_CONTEXT.md`) with all secret/token fields redacted.
 *
 * Usage:
 *   node scripts/manage-workspace-repos.js --status
 *   node scripts/manage-workspace-repos.js --activate=<projectId> [--offline]
 *   node scripts/manage-workspace-repos.js --park=<projectId>
 *   node scripts/manage-workspace-repos.js --park-all
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  authenticateBase,
  switchActiveProject,
  fetchWithRetry,
} = require('./rapider-api-auth');
const { redactSensitiveFields } = require('./security-and-scope-guardrail');
const {
  prepareWorkspaceRepository,
  extractTaskTargetBranch,
} = require('./prepare-workspace-repo');

const WORKER_ROOT = path.resolve(__dirname, '..');
const DEFAULT_WORKSPACES_ROOT = path.resolve(WORKER_ROOT, 'WORKSPACES');

function sanitizeFolderSegment(raw) {
  const cleaned = String(raw || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(cleaned) || cleaned.includes('..')) {
    throw new Error(`Invalid workspace identifier "${raw}".`);
  }
  return cleaned;
}

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: opts.stdio || (opts.input !== undefined ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe']),
    ...(opts.input !== undefined ? { input: opts.input } : {}),
  }).trim();
}

function refExists(cwd, ref) {
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', ref], {
      cwd,
      stdio: 'ignore',
    });
    return true;
  } catch (_) {
    return false;
  }
}

function getCurrentBranch(cwd) {
  try {
    return git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  } catch (_) {
    return 'unknown';
  }
}

function buildIdleReadme(projectId, workspaceName = '') {
  const label = workspaceName ? `${workspaceName} (${projectId})` : projectId;
  return [
    `# Workspace ${label} — Parked (Idle Branch)`,
    ``,
    `This Workspace repository is parked on the orphan **\`idle\`** branch to maintain strict multi-tenant context isolation.`,
    ``,
    `Activate via:`,
    `\`\`\`bash`,
    `node scripts/manage-workspace-repos.js --activate=${projectId}`,
    `\`\`\``,
    ``,
  ].join('\n');
}

/**
 * Ensures `repoDir` is a valid git repository with both `main` and an orphan `idle`
 * branch containing only `README.md`.
 */
function ensureGitRepoAndIdleBranch(repoDir, projectId, workspaceName = '') {
  fs.mkdirSync(repoDir, { recursive: true });

  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    git(repoDir, ['init', '-b', 'main']);
    git(repoDir, ['config', 'user.name', 'Rapider Task Worker']);
    git(repoDir, ['config', 'user.email', 'task-worker@rapider.local']);
    const readmePath = path.join(repoDir, 'README.md');
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(
        readmePath,
        `# Workspace Repository (${workspaceName || projectId})\n`,
        'utf8'
      );
    }
    git(repoDir, ['add', 'README.md']);
    git(repoDir, ['commit', '--no-gpg-sign', '-m', 'chore: initialize workspace repository']);
  } else {
    try {
      git(repoDir, ['config', 'user.name']);
    } catch (_) {
      git(repoDir, ['config', 'user.name', 'Rapider Task Worker']);
      git(repoDir, ['config', 'user.email', 'task-worker@rapider.local']);
    }
  }

  if (!refExists(repoDir, 'refs/heads/idle')) {
    const idleReadme = buildIdleReadme(projectId, workspaceName);
    const blobHash = git(repoDir, ['hash-object', '-w', '--stdin'], { input: idleReadme });
    const treeInput = `100644 blob ${blobHash}\tREADME.md\n`;
    const treeHash = git(repoDir, ['mktree'], { input: treeInput });
    const commitHash = git(repoDir, ['commit-tree', treeHash, '-m', 'chore: create orphan idle branch']);
    git(repoDir, ['branch', 'idle', commitHash]);
  }
}

/**
 * Parks a single Workspace repository onto its orphan `idle` branch and cleans
 * untracked snapshot artifacts so zero schema/data files linger at rest.
 * Supports both `<workspacesRoot>/<projectId>` and `<workspacesRoot>/<repoName>--<projectId>`.
 */
function parkWorkspaceRepo(projectId, options = {}) {
  const workspacesRoot = options.workspacesRoot || DEFAULT_WORKSPACES_ROOT;
  const safeId = sanitizeFolderSegment(projectId);
  let repoDir = path.join(workspacesRoot, safeId);

  if (!fs.existsSync(path.join(repoDir, '.git')) && fs.existsSync(workspacesRoot)) {
    const suffix = `--${safeId}`;
    const match = fs
      .readdirSync(workspacesRoot, { withFileTypes: true })
      .find((d) => d.isDirectory() && d.name.endsWith(suffix));
    if (match) {
      repoDir = path.join(workspacesRoot, match.name);
    }
  }

  if (!fs.existsSync(repoDir) || !fs.existsSync(path.join(repoDir, '.git'))) {
    return { projectId: safeId, parked: false, reason: 'Not cloned' };
  }

  ensureGitRepoAndIdleBranch(repoDir, safeId);

  const branch = getCurrentBranch(repoDir);
  if (branch !== 'idle') {
    const dirty = git(repoDir, ['status', '--porcelain']);
    if (dirty) {
      git(repoDir, ['add', '-A']);
      try {
        git(repoDir, ['commit', '--no-gpg-sign', '-m', 'chore(snapshot): update workspace metadata snapshot']);
      } catch (_) {}
    }
    git(repoDir, ['checkout', '-f', 'idle']);
    git(repoDir, ['clean', '-fd']);
  }

  return { projectId: safeId, repoDir, parked: true, branch: 'idle' };
}

/**
 * Parks all Workspace repositories under `WORKSPACES/` onto `idle`.
 */
function parkAllWorkspaceRepos(options = {}) {
  const workspacesRoot = options.workspacesRoot || DEFAULT_WORKSPACES_ROOT;
  if (!fs.existsSync(workspacesRoot)) return [];

  const entries = fs
    .readdirSync(workspacesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'));
  const results = [];
  for (const dir of entries) {
    try {
      results.push(parkWorkspaceRepo(dir.name, { workspacesRoot }));
    } catch (err) {
      results.push({ projectId: dir.name, parked: false, error: err.message });
    }
  }
  return results;
}

/**
 * Synchronizes sanitized Workspace metadata (`models/`, `schemas/`, `templates/`,
 * `apps/`, `mcp/`, `WORKSPACE_CONTEXT.md`) from the Rapider API into the active
 * `WORKSPACES/<projectId>/` directory.
 */
async function syncWorkspaceMetadataSnapshot(repoDir, projectId) {
  const { token: baseToken, creds } = await authenticateBase();
  const projectToken = await switchActiveProject(creds, baseToken, projectId);
  const headers = { Authorization: projectToken };

  const fetchJsonSafe = async (endpointPath) => {
    try {
      const res = await fetchWithRetry(`${creds.backendUrl}${endpointPath}`, { headers });
      if (!res.ok) return [];
      const data = await res.json().catch(() => []);
      return redactSensitiveFields(data);
    } catch (_) {
      return [];
    }
  };

  // Fetch workspace entity metadata in parallel
  const [
    projectsList,
    projectModelsRaw,
    dataSchemasRaw,
    messageTemplatesRaw,
    templateDefsRaw,
    dataSourcesRaw,
    gitInfoRaw,
  ] = await Promise.all([
    fetchJsonSafe('/projects'),
    fetchJsonSafe('/project-models?filter=' + encodeURIComponent(JSON.stringify({ include: [{ relation: 'projectModelFields' }, { relation: 'projectModelRelations' }] }))),
    fetchJsonSafe('/data-schemas'),
    fetchJsonSafe('/message-templates'),
    fetchJsonSafe('/template-definitions'),
    fetchJsonSafe('/data-sources'),
    fetchJsonSafe('/git-infos'),
  ]);

  const matchedProject = Array.isArray(projectsList)
    ? projectsList.find((p) => p && p.id === projectId)
    : null;
  const workspaceName = matchedProject?.name || projectId;

  const projectModels = Array.isArray(projectModelsRaw)
    ? projectModelsRaw
    : await fetchJsonSafe('/project-models');
  const modelsList = Array.isArray(projectModels) ? projectModels : [];
  const dataSchemas = Array.isArray(dataSchemasRaw) ? dataSchemasRaw : [];
  const messageTemplates = Array.isArray(messageTemplatesRaw) ? messageTemplatesRaw : [];
  const templateDefs = Array.isArray(templateDefsRaw) ? templateDefsRaw : [];
  const dataSources = Array.isArray(dataSourcesRaw) ? dataSourcesRaw : [];

  const dirs = ['models', 'schemas', 'templates', 'mcp', 'docs'];
  for (const sub of dirs) {
    fs.mkdirSync(path.join(repoDir, sub), { recursive: true });
  }

  fs.writeFileSync(
    path.join(repoDir, 'models/project-models.json'),
    JSON.stringify(modelsList, null, 2),
    'utf8'
  );
  for (const model of modelsList) {
    const tableKey = String(model.dataTableName || model.name || model.id || 'model')
      .replace(/[^a-zA-Z0-9._-]/g, '_');
    fs.writeFileSync(
      path.join(repoDir, 'models', `${tableKey}.model.json`),
      JSON.stringify(model, null, 2),
      'utf8'
    );
  }

  fs.writeFileSync(
    path.join(repoDir, 'schemas/data-schemas.json'),
    JSON.stringify(dataSchemas, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(repoDir, 'templates/message-templates.json'),
    JSON.stringify(messageTemplates, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(repoDir, 'templates/template-definitions.json'),
    JSON.stringify(templateDefs, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(repoDir, 'mcp/datasources-and-tools.json'),
    JSON.stringify(dataSources, null, 2),
    'utf8'
  );

  // Build concise AI-readable WORKSPACE_CONTEXT.md
  const modelLines =
    modelsList.length === 0
      ? '_No ProjectModels defined in this Workspace._'
      : modelsList
          .map((m) => {
            const fields = Array.isArray(m.projectModelFields)
              ? m.projectModelFields.map((f) => `${f.key || f.name} (${f.type || 'any'})`).join(', ')
              : 'see `models/' + (m.dataTableName || m.name || m.id) + '.model.json`';
            return `- **${m.name || m.dataTableName}** — Table: \`${m.dataTableName || m.name}\` | Endpoint: \`/project-data-manager/${m.dataTableName || m.name}\` | Fields: ${fields}`;
          })
          .join('\n');

  const templateLines =
    messageTemplates.length === 0 && templateDefs.length === 0
      ? '_No existing templates registered yet._'
      : [
          ...messageTemplates.map(
            (t) => `- **MessageTemplate (Handlebars):** \`${t.key}\` (\`env: ${t.environmentKey}\`, \`type: ${t.type}\`, subject: "${t.subject || ''}")`
          ),
          ...templateDefs.map(
            (t) => `- **TemplateDefinition:** \`${t.key}\` — ${t.description || 'No description'}`
          ),
        ].join('\n');

  const dsLines =
    dataSources.length === 0
      ? '_No external DataSources / MCP connectors configured._'
      : dataSources
          .map(
            (ds) =>
              `- **${ds.name || ds.key || ds.id}** (\`id: ${ds.id}\`, type: \`${ds.type || ds.provider || 'connector'}\`)`
          )
          .join('\n');

  const contextMd = [
    `# Workspace Context Snapshot — ${workspaceName}`,
    ``,
    `- **Workspace Name:** ${workspaceName}`,
    `- **Project ID:** \`${projectId}\``,
    `- **Synced At (UTC):** \`${new Date().toISOString()}\``,
    gitInfoRaw && gitInfoRaw.repoName ? `- **Remote Git Repo:** \`${gitInfoRaw.repoName}\`` : `- **Remote Git Repo:** _(Workspace API-managed)_`,
    ``,
    `---`,
    ``,
    `## 1. Workspace Database Models (\`/project-data-manager/{dataTableName}\`)`,
    ``,
    modelLines,
    ``,
    `---`,
    ``,
    `## 2. Workspace Templates (\`templates/\`)`,
    ``,
    templateLines,
    ``,
    `---`,
    ``,
    `## 3. Configured Workspace Connectors & MCP DataSources (\`mcp/\`)`,
    ``,
    dsLines,
    ``,
  ].join('\n');

  fs.writeFileSync(path.join(repoDir, 'WORKSPACE_CONTEXT.md'), contextMd, 'utf8');

  return {
    workspaceName,
    modelsCount: modelsList.length,
    templatesCount: messageTemplates.length + templateDefs.length,
    dataSourcesCount: dataSources.length,
    remoteRepoName: gitInfoRaw && gitInfoRaw.repoName ? gitInfoRaw.repoName : null,
  };
}

/**
 * Activates the Workspace git repo (`WORKSPACES/<repoName>` or `WORKSPACES/<projectId>`)
 * on the task's target branch (or `main` if none specified), pulls latest from remote,
 * prepares `.agents/*.md`, `_notebooks/`, `dev.env`, `stage.env`, `prod.env`, `AGENTS.md`,
 * and commits refreshed Workspace data after parking all other workspaces to `idle`.
 */
async function activateWorkspaceRepo(projectId, options = {}) {
  const workspacesRoot = options.workspacesRoot || DEFAULT_WORKSPACES_ROOT;
  const offline = Boolean(options.offline);
  const safeId = sanitizeFolderSegment(projectId);
  const targetBranch = options.targetBranch || extractTaskTargetBranch(options.workItem);

  fs.mkdirSync(workspacesRoot, { recursive: true });

  // 1. Park every other workspace repo to `idle` first
  const existingDirs = fs
    .readdirSync(workspacesRoot, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() &&
        !d.name.startsWith('.') &&
        d.name !== safeId &&
        !d.name.endsWith(`--${safeId}`)
    );

  for (const dir of existingDirs) {
    parkWorkspaceRepo(dir.name, { workspacesRoot });
  }

  // 2. Run full deterministic Workspace repo preparation & commit on targetBranch
  const prepSummary = await prepareWorkspaceRepository({
    projectId: safeId,
    workItem: options.workItem || null,
    targetBranch,
    workspacesRoot,
    codeGenReposRoot: options.codeGenReposRoot,
    offline,
    parkAfterCommit: false,
    customApiClient: options.customApiClient || null,
  });

  return {
    projectId: safeId,
    repoName: prepSummary.repoName,
    repoDir: prepSummary.repoDir,
    branch: prepSummary.branch,
    headSha: prepSummary.headSha,
    syncSummary: prepSummary,
  };
}

/**
 * Lists active vs parked status for all Workspace folders under `WORKSPACES/`.
 */
function getWorkspaceReposStatus(options = {}) {
  const workspacesRoot = options.workspacesRoot || DEFAULT_WORKSPACES_ROOT;
  if (!fs.existsSync(workspacesRoot)) return [];

  return fs
    .readdirSync(workspacesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => {
      const repoDir = path.join(workspacesRoot, d.name);
      const branch = fs.existsSync(path.join(repoDir, '.git')) ? getCurrentBranch(repoDir) : 'uninitialized';
      const sepIdx = d.name.lastIndexOf('--');
      const extractedProjectId = sepIdx !== -1 ? d.name.slice(sepIdx + 2) : d.name;
      return {
        projectId: extractedProjectId,
        repoName: d.name,
        branch,
        state: branch === 'idle' ? 'PARKED (idle)' : `ACTIVE (${branch})`,
        repoDir,
      };
    });
}

// Per-workspace in-process mutex so concurrent stagers for the same projectId serialize cleanly
const workspaceSyncLocks = new Map();

async function withWorkspaceLock(projectId, fn) {
  const prev = workspaceSyncLocks.get(projectId) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  workspaceSyncLocks.set(projectId, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (workspaceSyncLocks.get(projectId) === next) {
      workspaceSyncLocks.delete(projectId);
    }
  }
}

/**
 * Prepares the Workspace repository on `targetBranch` (or `main` when unspecified),
 * pulls remote latest, overwrites `.agents/*.md`, `_notebooks/`, `dev.env`, `stage.env`,
 * `prod.env`, and `AGENTS.md`, commits onto `targetBranch`, captures `headSha`, and
 * immediately parks the host repository back onto `idle` so master repos NEVER remain
 * exposed on disk during parallel execution.
 */
async function prepareWorkspaceSnapshotCommit(projectId, options = {}) {
  const workspacesRoot = options.workspacesRoot || DEFAULT_WORKSPACES_ROOT;
  const offline = Boolean(options.offline);
  const safeId = sanitizeFolderSegment(projectId);
  const targetBranch = options.targetBranch || extractTaskTargetBranch(options.workItem);

  return withWorkspaceLock(safeId, async () => {
    try {
      const prepSummary = await prepareWorkspaceRepository({
        projectId: safeId,
        workItem: options.workItem || null,
        workspaceBootstrap: options.workspaceBootstrap || null,
        targetBranch,
        workspacesRoot,
        codeGenReposRoot: options.codeGenReposRoot,
        offline,
        parkAfterCommit: true,
        customApiClient: options.customApiClient || null,
        customRemoteRepoCreator: options.customRemoteRepoCreator || null,
      });

      return {
        projectId: safeId,
        isGitRepo: prepSummary.isGitRepo !== false,
        isProOrAbove: Boolean(prepSummary.isProOrAbove),
        planKey: prepSummary.planKey || null,
        gitCloneSkipped: Boolean(prepSummary.gitCloneSkipped),
        contextDir: prepSummary.contextDir || prepSummary.repoDir,
        repoName: prepSummary.repoName || null,
        repoDir: prepSummary.isGitRepo === false ? null : prepSummary.repoDir,
        branch: prepSummary.branch || null,
        mainSha: prepSummary.headSha || null,
        headSha: prepSummary.headSha || null,
        parkedBranch: prepSummary.isGitRepo === false ? null : 'idle',
        runtimeConnection: prepSummary.runtimeConnection || null,
        syncSummary: prepSummary,
      };
    } catch (err) {
      // Offline or transient API fallback: prepare physical git branch cleanly & park
      const fallbackSummary = await prepareWorkspaceRepository({
        projectId: safeId,
        workItem: options.workItem || null,
        workspaceBootstrap: options.workspaceBootstrap || null,
        targetBranch,
        workspacesRoot,
        codeGenReposRoot: options.codeGenReposRoot,
        offline: true,
        parkAfterCommit: true,
      });

      return {
        projectId: safeId,
        isGitRepo: fallbackSummary.isGitRepo !== false,
        isProOrAbove: Boolean(fallbackSummary.isProOrAbove),
        planKey: fallbackSummary.planKey || null,
        gitCloneSkipped: Boolean(fallbackSummary.gitCloneSkipped),
        contextDir: fallbackSummary.contextDir || fallbackSummary.repoDir,
        repoName: fallbackSummary.repoName || null,
        repoDir: fallbackSummary.isGitRepo === false ? null : fallbackSummary.repoDir,
        branch: fallbackSummary.branch || null,
        mainSha: fallbackSummary.headSha || null,
        headSha: fallbackSummary.headSha || null,
        parkedBranch: fallbackSummary.isGitRepo === false ? null : 'idle',
        runtimeConnection: fallbackSummary.runtimeConnection || null,
        syncSummary: { ...fallbackSummary, warning: err.message },
      };
    }
  });
}

/**
 * Resolves local git repositories (parked on `idle` or bare mirrors) for ONLY the
 * microapplication keys installed in the target Workspace.
 * Reads `main` / `origin/main` SHA directly from git refs WITHOUT checking out `main`
 * on the host filesystem, keeping all master app repos untouched on `idle`.
 */
function resolveInstalledAppRepoSources(installedAppKeys = [], options = {}) {
  const appsCloneRoot =
    options.appsCloneRoot ||
    process.env.RAPIDER_APPS_ROOT ||
    path.resolve(WORKER_ROOT, '../rapider-apps/APPS');
  const bareCacheRoot =
    options.bareCacheRoot ||
    process.env.REPO_CACHE_DIR ||
    path.resolve(WORKER_ROOT, '_repo-cache');

  const resolved = [];
  if (!Array.isArray(installedAppKeys) || installedAppKeys.length === 0) {
    return resolved;
  }

  const normalizedTargets = new Set(
    installedAppKeys
      .map((k) => String(k || '').trim().toLowerCase())
      .filter(Boolean)
  );

  // 1. Check bare mirrors in `_repo-cache/<key>.git`
  if (fs.existsSync(bareCacheRoot)) {
    const entries = fs.readdirSync(bareCacheRoot, { withFileTypes: true });
    for (const d of entries) {
      if (!d.isDirectory()) continue;
      const base = d.name.replace(/\.git$/i, '');
      const shortKey = base.replace(/^rapider-app-/, '');
      if (
        normalizedTargets.has(base.toLowerCase()) ||
        normalizedTargets.has(shortKey.toLowerCase())
      ) {
        const repoDir = path.join(bareCacheRoot, d.name);
        const ref = refExists(repoDir, 'refs/heads/main')
          ? 'refs/heads/main'
          : refExists(repoDir, 'refs/heads/master')
            ? 'refs/heads/master'
            : null;
        if (ref) {
          resolved.push({
            repoKey: base,
            appKey: shortKey,
            hostRepoDir: repoDir,
            baseSha: git(repoDir, ['rev-parse', ref]),
            isBare: true,
          });
          normalizedTargets.delete(base.toLowerCase());
          normalizedTargets.delete(shortKey.toLowerCase());
        }
      }
    }
  }

  // 2. Check persistent app repos under `rapider-apps/APPS/` (kept parked on `idle`!)
  if (normalizedTargets.size > 0 && fs.existsSync(appsCloneRoot)) {
    const appDirs = fs
      .readdirSync(appsCloneRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory());

    for (const d of appDirs) {
      const repoDir = path.join(appsCloneRoot, d.name);
      if (!fs.existsSync(path.join(repoDir, '.git'))) continue;

      const folderLower = d.name.toLowerCase();
      const shortFolderLower = folderLower.replace(/^rapider-app-/, '');

      const ref = refExists(repoDir, 'refs/heads/main')
        ? 'refs/heads/main'
        : refExists(repoDir, 'refs/remotes/origin/main')
          ? 'refs/remotes/origin/main'
          : null;
      if (!ref) continue;

      let matched =
        normalizedTargets.has(folderLower) ||
        normalizedTargets.has(shortFolderLower);

      let manifestAppKey = d.name.replace(/^rapider-app-/, '');
      if (!matched) {
        // Also inspect appKey inside `<ref>:app.manifest.json` without checking out!
        try {
          const rawManifest = git(repoDir, ['show', `${ref}:app.manifest.json`]);
          const parsed = JSON.parse(rawManifest);
          if (parsed && parsed.appKey) {
            manifestAppKey = String(parsed.appKey);
            if (normalizedTargets.has(manifestAppKey.toLowerCase())) {
              matched = true;
            }
          }
        } catch (_) {}
      }

      if (matched) {
        resolved.push({
          repoKey: d.name,
          appKey: manifestAppKey,
          hostRepoDir: repoDir,
          baseSha: git(repoDir, ['rev-parse', ref]),
          isBare: false,
        });
      }
    }
  }

  return resolved;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const prefix = `--${name}=`;
    const hit = args.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : null;
  };
  const hasFlag = (flag) => args.includes(`--${flag}`);

  (async () => {
    const activateId = getArg('activate') || getArg('project');
    const parkId = getArg('park');

    if (hasFlag('park-all')) {
      const res = parkAllWorkspaceRepos();
      console.log(`[WorkspaceRepos] Parked ${res.length} workspace repo(s) onto 'idle'.`);
      return;
    }

    if (parkId) {
      const res = parkWorkspaceRepo(parkId);
      console.log(`[WorkspaceRepos] Parked ${res.projectId} -> branch '${res.branch || 'N/A'}'.`);
      return;
    }

    if (activateId && !hasFlag('status')) {
      const res = await activateWorkspaceRepo(activateId, { offline: hasFlag('offline') });
      console.log(
        `[WorkspaceRepos] Activated WORKSPACES/${res.projectId} on '${res.branch}'` +
          (res.syncSummary
            ? ` (Models: ${res.syncSummary.modelsCount}, Templates: ${res.syncSummary.templatesCount}, Connectors: ${res.syncSummary.dataSourcesCount})`
            : '')
      );
      return;
    }

    const statuses = getWorkspaceReposStatus();
    console.log('===============================================================');
    console.log('          ISOLATED WORKSPACE REPOSITORIES STATUS               ');
    console.log('===============================================================');
    if (statuses.length === 0) {
      console.log('No Workspace repositories cloned yet under WORKSPACES/.');
    } else {
      for (const s of statuses) {
        console.log(`  - ${s.projectId.padEnd(38)} | ${s.state}`);
      }
    }
  })().catch((err) => {
    console.error(`[WorkspaceRepos] Fatal error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  ensureGitRepoAndIdleBranch,
  parkWorkspaceRepo,
  parkAllWorkspaceRepos,
  activateWorkspaceRepo,
  getWorkspaceReposStatus,
  syncWorkspaceMetadataSnapshot,
  prepareWorkspaceSnapshotCommit,
  resolveInstalledAppRepoSources,
};
