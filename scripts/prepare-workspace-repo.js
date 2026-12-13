#!/usr/bin/env node

/**
 * prepare-workspace-repo.js
 *
 * Deterministic Pre-Task Workspace Git Repository Preparation Pipeline for
 * `rapider-task-worker` (both Parallel Isolated Task Orchestrator and Single Worker).
 *
 * Before any Rapider task (`WorkItem` with `kind: "task"`) starts, this module:
 *   1. Resolves the Workspace's GitHub repository name (`GitInfo.repoName`, e.g.
 *      `${projectName}--${projectId}`), checks whether it exists on the physical
 *      drive, switches to the branch specified in the task (or `main` if no branch
 *      is specified), and pulls the latest remote commits (`git pull`).
 *   2. Fetches the Workspace's full Project Models, Fields & Relations AI context
 *      from `GET /project-models/model-descriptions-for-ai-context` and overwrites
 *      `<repo root>/.agents/project-data-models.md`.
 *   3. Updates `<repo root>/AGENTS.md` to reference the prepared `.agents/*.md`,
 *      `_notebooks/`, and `*.env` files, and generates/overwrites
 *      `<repo root>/.agents/project-data-manager-guide.md` explaining how the
 *      isolated AI reads, filters, counts, creates, bulk-inserts, updates, and
 *      soft-deletes Workspace data via `/project-data-manager/{dataTableName}`
 *      (including an exact `Entity -> dataTableName` lookup table).
 *   4. Inspects all Workspace `DataSource`s, connected OAuth integrations (e.g.
 *      Jira, Slack, Google Drive, GitHub, Salesforce via Nango), MCP servers,
 *      OpenAPI specs, and dynamic capabilities, and overwrites
 *      `<repo root>/.agents/workspace-datasources-and-integrations.md` with live
 *      tool schemas and invocation instructions.
 *   5. Syncs all Workspace Notebooks / Knowledge Spaces (metadata in Rapider
 *      MongoDB / space manifests + Markdown content in DigitalOcean Spaces S3,
 *      plus legacy `ProjectFolder`/`ProjectDocument` files) into
 *      `<repo root>/_notebooks/` preserving full folder/page hierarchy.
 *   6. Generates and overwrites `<repo root>/dev.env`, `<repo root>/stage.env`,
 *      and `<repo root>/prod.env` from Workspace `ProjectSetting` (shared across
 *      environments) and `EnvironmentVariable` (`DEV`, `QA`/`STAGE`, `PROD`)
 *      records in Rapider MongoDB, matching Rapider's Project Code Generator.
 *   7. Stages and commits all overwritten/updated files onto the Workspace branch
 *      so the branch reflects the exact latest Workspace state before task launch.
 *
 * Usage:
 *   node scripts/prepare-workspace-repo.js --project=<projectId> [--branch=main]
 *   node scripts/prepare-workspace-repo.js --project=<projectId> --step=models
 *   node scripts/prepare-workspace-repo.js --project=<projectId> --step=datasources
 *   node scripts/prepare-workspace-repo.js --project=<projectId> --step=notebooks
 *   node scripts/prepare-workspace-repo.js --project=<projectId> --step=envs
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const {
  authenticateBase,
  switchActiveProject,
  fetchWithRetry,
} = require('./rapider-api-auth');
const { redactSensitiveFields } = require('./security-and-scope-guardrail');

const WORKER_ROOT = path.resolve(__dirname, '..');
const DEFAULT_WORKSPACES_ROOT = path.resolve(WORKER_ROOT, 'WORKSPACES');

const MANAGED_AGENTS_BLOCK_START = '<!-- BEGIN RAPIDER WORKSPACE CONTEXT -->';
const MANAGED_AGENTS_BLOCK_END = '<!-- END RAPIDER WORKSPACE CONTEXT -->';

const MANAGED_COMMIT_PATHS = [
  'AGENTS.md',
  'WORKSPACE_CONTEXT.md',
  '.agents/project-data-models.md',
  '.agents/project-data-manager-guide.md',
  '.agents/workspace-datasources-and-integrations.md',
  '.agents/database-and-ai-config.md',
  '.agents/project-settings.json',
  '.agents/workspace-metadata.json',
  '.agents/sync-manifest.json',
  'models',
  'schemas',
  'templates',
  'mcp',
  '_notebooks',
  'dev.env',
  'stage.env',
  'prod.env',
];

const SYNC_MANIFEST_VERSION = 1;
const SENSITIVE_ENV_KEY_REGEX =
  /(PASSWORD|PASSWD|SECRET|PRIVATE_KEY|ACCESS_KEY|AUTH_TOKEN|API_KEY|CLIENT_SECRET|CONNECTION_STRING|MONGO_URI|MONGODB_URI|DATABASE_URL|REDIS_URL|JWT_SECRET)/i;
const SENSITIVE_ENV_VALUE_REGEX =
  /^(?:(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|rediss):\/\/[^/\s]+:[^@\s]+@|sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|xox[baprs]-[a-zA-Z0-9-]{10,})/i;

function sha256Hex(content) {
  return crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(content) ? content : String(content ?? ''), Buffer.isBuffer(content) ? undefined : 'utf8')
    .digest('hex');
}

function createDiffTracker(baseDir) {
  const added = [];
  const modified = [];
  const deleted = [];
  let unchanged = 0;

  return {
    added,
    modified,
    deleted,
    get unchanged() {
      return unchanged;
    },
    get changedCount() {
      return added.length + modified.length + deleted.length;
    },
    writeFileIfChanged(absPath, content) {
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
      const rel = path.relative(baseDir, absPath).replace(/\\/g, '/');
      if (fs.existsSync(absPath)) {
        try {
          const existing = fs.readFileSync(absPath);
          if (Buffer.compare(existing, buf) === 0) {
            unchanged++;
            return false;
          }
          fs.writeFileSync(absPath, buf);
          modified.push(rel);
          return true;
        } catch (_) {}
      }
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, buf);
      added.push(rel);
      return true;
    },
    deleteFileIfExists(absPath) {
      if (!fs.existsSync(absPath)) return false;
      const rel = path.relative(baseDir, absPath).replace(/\\/g, '/');
      fs.unlinkSync(absPath);
      deleted.push(rel);
      return true;
    },
    summary() {
      return {
        added: [...added],
        modified: [...modified],
        deleted: [...deleted],
        unchanged,
        changedCount: added.length + modified.length + deleted.length,
      };
    },
  };
}

function pruneEmptyDirectories(dirPath, stopAtRoot) {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  const resolvedRoot = path.resolve(stopAtRoot);
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      pruneEmptyDirectories(path.join(dirPath, e.name), resolvedRoot);
    }
  }
  if (path.resolve(dirPath) !== resolvedRoot) {
    try {
      const after = fs.readdirSync(dirPath);
      if (after.length === 0) {
        fs.rmdirSync(dirPath);
      }
    } catch (_) {}
  }
}

function resolveWorkspacePackageLabelPure(project, bootstrap = null) {
  const upperPlan = String(project?.planKey || bootstrap?.planKey || '')
    .trim()
    .toUpperCase();
  const lowerTier = String(project?.tier || bootstrap?.tier || '')
    .trim()
    .toLowerCase();

  if (!upperPlan && !lowerTier) {
    return bootstrap?.isProOrAbove === true ? 'PRO' : 'FREE';
  }
  if (upperPlan === 'FREE' || (!upperPlan && lowerTier !== 'paid')) {
    return 'FREE';
  }
  if (upperPlan === 'PLUS' || upperPlan === 'SOLO') return 'PLUS';
  if (upperPlan === 'ULTRA' || upperPlan === 'BUSINESS') return 'ULTRA';
  if (upperPlan === 'ENTERPRISE') return 'ENTERPRISE';
  if (upperPlan === 'PRO' || lowerTier === 'paid') return 'PRO';
  return 'FREE';
}

function isProOrAboveWorkspacePure(project, bootstrap = null) {
  const label = resolveWorkspacePackageLabelPure(project, bootstrap);
  return label === 'PRO' || label === 'ULTRA' || label === 'ENTERPRISE';
}

function maskSensitiveEnvValuePure(key, value, isSensitive = false) {
  if (value === undefined || value === null) return '';
  if (isSensitive === true) return '*****';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (str === '*****') return '*****';
  if (SENSITIVE_ENV_KEY_REGEX.test(String(key || '').trim())) {
    return '*****';
  }
  if (SENSITIVE_ENV_VALUE_REGEX.test(str.trim())) {
    return '*****';
  }
  return value;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure Helpers & Sanitizers
// ─────────────────────────────────────────────────────────────────────────────

function sanitizeFolderSegment(raw) {
  const cleaned = String(raw || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(cleaned) || cleaned.includes('..')) {
    throw new Error(`Invalid repository or workspace identifier "${raw}".`);
  }
  return cleaned;
}

function sanitizePathSegment(raw, fallback = 'item') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return cleaned || fallback;
}

function sanitizeGitBranchName(rawBranch) {
  if (!rawBranch || typeof rawBranch !== 'string') return 'main';
  const trimmed = rawBranch.trim().replace(/^refs\/heads\//, '');
  if (
    !trimmed ||
    trimmed === 'idle' ||
    trimmed === 'HEAD' ||
    trimmed.startsWith('-') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    !/^[a-zA-Z0-9._/-]+$/.test(trimmed)
  ) {
    return 'main';
  }
  return trimmed;
}

/**
 * Deterministically resolves the target git branch from a Rapider WorkItem task.
 * Defaults to `'main'` when no branch is specified on the task.
 */
function extractTaskTargetBranch(workItem) {
  if (!workItem || typeof workItem !== 'object') return 'main';
  const candidates = [
    workItem.branch,
    workItem.branchName,
    workItem.gitBranch,
    workItem.targetBranch,
    workItem.source?.branch,
    workItem.source?.branchName,
    workItem.metadata?.branch,
    workItem.metadata?.branchName,
    workItem.payload?.branch,
    workItem.context?.branch,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return sanitizeGitBranchName(c);
    }
  }
  return 'main';
}

/**
 * Computes the canonical expected GitHub repository name matching Rapider's
 * `GitInfoRepository.calculateRemoteRepoName` and `project-generator.service.ts`
 * (`${project.key}--${projectId}`, or slugified `${project.name}--${projectId}`).
 *
 * Accepts either a `Project` object (`{ key, name }`) or a string (`keyOrName`).
 */
function calculateExpectedWorkspaceRepoName(projectOrName, projectId) {
  const safeId = sanitizeFolderSegment(projectId);
  const rawKey =
    projectOrName && typeof projectOrName === 'object'
      ? String(projectOrName.key || '').trim()
      : '';
  const rawName =
    projectOrName && typeof projectOrName === 'object'
      ? String(projectOrName.name || projectOrName.workspaceName || '').trim()
      : String(projectOrName || '').trim();

  if (
    rawKey &&
    /^[a-zA-Z0-9._-]+$/.test(rawKey) &&
    !rawKey.includes('..') &&
    rawKey.toLowerCase() !== safeId.toLowerCase()
  ) {
    return `${rawKey}--${safeId}`;
  }

  const slug = (rawKey || rawName || 'workspace')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const prefix = !slug || slug === safeId.toLowerCase() ? 'workspace' : slug;
  return `${prefix}--${safeId}`;
}

const calculateFallbackRepoName = calculateExpectedWorkspaceRepoName;

function normalizeLf(text) {
  return String(text || '').replace(/\r\n/g, '\n').trimEnd() + '\n';
}

function buildNonInteractiveGitEnv() {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_MERGE_AUTOEDIT: 'no',
  };
  const runtimeToken = String(process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (runtimeToken) {
    if (!env.GH_TOKEN) {
      env.GH_TOKEN = runtimeToken;
    }
    const prevCount = parseInt(env.GIT_CONFIG_COUNT || '0', 10) || 0;
    const basicToken = Buffer.from(`x-access-token:${runtimeToken}`, 'utf8').toString('base64');
    env.GIT_CONFIG_COUNT = String(prevCount + 1);
    env[`GIT_CONFIG_KEY_${prevCount}`] = 'http.https://github.com/.extraheader';
    env[`GIT_CONFIG_VALUE_${prevCount}`] = `AUTHORIZATION: basic ${basicToken}`;
  }
  return env;
}

function readNonSecretEnvKeyFromFiles(targetKey) {
  const candidateFiles = [
    path.resolve(WORKER_ROOT, '.env'),
    path.resolve(WORKER_ROOT, '../rapider-server/rappider/.server.env'),
    path.resolve(WORKER_ROOT, '../rapider-server/.env'),
  ];
  for (const fp of candidateFiles) {
    try {
      if (!fs.existsSync(fp)) continue;
      const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const k = line.slice(0, eqIdx).trim();
        if (k !== targetKey) continue;
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1).trim();
        }
        if (val) return val;
      }
    } catch (_) {}
  }
  return '';
}

function resolveGithubOwner({ explicitOwner = '', allowEnvFileFallback = true } = {}) {
  const direct = String(
    explicitOwner || process.env.RAPIDER_GITHUB_OWNER || process.env.GITHUB_OWNER || ''
  ).trim();
  if (direct) return direct;
  if (!allowEnvFileFallback) return '';
  return (
    readNonSecretEnvKeyFromFiles('RAPIDER_GITHUB_OWNER') ||
    readNonSecretEnvKeyFromFiles('GITHUB_OWNER') ||
    ''
  );
}

function buildGithubRemoteUrl(githubOwner, repoName) {
  const safeOwner = String(githubOwner || '').trim();
  const safeRepo = String(repoName || '').trim();
  if (!safeOwner || !safeRepo) return null;
  if (String(process.env.RAPIDER_GIT_PROTOCOL || '').trim().toLowerCase() === 'ssh') {
    return `git@github.com:${safeOwner}/${safeRepo}.git`;
  }
  return `https://github.com/${safeOwner}/${safeRepo}.git`;
}

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: opts.timeout || 60000,
    env: buildNonInteractiveGitEnv(),
    stdio:
      opts.stdio ||
      (opts.input !== undefined ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe']),
    ...(opts.input !== undefined ? { input: opts.input } : {}),
  }).trim();
}

function hasMergeBase(cwd, refA, refB) {
  try {
    execFileSync('git', ['merge-base', refA, refB], {
      cwd,
      stdio: 'ignore',
    });
    return true;
  } catch (_) {
    return false;
  }
}

function isCommitAncestor(cwd, ancestorRef, descendantRef) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestorRef, descendantRef], {
      cwd,
      stdio: 'ignore',
    });
    return true;
  } catch (_) {
    return false;
  }
}

function resolveRemoteDefaultBranchRef(cwd) {
  try {
    const sym = git(cwd, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
    if (sym && sym !== 'refs/remotes/origin/idle' && refExists(cwd, sym)) {
      return sym;
    }
  } catch (_) {}
  if (refExists(cwd, 'refs/remotes/origin/main')) {
    return 'refs/remotes/origin/main';
  }
  if (refExists(cwd, 'refs/remotes/origin/master')) {
    return 'refs/remotes/origin/master';
  }
  try {
    const refsOut = git(cwd, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)',
      'refs/remotes/origin/',
    ]);
    const candidates = refsOut
      .split('\n')
      .map((s) => s.trim())
      .filter(
        (r) =>
          r &&
          r !== 'refs/remotes/origin/HEAD' &&
          r !== 'refs/remotes/origin/idle'
      );
    if (candidates.length > 0) {
      return candidates[0];
    }
  } catch (_) {}
  return null;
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

function hasAnyCommits(cwd) {
  try {
    execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd,
      stdio: 'ignore',
    });
    return true;
  } catch (_) {
    return false;
  }
}

function getRemotes(cwd) {
  try {
    const out = git(cwd, ['remote']);
    return out
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

function ensureIdleOrphanBranch(repoDir, projectId, workspaceName = '') {
  if (refExists(repoDir, 'refs/heads/idle')) return;
  const label = workspaceName ? `${workspaceName} (${projectId})` : projectId;
  const idleReadme = [
    `# Workspace ${label} — Parked (Idle Branch)`,
    ``,
    `This Workspace repository is parked on the orphan **\`idle\`** branch to maintain strict multi-tenant context isolation.`,
    ``,
  ].join('\n');
  const blobHash = git(repoDir, ['hash-object', '-w', '--stdin'], { input: idleReadme });
  const treeInput = `100644 blob ${blobHash}\tREADME.md\n`;
  const treeHash = git(repoDir, ['mktree'], { input: treeInput });
  const commitHash = git(repoDir, [
    'commit-tree',
    treeHash,
    '-m',
    'chore: create orphan idle branch',
  ]);
  git(repoDir, ['branch', 'idle', commitHash]);
}

function ensureGitAuthorConfig(repoDir) {
  try {
    git(repoDir, ['config', 'user.name']);
  } catch (_) {
    git(repoDir, ['config', 'user.name', 'Rapider Task Orchestrator']);
    git(repoDir, ['config', 'user.email', 'task-orchestrator@rapider.local']);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 1: Physical GitHub Repo Resolution, Branch Checkout & `git pull`
// ─────────────────────────────────────────────────────────────────────────────

function ensureRemoteGithubRepoCli({
  githubOwner,
  repoName,
  description = '',
  customRemoteRepoCreator = null,
}) {
  if (typeof customRemoteRepoCreator === 'function') {
    const res = customRemoteRepoCreator({ githubOwner, repoName, description });
    return {
      created: Boolean(res?.created ?? res),
      remoteUrl: res?.remoteUrl || null,
    };
  }

  const safeOwner = String(githubOwner || '').trim();
  const safeRepo = String(repoName || '').trim();
  if (
    !safeOwner ||
    !safeRepo ||
    !/^[a-zA-Z0-9._-]+$/.test(safeOwner) ||
    !/^[a-zA-Z0-9._-]+$/.test(safeRepo) ||
    process.env.IS_GITHUB_INTEGRATION_ENABLED === 'false'
  ) {
    return { created: false, remoteUrl: null };
  }

  const gitEnv = buildNonInteractiveGitEnv();
  const checkRes = spawnSync('gh', ['api', `/repos/${safeOwner}/${safeRepo}`], {
    encoding: 'utf8',
    timeout: 20000,
    env: gitEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (checkRes.status === 0) {
    return { created: false, remoteUrl: buildGithubRemoteUrl(safeOwner, safeRepo) };
  }

  const createArgs = ['repo', 'create', `${safeOwner}/${safeRepo}`, '--private'];
  if (description) {
    createArgs.push('--description', String(description).slice(0, 200));
  }
  const templateRepo = process.env.BOILERPLATE_BUNDLE_1_REPOSITORY_URL || '';
  if (templateRepo && /^[a-zA-Z0-9._/-]+$/.test(templateRepo)) {
    createArgs.push('--template', templateRepo);
  }

  const createRes = spawnSync('gh', createArgs, {
    encoding: 'utf8',
    timeout: 45000,
    env: gitEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  return {
    created: createRes.status === 0,
    remoteUrl:
      createRes.status === 0 ? buildGithubRemoteUrl(safeOwner, safeRepo) : null,
  };
}

/**
 * Resolves the physical repository directory on disk for a Workspace, checking:
 *   1. `<codeGenReposRoot>/<expectedRepoName>` (if `RAPIDER_CODEGEN_REPOS_DIR` is set & exists)
 *   2. `<workspacesRoot>/<expectedRepoName>` (canonical GitHub repo name `${project.key}--${projectId}`)
 *   3. Any existing `<workspacesRoot>/*--<projectId>` git folder
 *   4. Legacy `<workspacesRoot>/<projectId>` folder (migrated to `<workspacesRoot>/<expectedRepoName>`)
 *
 * If the repo exists on disk, switches to `targetBranch` (or `main` if unspecified)
 * and pulls the latest commits from `origin` when online.
 * If no repo exists yet, creates the repository with the expected name (`${project.key}--${projectId}`)
 * both on GitHub (when configured) and on the physical drive (`WORKSPACES/<expectedRepoName>`).
 */
function isRemoteGitRepoNonEmpty(remoteUrl, gitEnv) {
  if (!remoteUrl) return false;
  try {
    const res = spawnSync('git', ['ls-remote', '--heads', remoteUrl], {
      encoding: 'utf8',
      timeout: 20000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.status !== 0) return null; // Unknown / unreachable
    return Boolean(String(res.stdout || '').trim());
  } catch (_) {
    return null;
  }
}

function preparePhysicalGitRepo({
  projectId,
  workspaceName = '',
  workspaceKey = '',
  repoName = null,
  remoteUrl = null,
  hasConfiguredGitRepo = true,
  isProOrAbove = true,
  githubOwner: explicitGithubOwner = '',
  allowEnvFileOwnerFallback = true,
  targetBranch = 'main',
  workspacesRoot = DEFAULT_WORKSPACES_ROOT,
  codeGenReposRoot = process.env.RAPIDER_CODEGEN_REPOS_DIR || null,
  offline = false,
  customRemoteRepoCreator = null,
}) {
  const safeId = sanitizeFolderSegment(projectId);
  const expectedRepoName = repoName
    ? sanitizeFolderSegment(repoName)
    : calculateExpectedWorkspaceRepoName(
        { key: workspaceKey, name: workspaceName },
        safeId
      );
  const branch = sanitizeGitBranchName(targetBranch);

  fs.mkdirSync(workspacesRoot, { recursive: true });

  const canonicalWorkspaceDir = path.join(workspacesRoot, expectedRepoName);
  const legacyBareIdDir = path.join(workspacesRoot, safeId);

  const candidateDirs = [];
  if (codeGenReposRoot) {
    candidateDirs.push(path.resolve(codeGenReposRoot, expectedRepoName));
  }
  candidateDirs.push(canonicalWorkspaceDir);

  // Also check if another `<prefix>--<projectId>` or legacy `<projectId>` directory already exists under `workspacesRoot`
  const existingSuffixed = fs
    .readdirSync(workspacesRoot, { withFileTypes: true })
    .find(
      (d) =>
        d.isDirectory() &&
        d.name.endsWith(`--${safeId}`) &&
        fs.existsSync(path.join(workspacesRoot, d.name, '.git'))
    );
  if (existingSuffixed) {
    candidateDirs.push(path.join(workspacesRoot, existingSuffixed.name));
  }
  candidateDirs.push(legacyBareIdDir);

  let repoDir = candidateDirs.find((dir) => fs.existsSync(path.join(dir, '.git'))) || null;
  const existedOnDisk = Boolean(repoDir);
  let clonedFromRemote = false;
  let pulledFromRemote = false;
  let createdLocalRepo = false;
  let createdRemoteRepo = false;
  let skippedEmptyClone = false;

  // Below-Pro workspaces without an existing repo must NEVER create a client Git repository.
  if (!existedOnDisk && !isProOrAbove && !hasConfiguredGitRepo && !remoteUrl) {
    return {
      repoDir: null,
      repoName: null,
      expectedRepoName,
      branch,
      existedOnDisk: false,
      createdLocalRepo: false,
      createdRemoteRepo: false,
      clonedFromRemote: false,
      pulledFromRemote: false,
      hasOrigin: false,
      skippedGit: true,
      skippedEmptyClone: true,
      skipReason: 'below_pro_no_git_repo',
    };
  }

  const gitEnv = buildNonInteractiveGitEnv();
  const githubOwner = resolveGithubOwner({
    explicitOwner: explicitGithubOwner,
    allowEnvFileFallback: allowEnvFileOwnerFallback,
  });
  let effectiveRemoteUrl =
    remoteUrl || (repoName ? buildGithubRemoteUrl(githubOwner, expectedRepoName) : null) ||
    (isProOrAbove ? buildGithubRemoteUrl(githubOwner, expectedRepoName) : null);

  if (!repoDir) {
    // Always create missing Workspace repo under its expected `${project.key}--${projectId}` folder!
    repoDir = canonicalWorkspaceDir;

    if (!offline && (effectiveRemoteUrl || (isProOrAbove && (githubOwner || customRemoteRepoCreator)))) {
      if (effectiveRemoteUrl) {
        const remoteHasCommits = isRemoteGitRepoNonEmpty(effectiveRemoteUrl, gitEnv);
        if (remoteHasCommits === false) {
          // Remote exists but is empty (0 branches/commits) -> skip git clone cleanly
          skippedEmptyClone = true;
        } else {
          const cloneRes = spawnSync(
            'git',
            ['clone', '--no-tags', effectiveRemoteUrl, repoDir],
            {
              encoding: 'utf8',
              timeout: 90000,
              env: gitEnv,
              stdio: ['ignore', 'pipe', 'pipe'],
            }
          );
          if (cloneRes.status === 0 && fs.existsSync(path.join(repoDir, '.git'))) {
            clonedFromRemote = true;
          } else {
            fs.rmSync(repoDir, { recursive: true, force: true });
          }
        }
      }

      // Remote repo did not exist yet -> create remote repo ONLY for PRO+ (never for FREE/PLUS)!
      if (!clonedFromRemote && !skippedEmptyClone && isProOrAbove && (githubOwner || customRemoteRepoCreator)) {
        const ensuredRemote = ensureRemoteGithubRepoCli({
          githubOwner,
          repoName: expectedRepoName,
          description: workspaceName || expectedRepoName,
          customRemoteRepoCreator,
        });
        if (ensuredRemote.created) {
          createdRemoteRepo = true;
        }
        if (ensuredRemote.remoteUrl) {
          effectiveRemoteUrl = ensuredRemote.remoteUrl;
        }
        // Try cloning ONLY if remote repo was created from a non-empty boilerplate template
        if ((ensuredRemote.created || ensuredRemote.remoteUrl) && effectiveRemoteUrl) {
          const remoteHasCommits = isRemoteGitRepoNonEmpty(effectiveRemoteUrl, gitEnv);
          if (remoteHasCommits === false) {
            skippedEmptyClone = true;
          } else {
            const retryClone = spawnSync(
              'git',
              ['clone', '--no-tags', effectiveRemoteUrl, repoDir],
              {
                encoding: 'utf8',
                timeout: 90000,
                env: gitEnv,
                stdio: ['ignore', 'pipe', 'pipe'],
              }
            );
            if (retryClone.status === 0 && fs.existsSync(path.join(repoDir, '.git'))) {
              clonedFromRemote = true;
            } else {
              fs.rmSync(repoDir, { recursive: true, force: true });
            }
          }
        }
      }
    }

    // If below Pro and cloning yielded nothing (null/empty remote), skip creating any local Git repo
    if (!fs.existsSync(path.join(repoDir, '.git')) && !isProOrAbove && !clonedFromRemote) {
      fs.rmSync(repoDir, { recursive: true, force: true });
      return {
        repoDir: null,
        repoName: null,
        expectedRepoName,
        branch,
        existedOnDisk: false,
        createdLocalRepo: false,
        createdRemoteRepo: false,
        clonedFromRemote: false,
        pulledFromRemote: false,
        hasOrigin: false,
        skippedGit: true,
        skippedEmptyClone: true,
        skipReason: 'below_pro_empty_or_null_repo',
      };
    }

    // Initialize local physical repository on `main` (and `targetBranch`) with expected name
    // (handles both uninitialized folders AND newly created empty remote repositories!)
    if (!fs.existsSync(path.join(repoDir, '.git')) || !hasAnyCommits(repoDir)) {
      fs.mkdirSync(repoDir, { recursive: true });
      if (!fs.existsSync(path.join(repoDir, '.git'))) {
        git(repoDir, ['init', '-b', 'main']);
      } else {
        try {
          git(repoDir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
        } catch (_) {}
      }
      ensureGitAuthorConfig(repoDir);
      const readmePath = path.join(repoDir, 'README.md');
      if (!fs.existsSync(readmePath)) {
        fs.writeFileSync(
          readmePath,
          `# ${workspaceName || expectedRepoName}\n\nRepository: \`${expectedRepoName}\`\n`,
          'utf8'
        );
      }
      git(repoDir, ['add', 'README.md']);
      git(repoDir, [
        'commit',
        '--no-gpg-sign',
        '-m',
        `chore: initialize workspace repository ${expectedRepoName}`,
      ]);
      if (branch !== 'main') {
        git(repoDir, ['checkout', '-b', branch]);
      }
      if (effectiveRemoteUrl && getRemotes(repoDir).length === 0) {
        try {
          git(repoDir, ['remote', 'add', 'origin', effectiveRemoteUrl]);
        } catch (_) {}
      }
      createdLocalRepo = true;
    }
  } else if (effectiveRemoteUrl && getRemotes(repoDir).length === 0) {
    // Existing local repo had no `origin` remote yet: ensure remote repo exists on GitHub if configured, then attach `origin`!
    if (!offline && (githubOwner || customRemoteRepoCreator) && !remoteUrl) {
      const ensuredRemote = ensureRemoteGithubRepoCli({
        githubOwner,
        repoName: expectedRepoName,
        description: workspaceName || expectedRepoName,
        customRemoteRepoCreator,
      });
      if (ensuredRemote.created) {
        createdRemoteRepo = true;
      }
      if (ensuredRemote.remoteUrl) {
        effectiveRemoteUrl = ensuredRemote.remoteUrl;
      }
    }
    if (effectiveRemoteUrl) {
      try {
        git(repoDir, ['remote', 'add', 'origin', effectiveRemoteUrl]);
      } catch (_) {}
    }
  }

  ensureGitAuthorConfig(repoDir);
  ensureIdleOrphanBranch(repoDir, safeId, workspaceName);

  const remotes = getRemotes(repoDir);
  const hasOrigin = remotes.includes('origin');

  // Fetch latest remote refs when online & `origin` remote is configured
  if (!offline && hasOrigin) {
    spawnSync('git', ['fetch', 'origin', '--prune'], {
      cwd: repoDir,
      encoding: 'utf8',
      timeout: 60000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    spawnSync('git', ['remote', 'set-head', 'origin', '-a'], {
      cwd: repoDir,
      encoding: 'utf8',
      timeout: 15000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  // Discard any untracked debris left on `idle` before switching branches
  try {
    const curr = git(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (curr === 'idle') {
      git(repoDir, ['clean', '-fd']);
    }
  } catch (_) {}

  // Checkout targetBranch, inheriting from `origin/<branch>` or remote default branch (e.g. `origin/0.0.1`)
  const localBranchRef = `refs/heads/${branch}`;
  const remoteBranchRef = `refs/remotes/origin/${branch}`;
  const remoteDefaultRef = hasOrigin ? resolveRemoteDefaultBranchRef(repoDir) : null;

  if (hasOrigin && refExists(repoDir, remoteBranchRef)) {
    if (refExists(repoDir, localBranchRef) && hasMergeBase(repoDir, localBranchRef, remoteBranchRef)) {
      git(repoDir, ['checkout', '-f', branch]);
      if (!offline && !clonedFromRemote) {
        const pullFf = spawnSync('git', ['pull', '--ff-only', 'origin', branch], {
          cwd: repoDir,
          encoding: 'utf8',
          timeout: 60000,
          env: gitEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (pullFf.status === 0) {
          pulledFromRemote = true;
        } else {
          const mergeRes = spawnSync(
            'git',
            ['merge', '--no-edit', '-X', 'theirs', `origin/${branch}`],
            {
              cwd: repoDir,
              encoding: 'utf8',
              timeout: 60000,
              env: gitEnv,
              stdio: ['ignore', 'pipe', 'pipe'],
            }
          );
          if (mergeRes.status === 0) {
            pulledFromRemote = true;
          } else {
            spawnSync('git', ['merge', '--abort'], {
              cwd: repoDir,
              env: gitEnv,
              stdio: ['ignore', 'pipe', 'pipe'],
            });
          }
        }
      } else if (clonedFromRemote) {
        pulledFromRemote = true;
      }
    } else {
      // Local branch didn't exist or came from an earlier disconnected local `git init` -> align onto `origin/<branch>`!
      git(repoDir, ['checkout', '-B', branch, remoteBranchRef]);
      pulledFromRemote = true;
    }
  } else if (hasOrigin && remoteDefaultRef) {
    // `origin/<branch>` does NOT exist on GitHub yet, while remote has a default branch (e.g. `origin/0.0.1` from template).
    // Ensure `main` (and `branch`) inherit from `remoteDefaultRef` so remote boilerplate commits are never orphaned!
    if (
      !refExists(repoDir, 'refs/heads/main') ||
      !isCommitAncestor(repoDir, remoteDefaultRef, 'refs/heads/main')
    ) {
      git(repoDir, ['checkout', '-B', 'main', remoteDefaultRef]);
      pulledFromRemote = true;
    }
    if (branch === 'main') {
      git(repoDir, ['checkout', '-f', 'main']);
    } else if (
      refExists(repoDir, localBranchRef) &&
      isCommitAncestor(repoDir, remoteDefaultRef, localBranchRef)
    ) {
      git(repoDir, ['checkout', '-f', branch]);
    } else {
      git(repoDir, ['checkout', '-B', branch, 'refs/heads/main']);
      pulledFromRemote = true;
    }
  } else if (refExists(repoDir, localBranchRef)) {
    git(repoDir, ['checkout', '-f', branch]);
  } else if (branch !== 'main' && refExists(repoDir, 'refs/heads/main')) {
    git(repoDir, ['checkout', '-B', branch, 'main']);
  } else {
    git(repoDir, ['checkout', '-b', branch]);
  }

  return {
    repoDir,
    repoName: path.basename(repoDir),
    expectedRepoName,
    branch,
    existedOnDisk,
    createdLocalRepo,
    createdRemoteRepo,
    clonedFromRemote,
    pulledFromRemote,
    hasOrigin,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 2 & 3: `.agents/project-data-models.md` + `.agents/project-data-manager-guide.md`
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pure fallback formatter producing the exact same Markdown layout as Rapider's
 * `GET /project-models/model-descriptions-for-ai-context` (`buildProjectModelsContextString`).
 */
function buildProjectModelsContextMarkdownPure(models = []) {
  const sorted = [...(Array.isArray(models) ? models : [])].sort((a, b) =>
    String(a?.title || a?.name || '').localeCompare(String(b?.title || b?.name || ''))
  );

  if (sorted.length === 0) {
    return normalizeLf(
      [
        'Project Data Models Context:',
        '',
        'No project data models are currently defined in this Workspace.',
      ].join('\n')
    );
  }

  const blocks = ['Project Data Models Context:', ''];

  for (const model of sorted) {
    const entityTitle = model.title || model.name || model.dataTableName || 'Unnamed Entity';
    const desc = model.description ? String(model.description).trim() : 'No description provided.';
    blocks.push(`Entity: ${entityTitle}`);
    blocks.push(`Entity Description: ${desc}`);
    blocks.push('');
    blocks.push('Available Fields:');

    const fields = Array.isArray(model.fields)
      ? model.fields
      : Array.isArray(model.projectModelFields)
        ? model.projectModelFields
        : [];
    if (fields.length === 0) {
      blocks.push('No custom fields defined.');
    } else {
      for (const f of fields) {
        const fKey = f.key || f.name || 'field';
        const fType = f.isArray ? `${f.type || 'any'}[]` : f.type || 'string';
        const fDesc = f.description ? `: ${String(f.description).trim()}` : '';
        blocks.push(`- ${fKey}  (${fType})${fDesc}`);
      }
    }

    blocks.push('');
    blocks.push('Available Relations:');
    const relations = Array.isArray(model.relations)
      ? model.relations
      : Array.isArray(model.projectModelRelations)
        ? model.projectModelRelations
        : [];
    if (relations.length === 0) {
      blocks.push('No relations defined.');
    } else {
      for (const rel of relations) {
        const rName = rel.name || rel.key || 'relation';
        const rType = rel.type || 'belongsTo';
        const targetTitle =
          rel.targetModelTitle || rel.targetModelName || rel.referencedModelId || 'Entity';
        const keyFrom = rel.sourceFieldKey || rel.foreignKey || 'id';
        const keyTo = rel.targetFieldKey || 'id';
        const rDesc = rel.description ? `: ${String(rel.description).trim()}` : '';
        blocks.push(`- ${rName} (${rType} -> ${targetTitle}) [${keyFrom} -> ${keyTo}]${rDesc}`);
      }
    }

    blocks.push('');
    blocks.push('---');
    blocks.push('');
  }

  return normalizeLf(blocks.join('\n'));
}

/**
 * Pure generator for `<repo root>/.agents/project-data-manager-guide.md`.
 * Connects `.agents/project-data-models.md` (`Entity: <Title>`) directly to
 * Rapider's `ProjectDataManagerController` (`/project-data-manager/{dataTableName}`).
 */
function buildProjectDataManagerGuideMarkdownPure({
  projectId,
  workspaceName = '',
  models = [],
}) {
  const sortedModels = [...(Array.isArray(models) ? models : [])].sort((a, b) =>
    String(a?.title || a?.name || '').localeCompare(String(b?.title || b?.name || ''))
  );

  const lookupRows =
    sortedModels.length === 0
      ? '| _(No models defined)_ | — | — | — | — |'
      : sortedModels
          .map((m) => {
            const entityTitle = String(m.title || m.name || m.dataTableName || '').replace(/\|/g, '\\|');
            const modelName = String(m.name || m.dataTableName || '').replace(/\|/g, '\\|');
            const tableName = String(m.dataTableName || m.name || '').replace(/\|/g, '\\|');
            const modelFields = Array.isArray(m.fields)
              ? m.fields
              : Array.isArray(m.projectModelFields)
                ? m.projectModelFields
                : [];
            const modelRelations = Array.isArray(m.relations)
              ? m.relations
              : Array.isArray(m.projectModelRelations)
                ? m.projectModelRelations
                : [];
            const fieldCount = modelFields.length;
            const relNames = modelRelations
              .map((r) => r.name || r.key)
              .filter(Boolean)
              .join(', ');
            return `| **${entityTitle}** | \`${modelName}\` | \`${tableName}\` | ${fieldCount} field(s) | ${relNames ? `\`${relNames}\`` : '_None_'} |`;
          })
          .join('\n');

  const exampleTable =
    (sortedModels[0] && (sortedModels[0].dataTableName || sortedModels[0].name)) ||
    'expenses';

  return normalizeLf(
    [
      `# Workspace Project Data Manager Guide (\`/project-data-manager/{dataTableName}\`)`,
      ``,
      `- **Workspace:** ${workspaceName || projectId} (\`${projectId}\`)`,
      `- **Canonical Model Definitions:** [\`.agents/project-data-models.md\`](./project-data-models.md)`,
      ``,
      `This guide explains how an isolated AI agent reads, filters, counts, creates, bulk-inserts, updates, and soft-deletes live Workspace data using the entity definitions in \`.agents/project-data-models.md\` and Rapider's **Project Data Manager API**.`,
      ``,
      `---`,
      ``,
      `## 1. Entity to \`dataTableName\` Mapping Table`,
      ``,
      `\`.agents/project-data-models.md\` lists each model by its display **\`Entity:\`** title along with \`Available Fields:\` and \`Available Relations:\`. When calling \`/project-data-manager/{dataTableName}\`, always pass the exact **\`dataTableName\`** column below:`,
      ``,
      `| Entity (in \`project-data-models.md\`) | Model Name | \`dataTableName\` (API Path Param) | Fields | Relations (\`include\`) |`,
      `| --- | --- | --- | --- | --- |`,
      lookupRows,
      ``,
      `> **Automatic System Fields on Every Record:** Every record automatically carries \`id\` (UUID primary key), \`projectId\`, \`createdDate\`, \`updatedDate\`, \`createdByPersonId\`, and \`isDeleted\`. Soft-deleted rows (\`isDeleted: true\`) are **automatically excluded** on the server by \`project-data-manager\` — do **not** add manual \`isDeleted\` filters to \`where\` clauses.`,
      ``,
      `---`,
      ``,
      `## 2. How to Call \`project-data-manager\` from the Isolated Agent`,
      ``,
      `### Mode A — Inside Isolated Task Sandbox (\`rapider-task-cli.js\` / Capability Proxy — Preferred)`,
      `Inside the isolated task worker, authentication to Workspace \`${projectId}\` is injected automatically by the loopback capability proxy (\`$RAPIDER_TASK_PROXY_URL\` + \`$RAPIDER_TASK_NONCE\`):`,
      ``,
      `\`\`\`bash`,
      `# 1. Paginated / bulk read (auto-paginates when --all is passed)`,
      `node ../tools/rapider-task-cli.js query-data --table=${exampleTable} --all --out=../output/rows.json`,
      ``,
      `# 2. Filtered read with LoopBack 4 where / order / include / fields`,
      `node ../tools/rapider-task-cli.js query-data --table=${exampleTable} --filter='{"where":{"status":"active"},"order":["createdDate DESC"],"limit":50}'`,
      ``,
      `# 3. Count matching records`,
      `node ../tools/rapider-task-cli.js count-data --table=${exampleTable} --where='{"status":"active"}'`,
      ``,
      `# 4. Fetch a single record by ID (with optional relations)`,
      `node ../tools/rapider-task-cli.js get-record --table=${exampleTable} --id="<record-uuid>" --filter='{"include":[{"relation":"attachments"}]}'`,
      ``,
      `# 5. Create a single record (validated against the entity schema in project-data-models.md)`,
      `node ../tools/rapider-task-cli.js create-record --table=${exampleTable} --data='{"status":"open"}'`,
      ``,
      `# 6. Bulk create multiple records in one transaction`,
      `node ../tools/rapider-task-cli.js bulk-create-records --table=${exampleTable} --file=../output/new-rows.json`,
      ``,
      `# 7. Partial update (PATCH) an existing record by ID`,
      `node ../tools/rapider-task-cli.js update-record --table=${exampleTable} --id="<record-uuid>" --data='{"status":"approved"}'`,
      ``,
      `# 8. Soft-delete a single record by ID (ONLY when explicitly requested by the user task)`,
      `node ../tools/rapider-task-cli.js delete-record --table=${exampleTable} --id="<record-uuid>"`,
      `\`\`\``,
      ``,
      `You can also invoke any \`/project-data-manager/*\` path directly via \`workspace-api\`:`,
      `\`\`\`bash`,
      `node ../tools/rapider-task-cli.js workspace-api --method=GET --path="/project-data-manager/${exampleTable}?filter=%7B%22limit%22%3A25%7D"`,
      `\`\`\``,
      ``,
      `### Mode B — Direct Rapider Backend REST API (Application Code / Backend Services)`,
      `When writing application or service code inside this repository, call \`$BACKEND_URL/project-data-manager/{dataTableName}\` with \`Authorization: Bearer <jwt>\` or \`x-api-key: <PROJECT_API_KEY>\` (configured in \`dev.env\`, \`stage.env\`, \`prod.env\`).`,
      ``,
      `---`,
      ``,
      `## 3. Complete \`ProjectDataManagerController\` Endpoint Reference`,
      ``,
      `| Operation | HTTP Method & Path | Query / Body Payload | Response |`,
      `| --- | --- | --- | --- |`,
      `| **Query Records** | \`GET /project-data-manager/{dataTableName}\` | \`?filter={"where":{...},"fields":{...},"order":["createdDate DESC"],"limit":100,"skip":0,"include":[{"relation":"..."}]}\` | \`200 OK\` — \`Array<Record>\` |`,
      `| **Count Records** | \`GET /project-data-manager/{dataTableName}/count\` | \`?where={"status":"active"}\` | \`200 OK\` — \`{ "count": number }\` |`,
      `| **Find By ID** | \`GET /project-data-manager/{dataTableName}/{id}\` | \`?filter={"include":[{"relation":"..."}]}\` | \`200 OK\` — \`Record\` |`,
      `| **Create Record** | \`POST /project-data-manager/{dataTableName}\` | JSON object matching \`Available Fields\` in \`project-data-models.md\` | \`200 OK\` — Created \`Record\` |`,
      `| **Bulk Create** | \`POST /project-data-manager/bulk/{dataTableName}\` | JSON array \`[ { ... }, { ... } ]\` | \`200 OK\` — \`Array<Record>\` |`,
      `| **Partial Update** | \`PATCH /project-data-manager/{dataTableName}/{id}\` | Partial JSON object containing only fields to modify | \`204 No Content\` |`,
      `| **Full Replace** | \`PATCH /project-data-manager/{dataTableName}/{id}/replace\` | Complete JSON object validated against full schema | \`204 No Content\` |`,
      `| **Soft Delete** | \`DELETE /project-data-manager/{dataTableName}/{id}\` | _(No body)_ — marks \`isDeleted = true\` | \`204 No Content\` |`,
      ``,
      `---`,
      ``,
      `## 4. LoopBack 4 Filter, Operator & Relation Traversal Cheat-Sheet`,
      ``,
      `### Common \`where\` Operators`,
      `- **Equality:** \`{ "status": "approved" }\``,
      `- **Set membership (\`inq\` / \`nin\`):** \`{ "status": { "inq": ["draft", "submitted"] } }\``,
      `- **Numeric / Date Comparisons (\`gt\`, \`gte\`, \`lt\`, \`lte\`, \`between\`, \`neq\`):**`,
      `  \`{ "amountMinor": { "gte": 10000 }, "expenseDate": { "between": ["2026-01-01T00:00:00.000Z", "2026-12-31T23:59:59.999Z"] } }\``,
      `- **Substring / Case-Insensitive Regex:** \`{ "merchantName": { "like": "Amazon", "options": "i" } }\``,
      `- **Logical Composition (\`and\` / \`or\`):** \`{ "and": [ { "status": "open" }, { "or": [ { "priority": "high" }, { "priority": "urgent" } ] } ] }\``,
      ``,
      `### Including Related Entities (\`Available Relations\` in \`project-data-models.md\`)`,
      `In \`.agents/project-data-models.md\`, relations follow the pattern:`,
      `- \`finExpenseReport (belongsTo -> Report) [reportId -> id]\`: Set \`reportId\` when creating/updating a child row, or include the parent via \`"include": [{ "relation": "finExpenseReport" }]\`.`,
      `- \`attachments (hasMany -> Expense Attachment) [id -> expenseId]\`: Include child rows via \`"include": [{ "relation": "attachments" }]\` or query the child's \`dataTableName\` with \`where: { "expenseId": "<parent-id>" }\`.`,
      `- \`tags (referencesMany -> Tag) [tagIds -> id]\`: Pass an array of target UUIDs in \`tagIds\` and include via \`"include": [{ "relation": "tags" }]\`.`,
    ].join('\n')
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 4: `.agents/workspace-datasources-and-integrations.md`
// ─────────────────────────────────────────────────────────────────────────────

function extractToolInputSummary(tool) {
  const schema =
    tool?.inputSchema ||
    tool?.parameters ||
    tool?.function?.parameters ||
    null;
  if (!schema || typeof schema !== 'object') {
    return { required: [], propertiesSummary: '{}' };
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const sampleObj = {};
  for (const key of Object.keys(props).sort()) {
    const p = props[key] || {};
    const t = Array.isArray(p.type) ? p.type[0] : p.type || 'string';
    if (required.includes(key) || Object.keys(sampleObj).length < 3) {
      sampleObj[key] =
        p.example !== undefined
          ? p.example
          : t === 'number' || t === 'integer'
            ? 1
            : t === 'boolean'
              ? true
              : t === 'array'
                ? []
                : t === 'object'
                  ? {}
                  : `<${key}>`;
    }
  }
  return {
    required,
    propertiesSummary: JSON.stringify(sampleObj),
    propertyDescriptions: Object.keys(props)
      .sort()
      .map((k) => {
        const p = props[k] || {};
        const reqBadge = required.includes(k) ? 'required' : 'optional';
        const typeStr = Array.isArray(p.type) ? p.type.join('|') : p.type || 'any';
        const desc = p.description ? ` — ${String(p.description).replace(/\s+/g, ' ').trim()}` : '';
        return `\`${k}\` (${typeStr}, ${reqBadge})${desc}`;
      }),
  };
}

/**
 * Pure generator for `<repo root>/.agents/workspace-datasources-and-integrations.md`.
 * Documents all configured DataSources, external OAuth integrations (e.g. Jira, Slack,
 * Google Drive, Salesforce), MCP servers, OpenAPI connectors, and dynamic capabilities.
 */
function buildWorkspaceDatasourcesGuideMarkdownPure({
  projectId,
  workspaceName = '',
  dataSources = [],
  toolsByDataSourceId = {},
  nangoConnections = [],
  integrationProviders = [],
  capabilityDefinitions = [],
}) {
  const providersByKey = new Map();
  for (const p of Array.isArray(integrationProviders) ? integrationProviders : []) {
    if (p && p.key) providersByKey.set(String(p.key).toLowerCase(), p);
    if (p && p.id) providersByKey.set(String(p.id).toLowerCase(), p);
  }

  const sortedSources = [...(Array.isArray(dataSources) ? dataSources : [])].sort((a, b) =>
    String(a?.title || a?.name || a?.id || '').localeCompare(
      String(b?.title || b?.name || b?.id || '')
    )
  );

  const lines = [
    `# Workspace DataSources, Connected Integrations, MCP & API Guide`,
    ``,
    `- **Workspace:** ${workspaceName || projectId} (\`${projectId}\`)`,
    `- **Configured DataSources:** ${sortedSources.length}`,
    ``,
    `This guide lists every external integration (e.g. Jira, Slack, Google Drive, GitHub, Salesforce), MCP tool server, OpenAPI connector, database, and ingested file/web DataSource configured for this Workspace, and explains exactly how the isolated AI agent fetches data or invokes actions through them.`,
    ``,
    `---`,
    ``,
    `## 1. How to Query & Execute DataSources and MCP / Integration Tools`,
    ``,
    `### A. Inside the Isolated Task Sandbox (\`rapider-task-cli.js\`)`,
    `All external OAuth tokens (Nango vault), API keys, and MCP container/SSE credentials remain safely on the Rapider server. Invoke tools through the sandbox capability proxy:`,
    ``,
    `\`\`\`bash`,
    `# 1. List all DataSources configured in this Workspace`,
    `node ../tools/rapider-task-cli.js list-datasources`,
    ``,
    `# 2. Inspect live MCP / Integration / OpenAPI tools & JSON input schemas for a DataSource`,
    `node ../tools/rapider-task-cli.js list-datasource-tools --datasource="<dataSourceId>"`,
    ``,
    `# 3. Execute an integrated tool (e.g., Jira issue search, Slack lookup, OpenAPI GET/POST, MCP tool)`,
    `node ../tools/rapider-task-cli.js run-datasource-tool \\`,
    `  --datasource="<dataSourceId>" \\`,
    `  --tool="<toolName>" \\`,
    `  --input='{"jql":"project = ENG ORDER BY updated DESC"}'`,
    `\`\`\``,
    ``,
    `### B. Direct Rapider REST API (\`ToolGatewayService\`)`,
    `- **List Tools & Schemas:** \`GET /data-sources/{dataSourceId}/tools\` -> returns \`{ toolsMcp, toolsJsonSchema, connector, disabledTools }\`.`,
    `- **Execute Tool:** \`POST /data-sources/{dataSourceId}/tools/{toolName}/execute\` with JSON request body matching \`inputSchema\`.`,
    `- **Tabular / Synced Model DataSources:** When a DataSource ingests rows into a Workspace \`ProjectModel\`, query its table directly via \`/project-data-manager/{dataTableName}\` (see [\`.agents/project-data-manager-guide.md\`](./project-data-manager-guide.md)).`,
    ``,
    `---`,
    ``,
    `## 2. Configured Workspace DataSources Inventory`,
    ``,
  ];

  if (sortedSources.length === 0) {
    lines.push(`_No DataSources or external MCP/API connectors are currently configured in this Workspace._`);
    lines.push(``);
  } else {
    for (const ds of sortedSources) {
      const dsId = ds.id || 'unknown-id';
      const dsTitle = ds.title || ds.name || dsId;
      const connector = ds.connector || 'mongodb';
      const providerKey =
        ds.integrationConfig?.providerConfigKey ||
        ds.integrationConfig?.provider ||
        ds.config?.providerConfigKey ||
        ds.config?.provider ||
        ds.config?.mcpType ||
        null;
      const providerMeta = providerKey
        ? providersByKey.get(String(providerKey).toLowerCase())
        : null;
      const connectionStatus =
        ds.integrationConfig?.status ||
        (ds.nangoConnectionId ? 'connected' : ds.syncStatus || 'configured');

      const toolBundle = toolsByDataSourceId[dsId] || {};
      const disabledSet = new Set(
        Array.isArray(toolBundle.disabledTools || ds.disabledTools)
          ? toolBundle.disabledTools || ds.disabledTools
          : []
      );
      const rawTools =
        Array.isArray(toolBundle.toolsMcp) && toolBundle.toolsMcp.length > 0
          ? toolBundle.toolsMcp
          : Array.isArray(ds.toolsMcp) && ds.toolsMcp.length > 0
            ? ds.toolsMcp
            : Array.isArray(toolBundle.toolsJsonSchema)
              ? toolBundle.toolsJsonSchema
              : Array.isArray(ds.toolsJsonSchema)
                ? ds.toolsJsonSchema
                : [];
      const enabledTools = rawTools
        .map((t) => {
          const name = t?.name || t?.function?.name;
          if (!name || disabledSet.has(name)) return null;
          return {
            name,
            description: t?.description || t?.function?.description || '',
            ...extractToolInputSummary(t),
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name));

      lines.push(`### ${dsTitle} (\`${ds.name || dsId}\`)`);
      lines.push(`- **DataSource ID:** \`${dsId}\``);
      lines.push(`- **Connector Type:** \`${connector}\``);
      if (providerKey || providerMeta) {
        lines.push(
          `- **Integration Provider:** \`${providerKey || providerMeta?.key}\`${providerMeta?.title ? ` (${providerMeta.title})` : ''}`
        );
      }
      lines.push(`- **Connection / Sync Status:** \`${connectionStatus}\``);
      if (ds.description) {
        lines.push(`- **Description:** ${String(ds.description).trim()}`);
      }
      if (ds.environmentVariableKeyForConnectionString) {
        lines.push(
          `- **Connection String Env Key:** \`${ds.environmentVariableKeyForConnectionString}\` _(see \`dev.env\` / \`stage.env\` / \`prod.env\`)_`
        );
      }
      if (ds.hasEverBeenIngested) {
        lines.push(`- **AI Vector / RAG Ingested:** \`true\``);
      }
      lines.push(``);

      if (enabledTools.length > 0) {
        lines.push(`#### Enabled Tools (${enabledTools.length})`);
        for (const tool of enabledTools) {
          lines.push(
            `- **\`${tool.name}\`**${tool.description ? `: ${String(tool.description).replace(/\s+/g, ' ').trim()}` : ''}`
          );
          if (tool.propertyDescriptions && tool.propertyDescriptions.length > 0) {
            for (const propLine of tool.propertyDescriptions) {
              lines.push(`  - ${propLine}`);
            }
          }
          lines.push(
            `  - **Invoke:** \`node ../tools/rapider-task-cli.js run-datasource-tool --datasource="${dsId}" --tool="${tool.name}" --input='${tool.propertiesSummary}'\``
          );
        }
        lines.push(``);
      } else {
        lines.push(
          `_No pre-cached MCP/integration tool schemas listed on this DataSource. Run \`node ../tools/rapider-task-cli.js list-datasource-tools --datasource="${dsId}"\` to query live tools if applicable._`
        );
        lines.push(``);
      }
    }
  }

  // Section 3: Active Nango OAuth Connections
  const connList = Array.isArray(nangoConnections)
    ? nangoConnections
    : Array.isArray(nangoConnections?.connections)
      ? nangoConnections.connections
      : [];
  lines.push(`---`);
  lines.push(``);
  lines.push(`## 3. Active Workspace OAuth Connections (Nango)`);
  lines.push(``);
  if (connList.length === 0) {
    lines.push(`_No standalone Nango OAuth connections reported outside DataSources._`);
  } else {
    const sortedConns = [...connList].sort((a, b) =>
      String(a?.provider_config_key || a?.provider || '').localeCompare(
        String(b?.provider_config_key || b?.provider || '')
      )
    );
    for (const c of sortedConns) {
      const pKey = c.provider_config_key || c.provider || 'integration';
      const cId = c.connection_id || c.connectionId || 'connected';
      lines.push(`- **Provider:** \`${pKey}\` | **Connection ID:** \`${cId}\``);
    }
  }
  lines.push(``);

  // Section 4: Dynamic Workspace Capabilities
  const activeCaps = (Array.isArray(capabilityDefinitions) ? capabilityDefinitions : [])
    .filter((c) => c && !c.isDeleted && (!c.status || c.status === 'active'))
    .sort((a, b) => String(a.key || '').localeCompare(String(b.key || '')));

  lines.push(`---`);
  lines.push(``);
  lines.push(`## 4. Registered Workspace Capabilities (\`CapabilityDefinition\`)`);
  lines.push(``);
  if (activeCaps.length === 0) {
    lines.push(`_No custom \`CapabilityDefinition\` overrides registered in this Workspace._`);
  } else {
    for (const cap of activeCaps) {
      lines.push(
        `- **\`${cap.key}\`** (${cap.displayName || cap.name || cap.key}, source: \`${cap.sourceType || 'custom'}\`, effect: \`${cap.effectLevel || 'unknown'}\`) — ${cap.description || 'No description'}`
      );
    }
  }

  return normalizeLf(lines.join('\n'));
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 5: Workspace Notebooks Hierarchy (`<repo root>/_notebooks/`)
// ─────────────────────────────────────────────────────────────────────────────

function serializeYamlScalar(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  if (Array.isArray(val) || typeof val === 'object') return JSON.stringify(val);
  return JSON.stringify(String(val));
}

function formatNotebookPageMarkdownPure(frontmatter = {}, body = '') {
  const orderedKeys = [
    'id',
    'key',
    'title',
    'space',
    'notebook',
    'parentKey',
    'order',
    'kind',
    'noteType',
    'status',
    'origin',
    'scope',
    'links',
    'topicKeys',
  ];
  const fmLines = ['---'];
  for (const k of orderedKeys) {
    if (frontmatter[k] !== undefined) {
      fmLines.push(`${k}: ${serializeYamlScalar(frontmatter[k])}`);
    }
  }
  fmLines.push('---', '');
  const cleanBody = String(body || '').replace(/\r\n/g, '\n');
  return normalizeLf(fmLines.join('\n') + cleanBody);
}

/**
 * Recursively walks a Knowledge Space notebook's nested `pages` tree (`parentKey` / `children`)
 * and builds deterministic relative file paths preserving the full page hierarchy:
 *   - Leaf page at root: `<spaceKey>/<notebookKey>/<pageKey>.md`
 *   - Parent page with children: `<spaceKey>/<notebookKey>/<pageKey>/<pageKey>.md`
 *     and its children under `<spaceKey>/<notebookKey>/<pageKey>/<childKey>.md` (recursively).
 */
function computeNotebookTreeEntriesPure(spaceKey, notebookKey, pageNodes = []) {
  const safeSpace = sanitizePathSegment(spaceKey, 'space');
  const safeNotebook = sanitizePathSegment(notebookKey, 'notebook');
  const results = [];

  const sortedNodes = (nodes) =>
    [...(Array.isArray(nodes) ? nodes : [])].sort((a, b) => {
      const ordDiff = Number(a?.order ?? 0) - Number(b?.order ?? 0);
      if (ordDiff !== 0) return ordDiff;
      return String(a?.key || '').localeCompare(String(b?.key || ''));
    });

  function walk(nodes, ancestorDirs, depth) {
    for (const node of sortedNodes(nodes)) {
      if (!node || !node.key) continue;
      const safePageKey = sanitizePathSegment(node.key, 'page');
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const relFile = hasChildren
        ? [safeSpace, safeNotebook, ...ancestorDirs, safePageKey, `${safePageKey}.md`].join('/')
        : [safeSpace, safeNotebook, ...ancestorDirs, `${safePageKey}.md`].join('/');

      results.push({
        spaceKey,
        notebookKey,
        pageKey: node.key,
        title: node.title || node.key,
        kind: node.kind || 'page',
        status: node.status || 'active',
        parentKey: node.parentKey ?? null,
        order: node.order ?? 0,
        depth,
        relPath: relFile,
      });

      if (hasChildren) {
        walk(node.children, [...ancestorDirs, safePageKey], depth + 1);
      }
    }
  }

  walk(pageNodes, [], 0);
  return results;
}

/**
 * Reconstructs folder path segments for legacy `ProjectFolder` + `ProjectDocument` records.
 */
function buildLegacyFolderMapPure(folders = []) {
  const byId = new Map();
  for (const f of Array.isArray(folders) ? folders : []) {
    if (f && f.id) byId.set(f.id, f);
  }
  const resolveFolderRelDir = (folderId) => {
    const parts = [];
    const visited = new Set();
    let curr = folderId ? byId.get(folderId) : null;
    while (curr && !visited.has(curr.id)) {
      visited.add(curr.id);
      parts.unshift(sanitizePathSegment(curr.name || curr.title || curr.id, 'folder'));
      curr = curr.parentFolderId ? byId.get(curr.parentFolderId) : null;
    }
    return parts.join('/');
  };
  return { resolveFolderRelDir };
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 6: `dev.env`, `stage.env`, `prod.env` (Matching Project Code Generator)
// ─────────────────────────────────────────────────────────────────────────────

function formatDotenvValuePure(val) {
  if (val === undefined || val === null) return '';
  const raw =
    typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (raw === '') return '';
  if (/[\r\n#"'\s]/.test(raw)) {
    const escaped = raw
      .replace(/\\/g, '\\\\')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return raw;
}

function isValidEnvIdentifier(key) {
  return typeof key === 'string' && /^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(key.trim());
}

/**
 * Normalizes a dot-separated or mixed-case setting key when needed while keeping
 * valid uppercase/standard env keys verbatim, matching code generator conventions.
 */
function normalizeEnvVarKey(rawKey) {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) {
    return trimmed;
  }
  // Convert dotted/hyphenated project setting keys (e.g. `agentRuntime.mcp.autoApprove`)
  // into valid POSIX env var identifiers (`AGENT_RUNTIME_MCP_AUTO_APPROVE` or sanitized `_`)
  const sanitized = trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  if (!sanitized) return null;
  return /^[0-9]/.test(sanitized) ? `SETTING_${sanitized}` : sanitized;
}

/**
 * Pure builder producing `{ 'dev.env': string, 'stage.env': string, 'prod.env': string }`
 * from Workspace `ProjectSetting[]` (shared across all environments) and
 * `EnvironmentVariable[]` (`DEV` -> `dev.env`, `QA`/`STAGE` -> `stage.env`, `PROD` -> `prod.env`).
 */
function buildWorkspaceEnvFilesPure({
  projectSettings = [],
  environmentVariables = [],
}) {
  const sharedMap = new Map();
  const sortedSettings = [...(Array.isArray(projectSettings) ? projectSettings : [])]
    .filter((s) => s && !s.isDeleted && s.key)
    .sort((a, b) => String(a.key).localeCompare(String(b.key)));

  for (const s of sortedSettings) {
    const envKey = normalizeEnvVarKey(s.key);
    if (!envKey || !isValidEnvIdentifier(envKey)) continue;
    sharedMap.set(envKey, maskSensitiveEnvValuePure(envKey, s.value, Boolean(s.isSensitive)));
  }

  const envBuckets = {
    DEV: new Map(),
    STAGE: new Map(),
    PROD: new Map(),
  };

  const sortedEnvVars = [...(Array.isArray(environmentVariables) ? environmentVariables : [])]
    .filter((v) => v && !v.isDeleted && v.key)
    .sort((a, b) => String(a.key).localeCompare(String(b.key)));

  for (const v of sortedEnvVars) {
    const envKey = normalizeEnvVarKey(v.key);
    if (!envKey || !isValidEnvIdentifier(envKey)) continue;
    const maskedVal = maskSensitiveEnvValuePure(envKey, v.value, Boolean(v.isSensitive));
    const targetEnv = String(v.environmentKey || 'DEV').trim().toUpperCase();
    if (targetEnv === 'DEV' || targetEnv === 'DEVELOPMENT') {
      envBuckets.DEV.set(envKey, maskedVal);
    } else if (targetEnv === 'QA' || targetEnv === 'STAGE' || targetEnv === 'STAGING') {
      envBuckets.STAGE.set(envKey, maskedVal);
    } else if (targetEnv === 'PROD' || targetEnv === 'PRODUCTION') {
      envBuckets.PROD.set(envKey, maskedVal);
    }
  }

  const renderSingleEnvFile = (label, specificMap) => {
    const lines = [
      `# Auto-generated by Rapider Workspace Repository Preparation (${label})`,
      `# Shared Project Settings + ${label} Environment Variables`,
      ``,
    ];

    const sharedKeys = Array.from(sharedMap.keys()).filter((k) => !specificMap.has(k)).sort();
    if (sharedKeys.length > 0) {
      lines.push(`# --- Project Settings (Shared Across Environments) ---`);
      for (const k of sharedKeys) {
        lines.push(`${k}=${formatDotenvValuePure(sharedMap.get(k))}`);
      }
      lines.push(``);
    }

    // Merge keys where specificMap overrides sharedMap (or defines env-only keys)
    const envKeys = Array.from(specificMap.keys()).sort();
    if (envKeys.length > 0) {
      lines.push(`# --- Environment Variables (${label}) ---`);
      for (const k of envKeys) {
        const val = specificMap.get(k);
        const effectiveVal =
          (val === undefined || val === null || val === '') && sharedMap.has(k)
            ? sharedMap.get(k)
            : val;
        lines.push(`${k}=${formatDotenvValuePure(effectiveVal)}`);
      }
      lines.push(``);
    }

    return normalizeLf(lines.join('\n'));
  };

  return {
    'dev.env': renderSingleEnvFile('DEV', envBuckets.DEV),
    'stage.env': renderSingleEnvFile('STAGE / QA', envBuckets.STAGE),
    'prod.env': renderSingleEnvFile('PROD', envBuckets.PROD),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 3b: Upsert Managed Block in `<repo root>/AGENTS.md`
// ─────────────────────────────────────────────────────────────────────────────

function buildManagedWorkspaceAgentsSectionPure({ projectId, workspaceName = '' }) {
  return [
    MANAGED_AGENTS_BLOCK_START,
    `## Rapider Workspace Prepared Context (\`${workspaceName || projectId}\`)`,
    ``,
    `Before planning or executing any task in this Workspace repository, read these deterministic Workspace context files (incrementally synchronized from Rapider MongoDB & DigitalOcean Spaces S3 before each task run):`,
    ``,
    `1. **Project Data Models, Fields & Relationships:** [\`.agents/project-data-models.md\`](./.agents/project-data-models.md), \`models/project-models.json\`, \`schemas/data-schemas.json\``,
    `   - Canonical schema of every entity, field type, JSON Schema, validation rule, and \`belongsTo\` / \`hasMany\` / \`referencesMany\` relationship in this Workspace.`,
    `2. **Project Data Manager CRUD API Guide:** [\`.agents/project-data-manager-guide.md\`](./.agents/project-data-manager-guide.md)`,
    `   - Exact \`Entity -> dataTableName\` mapping table and instructions for querying, filtering, counting, creating, bulk-inserting, updating, and soft-deleting Workspace data via \`/project-data-manager/{dataTableName}\`.`,
    `3. **Database Topology & AI Configuration:** [\`.agents/database-and-ai-config.md\`](./.agents/database-and-ai-config.md)`,
    `   - Workspace database isolation mode, runtime \`$WORKSPACE_DATABASE_CONNECTION_STRING\` instructions (for Pro+ dedicated DBs), \`ragPipelineVersion\`, \`aiProviderSettings\`, and registered \`AgentDefinition\` specs.`,
    `4. **Workspace DataSources, Integrations, MCP & APIs:** [\`.agents/workspace-datasources-and-integrations.md\`](./.agents/workspace-datasources-and-integrations.md)`,
    `   - All configured external integrations (e.g. Jira, Slack, Google Drive, Salesforce), MCP servers, OpenAPI specs, auto-approve policies, and ingested DataSources along with tool schemas and execution commands.`,
    `5. **Workspace Metadata & Notebooks Hierarchy:** [\`.agents/workspace-metadata.json\`](./.agents/workspace-metadata.json), [\`_notebooks/INDEX.md\`](./_notebooks/INDEX.md)`,
    `   - Workspace frameworks, installed apps, workflows, scopes of work, templates, and synchronized Markdown notebooks/documents under \`_notebooks/\`.`,
    `6. **Workspace Environment & Project Settings:** \`dev.env\`, \`stage.env\`, \`prod.env\`, [\`.agents/project-settings.json\`](./.agents/project-settings.json)`,
    `   - Generated from Workspace \`ProjectSetting\` (shared across environments) and \`EnvironmentVariable\` (\`DEV\`, \`QA\`/\`STAGE\`, \`PROD\`) records. Secret values are masked in Git; never echo secrets into user-facing replies or public reports.`,
    MANAGED_AGENTS_BLOCK_END,
  ].join('\n');
}

function upsertWorkspaceAgentsMarkdownPure(existingContent, { projectId, workspaceName = '' }) {
  const managedBlock = buildManagedWorkspaceAgentsSectionPure({ projectId, workspaceName });
  const raw = String(existingContent || '');

  if (!raw.trim()) {
    return normalizeLf(
      [
        `# Workspace Agent Rules — ${workspaceName || projectId}`,
        ``,
        managedBlock,
      ].join('\n')
    );
  }

  const startIdx = raw.indexOf(MANAGED_AGENTS_BLOCK_START);
  const endIdx = raw.indexOf(MANAGED_AGENTS_BLOCK_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = raw.slice(0, startIdx).trimEnd();
    const after = raw.slice(endIdx + MANAGED_AGENTS_BLOCK_END.length).trimStart();
    const parts = [before, managedBlock, after].filter(Boolean);
    return normalizeLf(parts.join('\n\n'));
  }

  return normalizeLf(`${raw.trimEnd()}\n\n${managedBlock}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Async API Fetchers & Full Orchestration Pipeline
// ─────────────────────────────────────────────────────────────────────────────

function createDefaultApiClient({ backendUrl, projectToken }) {
  const headers = { Authorization: projectToken };

  return {
    async getJson(endpointPath, extraHeaders = {}) {
      const res = await fetchWithRetry(`${backendUrl}${endpointPath}`, {
        headers: { Accept: 'application/json', ...headers, ...extraHeaders },
      });
      if (!res.ok) {
        const err = new Error(`GET ${endpointPath} HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return res.json();
    },
    async getText(endpointPath, extraHeaders = {}) {
      const res = await fetchWithRetry(`${backendUrl}${endpointPath}`, {
        headers: {
          Accept: 'text/plain, text/markdown, */*',
          'Accept-Language': 'en-US,en;q=0.9,tr;q=0.8',
          ...headers,
          ...extraHeaders,
        },
      });
      if (!res.ok) {
        const err = new Error(`GET ${endpointPath} HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return res.text();
    },
    async getBuffer(endpointPath, extraHeaders = {}) {
      const res = await fetchWithRetry(`${backendUrl}${endpointPath}`, {
        headers: { ...headers, ...extraHeaders },
      });
      if (!res.ok) {
        const err = new Error(`GET ${endpointPath} HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async postJson(endpointPath, body = {}, extraHeaders = {}) {
      const res = await fetchWithRetry(`${backendUrl}${endpointPath}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...headers,
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = new Error(`POST ${endpointPath} HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return res.json();
    },
  };
}

async function safeCall(fn, fallback = null) {
  try {
    return await fn();
  } catch (_) {
    return fallback;
  }
}

async function runWithConcurrency(items, limit, workerFn) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await workerFn(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Syncs all Workspace Knowledge Spaces + Legacy `ProjectDocument` files into `<repoDir>/_notebooks/`.
 * Overwrites any prior `_notebooks/` directory cleanly so deleted/moved pages never linger.
 */
function extractDatabaseNameFromUriPure(uri) {
  if (!uri || typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed || trimmed === '*****') return null;
  try {
    const parsed = new URL(trimmed);
    const dbName = parsed.pathname.replace(/^\/+/, '').split('?')[0].trim();
    return dbName || null;
  } catch (_) {
    const m = trimmed.match(/^mongodb(?:\+srv)?:\/\/[^/]+(?:\/([^?]*))?/i);
    if (m) {
      const dbName = (m[1] || '').replace(/^\/+/, '').trim();
      return dbName || null;
    }
    return null;
  }
}

function buildDatabaseAndAiConfigMarkdownPure({
  projectId,
  workspaceName = '',
  planKey = 'FREE',
  isProOrAbove = false,
  dbIsolation = null,
  projectMeta = null,
  agentDefinitions = [],
}) {
  const hasCustomDb = Boolean(dbIsolation?.hasCustomDatabase);
  const isMultiTenant = dbIsolation ? dbIsolation.isMultiTenant !== false : true;
  const shouldScopeByProjectId = dbIsolation
    ? dbIsolation.shouldScopeByProjectId !== false
    : true;
  const databaseName =
    dbIsolation?.databaseName ||
    (hasCustomDb
      ? extractDatabaseNameFromUriPure(dbIsolation?.connectionString)
      : 'rapider_free_cluster') ||
    'rapider_free_cluster';

  const safeProjectAi = redactSensitiveFields({
    ragPipelineVersion: projectMeta?.ragPipelineVersion || 'v1',
    aiUsageTokenLimit: projectMeta?.aiUsageTokenLimit ?? null,
    aiTokenCostLimit: projectMeta?.aiTokenCostLimit ?? null,
    aiDailyCostLimit: projectMeta?.aiDailyCostLimit ?? null,
    aiMonthlyCostLimit: projectMeta?.aiMonthlyCostLimit ?? null,
    aiProviderSettings: projectMeta?.aiProviderSettings || null,
  });

  const activeAgents = (Array.isArray(agentDefinitions) ? agentDefinitions : [])
    .filter((a) => a && !a.isDeleted)
    .sort((a, b) => String(a.key || a.name || '').localeCompare(String(b.key || b.name || '')));

  const agentLines =
    activeAgents.length === 0
      ? '_No custom `AgentDefinition` records configured in this Workspace._'
      : activeAgents
          .map(
            (a) =>
              `- **\`${a.key || a.name || a.id}\`** (${a.name || a.title || 'Agent'}) — model: \`${a.model || a.defaultModel || 'workspace-default'}\``
          )
          .join('\n');

  return normalizeLf(
    [
      `# Workspace Database Topology & AI Configuration`,
      ``,
      `- **Workspace:** ${workspaceName || projectId} (\`${projectId}\`)`,
      `- **Package Tier:** \`${planKey}\` (Pro+ Repo Sync: \`${isProOrAbove}\`)`,
      ``,
      `---`,
      ``,
      `## 1. Database Isolation & Runtime Connection String`,
      ``,
      `- **Has Custom / Dedicated Database:** \`${hasCustomDb}\``,
      `- **Database Name:** \`${databaseName}\``,
      `- **Multi-Tenant Shared Cluster:** \`${isMultiTenant}\``,
      `- **Requires \`projectId\` Filter on Reads/Writes:** \`${shouldScopeByProjectId}\``,
      ``,
      isProOrAbove && hasCustomDb
        ? [
            `This **${planKey}** workspace uses a **dedicated database** (\`${databaseName}\`).`,
            `- **Runtime Access Inside Sandbox (NEVER committed to Git):**`,
            `  - Environment variable: \`$WORKSPACE_DATABASE_CONNECTION_STRING\``,
            `  - Read-only file: \`../tools/workspace-runtime-connection.json\``,
            `- **Managed REST Data API:** \`/project-data-manager/{dataTableName}\` via \`rapider-task-cli.js\`.`,
          ].join('\n')
        : [
            `This workspace uses Rapider's managed multi-tenant data layer (\`shouldScopeByProjectId: ${shouldScopeByProjectId}\`). Raw cluster URIs are intentionally withheld.`,
            `- Always read/write Workspace records through \`/project-data-manager/{dataTableName}\` via \`node ../tools/rapider-task-cli.js\`.`,
          ].join('\n'),
      ``,
      `---`,
      ``,
      `## 2. Workspace AI Configuration`,
      ``,
      `- **RAG Pipeline Version:** \`${safeProjectAi.ragPipelineVersion}\``,
      `- **AI Token / Cost Quotas:** \`aiUsageTokenLimit=${safeProjectAi.aiUsageTokenLimit}\`, \`aiTokenCostLimit=${safeProjectAi.aiTokenCostLimit}\``,
      ``,
      `### \`aiProviderSettings\` (Sanitized)`,
      `\`\`\`json`,
      JSON.stringify(safeProjectAi.aiProviderSettings || {}, null, 2),
      `\`\`\``,
      ``,
      `### Registered Workspace Agents (\`AgentDefinition\`)`,
      agentLines,
    ].join('\n')
  );
}

function computeClientDigestHash(rows = [], extra = '') {
  const lines = [];
  const items = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !r.id || r.isDeleted) continue;
    const tsRaw = r.updatedDate || r.createdDate || '';
    const tsIso = tsRaw ? new Date(tsRaw).toISOString() : '';
    items[String(r.id)] = tsIso;
    lines.push(`${r.id}:${tsIso}`);
  }
  lines.sort();
  if (extra) lines.push(extra);
  return {
    count: Object.keys(items).length,
    items,
    hash: sha256Hex(lines.join('\n')),
  };
}

async function fetchWorkspaceContextDigest(projectId, api, { includeRuntimeConnection = false } = {}) {
  const serverDigest = await safeCall(
    () =>
      api.getJson(
        `/admin/task-orchestrator/workspaces/${encodeURIComponent(projectId)}/context-digest${
          includeRuntimeConnection ? '?includeRuntimeConnection=true' : ''
        }`
      ),
    null
  );
  if (serverDigest && serverDigest.ok && serverDigest.domains) {
    return serverDigest;
  }

  // Fallback lightweight Direct-REST digest query
  const fieldsFilter = encodeURIComponent(
    JSON.stringify({ fields: { id: true, updatedDate: true, createdDate: true } })
  );
  const [
    projectsRaw,
    gitInfoRaw,
    pmRows,
    fieldRows,
    relRows,
    schemaRows,
    dsRows,
    capRows,
    settingRows,
    envRows,
    defRows,
    agentRows,
    wfRows,
    sowRows,
    msgTplRows,
    tplDefRows,
    spacesRaw,
    docRows,
  ] = await Promise.all([
    safeCall(() => api.getJson('/projects'), []),
    safeCall(() => api.getJson('/git-infos'), null),
    safeCall(() => api.getJson(`/project-models?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/project-model-fields?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/project-model-relations?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/data-schemas?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/data-sources?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/capability-definitions?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/project-settings?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/environment-variables?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/definitions?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/agent-definitions?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/workflows?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/scope-of-works?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/message-templates?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/template-definitions?filter=${fieldsFilter}`), []),
    safeCall(() => api.getJson(`/projects/${encodeURIComponent(projectId)}/knowledge-spaces`), []),
    safeCall(() => api.getJson(`/project-documents?filter=${fieldsFilter}`), []),
  ]);

  const matchedProject = Array.isArray(projectsRaw)
    ? projectsRaw.find((p) => p && p.id === projectId)
    : projectsRaw && projectsRaw.id === projectId
      ? projectsRaw
      : null;

  const gitInfoObj = Array.isArray(gitInfoRaw) ? gitInfoRaw[0] : gitInfoRaw;
  const planKey = resolveWorkspacePackageLabelPure(matchedProject);
  const isProOrAbove = isProOrAboveWorkspacePure(matchedProject);

  const pmDig = computeClientDigestHash(pmRows);
  const fieldDig = computeClientDigestHash(fieldRows);
  const relDig = computeClientDigestHash(relRows);
  const schemaDig = computeClientDigestHash(schemaRows);
  const dsDig = computeClientDigestHash(dsRows);
  const capDig = computeClientDigestHash(capRows);
  const settingDig = computeClientDigestHash(settingRows);
  const envDig = computeClientDigestHash(envRows);
  const defDig = computeClientDigestHash(defRows);
  const agentDig = computeClientDigestHash(agentRows);
  const wfDig = computeClientDigestHash(wfRows);
  const sowDig = computeClientDigestHash(sowRows);
  const msgTplDig = computeClientDigestHash(msgTplRows);
  const tplDefDig = computeClientDigestHash(tplDefRows);
  const docDig = computeClientDigestHash(docRows);

  const spacesList = Array.isArray(spacesRaw)
    ? spacesRaw
    : Array.isArray(spacesRaw?.spaces)
      ? spacesRaw.spaces
      : [];
  const spacesMap = {};
  const spaceTokens = [];
  for (const sp of spacesList) {
    const k = String(sp?.spaceKey || sp?.key || '').trim();
    if (!k) continue;
    const rev = sp?.revision !== undefined ? Number(sp.revision) : null;
    const upd = String(sp?.updatedAt || '');
    const scope = String(sp?.scope || 'company');
    spacesMap[k] = { revision: rev, updatedAt: upd, scope };
    spaceTokens.push(`${k}:${rev}:${upd}:${scope}`);
  }
  spaceTokens.sort();

  const projectUpdatedAt = matchedProject?.updatedDate
    ? new Date(matchedProject.updatedDate).toISOString()
    : '';

  return {
    ok: true,
    projectId,
    workspaceName: matchedProject?.name || projectId,
    workspaceKey: matchedProject?.key || '',
    projectMeta: matchedProject,
    tierInfo: {
      planKey,
      tier: matchedProject?.tier || null,
      isProOrAbove,
      hasCustomDatabase: false,
      isMultiTenant: true,
      shouldScopeByProjectId: true,
      databaseName: null,
    },
    gitInfo: {
      exists: Boolean(gitInfoObj && gitInfoObj.repoName),
      repoName: gitInfoObj?.repoName || null,
      remoteUrl:
        gitInfoObj?.remoteUrl || gitInfoObj?.sshUrl || gitInfoObj?.htmlUrl || null,
    },
    domains: {
      models: {
        hash: sha256Hex([pmDig.hash, fieldDig.hash, relDig.hash, schemaDig.hash].join('|')),
        count: pmDig.count,
        items: pmDig.items,
      },
      datasources: {
        hash: sha256Hex([dsDig.hash, capDig.hash].join('|')),
        count: dsDig.count,
        items: dsDig.items,
      },
      settingsAndEnvs: {
        hash: sha256Hex([settingDig.hash, envDig.hash].join('|')),
        settingsCount: settingDig.count,
        envsCount: envDig.count,
      },
      metadata: {
        hash: sha256Hex(
          [
            projectUpdatedAt,
            defDig.hash,
            agentDig.hash,
            wfDig.hash,
            sowDig.hash,
            msgTplDig.hash,
            tplDefDig.hash,
          ].join('|')
        ),
        projectUpdatedAt: projectUpdatedAt || null,
      },
      notebooks: {
        hash: sha256Hex([spaceTokens.join('\n'), docDig.hash].join('|')),
        spaces: spacesMap,
        documents: docDig.items,
      },
    },
  };
}

/**
 * Incrementally synchronizes Workspace Knowledge Spaces + Legacy `ProjectDocument` files into `<repoDir>/_notebooks/`.
 * Skips downloading unchanged spaces (`space.revision`) and unchanged S3 pages (`contentHash`),
 * writes only modified/new files, and unlinks deleted files cleanly.
 */
async function syncWorkspaceNotebooksDiffToRepo(
  repoDir,
  projectId,
  api,
  { prevNotebooksState = null, digestNotebooks = null, diff = null } = {}
) {
  const notebooksRoot = path.join(repoDir, '_notebooks');
  fs.mkdirSync(notebooksRoot, { recursive: true });
  const tracker = diff || createDiffTracker(repoDir);

  const spacesRaw = await safeCall(
    () => api.getJson(`/projects/${encodeURIComponent(projectId)}/knowledge-spaces`),
    []
  );
  const spacesList = Array.isArray(spacesRaw)
    ? spacesRaw
    : Array.isArray(spacesRaw?.spaces)
      ? spacesRaw.spaces
      : [];

  const sortedSpaces = [...spacesList].sort((a, b) =>
    String(a?.spaceKey || a?.key || '').localeCompare(String(b?.spaceKey || b?.key || ''))
  );

  const prevSpaces = (prevNotebooksState && prevNotebooksState.spaces) || {};
  const prevDocs = (prevNotebooksState && prevNotebooksState.documents) || {};
  const nextSpaces = {};
  const nextDocs = {};
  const activeRelFiles = new Set(['INDEX.md']);

  const indexLines = [
    `# Workspace Notebooks Index (\`_notebooks/\`)`,
    ``,
    `This folder contains all Workspace Knowledge Spaces, Notebooks (Folders), and Documents synchronized from Rapider MongoDB metadata and DigitalOcean Spaces S3 storage.`,
    ``,
  ];

  let syncedPagesCount = 0;
  let syncedSpacesCount = 0;
  let downloadedPagesCount = 0;
  let reusedPagesCount = 0;

  for (const spaceDesc of sortedSpaces) {
    const spaceKey = spaceDesc?.spaceKey || spaceDesc?.key;
    if (!spaceKey) continue;
    const safeSpaceDir = sanitizePathSegment(spaceKey, 'space');
    const prevSp = prevSpaces[spaceKey] || null;
    const spaceRev =
      spaceDesc?.revision !== undefined && spaceDesc?.revision !== null
        ? Number(spaceDesc.revision)
        : digestNotebooks?.spaces?.[spaceKey]?.revision ?? null;

    const canReuseEntireSpace =
      prevSp &&
      spaceRev !== null &&
      prevSp.revision !== null &&
      prevSp.revision === spaceRev &&
      Array.isArray(prevSp.indexLines) &&
      prevSp.pages &&
      Object.values(prevSp.pages).every((p) => p?.relPath && fs.existsSync(path.join(notebooksRoot, p.relPath)));

    if (canReuseEntireSpace) {
      syncedSpacesCount++;
      nextSpaces[spaceKey] = prevSp;
      for (const p of Object.values(prevSp.pages)) {
        activeRelFiles.add(p.relPath);
        syncedPagesCount++;
        reusedPagesCount++;
      }
      indexLines.push(...prevSp.indexLines);
      continue;
    }

    const isPrivate = spaceDesc?.scope === 'user' || Boolean(spaceDesc?.private);
    const spaceBaseRoute = isPrivate
      ? `/projects/${encodeURIComponent(projectId)}/knowledge-spaces/private/${encodeURIComponent(spaceKey)}`
      : `/projects/${encodeURIComponent(projectId)}/knowledge-spaces/${encodeURIComponent(spaceKey)}`;

    const manifest = await safeCall(() => api.getJson(spaceBaseRoute), null);
    if (!manifest || !Array.isArray(manifest.notebooks)) continue;

    syncedSpacesCount++;
    fs.mkdirSync(path.join(notebooksRoot, safeSpaceDir), { recursive: true });

    const spaceIndexLines = [
      `## Space: ${manifest.name || spaceDesc.name || spaceKey} (\`${spaceKey}\`)`,
      ...(manifest.description || spaceDesc.description
        ? [`_${String(manifest.description || spaceDesc.description).trim()}_`]
        : []),
      ``,
    ];
    const nextSpacePages = {};
    const prevSpacePages = (prevSp && prevSp.pages) || {};

    // 1. Export Space Root Index (`_space` / `index`) as `_notebooks/<spaceKey>/README.md`
    const spaceRootNb = manifest.notebooks.find((n) => n && n.key === '_space');
    if (spaceRootNb && Array.isArray(spaceRootNb.pages)) {
      const idxNode = spaceRootNb.pages.find((p) => p && p.key === 'index');
      if (idxNode) {
        const idxRel = `${safeSpaceDir}/README.md`;
        const prevIdxMeta = prevSpacePages._space_index;
        const idxHash = idxNode.contentHash || null;
        const idxRev = idxNode.pageRevision ?? null;
        const idxUnchanged =
          prevIdxMeta &&
          prevIdxMeta.relPath === idxRel &&
          ((idxHash && prevIdxMeta.contentHash === idxHash) ||
            (!idxHash && idxRev !== null && prevIdxMeta.pageRevision === idxRev)) &&
          fs.existsSync(path.join(notebooksRoot, idxRel));

        if (idxUnchanged) {
          reusedPagesCount++;
          nextSpacePages._space_index = prevIdxMeta;
          activeRelFiles.add(idxRel);
          syncedPagesCount++;
          spaceIndexLines.push(`- [Space Summary (\`README.md\`)](./${idxRel})`);
        } else {
          const idxPage = await safeCall(
            () => api.getJson(`${spaceBaseRoute}/pages/${encodeURIComponent(idxNode.key)}`),
            null
          );
          if (idxPage) {
            downloadedPagesCount++;
            const md = formatNotebookPageMarkdownPure(
              idxPage.frontmatter || idxNode,
              idxPage.body ?? idxPage.content ?? ''
            );
            tracker.writeFileIfChanged(path.join(notebooksRoot, idxRel), md);
            nextSpacePages._space_index = {
              relPath: idxRel,
              contentHash: idxHash,
              pageRevision: idxRev,
            };
            activeRelFiles.add(idxRel);
            syncedPagesCount++;
            spaceIndexLines.push(`- [Space Summary (\`README.md\`)](./${idxRel})`);
          }
        }
      }
    }

    // 2. Materialize all notebooks & nested pages incrementally by contentHash
    const userNotebooks = manifest.notebooks
      .filter((n) => n && n.key && n.key !== '_space')
      .sort((a, b) => String(a.key).localeCompare(String(b.key)));

    const nodeMetaByKey = new Map();
    const indexNodes = (nodes) => {
      for (const n of Array.isArray(nodes) ? nodes : []) {
        if (n && n.key) nodeMetaByKey.set(n.key, n);
        if (Array.isArray(n?.children)) indexNodes(n.children);
      }
    };
    for (const nb of userNotebooks) indexNodes(nb.pages || []);

    for (const nb of userNotebooks) {
      const treeEntries = computeNotebookTreeEntriesPure(spaceKey, nb.key, nb.pages || []);
      if (treeEntries.length === 0) continue;

      spaceIndexLines.push(`### Notebook: ${nb.name || nb.key} (\`${nb.key}\`)`);

      await runWithConcurrency(treeEntries, 6, async (entry) => {
        const nodeMeta = nodeMetaByKey.get(entry.pageKey) || {};
        const pageContentHash = nodeMeta.contentHash || null;
        const pageRev = nodeMeta.pageRevision ?? null;
        const compositeKey = `${nb.key}:${entry.pageKey}`;
        const prevMeta = prevSpacePages[compositeKey];
        const destAbs = path.join(notebooksRoot, entry.relPath);

        const isUnchangedOnDisk =
          prevMeta &&
          prevMeta.relPath === entry.relPath &&
          ((pageContentHash && prevMeta.contentHash === pageContentHash) ||
            (!pageContentHash && pageRev !== null && prevMeta.pageRevision === pageRev)) &&
          fs.existsSync(destAbs);

        if (isUnchangedOnDisk) {
          reusedPagesCount++;
          nextSpacePages[compositeKey] = prevMeta;
          return;
        }

        const pageData = await safeCall(
          () => api.getJson(`${spaceBaseRoute}/pages/${encodeURIComponent(entry.pageKey)}`),
          null
        );
        downloadedPagesCount++;
        const fm = (pageData && pageData.frontmatter) || {
          id: entry.pageKey,
          key: entry.pageKey,
          title: entry.title,
          space: spaceKey,
          notebook: nb.key,
          parentKey: entry.parentKey,
          order: entry.order,
          kind: entry.kind,
          status: entry.status,
        };
        const body =
          pageData && (pageData.body !== undefined || pageData.content !== undefined)
            ? pageData.body ?? pageData.content
            : `# ${entry.title}\n`;

        tracker.writeFileIfChanged(destAbs, formatNotebookPageMarkdownPure(fm, body));
        nextSpacePages[compositeKey] = {
          relPath: entry.relPath,
          contentHash: pageContentHash,
          pageRevision: pageRev,
        };
      });

      for (const entry of treeEntries) {
        activeRelFiles.add(entry.relPath);
        syncedPagesCount++;
        const indent = '  '.repeat(entry.depth);
        spaceIndexLines.push(`${indent}- [${entry.title}](./${entry.relPath}) (\`${entry.kind}\`)`);
      }
      spaceIndexLines.push(``);
    }

    nextSpaces[spaceKey] = {
      revision: manifest.revision ?? spaceRev ?? null,
      pages: nextSpacePages,
      indexLines: spaceIndexLines,
    };
    indexLines.push(...spaceIndexLines);
  }

  // 3. Incrementally sync legacy `ProjectFolder` + `ProjectDocument` files stored in MongoDB + S3
  const [legacyFolders, legacyDocs] = await Promise.all([
    safeCall(() => api.getJson('/project-folders'), []),
    safeCall(() => api.getJson('/project-documents'), []),
  ]);

  const docsList = (Array.isArray(legacyDocs) ? legacyDocs : [])
    .filter((d) => d && !d.isDeleted && d.id)
    .sort((a, b) => String(a.name || a.title || a.id).localeCompare(String(b.name || b.title || b.id)));

  let syncedLegacyDocsCount = 0;
  if (docsList.length > 0) {
    const { resolveFolderRelDir } = buildLegacyFolderMapPure(legacyFolders);
    indexLines.push(`## Workspace Project Documents (\`_documents/\`)`);
    indexLines.push(``);

    await runWithConcurrency(docsList, 6, async (doc) => {
      const folderRel = resolveFolderRelDir(doc.projectFolderId || doc.folderId);
      const rawFileName = String(doc.fileName || doc.name || doc.title || `${doc.id}.md`).trim();
      const safeFile = rawFileName.replace(/[^a-zA-Z0-9._-]+/g, '_');
      const relDocPath = folderRel
        ? `_documents/${folderRel}/${safeFile}`
        : `_documents/${safeFile}`;
      const absDocPath = path.join(notebooksRoot, relDocPath);
      const docUpdatedAt = doc.updatedDate ? new Date(doc.updatedDate).toISOString() : '';
      const prevDoc = prevDocs[doc.id];

      if (
        prevDoc &&
        prevDoc.relPath === relDocPath &&
        docUpdatedAt &&
        prevDoc.updatedAt === docUpdatedAt &&
        fs.existsSync(absDocPath)
      ) {
        doc._syncedRelPath = relDocPath;
        nextDocs[doc.id] = prevDoc;
        reusedPagesCount++;
        return;
      }

      const buf = await safeCall(
        () => api.getBuffer(`/project-documents/content/${encodeURIComponent(doc.id)}`),
        null
      );
      if (!buf) return;
      downloadedPagesCount++;
      tracker.writeFileIfChanged(absDocPath, buf);
      doc._syncedRelPath = relDocPath;
      nextDocs[doc.id] = { relPath: relDocPath, updatedAt: docUpdatedAt };
    });

    for (const doc of docsList) {
      if (doc._syncedRelPath) {
        activeRelFiles.add(doc._syncedRelPath);
        syncedLegacyDocsCount++;
        indexLines.push(`- [${doc.title || doc.name || doc.id}](./${doc._syncedRelPath})`);
      }
    }
    indexLines.push(``);
  }

  // Delete any files under `_notebooks/` that no longer exist in activeSpaces or activeDocs
  const walkAndPrune = (currDir, relPrefix) => {
    if (!fs.existsSync(currDir)) return;
    for (const entry of fs.readdirSync(currDir, { withFileTypes: true })) {
      const nextAbs = path.join(currDir, entry.name);
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walkAndPrune(nextAbs, nextRel);
      } else if (!activeRelFiles.has(nextRel)) {
        tracker.deleteFileIfExists(nextAbs);
      }
    }
  };
  walkAndPrune(notebooksRoot, '');
  pruneEmptyDirectories(notebooksRoot, notebooksRoot);

  if (syncedSpacesCount === 0 && syncedLegacyDocsCount === 0) {
    indexLines.push(`_No notebooks or documents have been created in this Workspace yet._`);
    indexLines.push(``);
  }

  tracker.writeFileIfChanged(
    path.join(notebooksRoot, 'INDEX.md'),
    normalizeLf(indexLines.join('\n'))
  );

  return {
    spacesCount: syncedSpacesCount,
    pagesCount: syncedPagesCount,
    legacyDocumentsCount: syncedLegacyDocsCount,
    downloadedPagesCount,
    reusedPagesCount,
    nextNotebooksState: {
      spaces: nextSpaces,
      documents: nextDocs,
    },
  };
}

const syncWorkspaceNotebooksToRepo = syncWorkspaceNotebooksDiffToRepo;

/**
 * Commits all prepared/overwritten/deleted Workspace context files onto the active branch
 * inside `repoDir`. Uses `git add -A` plus explicit `git add -f` on managed files so
 * pre-existing `.gitignore` rules (e.g. `*.env`) never block committing refreshed
 * Workspace files onto the branch.
 */
function commitPreparedWorkspaceFiles(repoDir, targetBranch, projectId, diffStats = null) {
  ensureGitAuthorConfig(repoDir);

  git(repoDir, ['add', '-A']);
  const existingManaged = MANAGED_COMMIT_PATHS.filter((rel) =>
    fs.existsSync(path.join(repoDir, rel))
  );
  if (existingManaged.length > 0) {
    git(repoDir, ['add', '-f', '--', ...existingManaged]);
  }

  const dirty = git(repoDir, ['status', '--porcelain']);
  let committed = false;
  if (dirty) {
    const statLabel = diffStats
      ? ` (+${diffStats.added.length} ~${diffStats.modified.length} -${diffStats.deleted.length})`
      : '';
    git(repoDir, [
      'commit',
      '--no-gpg-sign',
      '-m',
      `chore(workspace-sync): apply context diff${statLabel} for ${projectId}`,
    ]);
    committed = true;
  }

  const headSha = git(repoDir, ['rev-parse', 'HEAD']);
  return {
    committed,
    branch: targetBranch,
    headSha,
  };
}

/**
 * Incrementally synchronizes all Workspace domains (models/schemas/AI config/DB topology,
 * datasources/MCP tools, notebooks, project settings/env vars, and metadata) into `targetDir`,
 * updating only the diff from `.agents/sync-manifest.json`.
 */
async function syncWorkspaceContextDiffToRepo({
  targetDir,
  projectId,
  workspaceName = '',
  planKey = 'FREE',
  isProOrAbove = false,
  projectMeta = null,
  api,
  digest = null,
  step = 'all',
}) {
  const agentsDir = path.join(targetDir, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  const manifestPath = path.join(agentsDir, 'sync-manifest.json');

  let prevManifest = null;
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (parsed && parsed.version === SYNC_MANIFEST_VERSION) {
        prevManifest = parsed;
      }
    } catch (_) {}
  }

  const tracker = createDiffTracker(targetDir);
  const runAll = step === 'all';
  const prevDomains = (prevManifest && prevManifest.domains) || {};
  const digDomains = (digest && digest.domains) || {};
  const statsOut = {
    modelsCount: prevManifest?.counts?.modelsCount || 0,
    dataSourcesCount: prevManifest?.counts?.dataSourcesCount || 0,
    notebooksSpacesCount: prevManifest?.counts?.notebooksSpacesCount || 0,
    notebooksPagesCount: prevManifest?.counts?.notebooksPagesCount || 0,
    projectSettingsCount: prevManifest?.counts?.projectSettingsCount || 0,
    environmentVariablesCount: prevManifest?.counts?.environmentVariablesCount || 0,
    downloadedNotebookPages: 0,
    reusedNotebookPages: 0,
    updatedDomains: [],
    skippedDomains: [],
  };

  // Resolve runtime DB isolation + connection string (kept strictly in memory; NEVER written to Git)
  const dbConnInfo = await safeCall(
    () => api.getJson('/project-data-manager/database-connection-string'),
    null
  );
  const digestConnStr =
    digest?.runtimeConnectionString || digest?.runtimeConnection?.connectionString || '';
  const effectiveConnStr =
    isProOrAbove && dbConnInfo?.hasCustomDatabase && dbConnInfo?.connectionString
      ? String(dbConnInfo.connectionString).trim()
      : digestConnStr && isProOrAbove
        ? String(digestConnStr).trim()
        : '';
  const dbTopology = {
    hasCustomDatabase: Boolean(dbConnInfo?.hasCustomDatabase ?? digest?.tierInfo?.hasCustomDatabase),
    isFreeTier: Boolean(dbConnInfo?.isFreeTier ?? planKey === 'FREE'),
    isPlusTier: Boolean(dbConnInfo?.isPlusTier ?? planKey === 'PLUS'),
    isMultiTenant: dbConnInfo ? dbConnInfo.isMultiTenant !== false : digest?.tierInfo?.isMultiTenant !== false,
    shouldScopeByProjectId: dbConnInfo
      ? dbConnInfo.shouldScopeByProjectId !== false
      : digest?.tierInfo?.shouldScopeByProjectId !== false,
    databaseName:
      digest?.tierInfo?.databaseName ||
      extractDatabaseNameFromUriPure(effectiveConnStr) ||
      'rapider_free_cluster',
    connectionString: effectiveConnStr,
  };

  // Domain 1: Models + DataSchemas + AI Context + Database/AI Config
  const modelsNeedSync =
    step === 'models' ||
    (runAll &&
      (!prevManifest ||
        !prevDomains.modelsHash ||
        prevDomains.modelsHash !== digDomains.models?.hash ||
        !fs.existsSync(path.join(agentsDir, 'project-data-models.md')) ||
        !fs.existsSync(path.join(agentsDir, 'database-and-ai-config.md')) ||
        !fs.existsSync(path.join(targetDir, 'models/project-models.json'))));

  if (runAll || step === 'models') {
    if (!modelsNeedSync) {
      statsOut.skippedDomains.push('models');
    } else {
      statsOut.updatedDomains.push('models');
      const modelsFilter = JSON.stringify({
        fields: {
          id: true,
          name: true,
          title: true,
          dataTableName: true,
          basePath: true,
          description: true,
          domainName: true,
          domainKey: true,
          isStrict: true,
          titleFieldId: true,
          dataSourceId: true,
          jsonSchema: true,
          dataSchema: true,
          customDataSchemas: true,
        },
        include: [
          { relation: 'fields' },
          { relation: 'relations' },
          { relation: 'endpoints' },
        ],
      });
      const fallbackModelsFilter = JSON.stringify({
        fields: {
          id: true,
          name: true,
          title: true,
          dataTableName: true,
          basePath: true,
          description: true,
          domainName: true,
          domainKey: true,
        },
      });

      const [aiModelsContextMd, modelsRawPrimary, dataSchemasRaw, agentDefsRaw] =
        await Promise.all([
          safeCall(() => api.getText('/project-models/model-descriptions-for-ai-context'), null),
          safeCall(() => api.getJson(`/project-models?filter=${encodeURIComponent(modelsFilter)}`), null),
          safeCall(() => api.getJson('/data-schemas'), []),
          safeCall(() => api.getJson('/agent-definitions'), []),
        ]);

      const modelsRaw = Array.isArray(modelsRawPrimary)
        ? modelsRawPrimary
        : await safeCall(
            () => api.getJson(`/project-models?filter=${encodeURIComponent(fallbackModelsFilter)}`),
            []
          );

      const compactModel = (m) => {
        if (!m || typeof m !== 'object') return m;
        const rawFields = Array.isArray(m.fields)
          ? m.fields
          : Array.isArray(m.projectModelFields)
            ? m.projectModelFields
            : [];
        const rawRels = Array.isArray(m.relations)
          ? m.relations
          : Array.isArray(m.projectModelRelations)
            ? m.projectModelRelations
            : [];
        const rawEndpoints = Array.isArray(m.endpoints) ? m.endpoints : [];
        return {
          id: m.id,
          name: m.name,
          title: m.title || m.name,
          dataTableName: m.dataTableName || m.name,
          ...(m.basePath ? { basePath: m.basePath } : {}),
          ...(m.description ? { description: m.description } : {}),
          ...(m.domainName ? { domainName: m.domainName } : {}),
          ...(m.domainKey ? { domainKey: m.domainKey } : {}),
          ...(m.isStrict !== undefined ? { isStrict: Boolean(m.isStrict) } : {}),
          ...(m.titleFieldId ? { titleFieldId: m.titleFieldId } : {}),
          ...(m.dataSourceId ? { dataSourceId: m.dataSourceId } : {}),
          ...(m.jsonSchema ? { jsonSchema: m.jsonSchema } : {}),
          ...(m.dataSchema ? { dataSchema: m.dataSchema } : {}),
          ...(Array.isArray(m.customDataSchemas) && m.customDataSchemas.length > 0
            ? { customDataSchemas: m.customDataSchemas }
            : {}),
          fields: rawFields.map((f) => ({
            id: f.id,
            name: f.name || f.key,
            key: f.key || f.name,
            title: f.title,
            type: f.type,
            isArray: Boolean(f.isArray),
            ...(f.isRequired !== undefined ? { isRequired: Boolean(f.isRequired) } : {}),
            ...(f.defaultValue !== undefined ? { defaultValue: f.defaultValue } : {}),
            ...(f.enumValues ? { enumValues: f.enumValues } : {}),
            ...(f.description ? { description: f.description } : {}),
          })),
          relations: rawRels.map((r) => ({
            id: r.id,
            name: r.name || r.key,
            type: r.type,
            ...(r.sourceFieldKey || r.foreignKey ? { sourceFieldKey: r.sourceFieldKey || r.foreignKey } : {}),
            ...(r.targetFieldKey ? { targetFieldKey: r.targetFieldKey } : {}),
            ...(r.targetModelName || r.referencedModelId
              ? { targetModelName: r.targetModelName || r.referencedModelId }
              : {}),
            ...(r.description ? { description: r.description } : {}),
          })),
          ...(rawEndpoints.length > 0
            ? {
                endpoints: rawEndpoints.map((e) => ({
                  id: e.id,
                  name: e.name,
                  method: e.method,
                  path: e.path,
                })),
              }
            : {}),
        };
      };

      const modelsList = Array.isArray(modelsRaw)
        ? redactSensitiveFields(modelsRaw.map(compactModel))
        : [];
      statsOut.modelsCount = modelsList.length;

      const finalModelsMd =
        typeof aiModelsContextMd === 'string' && aiModelsContextMd.trim().length > 0
          ? normalizeLf(aiModelsContextMd)
          : buildProjectModelsContextMarkdownPure(modelsList);

      tracker.writeFileIfChanged(path.join(agentsDir, 'project-data-models.md'), finalModelsMd);

      const dataManagerGuideMd = buildProjectDataManagerGuideMarkdownPure({
        projectId,
        workspaceName,
        models: modelsList,
      });
      tracker.writeFileIfChanged(path.join(agentsDir, 'project-data-manager-guide.md'), dataManagerGuideMd);

      const modelsJsonDir = path.join(targetDir, 'models');
      fs.mkdirSync(modelsJsonDir, { recursive: true });
      tracker.writeFileIfChanged(
        path.join(modelsJsonDir, 'project-models.json'),
        normalizeLf(JSON.stringify(modelsList, null, 2))
      );

      const activeModelFiles = new Set(['project-models.json']);
      for (const m of modelsList) {
        const tableKey = sanitizePathSegment(m.dataTableName || m.name || m.id || 'model', 'model');
        const fname = `${tableKey}.model.json`;
        activeModelFiles.add(fname);
        tracker.writeFileIfChanged(
          path.join(modelsJsonDir, fname),
          normalizeLf(JSON.stringify(m, null, 2))
        );
      }
      if (fs.existsSync(modelsJsonDir)) {
        for (const existingName of fs.readdirSync(modelsJsonDir)) {
          if (existingName.endsWith('.model.json') && !activeModelFiles.has(existingName)) {
            tracker.deleteFileIfExists(path.join(modelsJsonDir, existingName));
          }
        }
      }

      const schemasDir = path.join(targetDir, 'schemas');
      fs.mkdirSync(schemasDir, { recursive: true });
      tracker.writeFileIfChanged(
        path.join(schemasDir, 'data-schemas.json'),
        normalizeLf(JSON.stringify(redactSensitiveFields(Array.isArray(dataSchemasRaw) ? dataSchemasRaw : []), null, 2))
      );

      tracker.writeFileIfChanged(
        path.join(agentsDir, 'database-and-ai-config.md'),
        buildDatabaseAndAiConfigMarkdownPure({
          projectId,
          workspaceName,
          planKey,
          isProOrAbove,
          dbIsolation: dbTopology,
          projectMeta,
          agentDefinitions: redactSensitiveFields(agentDefsRaw || []),
        })
      );
    }
  }

  // Domain 2: DataSources & MCP Tools (per-DataSource incremental tool fetch!)
  let prevDsItems = (prevManifest && prevManifest.dataSourceItems) || {};
  const dsNeedSync =
    step === 'datasources' ||
    (runAll &&
      (!prevManifest ||
        !prevDomains.datasourcesHash ||
        prevDomains.datasourcesHash !== digDomains.datasources?.hash ||
        !fs.existsSync(path.join(agentsDir, 'workspace-datasources-and-integrations.md')) ||
        !fs.existsSync(path.join(targetDir, 'mcp/datasources-and-tools.json'))));

  if (runAll || step === 'datasources') {
    if (!dsNeedSync) {
      statsOut.skippedDomains.push('datasources');
    } else {
      statsOut.updatedDomains.push('datasources');
      let cachedToolsById = {};
      const mcpJsonPath = path.join(targetDir, 'mcp/datasources-and-tools.json');
      if (fs.existsSync(mcpJsonPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(mcpJsonPath, 'utf8'));
          if (parsed && parsed.toolsByDataSourceId && typeof parsed.toolsByDataSourceId === 'object') {
            cachedToolsById = parsed.toolsByDataSourceId;
          }
        } catch (_) {}
      }

      const [dataSourcesRaw, nangoConnsRaw, providersRaw, capDefsRaw, dsSettingsRaw] = await Promise.all([
        safeCall(() => api.getJson('/data-sources'), []),
        safeCall(() => api.getJson('/nango/connections'), []),
        safeCall(() => api.getJson('/integration-providers'), []),
        safeCall(() => api.getJson('/capability-definitions'), []),
        safeCall(() => api.getJson('/project-settings'), []),
      ]);

      const dataSourcesList = Array.isArray(dataSourcesRaw)
        ? redactSensitiveFields(dataSourcesRaw)
        : [];
      statsOut.dataSourcesCount = dataSourcesList.length;

      const toolsByDataSourceId = {};
      const nextDsItems = {};
      await runWithConcurrency(dataSourcesList, 5, async (ds) => {
        if (!ds || !ds.id) return;
        const dsUpdated = ds.updatedDate ? new Date(ds.updatedDate).toISOString() : '';
        nextDsItems[ds.id] = dsUpdated;
        const prevUpdated = prevDsItems[ds.id];
        if (
          prevUpdated !== undefined &&
          prevUpdated === dsUpdated &&
          dsUpdated !== '' &&
          cachedToolsById[ds.id]
        ) {
          toolsByDataSourceId[ds.id] = cachedToolsById[ds.id];
          return;
        }
        const toolInfo = await safeCall(
          () => api.getJson(`/data-sources/${encodeURIComponent(ds.id)}/tools`),
          null
        );
        if (toolInfo) {
          toolsByDataSourceId[ds.id] = redactSensitiveFields(toolInfo);
        }
      });
      prevDsItems = nextDsItems;

      const mcpAutoApproveSettings = (Array.isArray(dsSettingsRaw) ? dsSettingsRaw : [])
        .filter((s) => s && typeof s.key === 'string' && s.key.startsWith('agentRuntime.mcp.autoApprove'))
        .map((s) => ({ key: s.key, value: s.value }));

      let dsGuideMd = buildWorkspaceDatasourcesGuideMarkdownPure({
        projectId,
        workspaceName,
        dataSources: dataSourcesList,
        toolsByDataSourceId,
        nangoConnections: redactSensitiveFields(nangoConnsRaw || []),
        integrationProviders: redactSensitiveFields(providersRaw || []),
        capabilityDefinitions: redactSensitiveFields(capDefsRaw || []),
      });
      if (mcpAutoApproveSettings.length > 0) {
        const policyLines = mcpAutoApproveSettings
          .map((s) => `- \`${s.key}\`: \`${JSON.stringify(s.value)}\``)
          .join('\n');
        dsGuideMd = normalizeLf(`${dsGuideMd}\n---\n\n## 5. Workspace MCP Auto-Approval Policy\n\n${policyLines}\n`);
      }

      tracker.writeFileIfChanged(
        path.join(agentsDir, 'workspace-datasources-and-integrations.md'),
        dsGuideMd
      );

      fs.mkdirSync(path.join(targetDir, 'mcp'), { recursive: true });
      tracker.writeFileIfChanged(
        mcpJsonPath,
        normalizeLf(JSON.stringify({ dataSources: dataSourcesList, toolsByDataSourceId }, null, 2))
      );
    }
  }

  // Domain 3: Incremental Notebooks & Documents Sync (`_notebooks/`)
  let nextNotebooksState = prevManifest?.notebooks || null;
  const notebooksNeedSync =
    step === 'notebooks' ||
    (runAll &&
      (!prevManifest ||
        !prevDomains.notebooksHash ||
        prevDomains.notebooksHash !== digDomains.notebooks?.hash ||
        !fs.existsSync(path.join(targetDir, '_notebooks/INDEX.md'))));

  if (runAll || step === 'notebooks') {
    if (!notebooksNeedSync) {
      statsOut.skippedDomains.push('notebooks');
    } else {
      statsOut.updatedDomains.push('notebooks');
      const nbStats = await syncWorkspaceNotebooksDiffToRepo(targetDir, projectId, api, {
        prevNotebooksState: prevManifest?.notebooks || null,
        digestNotebooks: digDomains.notebooks || null,
        diff: tracker,
      });
      statsOut.notebooksSpacesCount = nbStats.spacesCount;
      statsOut.notebooksPagesCount = nbStats.pagesCount + nbStats.legacyDocumentsCount;
      statsOut.downloadedNotebookPages = nbStats.downloadedPagesCount;
      statsOut.reusedNotebookPages = nbStats.reusedPagesCount;
      nextNotebooksState = nbStats.nextNotebooksState;
    }
  }

  // Domain 4: Project Settings & Environment Variables (`dev.env`, `stage.env`, `prod.env`, `.agents/project-settings.json`)
  const envsNeedSync =
    step === 'envs' ||
    (runAll &&
      (!prevManifest ||
        !prevDomains.settingsAndEnvsHash ||
        prevDomains.settingsAndEnvsHash !== digDomains.settingsAndEnvs?.hash ||
        !fs.existsSync(path.join(targetDir, 'dev.env')) ||
        !fs.existsSync(path.join(agentsDir, 'project-settings.json'))));

  if (runAll || step === 'envs') {
    if (!envsNeedSync) {
      statsOut.skippedDomains.push('settingsAndEnvs');
    } else {
      statsOut.updatedDomains.push('settingsAndEnvs');
      const [settingsRaw, envVarsRaw] = await Promise.all([
        safeCall(() => api.getJson('/project-settings'), []),
        safeCall(() => api.getJson('/environment-variables'), []),
      ]);

      const projectSettings = Array.isArray(settingsRaw) ? settingsRaw : [];
      const environmentVariables = Array.isArray(envVarsRaw) ? envVarsRaw : [];
      statsOut.projectSettingsCount = projectSettings.length;
      statsOut.environmentVariablesCount = environmentVariables.length;

      const envFiles = buildWorkspaceEnvFilesPure({
        projectSettings,
        environmentVariables,
      });

      for (const [fileName, content] of Object.entries(envFiles)) {
        tracker.writeFileIfChanged(path.join(targetDir, fileName), content);
      }

      const maskedSettings = projectSettings
        .filter((s) => s && !s.isDeleted && s.key)
        .map((s) => ({
          id: s.id,
          key: s.key,
          type: s.type || null,
          value: maskSensitiveEnvValuePure(s.key, s.value, Boolean(s.isSensitive)),
          isSensitive: Boolean(s.isSensitive),
        }));
      tracker.writeFileIfChanged(
        path.join(agentsDir, 'project-settings.json'),
        normalizeLf(JSON.stringify(redactSensitiveFields(maskedSettings), null, 2))
      );
    }
  }

  // Domain 5: Workspace Metadata & Templates (`.agents/workspace-metadata.json`, `templates/*.json`)
  const metadataNeedSync =
    step === 'metadata' ||
    (runAll &&
      (!prevManifest ||
        !prevDomains.metadataHash ||
        prevDomains.metadataHash !== digDomains.metadata?.hash ||
        !fs.existsSync(path.join(agentsDir, 'workspace-metadata.json'))));

  if (runAll || step === 'metadata') {
    if (!metadataNeedSync) {
      statsOut.skippedDomains.push('metadata');
    } else {
      statsOut.updatedDomains.push('metadata');
      const [defsRaw, agentDefsRaw, workflowsRaw, sowRaw, msgTemplatesRaw, tplDefsRaw] =
        await Promise.all([
          safeCall(() => api.getJson('/definitions'), []),
          safeCall(() => api.getJson('/agent-definitions'), []),
          safeCall(() => api.getJson('/workflows'), []),
          safeCall(() => api.getJson('/scope-of-works'), []),
          safeCall(() => api.getJson('/message-templates'), []),
          safeCall(() => api.getJson('/template-definitions'), []),
        ]);

      const cleanDefs = redactSensitiveFields(Array.isArray(defsRaw) ? defsRaw : []);
      const cleanAgents = redactSensitiveFields(Array.isArray(agentDefsRaw) ? agentDefsRaw : []);
      const cleanWorkflows = redactSensitiveFields(Array.isArray(workflowsRaw) ? workflowsRaw : []);
      const cleanSows = redactSensitiveFields(Array.isArray(sowRaw) ? sowRaw : []);

      const metadataPayload = {
        projectId,
        workspaceName,
        planKey,
        isProOrAbove,
        frontendFramework: projectMeta?.frontendFramework || null,
        backendFramework: projectMeta?.backendFramework || null,
        structureType: projectMeta?.structureType || null,
        ragPipelineVersion: projectMeta?.ragPipelineVersion || 'v1',
        definitions: cleanDefs.map((d) => ({
          id: d.id,
          type: d.type,
          key: d.key,
          name: d.name,
        })),
        agentDefinitions: cleanAgents.map((a) => ({
          id: a.id,
          key: a.key,
          name: a.name,
          model: a.model || a.defaultModel || null,
        })),
        workflows: cleanWorkflows.map((w) => ({
          id: w.id,
          key: w.key,
          name: w.name,
          status: w.status || null,
        })),
        scopeOfWorks: cleanSows.map((s) => ({
          id: s.id,
          title: s.title || s.name || null,
          status: s.status || null,
        })),
      };
      tracker.writeFileIfChanged(
        path.join(agentsDir, 'workspace-metadata.json'),
        normalizeLf(JSON.stringify(metadataPayload, null, 2))
      );

      fs.mkdirSync(path.join(targetDir, 'templates'), { recursive: true });
      tracker.writeFileIfChanged(
        path.join(targetDir, 'templates/message-templates.json'),
        normalizeLf(JSON.stringify(redactSensitiveFields(msgTemplatesRaw || []), null, 2))
      );
      tracker.writeFileIfChanged(
        path.join(targetDir, 'templates/template-definitions.json'),
        normalizeLf(JSON.stringify(redactSensitiveFields(tplDefsRaw || []), null, 2))
      );
    }
  }

  // Update `AGENTS.md` and `WORKSPACE_CONTEXT.md` deterministically via diff tracker
  const repoAgentsPath = path.join(targetDir, 'AGENTS.md');
  const existingAgentsMd = fs.existsSync(repoAgentsPath)
    ? fs.readFileSync(repoAgentsPath, 'utf8')
    : '';
  tracker.writeFileIfChanged(
    repoAgentsPath,
    upsertWorkspaceAgentsMarkdownPure(existingAgentsMd, {
      projectId,
      workspaceName,
    })
  );

  tracker.writeFileIfChanged(
    path.join(targetDir, 'WORKSPACE_CONTEXT.md'),
    normalizeLf(
      [
        `# Workspace Context Snapshot — ${workspaceName}`,
        ``,
        `- **Workspace Name:** ${workspaceName}`,
        `- **Project ID:** \`${projectId}\``,
        `- **Package Tier:** \`${planKey}\` (Pro+ Git Sync: \`${isProOrAbove}\`)`,
        ``,
        `## Canonical Prepared Context Files`,
        `- [\`.agents/project-data-models.md\`](./.agents/project-data-models.md) — All Workspace entities, fields, and relations (${statsOut.modelsCount} model(s)).`,
        `- [\`.agents/project-data-manager-guide.md\`](./.agents/project-data-manager-guide.md) — Complete \`/project-data-manager/{dataTableName}\` CRUD & query guide.`,
        `- [\`.agents/database-and-ai-config.md\`](./.agents/database-and-ai-config.md) — Database isolation topology (${dbTopology.databaseName}) & AI configuration.`,
        `- [\`.agents/workspace-datasources-and-integrations.md\`](./.agents/workspace-datasources-and-integrations.md) — Configured DataSources, connected OAuth apps (Jira/Slack/etc.), MCP servers & OpenAPI tools (${statsOut.dataSourcesCount} connector(s)).`,
        `- [\`.agents/workspace-metadata.json\`](./.agents/workspace-metadata.json) & [\`_notebooks/INDEX.md\`](./_notebooks/INDEX.md) — Workspace metadata and Notebooks (${statsOut.notebooksPagesCount} page(s)).`,
        `- \`dev.env\`, \`stage.env\`, \`prod.env\` & [\`.agents/project-settings.json\`](./.agents/project-settings.json) — Masked Workspace Project Settings (${statsOut.projectSettingsCount}) + per-environment Variables (${statsOut.environmentVariablesCount}).`,
      ].join('\n')
    )
  );

  // Only update `.agents/sync-manifest.json` when files actually changed or manifest didn't exist yet!
  if (!prevManifest || tracker.changedCount > 0) {
    const nextManifest = {
      version: SYNC_MANIFEST_VERSION,
      projectId,
      planKey,
      isProOrAbove,
      domains: {
        modelsHash: digDomains.models?.hash || prevDomains.modelsHash || null,
        datasourcesHash: digDomains.datasources?.hash || prevDomains.datasourcesHash || null,
        settingsAndEnvsHash:
          digDomains.settingsAndEnvs?.hash || prevDomains.settingsAndEnvsHash || null,
        metadataHash: digDomains.metadata?.hash || prevDomains.metadataHash || null,
        notebooksHash: digDomains.notebooks?.hash || prevDomains.notebooksHash || null,
      },
      dataSourceItems: prevDsItems,
      notebooks: nextNotebooksState,
      counts: {
        modelsCount: statsOut.modelsCount,
        dataSourcesCount: statsOut.dataSourcesCount,
        notebooksSpacesCount: statsOut.notebooksSpacesCount,
        notebooksPagesCount: statsOut.notebooksPagesCount,
        projectSettingsCount: statsOut.projectSettingsCount,
        environmentVariablesCount: statsOut.environmentVariablesCount,
      },
    };
    tracker.writeFileIfChanged(
      manifestPath,
      normalizeLf(JSON.stringify(nextManifest, null, 2))
    );
  }

  return {
    ...statsOut,
    diffStats: tracker.summary(),
    runtimeConnection: dbTopology.connectionString ? dbTopology : null,
  };
}

/**
 * Full deterministic pre-task Workspace repository preparation orchestrator.
 */
async function prepareWorkspaceRepository({
  projectId,
  workItem = null,
  workspaceBootstrap = null,
  targetBranch: explicitBranch = null,
  workspacesRoot = DEFAULT_WORKSPACES_ROOT,
  codeGenReposRoot = process.env.RAPIDER_CODEGEN_REPOS_DIR || null,
  githubOwner: explicitGithubOwner = '',
  offline = false,
  parkAfterCommit = false,
  pushPreparedCommit = true,
  step = 'all',
  customApiClient = null,
  customRemoteRepoCreator = null,
}) {
  if (!projectId) {
    throw new Error('prepareWorkspaceRepository requires projectId.');
  }

  const safeId = sanitizeFolderSegment(projectId);
  const resolvedBranch = sanitizeGitBranchName(
    explicitBranch || extractTaskTargetBranch(workItem)
  );

  let api = customApiClient;
  if (!api && !offline) {
    const { token: baseToken, creds } = await authenticateBase();
    const projectToken = await switchActiveProject(creds, baseToken, safeId, {
      workItemId: workItem?.id || '',
    });
    api = createDefaultApiClient({ backendUrl: creds.backendUrl, projectToken });
  }

  let workspaceName =
    (workspaceBootstrap && workspaceBootstrap.workspaceName) || safeId;
  let workspaceKey =
    (workspaceBootstrap && workspaceBootstrap.workspaceKey) || '';
  let repoName =
    (workspaceBootstrap && workspaceBootstrap.remoteRepoName) || null;
  let remoteUrl = null;
  let createdGitInfo = false;
  let projectMeta = null;
  let digest = null;

  const hasExplicitBootstrapTier = Boolean(
    workspaceBootstrap &&
      (workspaceBootstrap.planKey ||
        workspaceBootstrap.tier ||
        workspaceBootstrap.isProOrAbove !== undefined)
  );
  let planKey =
    offline && !hasExplicitBootstrapTier
      ? 'PRO'
      : resolveWorkspacePackageLabelPure(null, workspaceBootstrap);
  let isProOrAbove =
    offline && !hasExplicitBootstrapTier
      ? true
      : isProOrAboveWorkspacePure(null, workspaceBootstrap);

  if (api && !offline) {
    digest = await fetchWorkspaceContextDigest(safeId, api, {
      includeRuntimeConnection: true,
    });
    if (digest?.workspaceName) workspaceName = String(digest.workspaceName);
    if (digest?.workspaceKey) workspaceKey = String(digest.workspaceKey);
    if (digest?.projectMeta) projectMeta = digest.projectMeta;

    if (!projectMeta) {
      const projectsRaw = await safeCall(() => api.getJson('/projects'), []);
      projectMeta = Array.isArray(projectsRaw)
        ? projectsRaw.find((p) => p && p.id === safeId)
        : projectsRaw && projectsRaw.id === safeId
          ? projectsRaw
          : null;
    }

    if (projectMeta) {
      if (projectMeta.name) workspaceName = String(projectMeta.name);
      if (projectMeta.key) workspaceKey = String(projectMeta.key);
      const hasExplicitPlan = Boolean(
        projectMeta.planKey ||
          projectMeta.tier ||
          workspaceBootstrap?.planKey ||
          workspaceBootstrap?.tier ||
          workspaceBootstrap?.isProOrAbove !== undefined
      );
      if (hasExplicitPlan) {
        planKey = resolveWorkspacePackageLabelPure(projectMeta, workspaceBootstrap);
        isProOrAbove = isProOrAboveWorkspacePure(projectMeta, workspaceBootstrap);
      } else if (customRemoteRepoCreator) {
        planKey = 'PRO';
        isProOrAbove = true;
      } else if (digest?.tierInfo) {
        planKey = digest.tierInfo.planKey || planKey;
        isProOrAbove = Boolean(digest.tierInfo.isProOrAbove);
      }
    } else if (digest?.tierInfo) {
      planKey = digest.tierInfo.planKey || planKey;
      isProOrAbove = Boolean(digest.tierInfo.isProOrAbove);
    }

    let gitInfoObj = null;
    const gitInfoRaw = await safeCall(() => api.getJson('/git-infos'), null);
    gitInfoObj = Array.isArray(gitInfoRaw) ? gitInfoRaw[0] : gitInfoRaw;
    if (!gitInfoObj && digest?.gitInfo?.exists) {
      gitInfoObj = digest.gitInfo;
    }

    // Ensure GitInfo ONLY for PRO / ULTRA / ENTERPRISE workspaces — never for FREE or PLUS!
    if ((!gitInfoObj || !gitInfoObj.repoName) && isProOrAbove && typeof api.postJson === 'function') {
      const ensured = await safeCall(() => api.postJson('/git-infos/ensure', {}), null);
      if (ensured && ensured.repoName) {
        gitInfoObj = ensured;
        createdGitInfo = Boolean(ensured.createdGitInfo);
      }
    }

    if (gitInfoObj && gitInfoObj.repoName) {
      repoName = String(gitInfoObj.repoName);
      if (gitInfoObj.remoteUrl || gitInfoObj.sshUrl || gitInfoObj.htmlUrl) {
        remoteUrl = gitInfoObj.remoteUrl || gitInfoObj.sshUrl || gitInfoObj.htmlUrl;
      }
    } else if (isProOrAbove) {
      repoName = calculateExpectedWorkspaceRepoName(
        projectMeta || { key: workspaceKey, name: workspaceName },
        safeId
      );
    }
  } else if (!repoName && isProOrAbove) {
    repoName = calculateExpectedWorkspaceRepoName(
      { key: workspaceKey, name: workspaceName },
      safeId
    );
  }

  const hasConfiguredGitRepo = Boolean(repoName || remoteUrl);

  // Step 1: Clone/pull physical repo ONLY when eligible; skip null/empty repos for < PRO!
  const gitPrep = preparePhysicalGitRepo({
    projectId: safeId,
    workspaceName,
    workspaceKey,
    repoName,
    remoteUrl,
    hasConfiguredGitRepo,
    isProOrAbove,
    githubOwner:
      explicitGithubOwner ||
      (workspaceBootstrap && workspaceBootstrap.githubOwner) ||
      '',
    allowEnvFileOwnerFallback: !customApiClient,
    targetBranch: resolvedBranch,
    workspacesRoot,
    codeGenReposRoot,
    offline,
    customRemoteRepoCreator,
  });

  const isGitRepo = !gitPrep.skippedGit && Boolean(gitPrep.repoDir);
  const contextDir = isGitRepo
    ? gitPrep.repoDir
    : path.join(workspacesRoot, '.ephemeral-context', safeId);
  fs.mkdirSync(contextDir, { recursive: true });

  const summary = {
    projectId: safeId,
    workspaceName,
    planKey,
    isProOrAbove,
    isGitRepo,
    gitCloneSkipped: Boolean(gitPrep.skippedGit || gitPrep.skippedEmptyClone),
    skipReason: gitPrep.skipReason || null,
    repoName: gitPrep.repoName || null,
    repoDir: gitPrep.repoDir || null,
    contextDir,
    branch: gitPrep.branch,
    existedOnDisk: Boolean(gitPrep.existedOnDisk),
    createdGitInfo,
    createdLocalRepo: Boolean(gitPrep.createdLocalRepo),
    createdRemoteRepo: Boolean(gitPrep.createdRemoteRepo),
    pulledFromRemote: Boolean(gitPrep.pulledFromRemote),
    pushedToRemote: false,
    modelsCount: 0,
    dataSourcesCount: 0,
    notebooksSpacesCount: 0,
    notebooksPagesCount: 0,
    projectSettingsCount: 0,
    environmentVariablesCount: 0,
    downloadedNotebookPages: 0,
    reusedNotebookPages: 0,
    updatedDomains: [],
    skippedDomains: [],
    diffStats: null,
    runtimeConnection: null,
    committed: false,
    headSha: null,
  };

  if (offline || !api || step === 'git') {
    if (isGitRepo) {
      summary.headSha = git(gitPrep.repoDir, ['rev-parse', 'HEAD']);
      if (parkAfterCommit) {
        git(gitPrep.repoDir, ['checkout', '-f', 'idle']);
        git(gitPrep.repoDir, ['clean', '-fd']);
      }
    }
    return summary;
  }

  // Steps 2–6: Incremental Diff Sync across all domains
  const syncRes = await syncWorkspaceContextDiffToRepo({
    targetDir: contextDir,
    projectId: safeId,
    workspaceName,
    planKey,
    isProOrAbove,
    projectMeta,
    api,
    digest,
    step,
  });

  Object.assign(summary, {
    modelsCount: syncRes.modelsCount,
    dataSourcesCount: syncRes.dataSourcesCount,
    notebooksSpacesCount: syncRes.notebooksSpacesCount,
    notebooksPagesCount: syncRes.notebooksPagesCount,
    projectSettingsCount: syncRes.projectSettingsCount,
    environmentVariablesCount: syncRes.environmentVariablesCount,
    downloadedNotebookPages: syncRes.downloadedNotebookPages,
    reusedNotebookPages: syncRes.reusedNotebookPages,
    updatedDomains: syncRes.updatedDomains,
    skippedDomains: syncRes.skippedDomains,
    diffStats: syncRes.diffStats,
    runtimeConnection: syncRes.runtimeConnection,
  });

  if (!isGitRepo) {
    return summary;
  }

  // Step 7: Commit diff onto `targetBranch` only when changes exist
  const commitRes = commitPreparedWorkspaceFiles(
    gitPrep.repoDir,
    gitPrep.branch,
    safeId,
    syncRes.diffStats
  );
  summary.committed = commitRes.committed;
  summary.headSha = commitRes.headSha;

  // Step 8: Push `main` / `targetBranch` to `origin` whenever online and remote is behind
  if (!offline && gitPrep.hasOrigin && pushPreparedCommit) {
    const gitEnv = buildNonInteractiveGitEnv();
    if (
      gitPrep.branch !== 'main' &&
      refExists(gitPrep.repoDir, 'refs/heads/main') &&
      !refExists(gitPrep.repoDir, 'refs/remotes/origin/main')
    ) {
      spawnSync('git', ['push', '-u', 'origin', 'main'], {
        cwd: gitPrep.repoDir,
        encoding: 'utf8',
        timeout: 60000,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }

    const remoteBranchRef = `refs/remotes/origin/${gitPrep.branch}`;
    let remoteSha = null;
    if (refExists(gitPrep.repoDir, remoteBranchRef)) {
      try {
        remoteSha = git(gitPrep.repoDir, ['rev-parse', remoteBranchRef]);
      } catch (_) {}
    }

    if (!remoteSha || remoteSha !== commitRes.headSha) {
      const pushRes = spawnSync('git', ['push', '-u', 'origin', gitPrep.branch], {
        cwd: gitPrep.repoDir,
        encoding: 'utf8',
        timeout: 60000,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      summary.pushedToRemote = pushRes.status === 0;
    }
  }

  if (parkAfterCommit) {
    git(gitPrep.repoDir, ['checkout', '-f', 'idle']);
    git(gitPrep.repoDir, ['clean', '-fd']);
  }

  return summary;
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI Entrypoint
// ─────────────────────────────────────────────────────────────────────────────

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (name, fallback = null) => {
    const prefix = `--${name}=`;
    const hit = args.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : fallback;
  };
  const hasFlag = (name) => args.includes(`--${name}`);

  (async () => {
    const projectId = getArg('project') || getArg('workspace');
    if (!projectId) {
      console.error(
        'Usage: node scripts/prepare-workspace-repo.js --project=<projectId> [--branch=main] [--step=all|git|models|datasources|notebooks|envs] [--park]'
      );
      process.exit(1);
    }

    const branch = getArg('branch', 'main');
    const step = getArg('step', 'all');
    const offline = hasFlag('offline');
    const parkAfterCommit = hasFlag('park');

    const res = await prepareWorkspaceRepository({
      projectId,
      targetBranch: branch,
      step,
      offline,
      parkAfterCommit,
    });

    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
  })().catch((err) => {
    console.error(`[PrepareWorkspaceRepo] Fatal error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  MANAGED_AGENTS_BLOCK_START,
  MANAGED_AGENTS_BLOCK_END,
  MANAGED_COMMIT_PATHS,
  resolveWorkspacePackageLabelPure,
  isProOrAboveWorkspacePure,
  maskSensitiveEnvValuePure,
  extractTaskTargetBranch,
  sanitizeGitBranchName,
  calculateExpectedWorkspaceRepoName,
  calculateFallbackRepoName,
  preparePhysicalGitRepo,
  buildProjectModelsContextMarkdownPure,
  buildProjectDataManagerGuideMarkdownPure,
  buildWorkspaceDatasourcesGuideMarkdownPure,
  buildDatabaseAndAiConfigMarkdownPure,
  computeNotebookTreeEntriesPure,
  formatNotebookPageMarkdownPure,
  buildWorkspaceEnvFilesPure,
  upsertWorkspaceAgentsMarkdownPure,
  fetchWorkspaceContextDigest,
  syncWorkspaceNotebooksDiffToRepo,
  syncWorkspaceContextDiffToRepo,
  commitPreparedWorkspaceFiles,
  prepareWorkspaceRepository,
};
