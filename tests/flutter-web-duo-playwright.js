#!/usr/bin/env node

/**
 * flutter-web-duo-playwright.js
 *
 * Full End-to-End Playwright verification of the Flutter Task Manager Web App
 * at iPhone Duo / Foldable Open Landscape screen sizes (960x720 and 1114x720).
 *
 * Uses compiled `rapider-server` TaskOrchestratorAdminController + LoopBack
 * in-memory repositories + a simulated worker loop that claims tasks, emits
 * 1-minute `aiHistory` progress ticks, uploads deliverable artifacts, and
 * honors `stop` signals.
 *
 * Zero hardcoded credentials or tokens: generates ephemeral random credentials.
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createFlutterWebServer } = require('../flutter-app/web-server');

const WORKER_ROOT = path.resolve(__dirname, '..');
const SCREENSHOTS_DIR = path.resolve(WORKER_ROOT, 'flutter-app/e2e-screenshots');
const SERVER_DIST = path.resolve(WORKER_ROOT, '../rapider-server/rappider/dist');

function loadPlaywright() {
  const candidates = [
    path.resolve(WORKER_ROOT, '../rapider-app-harness/node_modules/playwright'),
    path.resolve(WORKER_ROOT, '../rapider-ui/node_modules/playwright'),
    'playwright',
  ];
  for (const p of candidates) {
    try {
      return require(p);
    } catch (_) {}
  }
  throw new Error('Playwright module not found in monorepo.');
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data ?? {});
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function startInMemoryRapiderBackend() {
  const { juggler } = require(path.resolve(WORKER_ROOT, '../rapider-server/rappider/node_modules/@loopback/repository'));
  const { TaskOrchestratorAdminController } = require(path.join(SERVER_DIST, 'controllers/task-orchestrator-admin.controller'));
  const { WorkItemRepository } = require(path.join(SERVER_DIST, 'repositories/work-item.repository'));
  const { TaskOrchestratorStateRepository } = require(path.join(SERVER_DIST, 'repositories/task-orchestrator-state.repository'));
  const { TaskExecutionRecordRepository } = require(path.join(SERVER_DIST, 'repositories/task-execution-record.repository'));
  const { WorkItemRecipientRepository } = require(path.join(SERVER_DIST, 'repositories/work-item-recipient.repository'));
  const { WorkItemEventRepository } = require(path.join(SERVER_DIST, 'repositories/work-item-event.repository'));
  const { DefinitionRepository } = require(path.join(SERVER_DIST, 'repositories/definition.repository'));
  const { GitInfoRepository } = require(path.join(SERVER_DIST, 'repositories/git-info.repository'));
  const { ProjectFileRepository } = require(path.join(SERVER_DIST, 'repositories/project-file.repository'));
  const { ProjectFolderRepository } = require(path.join(SERVER_DIST, 'repositories/project-folder.repository'));
  const { PermissionScope } = require(path.join(SERVER_DIST, 'static/enums/authentication/permission-scope.enum'));

  const tempOfflineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapider-flutter-e2e-spaces-'));
  process.env.IS_OFFLINE_MODE = 'true';
  process.env.OFFLINE_SPACES_DIR = tempOfflineDir;
  process.env.JWT_SECRET_KEY = crypto.randomUUID();

  const ds = new juggler.DataSource({ name: 'db', connector: 'memory' });
  const workItemRepo = new WorkItemRepository(ds);
  const stateRepo = new TaskOrchestratorStateRepository(ds);
  const executionRepo = new TaskExecutionRecordRepository(ds);
  const recipientRepo = new WorkItemRecipientRepository(ds);
  const eventRepo = new WorkItemEventRepository(ds);

  const mockProjects = [
    { id: 'proj-alpha', name: 'Alpha CRM', key: 'alpha', createdByPersonId: 'person-admin-1' },
    { id: 'proj-global', name: 'Global Ops', key: 'global', createdByPersonId: 'other-person' },
  ];
  const projectRepo = {
    find: async () => mockProjects,
    findById: async (id) => {
      const hit = mockProjects.find((p) => p.id === id);
      if (!hit) throw new Error('Not found');
      return hit;
    },
  };
  const definitionRepo = new DefinitionRepository(ds, async () => projectRepo);
  const gitInfoRepo = new GitInfoRepository(ds, async () => projectRepo);
  const mockFsSvc = { createFolder: async () => {} };
  const mockRedisSvc = { clearCacheEndpoint: async () => {} };
  const mockRedisHelper = {
    projectFileOnCreate: () => [],
    projectFileOnUpdate: () => [],
    projectFileOnDelete: () => [],
    projectFolderOnCreate: () => [],
    projectFolderOnUpdate: () => [],
  };
  let projectFileRepo;
  const projectFolderRepo = new ProjectFolderRepository(
    ds,
    async () => projectFileRepo,
    async () => projectRepo,
    async () => projectFolderRepo,
    mockFsSvc,
    mockRedisHelper,
    mockRedisSvc
  );
  projectFileRepo = new ProjectFileRepository(
    ds,
    mockFsSvc,
    async () => projectFolderRepo,
    async () => projectRepo,
    async () => ({}),
    mockRedisSvc,
    mockRedisHelper
  );

  const ephemeralEmail = `e2e-${crypto.randomUUID().slice(0, 8)}@rapider.local`;
  const ephemeralPassword = crypto.randomUUID();
  const ephemeralJwt = `e2e-jwt-${crypto.randomUUID()}`;

  const authPayload = {
    accessTokenId: 'tok-e2e',
    userId: 'user-admin-1',
    username: ephemeralEmail,
    personId: 'person-admin-1',
    personFullName: 'E2E Duo Operator',
    scope: [PermissionScope.Admin],
    authSource: 'jwt',
  };

  const ctrl = new TaskOrchestratorAdminController(
    workItemRepo,
    stateRepo,
    executionRepo,
    projectRepo,
    authPayload,
    recipientRepo,
    eventRepo,
    definitionRepo,
    gitInfoRepo,
    undefined,
    projectFileRepo,
    projectFolderRepo
  );

  // Bind optional PersonProject getter so "My Workspaces" returns proj-alpha
  ctrl.personProjectRepositoryGetter = async () => ({
    find: async () => [{ projectId: 'proj-alpha', personId: 'person-admin-1' }],
  });

  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsed.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'POST' && pathname === '/users/login') {
        const body = await readJsonBody(req);
        if (body.username !== ephemeralEmail || body.password !== ephemeralPassword) {
          return sendJson(res, 401, { error: { message: 'Invalid credentials.' } });
        }
        return sendJson(res, 200, { authenticationToken: ephemeralJwt });
      }
      if (method === 'GET' && pathname === '/users/people') {
        return sendJson(res, 200, [{ id: 'person-admin-1', fullName: 'E2E Duo Operator' }]);
      }
      if (method === 'POST' && pathname === '/users/change-active-person') {
        return sendJson(res, 200, { authenticationToken: ephemeralJwt });
      }

      if ((req.headers['authorization'] || '') !== ephemeralJwt) {
        return sendJson(res, 401, { error: { message: 'Unauthorized' } });
      }

      if (method === 'GET' && pathname === '/admin/task-orchestrator/me') {
        return sendJson(res, 200, await ctrl.getMe());
      }
      if (method === 'GET' && pathname === '/admin/task-orchestrator/overview') {
        return sendJson(
          res,
          200,
          await ctrl.getOverview(
            Number(parsed.searchParams.get('queueLimit') || 20),
            parsed.searchParams.get('workspaceScope') || 'all',
            parsed.searchParams.get('projectId') || undefined,
            Number(parsed.searchParams.get('queueSkip') || 0),
            Number(parsed.searchParams.get('draftLimit') || 20),
            Number(parsed.searchParams.get('draftSkip') || 0),
            parsed.searchParams.get('search') || undefined
          )
        );
      }
      if (method === 'GET' && pathname === '/admin/task-orchestrator/history') {
        return sendJson(
          res,
          200,
          await ctrl.getHistory(
            Number(parsed.searchParams.get('limit') || 20),
            parsed.searchParams.get('workspaceScope') || 'all',
            parsed.searchParams.get('projectId') || undefined,
            parsed.searchParams.get('status') || undefined,
            Number(parsed.searchParams.get('skip') || 0),
            parsed.searchParams.get('search') || undefined
          )
        );
      }
      if (method === 'PATCH' && pathname === '/admin/task-orchestrator/config') {
        return sendJson(res, 200, await ctrl.updateConfig(await readJsonBody(req)));
      }
      if (method === 'POST' && pathname === '/admin/task-orchestrator/queue/tasks') {
        return sendJson(res, 200, await ctrl.createQueuedTask(await readJsonBody(req)));
      }
      if (method === 'PATCH' && pathname === '/admin/task-orchestrator/queue/reorder') {
        return sendJson(res, 200, await ctrl.reorderQueue(await readJsonBody(req)));
      }
      if (method === 'GET' && pathname === '/admin/task-orchestrator/workers') {
        return sendJson(res, 200, await ctrl.listWorkers());
      }
      if (method === 'POST' && pathname === '/admin/task-orchestrator/devices/register') {
        return sendJson(res, 200, await ctrl.registerDeviceToken(await readJsonBody(req)));
      }
      if (method === 'GET' && pathname === '/admin/task-orchestrator/notifications/outbox') {
        return sendJson(res, 200, await ctrl.getNotificationOutbox(30));
      }

      const taskDetailMatch = pathname.match(/^\/admin\/task-orchestrator\/tasks\/([^/]+)$/);
      if (taskDetailMatch && method === 'GET') {
        return sendJson(res, 200, await ctrl.getTaskDetails(decodeURIComponent(taskDetailMatch[1])));
      }
      const taskControlMatch = pathname.match(/^\/admin\/task-orchestrator\/tasks\/([^/]+)\/control$/);
      if (taskControlMatch && method === 'POST') {
        return sendJson(res, 200, await ctrl.controlTask(decodeURIComponent(taskControlMatch[1]), await readJsonBody(req)));
      }
      const taskModelMatch = pathname.match(/^\/admin\/task-orchestrator\/tasks\/([^/]+)\/model$/);
      if (taskModelMatch && method === 'PATCH') {
        return sendJson(res, 200, await ctrl.updateTaskModel(decodeURIComponent(taskModelMatch[1]), await readJsonBody(req)));
      }
      const taskLogsMatch = pathname.match(/^\/admin\/task-orchestrator\/tasks\/([^/]+)\/logs$/);
      if (taskLogsMatch && method === 'GET') {
        return sendJson(
          res,
          200,
          await ctrl.getTaskLogs(
            decodeURIComponent(taskLogsMatch[1]),
            parsed.searchParams.get('type') || 'tail',
            parsed.searchParams.get('runId') || undefined
          )
        );
      }
      const deliverableContentMatch = pathname.match(/^\/admin\/task-orchestrator\/tasks\/([^/]+)\/deliverables\/([^/]+)\/content$/);
      if (deliverableContentMatch && method === 'GET') {
        return sendJson(
          res,
          200,
          await ctrl.getTaskDeliverableContent(
            decodeURIComponent(deliverableContentMatch[1]),
            decodeURIComponent(deliverableContentMatch[2])
          )
        );
      }
      const uploadDeliverablesMatch = pathname.match(/^\/admin\/task-orchestrator\/tasks\/([^/]+)\/deliverables$/);
      if (uploadDeliverablesMatch && method === 'POST') {
        return sendJson(
          res,
          200,
          await ctrl.uploadTaskDeliverables(
            decodeURIComponent(uploadDeliverablesMatch[1]),
            await readJsonBody(req)
          )
        );
      }

      return sendJson(res, 404, { error: { message: `Route not found: ${method} ${pathname}` } });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: { message: err.message } });
    }
  });

  // Seed 23 historical completed tasks so History pagination (limit 20 + Load More) can be verified
  for (let i = 1; i <= 23; i++) {
    await workItemRepo.create({
      projectId: 'proj-alpha',
      kind: 'task',
      status: 'completed',
      title: `Seeded History Task ${String(i).padStart(2, '0')}`,
      outcome: `Completed check #${i}`,
      updatedDate: new Date(Date.now() - (25 - i) * 60_000),
    });
  }

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const backendUrl = `http://127.0.0.1:${addr.port}`;

  // Simulated worker loop that claims queued tasks, emits 1-minute aiHistory ticks & artifact, and honors stop signals
  const activeSims = new Map();
  const workerTimer = setInterval(async () => {
    try {
      const hb = await ctrl.workerHeartbeat({
        workerId: 'duo-e2e-mac-worker',
        hostname: 'mac-duo-e2e',
        platform: 'darwin',
        pid: process.pid,
        activeCount: activeSims.size,
        activeWorkItemIds: Array.from(activeSims.keys()),
        labels: ['darwin', 'macos', 'agy'],
      });
      for (const sig of hb.signals || []) {
        if (sig.signalType === 'kill_task' && sig.workItemId && activeSims.has(sig.workItemId)) {
          activeSims.get(sig.workItemId).stopped = true;
        }
      }

      if (activeSims.size === 0) {
        const claimed = await ctrl.workerClaimTasks({
          workerId: 'duo-e2e-mac-worker',
          hostname: 'mac-duo-e2e',
          platform: 'darwin',
          requestedSlots: 1,
          labels: ['darwin', 'macos', 'agy'],
        });
        for (const entry of claimed.claimed || []) {
          const simState = { stopped: false };
          activeSims.set(entry.workItem.id, simState);
          (async () => {
            try {
              const runId = entry.execution.id;
              const fencingToken = entry.execution.fencingToken;
              await ctrl.workerUpdateRun(runId, {
                status: 'running',
                fencingToken,
                logTail: '[e2e-worker] Running isolated workspace analysis...\n',
              });
              await new Promise((r) => setTimeout(r, 900));
              if (simState.stopped) return;
              await ctrl.workerReportRunProgress(runId, {
                fencingToken,
                logTail: '[e2e-worker] Minute #1: Queried Alpha CRM opportunities.\n',
                entry: {
                  index: 1,
                  timestamp: new Date().toISOString(),
                  elapsedSeconds: 60,
                  phase: 'analyzing',
                  activityState: 'active',
                  summary: 'Queried Alpha CRM accounts & pipeline metrics.',
                  recentToolCalls: ['query-data'],
                  filesTouched: ['../output/analyze.js'],
                  outputLinesDelta: 14,
                  idleSeconds: 1,
                },
              });
              await new Promise((r) => setTimeout(r, 1000));
              if (simState.stopped) return;
              await ctrl.uploadTaskDeliverables(entry.workItem.id, {
                runId,
                files: [
                  {
                    fileName: 'duo-report.md',
                    mimeType: 'text/markdown',
                    content: '# Duo E2E Pipeline Report\n\nTotal Active Pipeline: **$420,000**\n',
                    encoding: 'utf8',
                  },
                ],
              });
              await ctrl.workerReportRunProgress(runId, {
                fencingToken,
                logTail: '[e2e-worker] Minute #2: Generated duo-report.md deliverable.\n',
                entry: {
                  index: 2,
                  timestamp: new Date().toISOString(),
                  elapsedSeconds: 120,
                  phase: 'editing',
                  activityState: 'active',
                  summary: 'Generated duo-report.md artifact and verified numbers.',
                  recentToolCalls: ['write_file'],
                  filesTouched: ['../output/deliverables/duo-report.md'],
                  outputLinesDelta: 8,
                  idleSeconds: 0,
                },
              });
            } catch (_) {}
          })().finally(() => {
            setTimeout(() => activeSims.delete(entry.workItem.id), 4000);
          });
        }
      }
    } catch (_) {}
  }, 500);

  return {
    backendUrl,
    ephemeralEmail,
    ephemeralPassword,
    close: async () => {
      clearInterval(workerTimer);
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tempOfflineDir, { recursive: true, force: true });
    },
  };
}

async function runPlaywrightDuoE2E() {
  const { chromium } = loadPlaywright();
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  const backend = await startInMemoryRapiderBackend();
  const webServer = createFlutterWebServer({ backendBaseUrl: backend.backendUrl });
  await new Promise((resolve) => webServer.listen(0, '127.0.0.1', resolve));
  const webPort = webServer.address().port;
  const appUrl = `http://127.0.0.1:${webPort}`;

  // Strip proxy env vars so Chromium never routes localhost through a system proxy
  const cleanEnv = { ...process.env };
  delete cleanEnv.HTTP_PROXY;
  delete cleanEnv.HTTPS_PROXY;
  delete cleanEnv.http_proxy;
  delete cleanEnv.https_proxy;
  cleanEnv.NO_PROXY = 'localhost,127.0.0.1';

  let browser;
  let page;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    browser = await chromium.launch({
      headless: true,
      env: cleanEnv,
      args: ['--no-proxy-server'],
    });
    const context = await browser.newContext({
      viewport: { width: 960, height: 720 }, // iPhone Duo / Foldable Open Landscape
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    page = await context.newPage();

    page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));
    page.on('console', (msg) => {
      const text = msg.text();
      if (
        msg.type() === 'error' ||
        /RenderFlex overflowed|EXCEPTION CAUGHT BY RENDERING LIBRARY/i.test(text)
      ) {
        consoleErrors.push(text);
      }
    });

    console.log(`[E2E] Navigating to ${appUrl} at 960x720 (iPhone Duo Open Landscape)...`);
    await page.goto(appUrl, { waitUntil: 'networkidle', timeout: 30000 });

    // Wait for Flutter semantics DOM to render the Login form
    const emailInput = page.getByLabel('Admin Email / Username');
    await emailInput.waitFor({ state: 'visible', timeout: 25000 });
    const serverFieldCount = await page.getByLabel('Rapider Server URL').count();
    if (serverFieldCount !== 0) {
      throw new Error('Login screen should not ask for Rapider Server URL');
    }
    await emailInput.fill(backend.ephemeralEmail);
    await page.getByLabel('Password').fill(backend.ephemeralPassword);
    await page.getByRole('button', { name: /Sign In with Rapider Admin/i }).click();

    // Verify main dual-screen shell renders with top-bar workspace toggle & Choose Workspace page
    await page.getByText('Rapider Task Manager').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByText('All Workspaces').first().waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Choose Workspace' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Choose Workspace' }).click();
    await page.getByText('Select Workspace').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(250);
    await page.getByLabel('Search Workspaces').fill('Alpha CRM');
    await page.getByRole('button', { name: 'Select' }).first().click();
    await page.waitForTimeout(450);
    await page
      .getByText('Alpha CRM')
      .or(page.locator('[aria-label*="Alpha CRM"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
    await page.getByText('All Workspaces').first().click();
    await page.waitForTimeout(300);
    await page
      .getByText(/Alpha CRM/)
      .or(page.locator('[aria-label*="Alpha CRM"]'))
      .first()
      .click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '01-duo-dashboard.png') });

    // 1. Add New Task (Save as Draft)
    await page.getByRole('button', { name: 'New Task' }).first().click();
    await page.getByText('New Isolated Workspace Task').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(300);
    const titleInput = page.getByLabel('Task Title *');
    await titleInput.click();
    await page.waitForTimeout(150);
    await page.keyboard.type('Duo Landscape E2E Pipeline Task');
    const bodyInput = page.getByLabel('Instructions (Markdown)');
    await bodyInput.click();
    await page.waitForTimeout(150);
    await page.keyboard.type('Analyze Alpha CRM and produce duo-report.md.');
    const startSwitch = page.getByRole('switch', { name: /Start Immediately/i });
    await startSwitch.scrollIntoViewIfNeeded();
    await startSwitch.click(); // Toggle OFF -> Save Draft
    await page.getByRole('button', { name: 'Save Draft' }).click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '02-duo-draft-created.png') });

    const taskCardLoc = page
      .getByText('Duo Landscape E2E Pipeline Task')
      .or(page.locator('[aria-label*="Duo Landscape E2E Pipeline Task"]'))
      .first();
    await taskCardLoc.waitFor({ state: 'visible', timeout: 10000 });
    await page
      .getByText('DRAFT')
      .or(page.locator('[aria-label*="DRAFT"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });

    // 2. Start Task
    await page.getByRole('button', { name: 'Start' }).first().click();

    // 3. Click task to Follow Live in right Duo pane
    await taskCardLoc.click();
    await page
      .getByText('LIVE FOLLOWING')
      .or(page.locator('[aria-label*="LIVE FOLLOWING"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });

    // Wait for worker to claim & emit 1m AI History ticks + duo-report.md artifact automatically
    await page
      .getByText(/1m AI Update/i)
      .or(page.locator('[aria-label*="1m AI Update"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 15000 });
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '03-duo-following-running.png') });

    // Inspect AI History (1m) tab
    await page.getByRole('tab', { name: /AI History \(1m\)/i }).click();
    await page
      .getByText('Minute #1')
      .or(page.locator('[aria-label*="Minute #1"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
    await page
      .getByText(/Queried Alpha CRM/i)
      .or(page.locator('[aria-label*="Queried Alpha CRM"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '04-duo-ai-history.png') });

    // Inspect Overview & Comments tab (live AI Progress History comment + Copy button)
    await page.getByRole('tab', { name: /Overview & Comments/i }).click();
    await page.waitForTimeout(450);
    await page
      .getByText('AI Progress History (Live)')
      .or(page.locator('[aria-label*="AI Progress History (Live)"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Copy' }).first().click();
    assert.equal(
      await page.getByRole('button', { name: 'Copy Task UUID' }).count(),
      0,
      'Copy Task UUID must not remain in the top toolbar'
    );
    await page.getByRole('button', { name: 'Copy Task Id' }).click();
    await page.getByRole('button', { name: 'Copy Workspace Id' }).click();

    // Test Full Width Detail <-> Split View <-> Full Width List <-> Split View
    await page.getByRole('button', { name: 'Full Width Detail' }).click();
    await page.getByRole('button', { name: 'Split View' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: 'Full Width List' }).click();
    await page.getByRole('button', { name: 'Split View' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.getByRole('button', { name: 'Split View' }).click();

    // Inspect Artifacts tab: Preview, Download, and Reattach duo-report.md to a new task
    await page.getByRole('tab', { name: /Artifacts/i }).click();
    await page.waitForTimeout(450);
    await page.getByRole('button', { name: 'Preview' }).first().waitFor({ state: 'visible', timeout: 15000 });
    await page.getByRole('button', { name: 'Preview' }).first().click();
    await page
      .getByText(/Total Active Pipeline/i)
      .or(page.locator('[aria-label*="Total Active Pipeline"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '05-duo-artifact-preview.png') });
    await page.getByRole('button', { name: 'Close' }).click();
    await page.waitForTimeout(400);

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.getByRole('button', { name: 'Download' }).first().click(),
    ]);
    assert.equal(download.suggestedFilename(), 'duo-report.md');

    await page.getByRole('button', { name: 'Reattach' }).first().click();
    await page.getByRole('button', { name: /New Task with Artifact/i }).click();
    await page.getByText('New Isolated Workspace Task').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(250);
    const reattachTitle = page.getByLabel('Task Title *');
    await reattachTitle.click();
    await page.waitForTimeout(100);
    await page.keyboard.type('Follow-up Reattached Task');
    const reattachStartSwitch = page.getByRole('switch', { name: /Start Immediately/i });
    await reattachStartSwitch.scrollIntoViewIfNeeded();
    await reattachStartSwitch.click(); // Save as Draft
    await page.getByRole('button', { name: 'Save Draft' }).click();
    await page.waitForTimeout(600);
    await page.getByRole('tab', { name: /Artifacts/i }).click();
    await page.waitForTimeout(450);
    await page
      .getByText('duo-report.md')
      .or(page.locator('[aria-label*="duo-report.md"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });

    // Select original running task again before Stop verification
    await taskCardLoc.click();
    await page.waitForTimeout(300);

    // 4. Stop Task while running (with confirmation modal: Cancel first, then Confirm Stop)
    await page.getByRole('button', { name: 'Stop' }).first().click();
    await page.getByText('Stop Running Task?').waitFor({ state: 'visible', timeout: 8000 });
    await page.getByRole('button', { name: 'Cancel' }).last().click();
    await page.getByText('Stop Running Task?').waitFor({ state: 'hidden', timeout: 8000 });

    await page.getByRole('button', { name: 'Stop' }).first().click();
    await page.getByText('Stop Running Task?').waitFor({ state: 'visible', timeout: 8000 });
    await page.getByRole('button', { name: 'Confirm Stop' }).click();
    await page
      .getByText('STOPPED')
      .or(page.locator('[aria-label*="STOPPED"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
    await page
      .getByRole('button', { name: 'Start #1' })
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '06-duo-stopped.png') });

    // Re-start stopped task via confirmation modal and confirm LIVE FOLLOWING returns
    await page.getByRole('button', { name: 'Start #1' }).first().click();
    await page.getByText('Start Task at Top (#1)?').waitFor({ state: 'visible', timeout: 8000 });
    await page.getByRole('button', { name: 'Confirm Start #1' }).click();
    await page
      .getByText('LIVE FOLLOWING')
      .or(page.locator('[aria-label*="LIVE FOLLOWING"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });

    // 4b. Verify History fetches 20 items initially and Load More loads the remaining items
    await page
      .locator('[aria-label*="History"]')
      .or(page.getByRole('button', { name: /History/i }))
      .or(page.getByText('History', { exact: true }))
      .first()
      .click();
    const showingHeader = page.getByText(/Showing 20 of 2[34] tasks/i).first();
    await showingHeader.waitFor({ state: 'visible', timeout: 8000 });
    const headerBox = await showingHeader.boundingBox();
    await page.mouse.move(
      headerBox ? headerBox.x + headerBox.width / 2 : 260,
      headerBox ? headerBox.y + headerBox.height + 60 : 360
    );
    await page.mouse.wheel(0, 2600);
    await page.waitForTimeout(500);
    const loadMoreHist = page.getByRole('button', { name: /Load More \(20 of 2[34]\)/i }).first();
    await loadMoreHist.waitFor({ state: 'visible', timeout: 8000 });
    await loadMoreHist.click();
    await page.mouse.wheel(0, -2400);
    await page.waitForTimeout(400);
    await page.getByText(/History \(2[34]\)/i).first().waitFor({ state: 'visible', timeout: 8000 });

    // 5. Verify wider Duo 2 open landscape (1114x720) & zero horizontal scroll
    await page.setViewportSize({ width: 1114, height: 720 });
    await page.waitForTimeout(400);
    const hasHorizOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert.equal(hasHorizOverflow, false, 'Page should have zero horizontal scroll overflow.');
    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('\n')}`);
    assert.deepEqual(consoleErrors, [], `Console/RenderFlex errors: ${consoleErrors.join('\n')}`);

    console.log('✅ Playwright Flutter Web Duo Landscape E2E passed with 0 errors!');
  } catch (err) {
    try {
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '00-failure.png') });
    } catch (_) {}
    if (pageErrors.length) console.error('Page errors:', pageErrors);
    if (consoleErrors.length) console.error('Console errors:', consoleErrors);
    throw err;
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((resolve) => webServer.close(resolve));
    await backend.close();
  }
}

runPlaywrightDuoE2E().catch((err) => {
  console.error(`❌ Playwright Duo E2E failed: ${err.stack || err.message}`);
  process.exit(1);
});
