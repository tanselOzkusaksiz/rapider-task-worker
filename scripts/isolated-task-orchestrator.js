#!/usr/bin/env node

/**
 * isolated-task-orchestrator.js
 *
 * Cross-platform (macOS local + Ubuntu Linux server) Isolated Multi-Repo Task
 * Orchestrator Daemon for Rapider.
 *
 * Architecture:
 *   1. Dynamic `1..maxConcurrent` Async Worker Pool synchronized live via Rapider
 *      MongoDB (`POST /admin/task-orchestrator/worker/heartbeat` & `/worker/claim`).
 *      Admins can adjust `MAX_CONCURRENT` (`1`, `5`, `12`, `30`, ...) or toggle
 *      `Pause` / `Hard Pause` / `Kill Task` live from the Management UI or CLI
 *      with zero daemon restarts.
 *   2. Non-Destructive Repo Staging: Master repos (`WORKSPACES/*`, `APPS/*`,
 *      `_repo-cache/*`) remain permanently on disk parked on their orphan `idle`
 *      branch. Each task receives a dedicated `_sandboxes/task-<id>/` with
 *      single-commit `ORCH_BASELINE` repos and 4-layer `AGENTS.md` + Skills + Hooks.
 *   3. OS-Level Blindness + Scoped Loopback Proxy: Runs `agy` inside `/usr/bin/sandbox-exec`
 *      (macOS) or `bwrap` (Ubuntu) with zero `.env` or tokens, communicating only
 *      via an ephemeral `X-Task-Nonce` on `127.0.0.1`.
 *   4. Private S3 Log & Patch Archival: Uploads `.log`, `.jsonl` (`stream-json`),
 *      and git `.patch` bundles privately (`isPublic = false`) via Rapider's
 *      `s3-file.service.ts` endpoint (`/admin/task-orchestrator/worker/runs/{runId}/logs`).
 *
 * Usage:
 *   node scripts/isolated-task-orchestrator.js                   # Continuous daemon
 *   node scripts/isolated-task-orchestrator.js --once            # Drain one claim batch & exit
 *   node scripts/isolated-task-orchestrator.js --max-concurrent=5
 *   node scripts/isolated-task-orchestrator.js --project=<id>    # Scope worker to 1 Workspace
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  authenticateBase,
  switchActiveProject,
  fetchWithRetry,
} = require('./rapider-api-auth');
const {
  validateTaskSecurity,
  evaluateWorkspaceRelevanceHeuristic,
  validatePublicReplyConfidentiality,
  DEFAULT_SCOPE_REJECTION_REPLY,
} = require('./security-and-scope-guardrail');
const { parkAllWorkspaceRepos } = require('./manage-workspace-repos');
const { ScopedTaskProxyServer } = require('./scoped-task-proxy');
const { stageTaskSandbox } = require('./stage-task-sandbox');
const {
  DEFAULT_TASK_WORKER_MODEL,
  sanitizeModelId,
  readConfiguredTaskWorkerModel,
  runInOsSandbox,
} = require('./sandbox-runner');
const { harvestSandboxResults } = require('./harvest-repo-changes');
const { uploadTaskArtifacts } = require('./upload-task-artifacts');
const { recordTaskExecution } = require('./task-execution-logger');

const WORKER_ROOT = path.resolve(__dirname, '..');
const DEFAULT_SANDBOXES_ROOT = path.resolve(WORKER_ROOT, '_sandboxes');

function getArg(args, name, fallback = null) {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

function hasFlag(args, name) {
  return args.includes(`--${name}`);
}

class IsolatedTaskOrchestrator {
  constructor(options = {}) {
    this.workerId =
      options.workerId ||
      process.env.ORCHESTRATOR_WORKER_ID ||
      `${os.hostname()}-${process.platform}-${process.pid}`;
    this.sandboxesRoot = options.sandboxesRoot || DEFAULT_SANDBOXES_ROOT;
    this.workspacesRoot = options.workspacesRoot;
    this.appsCloneRoot = options.appsCloneRoot;
    this.bareCacheRoot = options.bareCacheRoot;
    this.projectFilter = options.projectFilter || null;
    this.once = Boolean(options.once);
    this.offline = Boolean(options.offline);
    this.taskTimeoutMs =
      Number(options.taskTimeoutMs || process.env.TASK_TIMEOUT_MS) ||
      25 * 60 * 1000;
    this.pushRemoteBranches =
      options.pushRemoteBranches !== undefined
        ? Boolean(options.pushRemoteBranches)
        : process.env.PUSH_TASK_BRANCHES !== undefined
          ? process.env.PUSH_TASK_BRANCHES === 'true'
          : !this.offline && !options.customAdminApiHandler;
    this.customCommandSpec = options.customCommandSpec || null;
    this.promptText = options.promptText || null;

    this.maxConcurrent =
      Number(options.initialMaxConcurrent || process.env.MAX_CONCURRENT) || 5;
    this.maxClaimLimit =
      Number(options.maxClaimLimit || process.env.MAX_CLAIM_LIMIT) || 0;
    this.pollIntervalSeconds =
      Number(options.pollIntervalSeconds || process.env.POLL_INTERVAL_SECONDS) || 10;
    this.heartbeatIntervalMs =
      Number(options.heartbeatIntervalMs || process.env.HEARTBEAT_INTERVAL_MS) || 15000;
    this.progressIntervalMs =
      Number(options.progressIntervalMs || process.env.PROGRESS_INTERVAL_MS) || 60000;
    this.workerLabels = Array.isArray(options.workerLabels)
      ? options.workerLabels
      : process.env.ORCHESTRATOR_WORKER_LABELS
        ? String(process.env.ORCHESTRATOR_WORKER_LABELS)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [
            process.platform,
            process.platform === 'darwin' ? 'macos' : 'linux',
            'agy',
            'node',
            'handlebars',
          ];
    this.sandboxRetentionCount =
      Number(options.sandboxRetentionCount || process.env.SANDBOX_RETENTION_COUNT) || 20;
    this.defaultModel =
      sanitizeModelId(options.initialModel) || readConfiguredTaskWorkerModel();
    this.syncStartupModel = Boolean(
      options.syncStartupModel && sanitizeModelId(options.initialModel)
    );

    this.paused = false;
    this.hardPaused = false;
    this.stopping = false;
    this.startedAt = new Date().toISOString();

    // Active executions keyed by workItemId -> { runId, workItem, killFn, promise }
    this.activeRuns = new Map();
    this.pendingAckSignalIds = new Set();
    this.proxyServer = new ScopedTaskProxyServer({
      customUpstreamFetch: options.customProxyUpstreamFetch || null,
    });
    this.customApiHandler = options.customAdminApiHandler || null;
  }

  async adminApi(method, endpointPath, body = undefined) {
    if (this.customApiHandler) {
      return this.customApiHandler(method, endpointPath, body);
    }
    const { token, creds } = await authenticateBase();
    const res = await fetchWithRetry(`${creds.backendUrl}${endpointPath}`, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(
        data?.error?.message || data?.message || `Admin API ${method} ${endpointPath} failed (HTTP ${res.status})`
      );
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async adminApiReliable(method, endpointPath, body = undefined, maxAttempts = 6) {
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.adminApi(method, endpointPath, body);
      } catch (err) {
        lastErr = err;
        if (this.customApiHandler || attempt >= maxAttempts) {
          break;
        }
        const delayMs = Math.min(10000, 2000 * attempt);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    throw lastErr;
  }

  async fetchWorkItemEvents(projectId, workItemId, scopedProjectToken = '') {
    if (this.customApiHandler || this.offline) return [];
    try {
      const { token: baseToken, creds } = await authenticateBase();
      const projectToken = await switchActiveProject(creds, baseToken, projectId, {
        workItemId,
        scopedProjectToken,
      });
      const filter = JSON.stringify({
        where: { workItemId },
        order: ['sequence ASC', 'createdDate ASC'],
      });
      const res = await fetchWithRetry(
        `${creds.backendUrl}/work-item-events?filter=${encodeURIComponent(filter)}`,
        { headers: { Authorization: projectToken } }
      );
      if (!res.ok) return [];
      const data = await res.json().catch(() => []);
      return Array.isArray(data) ? data : [];
    } catch (_) {
      return [];
    }
  }

  async syncWorkItemDeliverablesAndSummary(
    projectId,
    workItemId,
    {
      uploadedRefs = [],
      status = 'resolved',
      outcomeSummary = '',
      publicReplyMarkdown = '',
      aiRecommendationMarkdown = '',
      scopedProjectToken = '',
    } = {}
  ) {
    if (this.customApiHandler || this.offline) return;
    try {
      const { token: baseToken, creds } = await authenticateBase();
      const projectToken = await switchActiveProject(creds, baseToken, projectId, {
        workItemId,
        scopedProjectToken,
      });
      const getRes = await fetchWithRetry(
        `${creds.backendUrl}/work-items/${encodeURIComponent(workItemId)}`,
        { headers: { Authorization: projectToken } }
      );
      if (!getRes.ok) return;
      const existing = await getRes.json().catch(() => ({}));
      const prevRefs = Array.isArray(existing.contextRefs) ? existing.contextRefs : [];
      const mergedRefs = [...prevRefs];
      for (const ref of uploadedRefs) {
        if (!mergedRefs.some((r) => r && r.id && r.id === ref.id)) {
          mergedRefs.push(ref);
        }
      }

      // Keep `WorkItem.bodyMarkdown` strictly for the original Task Request (never append worker output onto it!).
      // Strip any legacy appended `## Task Worker Update` block if present from an older run, and store
      // the delivered outcome cleanly in `WorkItem.outcome` + `contextRefs` (plus the `WorkItemEvent` reply).
      const cleanRequestBody = String(existing.bodyMarkdown || '').replace(
        /\n\n---\n## Task Worker Update[\s\S]*$/,
        ''
      );
      const bodyHadLegacyWorkerBlock = cleanRequestBody !== String(existing.bodyMarkdown || '');

      const deliveredOutcomeText = String(publicReplyMarkdown || outcomeSummary || '').trim();
      const cleanRecommendation = String(aiRecommendationMarkdown || '').trim();

      const patchPayload = {
        ...(mergedRefs.length > 0 ? { contextRefs: mergedRefs } : {}),
        ...(bodyHadLegacyWorkerBlock ? { bodyMarkdown: cleanRequestBody } : {}),
        ...(deliveredOutcomeText ? { outcome: deliveredOutcomeText } : {}),
        ...(cleanRecommendation ? { recommendation: { text: cleanRecommendation } } : {}),
      };

      if (Object.keys(patchPayload).length > 0) {
        await fetchWithRetry(
          `${creds.backendUrl}/work-items/${encodeURIComponent(workItemId)}`,
          {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: projectToken,
            },
            body: JSON.stringify(patchPayload),
          }
        );
      }

      // Mark WorkItemRecipient unread (`readAt: null`) so Inbox highlights the completed deliverable
      const recFilter = encodeURIComponent(JSON.stringify({ where: { workItemId } }));
      const recRes = await fetchWithRetry(
        `${creds.backendUrl}/work-item-recipients?filter=${recFilter}`,
        { headers: { Authorization: projectToken } }
      );
      const recipients = await recRes.json().catch(() => []);
      for (const rec of Array.isArray(recipients) ? recipients : []) {
        if (rec && rec.id && rec.readAt) {
          await fetchWithRetry(
            `${creds.backendUrl}/work-item-recipients/${encodeURIComponent(rec.id)}`,
            {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: projectToken,
              },
              body: JSON.stringify({ readAt: null }),
            }
          ).catch(() => {});
        }
      }
    } catch (err) {
      console.error(`[TaskOrchestrator] Warning syncing WorkItem deliverables (${workItemId}): ${err.message}`);
    }
  }

  pruneCompletedSandboxes() {
    try {
      if (!fs.existsSync(this.sandboxesRoot)) return;
      const activeIds = new Set(
        Array.from(this.activeRuns.values())
          .map((r) => r.sandboxId)
          .filter(Boolean)
      );

      const dirs = fs
        .readdirSync(this.sandboxesRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !activeIds.has(d.name))
        .map((d) => {
          const full = path.join(this.sandboxesRoot, d.name);
          const mtimeMs = fs.statSync(full).mtimeMs;
          return { name: d.name, full, mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      const keep = Math.max(1, this.sandboxRetentionCount);
      for (let i = keep; i < dirs.length; i++) {
        fs.rmSync(dirs[i].full, { recursive: true, force: true });
      }
    } catch (_) {}
  }

  async sendHeartbeat(statusOverride = null) {
    const ackIds = Array.from(this.pendingAckSignalIds);
    this.pendingAckSignalIds.clear();

    const resp = await this.adminApi('POST', '/admin/task-orchestrator/worker/heartbeat', {
      workerId: this.workerId,
      hostname: os.hostname(),
      platform: process.platform,
      pid: process.pid,
      activeCount: this.activeRuns.size,
      activeWorkItemIds: Array.from(this.activeRuns.keys()),
      labels: this.workerLabels,
      maxConcurrency: this.maxConcurrent,
      defaultModelObserved: this.defaultModel,
      startedAt: this.startedAt,
      status: statusOverride || (this.stopping ? 'draining' : 'online'),
      ackSignalIds: ackIds,
    });

    if (resp && resp.state) {
      if (typeof resp.state.maxConcurrent === 'number') {
        this.maxConcurrent = resp.state.maxConcurrent;
      }
      this.paused = Boolean(resp.state.paused);
      this.hardPaused = Boolean(resp.state.hardPaused);
      if (typeof resp.state.pollIntervalSeconds === 'number') {
        this.pollIntervalSeconds = resp.state.pollIntervalSeconds;
      }
      if (typeof resp.state.sandboxRetentionCount === 'number') {
        this.sandboxRetentionCount = resp.state.sandboxRetentionCount;
      }
      const remoteModel = sanitizeModelId(resp.state.defaultModel);
      if (remoteModel) {
        this.defaultModel = remoteModel;
      }
    }

    const signals = Array.isArray(resp?.signals) ? resp.signals : [];
    for (const sig of signals) {
      if (!sig || !sig.id) continue;
      if (sig.signalType === 'hard_pause_all') {
        for (const active of this.activeRuns.values()) {
          if (active.killFn) await active.killFn();
        }
        this.pendingAckSignalIds.add(sig.id);
      } else if (sig.signalType === 'kill_task' && sig.workItemId) {
        const hit = this.activeRuns.get(sig.workItemId);
        if (hit) {
          const sigMs = sig.requestedAt ? Date.parse(sig.requestedAt) : 0;
          if (sigMs && hit.claimedAtMs && sigMs < hit.claimedAtMs - 1000) {
            // Stale kill signal from a prior execution before the task was re-queued: ack & ignore
            this.pendingAckSignalIds.add(sig.id);
          } else if (hit.killFn) {
            await hit.killFn();
            this.pendingAckSignalIds.add(sig.id);
          }
        }
      }
    }

    return resp;
  }

  async executeSingleClaimedTask(claimedEntry) {
    const { workItem, execution, workspaceBootstrap = {} } = claimedEntry;
    const runId = execution.id;
    const fencingToken = execution.fencingToken || undefined;
    let leaseNonce = null;
    let fencingAborted = false;

    const runTracker = {
      runId,
      fencingToken,
      workItem,
      claimedAtMs: Date.now(),
      sandboxId: null,
      killFn: null,
    };
    this.activeRuns.set(workItem.id, runTracker);

    const handleFencingError = async (err) => {
      if (err && err.status === 409 && !fencingAborted) {
        fencingAborted = true;
        console.warn(`[TaskOrchestrator] Fencing conflict (409) on run ${runId}; stopping local sandbox.`);
        if (runTracker.killFn) {
          await runTracker.killFn().catch(() => {});
        }
      }
    };

    try {
      // 1. Pre-execution Step 2 Security & Relevance Gate (fast-reject hostile/off-topic tasks)
      const combinedPrompt = [
        workItem.title || '',
        workItem.summary || '',
        workItem.bodyMarkdown || '',
        workItem.source?.exactUserRequest || '',
      ].join('\n');

      const secCheck = validateTaskSecurity(combinedPrompt);
      if (!secCheck.safe) {
        await this.adminApi('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
          status: 'rejected',
          taskCategory: 'security-rejected',
          errorReason: secCheck.reason,
          resultSummary: DEFAULT_SCOPE_REJECTION_REPLY,
          workItemStatus: 'rejected',
          workItemOutcome: DEFAULT_SCOPE_REJECTION_REPLY,
          needsAttention: false,
          publicCommentMarkdown: DEFAULT_SCOPE_REJECTION_REPLY,
        });
        try {
          recordTaskExecution({
            workItemId: workItem.id,
            projectId: workItem.projectId,
            workspaceName: workspaceBootstrap?.workspaceName || workItem.workspaceName || null,
            title: workItem.title,
            taskCategory: 'security-rejected',
            status: 'rejected',
            model: sanitizeModelId(workItem?.preferredModel) || this.defaultModel || DEFAULT_TASK_WORKER_MODEL,
            needsAttention: false,
            outcome: DEFAULT_SCOPE_REJECTION_REPLY,
            completedAt: new Date().toISOString(),
          });
        } catch (_) {}
        return;
      }

      const relCheck = evaluateWorkspaceRelevanceHeuristic(combinedPrompt, {
        appNames: workspaceBootstrap.installedAppKeys || [],
      });
      if (!relCheck.relatedCandidate) {
        await this.adminApi('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
          status: 'rejected',
          taskCategory: 'off-workspace-rejected',
          errorReason: relCheck.reason,
          resultSummary: DEFAULT_SCOPE_REJECTION_REPLY,
          workItemStatus: 'rejected',
          workItemOutcome: DEFAULT_SCOPE_REJECTION_REPLY,
          needsAttention: false,
          publicCommentMarkdown: DEFAULT_SCOPE_REJECTION_REPLY,
        });
        try {
          recordTaskExecution({
            workItemId: workItem.id,
            projectId: workItem.projectId,
            workspaceName: workspaceBootstrap?.workspaceName || workItem.workspaceName || null,
            title: workItem.title,
            taskCategory: 'off-workspace-rejected',
            status: 'rejected',
            model: sanitizeModelId(workItem?.preferredModel) || this.defaultModel || DEFAULT_TASK_WORKER_MODEL,
            needsAttention: false,
            outcome: DEFAULT_SCOPE_REJECTION_REPLY,
            completedAt: new Date().toISOString(),
          });
        } catch (_) {}
        return;
      }

      const taskModel =
        sanitizeModelId(workItem?.preferredModel) ||
        sanitizeModelId(claimedEntry.resolvedModel) ||
        sanitizeModelId(execution?.resolvedModel) ||
        this.defaultModel ||
        DEFAULT_TASK_WORKER_MODEL;

      // 2. Stage isolated multi-repo sandbox (master repos stay parked on `idle`!)
      await this.adminApi('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
        status: 'staging',
        fencingToken,
        resolvedModel: taskModel,
        logTail: `[${new Date().toISOString()}] Staging isolated multi-repo sandbox for Workspace ${workspaceBootstrap.workspaceName || workItem.projectId} (model=${taskModel})...\n`,
      });

      const scopedProjectToken = String(claimedEntry.scopedProjectToken || '').trim();
      const events = await this.fetchWorkItemEvents(
        workItem.projectId,
        workItem.id,
        scopedProjectToken
      );
      const manifest = await stageTaskSandbox({
        workItem,
        runId,
        workspaceBootstrap,
        events,
        sandboxesRoot: this.sandboxesRoot,
        workspacesRoot: this.workspacesRoot,
        appsCloneRoot: this.appsCloneRoot,
        bareCacheRoot: this.bareCacheRoot,
        offline: this.offline,
      });
      runTracker.sandboxId = manifest.sandboxId;

      // 3. Issue ephemeral single-Workspace proxy capability lease
      const lease = this.proxyServer.registerTaskLease({
        workItemId: workItem.id,
        projectId: workItem.projectId,
        workspaceName: manifest.workspaceName,
        allowedTables: manifest.allowedTables,
        scopedProjectToken,
      });
      leaseNonce = lease.nonce;

      await this.adminApi('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
        status: 'running',
        fencingToken,
        resolvedModel: taskModel,
        stagedRepos: manifest.stagedRepos.map((r) => ({
          mountRelPath: r.mountRelPath,
          repoKey: r.repoKey,
          baseSha: r.baseSha,
        })),
      });

      const progressSpoolPath = path.join(manifest.logsDir, 'progress-spool.json');
      const spooledEntries = [];
      const effectiveTimeoutMs =
        typeof workItem.timeoutSeconds === 'number' && workItem.timeoutSeconds > 0
          ? workItem.timeoutSeconds * 1000
          : this.taskTimeoutMs;

      // 4. Execute inside OS Jail (`sandbox-exec` on macOS / `bwrap` on Linux)
      const execResult = await runInOsSandbox({
        manifest,
        proxyUrl: lease.proxyUrl,
        taskNonce: lease.nonce,
        model: taskModel,
        ...(this.promptText ? { promptText: this.promptText } : {}),
        commandSpec: this.customCommandSpec,
        sandboxesRoot: this.sandboxesRoot,
        workspacesRoot: this.workspacesRoot,
        appsCloneRoot: this.appsCloneRoot,
        bareCacheRoot: this.bareCacheRoot,
        timeoutMs: effectiveTimeoutMs,
        progressIntervalMs: this.progressIntervalMs,
        onPid: async (pid, handle) => {
          runTracker.killFn = handle.kill;
          await this.adminApi('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
            workerPid: pid,
            fencingToken,
          }).catch(handleFencingError);
        },
        onLogTail: async (tail) => {
          await this.adminApi('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
            logTail: tail,
            fencingToken,
          }).catch(handleFencingError);
        },
        onProgressEntry: async (entry, tail) => {
          spooledEntries.push(entry);
          try {
            fs.writeFileSync(progressSpoolPath, JSON.stringify(spooledEntries, null, 2), 'utf8');
          } catch (_) {}
          try {
            await this.adminApi(
              'POST',
              `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}/progress`,
              {
                fencingToken,
                logTail: tail,
                entry,
              }
            );
          } catch (err) {
            await handleFencingError(err);
          }
        },
      });

      // 5. Harvest git patches, deliverables, and task-outcome.json
      await this.adminApi('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
        status: 'harvesting',
        fencingToken,
        exitCode: execResult.exitCode,
        conversationId: execResult.conversationId || undefined,
      });

      const harvested = harvestSandboxResults(manifest, {
        createHostBranches: true,
        pushRemoteBranches: this.pushRemoteBranches,
      });

      // 6. Upload private S3 logs (.log, .jsonl, .patch) via s3-file.service.ts endpoint
      if (fs.existsSync(execResult.textLogPath)) {
        const logText = fs.readFileSync(execResult.textLogPath, 'utf8');
        if (logText) {
          await this.adminApi('POST', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}/logs`, {
            kind: 'log',
            content: logText,
          }).catch(() => {});
        }
      }

      if (fs.existsSync(execResult.jsonlLogPath)) {
        const jsonlText = fs.readFileSync(execResult.jsonlLogPath, 'utf8');
        if (jsonlText.trim()) {
          await this.adminApi('POST', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}/logs`, {
            kind: 'jsonl',
            content: jsonlText,
          }).catch(() => {});
        }
      }

      for (const patchItem of harvested.harvestedPatches) {
        const patchContent = fs.readFileSync(patchItem.patchPath, 'utf8');
        await this.adminApi('POST', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}/logs`, {
          kind: 'patch',
          repoKey: patchItem.repoKey,
          filename: `${patchItem.repoKey}.patch`,
          content: patchContent,
        }).catch(() => {});
      }

      if (execResult.externallyKilled) {
        if (fencingAborted) {
          return;
        }
        const killedMsg = 'Terminated by Admin kill/stop/hard-pause signal.';
        await this.adminApiReliable('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
          status: 'killed',
          fencingToken,
          exitCode: execResult.exitCode,
          logTail: execResult.logTail,
          errorReason: killedMsg,
          resultSummary: killedMsg,
          workItemStatus: 'failed',
          workItemOutcome: killedMsg,
          needsAttention: true,
        }).catch(() => {});
        try {
          recordTaskExecution({
            workItemId: workItem.id,
            projectId: workItem.projectId,
            workspaceName: workspaceBootstrap?.workspaceName || workItem.workspaceName || null,
            title: workItem.title,
            taskCategory: 'general',
            status: 'failed',
            model: taskModel,
            needsAttention: true,
            outcome: killedMsg,
            completedAt: new Date().toISOString(),
          });
        } catch (_) {}
        return;
      }

      if (execResult.timedOut) {
        const timeoutMsg = 'The background task exceeded its maximum execution time limit and was safely stopped.';
        await this.adminApiReliable('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
          status: 'failed',
          exitCode: execResult.exitCode,
          logTail: execResult.logTail,
          errorReason: `Timed out after ${this.taskTimeoutMs}ms`,
          resultSummary: timeoutMsg,
          workItemStatus: 'failed',
          workItemOutcome: timeoutMsg,
          needsAttention: true,
          publicCommentMarkdown: timeoutMsg,
        });
        try {
          recordTaskExecution({
            workItemId: workItem.id,
            projectId: workItem.projectId,
            workspaceName: workspaceBootstrap?.workspaceName || workItem.workspaceName || null,
            title: workItem.title,
            taskCategory: 'general',
            status: 'failed',
            model: taskModel,
            needsAttention: true,
            outcome: timeoutMsg,
            completedAt: new Date().toISOString(),
          });
        } catch (_) {}
        return;
      }

      // 7. Upload generated deliverables to Workspace ProjectFiles ("Task Outputs")
      let uploadedRefs = [];
      let artifactUploadError = null;
      if (harvested.deliverables.length > 0 && !this.offline && !this.customApiHandler) {
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            uploadedRefs = await uploadTaskArtifacts({
              projectId: workItem.projectId,
              workItemId: workItem.id,
              scopedProjectToken,
              filePaths: harvested.deliverables.map((d) => d.fullPath),
            });
            artifactUploadError = null;
            break;
          } catch (err) {
            artifactUploadError = err.message;
            console.error(
              `[TaskOrchestrator] Artifact upload attempt ${attempt}/3 failed (${workItem.id}): ${err.message}`
            );
            if (attempt < 3) {
              await new Promise((r) => setTimeout(r, 1500 * attempt));
            }
          }
        }
      } else if (harvested.deliverables.length > 0) {
        uploadedRefs = harvested.deliverables.map((d) => ({
          type: 'projectFile',
          role: 'deliverable',
          name: d.fileName,
          size: d.sizeBytes,
        }));
      }

      // 8. Validate outcome & enforce Public Reply Confidentiality Gate
      const outcome = harvested.outcome || {};
      const rawStatus = String(outcome.status || (execResult.exitCode === 0 ? 'resolved' : 'failed')).toLowerCase();
      const finalStatus = ['resolved', 'pending', 'rejected', 'failed'].includes(rawStatus)
        ? rawStatus
        : 'failed';
      const isAgyAuthFailure =
        finalStatus === 'failed' &&
        !outcome.outcomeSummary &&
        /authentication required|authentication failed or timed out/i.test(execResult.logTail || '');
      const adminErrorReason = isAgyAuthFailure
        ? 'Sandboxed agy CLI exited with OAuth timeout; authenticate agy CLI on host or provide ANTIGRAVITY_LS_ADDRESS.'
        : artifactUploadError
          ? `Deliverable upload error: ${artifactUploadError}`
          : outcome.errorReason || undefined;

      let publicSummary =
        outcome.outcomeSummary ||
        (finalStatus === 'resolved'
          ? `Completed task "${workItem.title}".`
          : `Task "${workItem.title}" ended with status ${finalStatus}.`);
      let publicReply =
        outcome.publicReplyMarkdown ||
        publicSummary;

      const confSummary = validatePublicReplyConfidentiality(publicSummary);
      const confReply = validatePublicReplyConfidentiality(publicReply);
      if (!confSummary.valid || !confReply.valid) {
        publicSummary = `Completed task "${workItem.title}".`;
        publicReply =
          uploadedRefs.length > 0
            ? `Your task **${workItem.title}** has been completed and ${uploadedRefs.length} deliverable file(s) have been attached to this item.`
            : `Your task **${workItem.title}** has been processed. Please review the updated Workspace records.`;
      }

      let aiRecommendation = String(
        outcome.aiRecommendationMarkdown || outcome.recommendation || ''
      ).trim();
      if (aiRecommendation && !validatePublicReplyConfidentiality(aiRecommendation).valid) {
        aiRecommendation = '';
      }

      await this.adminApiReliable('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
        status: finalStatus,
        fencingToken,
        taskCategory: outcome.taskCategory || 'general',
        resolvedModel: taskModel,
        exitCode: execResult.exitCode,
        conversationId: execResult.conversationId || undefined,
        ...(adminErrorReason ? { errorReason: adminErrorReason } : {}),
        pushedBranches: harvested.pushedBranches,
        attachedFiles: uploadedRefs,
        logTail: execResult.logTail,
        resultSummary: publicSummary,
        workItemStatus: finalStatus,
        workItemOutcome: publicReply || publicSummary,
        needsAttention: finalStatus === 'pending' || finalStatus === 'failed',
        publicCommentMarkdown: publicReply,
      });

      await this.syncWorkItemDeliverablesAndSummary(workItem.projectId, workItem.id, {
        uploadedRefs,
        outcomeSummary: publicSummary,
        publicReplyMarkdown: publicReply,
        aiRecommendationMarkdown: aiRecommendation,
        scopedProjectToken,
      });

      try {
        recordTaskExecution({
          workItemId: workItem.id,
          projectId: workItem.projectId,
          workspaceName: workspaceBootstrap?.workspaceName || workItem.workspaceName || null,
          title: workItem.title,
          taskCategory: outcome.taskCategory || 'general',
          status: finalStatus,
          model: taskModel,
          needsAttention: finalStatus === 'pending' || finalStatus === 'failed',
          outcome: publicSummary,
          attachedFiles: uploadedRefs,
          completedAt: new Date().toISOString(),
        });
      } catch (_) {}
    } catch (err) {
      const safeUserError =
        'An unexpected error occurred while processing this background task. An administrator can inspect the execution logs and re-queue the task.';
      await this.adminApiReliable('PATCH', `/admin/task-orchestrator/worker/runs/${encodeURIComponent(runId)}`, {
        status: 'failed',
        errorReason: err.message,
        resultSummary: safeUserError,
        workItemStatus: 'failed',
        workItemOutcome: safeUserError,
        needsAttention: true,
        publicCommentMarkdown: safeUserError,
      }).catch(() => {});
    } finally {
      if (leaseNonce) {
        this.proxyServer.revokeTaskLease(leaseNonce);
      }
      this.activeRuns.delete(workItem.id);
      this.pruneCompletedSandboxes();
    }
  }

  async pollAndDispatchOnce() {
    await this.sendHeartbeat();

    if (this.stopping || this.paused || this.hardPaused) {
      return 0;
    }

    const rawAvailableSlots = Math.max(0, this.maxConcurrent - this.activeRuns.size);
    const localAvailableSlots =
      this.maxClaimLimit > 0
        ? Math.min(rawAvailableSlots, this.maxClaimLimit)
        : rawAvailableSlots;
    if (localAvailableSlots <= 0) {
      return 0;
    }

    const claimRes = await this.adminApi('POST', '/admin/task-orchestrator/worker/claim', {
      workerId: this.workerId,
      hostname: os.hostname(),
      platform: process.platform,
      requestedSlots: localAvailableSlots,
      labels: this.workerLabels,
      ...(this.projectFilter ? { projectId: this.projectFilter } : {}),
    });

    if (typeof claimRes?.maxConcurrent === 'number') {
      this.maxConcurrent = claimRes.maxConcurrent;
    }
    const claimDefaultModel = sanitizeModelId(claimRes?.defaultModel);
    if (claimDefaultModel) {
      this.defaultModel = claimDefaultModel;
    }

    const claimed = Array.isArray(claimRes?.claimed) ? claimRes.claimed : [];
    for (const entry of claimed) {
      const p = this.executeSingleClaimedTask(entry);
      const tracker = this.activeRuns.get(entry.workItem.id);
      if (tracker) tracker.promise = p;
    }

    return claimed.length;
  }

  async start() {
    // Park all persistent Workspace checkouts onto `idle` at startup
    parkAllWorkspaceRepos({ workspacesRoot: this.workspacesRoot });
    await this.proxyServer.start();

    if (this.syncStartupModel) {
      await this.adminApi('PATCH', '/admin/task-orchestrator/config', {
        defaultModel: this.defaultModel,
      }).catch((err) => {
        console.warn(`[TaskOrchestrator] Could not sync startup --model to server: ${err.message}`);
      });
    }

    if (this.once) {
      await this.pollAndDispatchOnce();
      const pending = Array.from(this.activeRuns.values())
        .map((r) => r.promise)
        .filter(Boolean);
      const hbTimer =
        pending.length > 0 && !this.customApiHandler
          ? setInterval(() => {
              this.sendHeartbeat().catch(() => {});
            }, 5000)
          : null;
      if (hbTimer && typeof hbTimer.unref === 'function') {
        hbTimer.unref();
      }
      try {
        await Promise.allSettled(pending);
      } finally {
        if (hbTimer) clearInterval(hbTimer);
      }
      await this.sendHeartbeat('offline').catch(() => {});
      await this.proxyServer.stop();
      return;
    }

    let bgHeartbeatTimer = null;
    if (!this.customApiHandler) {
      bgHeartbeatTimer = setInterval(() => {
        this.sendHeartbeat().catch(() => {});
      }, Math.max(5000, this.heartbeatIntervalMs));
      if (typeof bgHeartbeatTimer.unref === 'function') {
        bgHeartbeatTimer.unref();
      }
    }

    const handleShutdown = async (sig) => {
      if (this.stopping) return;
      this.stopping = true;
      if (bgHeartbeatTimer) clearInterval(bgHeartbeatTimer);
      console.log(`\n[TaskOrchestrator] Received ${sig}; draining ${this.activeRuns.size} active task(s)...`);
      await this.sendHeartbeat('draining').catch(() => {});
      const pending = Array.from(this.activeRuns.values())
        .map((r) => r.promise)
        .filter(Boolean);
      await Promise.allSettled(pending);
      await this.sendHeartbeat('offline').catch(() => {});
      await this.proxyServer.stop();
      process.exit(0);
    };

    process.once('SIGINT', () => handleShutdown('SIGINT'));
    process.once('SIGTERM', () => handleShutdown('SIGTERM'));

    console.log(
      `[TaskOrchestrator] Online | workerId=${this.workerId} | platform=${process.platform} | defaultModel=${this.defaultModel} | proxy=${this.proxyServer.getBaseUrl()}`
    );

    while (!this.stopping) {
      try {
        await this.pollAndDispatchOnce();
      } catch (err) {
        console.error(`[TaskOrchestrator] Poll error: ${err.message}`);
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(2, this.pollIntervalSeconds) * 1000)
      );
    }
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const initialMax = getArg(args, 'max-concurrent');
  const limitArg = getArg(args, 'limit');
  const modelArg = getArg(args, 'model');
  const promptFileArg = getArg(args, 'prompt-file');
  const promptText = promptFileArg
    ? fs.readFileSync(path.resolve(promptFileArg), 'utf8')
    : null;
  const orchestrator = new IsolatedTaskOrchestrator({
    once: hasFlag(args, 'once'),
    offline: hasFlag(args, 'offline'),
    projectFilter: getArg(args, 'project'),
    ...(promptText ? { promptText } : {}),
    ...(initialMax ? { initialMaxConcurrent: Number(initialMax) } : {}),
    ...(limitArg ? { maxClaimLimit: Number(limitArg) } : {}),
    ...(modelArg ? { initialModel: modelArg, syncStartupModel: true } : {}),
  });

  orchestrator.start().catch((err) => {
    console.error(`[TaskOrchestrator] Fatal error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  IsolatedTaskOrchestrator,
};

