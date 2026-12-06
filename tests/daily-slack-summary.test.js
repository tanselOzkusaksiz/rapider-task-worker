const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const {
  getNycDateString,
  getPreviousNycDateString,
  collectDailyTaskSummary,
  buildSlackPayload,
  sendSlackWebhook,
} = require('../scripts/send-daily-slack-task-summary');

test('NYC date helpers handle UTC midnight crossover and previous NYC day accurately', () => {
  // 2026-12-06T03:30:00Z is 2026-12-05 22:30 EST (America/New_York)
  assert.equal(getNycDateString('2026-12-06T03:30:00.000Z'), '2026-12-05');
  // 2026-12-06T05:30:00Z is 2026-12-06 00:30 EST (America/New_York)
  assert.equal(getNycDateString('2026-12-06T05:30:00.000Z'), '2026-12-06');

  // Previous NYC day from 2026-12-06 08:00 AM EST (13:00Z) is 2026-12-05
  assert.equal(getPreviousNycDateString('2026-12-06T13:00:00.000Z'), '2026-12-05');
  // Previous NYC day when UTC is already 2026-12-06T02:00Z (still 2026-12-05 21:00 EST) is 2026-12-04
  assert.equal(getPreviousNycDateString('2026-12-06T02:00:00.000Z'), '2026-12-04');
});

test('collectDailyTaskSummary deduplicates API history, local ledgers & page-build-queue by NYC day', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapider-slack-sum-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const workerExecDir = path.join(tmpDir, 'worker-exec');
  const appsExecDir = path.join(tmpDir, 'apps-exec');
  const pageQueueFile = path.join(tmpDir, 'page-build-queue.json');
  fs.mkdirSync(workerExecDir, { recursive: true });
  fs.mkdirSync(appsExecDir, { recursive: true });

  // Local worker ledger recorded under UTC date 2026-12-06, but 03:00Z is 2026-12-05 22:00 NYC
  fs.writeFileSync(
    path.join(workerExecDir, 'task-executions-2026-12-06.json'),
    JSON.stringify({
      date: '2026-12-06',
      executions: [
        {
          workItemId: 'wi-1',
          projectId: 'proj-a',
          workspaceName: 'Acme Corp',
          title: 'Q4 Revenue Summary',
          status: 'resolved',
          model: 'gemini-4-hydrogen-medium',
          completedAt: '2026-12-06T03:00:00.000Z',
        },
        {
          workItemId: 'wi-local-only',
          projectId: 'proj-b',
          workspaceName: 'Beta Ops',
          title: 'Inventory CSV Export',
          status: 'resolved',
          model: 'gemini-4-hydrogen-high',
          completedAt: '2026-12-05T18:15:00.000Z',
        },
      ],
    }),
    'utf8'
  );

  // API history overrides wi-1 with authoritative resolvedModel and adds wi-failed
  const historyItems = [
    {
      id: 'wi-1',
      projectId: 'proj-a',
      workspaceName: 'Acme Corp',
      title: 'Q4 Revenue Summary',
      status: 'resolved',
      preferredModel: 'gemini-4-hydrogen-medium',
      updatedDate: '2026-12-06T03:00:05.000Z',
      execution: {
        status: 'resolved',
        resolvedModel: 'gemini-4-hydrogen-high',
        finishedAt: '2026-12-06T03:00:00.000Z',
      },
    },
    {
      id: 'wi-failed',
      projectId: 'proj-c',
      workspaceName: 'Gamma Inc',
      title: 'Empty Table Report',
      status: 'failed',
      updatedDate: '2026-12-05T19:00:00.000Z',
      execution: {
        status: 'failed',
        resolvedModel: 'gemini-4-carbon-medium',
        finishedAt: '2026-12-05T19:00:00.000Z',
      },
    },
    {
      // Different NYC day (2026-12-06 06:00Z = 01:00 EST) -> excluded from 2026-12-05
      id: 'wi-next-day',
      projectId: 'proj-a',
      workspaceName: 'Acme Corp',
      title: 'Next Day Task',
      status: 'resolved',
      execution: {
        status: 'resolved',
        resolvedModel: 'gemini-4-hydrogen-high',
        finishedAt: '2026-12-06T06:00:00.000Z',
      },
    },
  ];

  // App/workflow tasks ledger
  fs.writeFileSync(
    path.join(appsExecDir, 'task-executions-2026-12-05.json'),
    JSON.stringify({
      date: '2026-12-05',
      executions: [
        {
          taskId: 'app-t1',
          appName: 'Rapider CRM',
          targetFile: 'pages/forecasts/forecasts.html',
          status: 'In Review',
          model: 'gemini-4-hydrogen-high',
          content: 'Add date range filter on forecasts',
          completedAt: '2026-12-05T20:00:00.000Z',
        },
      ],
    }),
    'utf8'
  );

  // Page builder queue
  fs.writeFileSync(
    pageQueueFile,
    JSON.stringify({
      apps: [
        {
          appKey: 'feedback360',
          appName: 'Rapider 360 Feedback',
          pages: [
            {
              route: 'action-plan',
              name: 'Action Plan',
              status: 'completed',
              completedAt: '2026-12-05T21:10:00.000Z',
            },
            {
              route: 'cycles',
              name: 'Review Cycles',
              status: 'completed',
              completedAt: '2026-12-06T06:10:00.000Z', // 2026-12-06 NYC -> excluded
            },
          ],
        },
      ],
    }),
    'utf8'
  );

  const summary = await collectDailyTaskSummary({
    targetDate: '2026-12-05',
    workerExecDir,
    appsExecDir,
    pageQueueFile,
    historyItems,
  });

  assert.equal(summary.targetDate, '2026-12-05');
  assert.equal(summary.counts.workspaceCompleted, 2); // wi-1 + wi-local-only
  assert.equal(summary.counts.appTasksCompleted, 1); // app-t1
  assert.equal(summary.counts.pagesCompleted, 1); // action-plan
  assert.equal(summary.counts.totalCompleted, 4);
  assert.equal(summary.counts.totalNonCompleted, 1);
  assert.equal(summary.counts.otherOutcomes.failed, 1);

  const hHigh = summary.models.find((m) => m.modelId === 'gemini-4-hydrogen-high');
  const orch = summary.models.find((m) => m.modelId === 'gemini-pro-orchestrator');
  const carbon = summary.models.find((m) => m.modelId === 'gemini-4-carbon-medium');
  assert.deepEqual(
    { hHigh: hHigh?.completed, orch: orch?.completed, carbonRuns: carbon?.totalRuns, carbonCompleted: carbon?.completed },
    { hHigh: 3, orch: 1, carbonRuns: 1, carbonCompleted: 0 }
  );
});

test('buildSlackPayload produces valid Block Kit <= 3000 chars and sendSlackWebhook delivers HTTP 200', async (t) => {
  const manyItems = Array.from({ length: 30 }, (_, i) => ({
    id: `item-${i}`,
    stream: 'workspace',
    context: `Workspace ${i + 1}`,
    title: `Very Detailed Analytics Report Task #${i + 1} with Extra Descriptive Text`,
    status: 'resolved',
    modelId: 'gemini-4-hydrogen-high',
    completedAt: '2026-12-05T15:00:00.000Z',
  }));

  const payload = buildSlackPayload(
    {
      targetDate: '2026-12-05',
      timezone: 'America/New_York',
      counts: {
        totalCompleted: 30,
        workspaceCompleted: 30,
        appTasksCompleted: 0,
        pagesCompleted: 0,
        totalNonCompleted: 0,
        otherOutcomes: { failed: 0, pending: 0, rejected: 0, cancelled: 0, other: 0 },
      },
      models: [
        {
          modelId: 'gemini-4-hydrogen-high',
          label: 'Gemini 4 Hydrogen (High)',
          completed: 30,
          nonCompleted: 0,
          totalRuns: 30,
        },
      ],
      completedItems: manyItems,
      warnings: [],
    },
    { now: new Date('2026-12-06T13:00:00.000Z') }
  );

  assert.ok(Array.isArray(payload.blocks) && payload.blocks.length >= 4);
  for (const block of payload.blocks) {
    if (block.type === 'section' && block.text?.text) {
      assert.ok(block.text.text.length <= 3000, `Section exceeded 3000 chars: ${block.text.text.length}`);
    }
  }

  let receivedBody = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      receivedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const { port } = server.address();
  const delivery = await sendSlackWebhook(`http://127.0.0.1:${port}/services/test`, payload);
  assert.equal(delivery.ok, true);
  assert.equal(delivery.status, 200);
  assert.equal(receivedBody.blocks[0].text.text, 'Rapider Daily Tasks Summary — 2026-12-05 (NYC)');
});
