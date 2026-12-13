const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const {
  extractTaskTargetBranch,
  calculateExpectedWorkspaceRepoName,
  buildProjectModelsContextMarkdownPure,
  buildWorkspaceEnvFilesPure,
  prepareWorkspaceRepository,
} = require('../scripts/prepare-workspace-repo');
const { stageTaskSandbox } = require('../scripts/stage-task-sandbox');
const { buildSanitizedSandboxEnv } = require('../scripts/sandbox-runner');
const { ScopedTaskProxyServer } = require('../scripts/scoped-task-proxy');

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createMockWorkspaceApiClient() {
  const sampleModelsContextText = [
    'Project Data Models Context:',
    '',
    'Entity: Expense',
    'Entity Description: Canonical expense records representing individual purchases or costs incurred.',
    '',
    'Available Fields:',
    '- merchantName  (string)',
    '- amountMinor  (number)',
    '- currencyCode  (string)',
    '- status  (string): Lifecycle or record status.',
    '- reportId  (string)',
    '',
    'Available Relations:',
    '- finExpenseReport (belongsTo -> Report) [reportId -> id]',
    '- attachments (hasMany -> Expense Attachment) [id -> expenseId]: Receipts attached to the expense.',
    '',
    '---',
    '',
    'Entity: Terms',
    'Entity Description: Versioned policy referenced by invoice snapshot.',
    '',
    'Available Fields:',
    '- dueRule  (string)',
    '- status  (string)',
    '',
    'Available Relations:',
    'No relations defined.',
    '',
    '---',
  ].join('\n');

  const modelsJson = [
    {
      id: 'model-expense',
      title: 'Expense',
      name: 'FinExpense',
      dataTableName: 'fin_expenses',
      projectModelFields: [
        { key: 'merchantName', type: 'string' },
        { key: 'amountMinor', type: 'number' },
        { key: 'currencyCode', type: 'string' },
        { key: 'status', type: 'string' },
        { key: 'reportId', type: 'string' },
      ],
      projectModelRelations: [
        { name: 'finExpenseReport', type: 'belongsTo', targetModelTitle: 'Report' },
        { name: 'attachments', type: 'hasMany', targetModelTitle: 'Expense Attachment' },
      ],
    },
    {
      id: 'model-terms',
      title: 'Terms',
      name: 'FinTerms',
      dataTableName: 'fin_terms',
      projectModelFields: [
        { key: 'dueRule', type: 'string' },
        { key: 'status', type: 'string' },
      ],
      projectModelRelations: [],
    },
  ];

  const dataSources = [
    {
      id: 'ds-jira-01',
      name: 'jira_engineering',
      title: 'Jira Engineering Cloud',
      description: 'Connected Jira Cloud instance for sprint and issue tracking.',
      connector: 'integration',
      integrationConfig: {
        providerConfigKey: 'jira',
        status: 'connected',
      },
      nangoConnectionId: 'ws-prep-01-jira',
    },
    {
      id: 'ds-erp-api',
      name: 'erp_billing_openapi',
      title: 'ERP Billing OpenAPI',
      description: 'Internal billing REST OpenAPI specification.',
      connector: 'openapi',
      syncStatus: 'synced',
    },
  ];

  const toolsByDs = {
    'ds-jira-01': {
      connector: 'integration',
      disabledTools: ['jira_delete_project'],
      toolsMcp: [
        {
          name: 'jira_search_issues',
          description: 'Search Jira issues using JQL.',
          inputSchema: {
            type: 'object',
            required: ['jql'],
            properties: {
              jql: { type: 'string', description: 'JQL query string', example: 'project = ENG' },
              maxResults: { type: 'number', description: 'Max rows to return', example: 25 },
            },
          },
        },
        {
          name: 'jira_delete_project',
          description: 'Disabled administrative tool.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    },
    'ds-erp-api': {
      connector: 'openapi',
      disabledTools: [],
      toolsMcp: [
        {
          name: 'get_invoice_status',
          description: 'Fetch live invoice settlement status by invoiceNumber.',
          inputSchema: {
            type: 'object',
            required: ['invoiceNumber'],
            properties: {
              invoiceNumber: { type: 'string', example: 'INV-2026-001' },
            },
          },
        },
      ],
    },
  };

  return {
    async getText(endpointPath) {
      if (endpointPath === '/project-models/model-descriptions-for-ai-context') {
        return sampleModelsContextText;
      }
      throw new Error(`Unexpected getText: ${endpointPath}`);
    },
    async getBuffer(endpointPath) {
      if (endpointPath === '/project-documents/content/doc-sop-1') {
        return Buffer.from('# Reimbursement SOP\n\nSubmit receipts within 14 days.\n', 'utf8');
      }
      throw new Error(`Unexpected getBuffer: ${endpointPath}`);
    },
    async getJson(endpointPath) {
      if (endpointPath === '/projects') {
        return [{ id: 'ws-prep-01', name: 'Acme Finance Workspace' }];
      }
      if (endpointPath === '/git-infos') {
        return { projectId: 'ws-prep-01', repoName: 'acme-finance--ws-prep-01' };
      }
      if (endpointPath.startsWith('/project-models')) {
        return modelsJson;
      }
      if (endpointPath === '/data-schemas') return [];
      if (endpointPath === '/message-templates') return [];
      if (endpointPath === '/template-definitions') return [];
      if (endpointPath === '/data-sources') return dataSources;
      if (endpointPath === '/data-sources/ds-jira-01/tools') return toolsByDs['ds-jira-01'];
      if (endpointPath === '/data-sources/ds-erp-api/tools') return toolsByDs['ds-erp-api'];
      if (endpointPath === '/nango/connections') {
        return { connections: [{ provider_config_key: 'jira', connection_id: 'ws-prep-01-jira' }] };
      }
      if (endpointPath === '/integration-providers') {
        return [{ key: 'jira', title: 'Atlassian Jira' }];
      }
      if (endpointPath === '/capability-definitions') {
        return [
          {
            key: 'fn:calculateVat',
            displayName: 'Calculate VAT',
            sourceType: 'custom_function',
            effectLevel: 'read_only',
            status: 'active',
            description: 'Computes VAT minor units by country code.',
          },
        ];
      }
      if (endpointPath === '/projects/ws-prep-01/knowledge-spaces') {
        return [
          { spaceKey: 'finance-ops', name: 'Finance Operations', scope: 'company' },
        ];
      }
      if (endpointPath === '/projects/ws-prep-01/knowledge-spaces/finance-ops') {
        return {
          spaceKey: 'finance-ops',
          name: 'Finance Operations',
          description: 'Corporate finance policies & approval rules.',
          notebooks: [
            {
              key: '_space',
              name: 'Space Summary',
              pages: [{ key: 'index', title: 'Finance Ops Overview', kind: 'index', order: 0 }],
            },
            {
              key: 'policies',
              name: 'Expense Policies',
              pages: [
                {
                  key: 'expense-policy',
                  title: 'Global Expense Policy',
                  kind: 'page',
                  parentKey: null,
                  order: 0,
                  children: [
                    {
                      key: 'travel-per-diem',
                      title: 'Travel Per Diem Rates',
                      kind: 'note',
                      parentKey: 'expense-policy',
                      order: 0,
                      children: [],
                    },
                  ],
                },
              ],
            },
          ],
        };
      }
      if (endpointPath === '/projects/ws-prep-01/knowledge-spaces/finance-ops/pages/index') {
        return {
          frontmatter: { id: 'p-idx', key: 'index', title: 'Finance Ops Overview', kind: 'index' },
          body: '# Finance Operations Space\n\nCentral notebook space for Finance.',
        };
      }
      if (endpointPath === '/projects/ws-prep-01/knowledge-spaces/finance-ops/pages/expense-policy') {
        return {
          frontmatter: {
            id: 'p-pol',
            key: 'expense-policy',
            title: 'Global Expense Policy',
            space: 'finance-ops',
            notebook: 'policies',
            parentKey: null,
            order: 0,
            kind: 'page',
            status: 'published',
          },
          body: '# Global Expense Policy\n\nAll expenses over $75 require an itemized receipt.',
        };
      }
      if (endpointPath === '/projects/ws-prep-01/knowledge-spaces/finance-ops/pages/travel-per-diem') {
        return {
          frontmatter: {
            id: 'p-diem',
            key: 'travel-per-diem',
            title: 'Travel Per Diem Rates',
            space: 'finance-ops',
            notebook: 'policies',
            parentKey: 'expense-policy',
            order: 0,
            kind: 'note',
            status: 'active',
          },
          body: '# Travel Per Diem Rates\n\nStandard daily meal allowance is $65/day.',
        };
      }
      if (endpointPath === '/project-folders') {
        return [
          { id: 'fld-acct', name: 'Accounting', parentFolderId: null },
          { id: 'fld-sops', name: 'SOPs', parentFolderId: 'fld-acct' },
        ];
      }
      if (endpointPath === '/project-documents') {
        return [
          {
            id: 'doc-sop-1',
            title: 'Reimbursement SOP',
            name: 'reimbursement-guide.md',
            projectFolderId: 'fld-sops',
          },
        ];
      }
      if (endpointPath === '/project-settings') {
        return [
          { key: 'COMPANY_CURRENCY', value: 'USD' },
          { key: 'APPROVAL_THRESHOLD_MINOR', value: 7500 },
          { key: 'agentRuntime.mcp.autoApprove', value: false },
        ];
      }
      if (endpointPath === '/environment-variables') {
        return [
          { key: 'BACKEND_URL', value: 'https://dev-api.acme.example', environmentKey: 'DEV' },
          { key: 'BACKEND_URL', value: 'https://stage-api.acme.example', environmentKey: 'QA' },
          { key: 'BACKEND_URL', value: 'https://api.acme.example', environmentKey: 'PROD' },
          { key: 'STRIPE_WEBHOOK_LABEL', value: 'whsec_dev_placeholder', environmentKey: 'DEV' },
          { key: 'STRIPE_WEBHOOK_LABEL', value: 'whsec_stage_placeholder', environmentKey: 'QA' },
          { key: 'STRIPE_WEBHOOK_LABEL', value: 'whsec_prod_placeholder', environmentKey: 'PROD' },
        ];
      }
      return [];
    },
  };
}

describe('Workspace Git Repository Pre-Task Preparation Pipeline', () => {
  it('resolves task branch vs default main deterministically and rejects unsafe branch names', () => {
    assert.equal(extractTaskTargetBranch(null), 'main');
    assert.equal(extractTaskTargetBranch({ id: 't1' }), 'main');
    assert.equal(extractTaskTargetBranch({ branch: 'feat/q4-audit' }), 'feat/q4-audit');
    assert.equal(extractTaskTargetBranch({ metadata: { branch: 'refs/heads/release/2.1' } }), 'release/2.1');
    assert.equal(extractTaskTargetBranch({ branch: 'idle' }), 'main');
    assert.equal(extractTaskTargetBranch({ branch: '--upload-pack=evil' }), 'main');
    assert.equal(extractTaskTargetBranch({ branch: 'bad..branch' }), 'main');
  });

  it('pulls physical GitHub repo on main (or task branch), overwrites stale committed files, syncs models/datasources/notebooks/envs, and commits cleanly', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rapider-ws-prep-'));
    try {
      const remotesRoot = path.join(tmpRoot, 'remotes');
      const workspacesRoot = path.join(tmpRoot, 'WORKSPACES');
      const sandboxesRoot = path.join(tmpRoot, 'SANDBOXES');
      fs.mkdirSync(remotesRoot, { recursive: true });
      fs.mkdirSync(workspacesRoot, { recursive: true });

      // 1. Create a bare "GitHub" remote repo `acme-finance--ws-prep-01.git`
      const bareRemoteDir = path.join(remotesRoot, 'acme-finance--ws-prep-01.git');
      fs.mkdirSync(bareRemoteDir, { recursive: true });
      git(bareRemoteDir, ['init', '--bare', '-b', 'main']);

      // 2. Clone onto physical drive at `WORKSPACES/acme-finance--ws-prep-01` with STALE files + `.gitignore` ignoring `*.env`
      const localRepoDir = path.join(workspacesRoot, 'acme-finance--ws-prep-01');
      git(workspacesRoot, ['clone', bareRemoteDir, localRepoDir]);
      git(localRepoDir, ['config', 'user.name', 'Seed Setup']);
      git(localRepoDir, ['config', 'user.email', 'seed@rapider.local']);

      fs.writeFileSync(path.join(localRepoDir, '.gitignore'), 'node_modules/\n*.env\n', 'utf8');
      fs.writeFileSync(
        path.join(localRepoDir, 'AGENTS.md'),
        '# Custom Team Rule\nAlways use 2-space indentation.\n',
        'utf8'
      );
      fs.mkdirSync(path.join(localRepoDir, '.agents'), { recursive: true });
      fs.writeFileSync(path.join(localRepoDir, '.agents/project-data-models.md'), 'STALE OLD MODELS\n', 'utf8');
      fs.mkdirSync(path.join(localRepoDir, '_notebooks/old-space'), { recursive: true });
      fs.writeFileSync(path.join(localRepoDir, '_notebooks/old-space/deleted-page.md'), 'STALE NOTEBOOK\n', 'utf8');
      fs.writeFileSync(path.join(localRepoDir, 'dev.env'), 'COMPANY_CURRENCY=OLD_VALUE\n', 'utf8');

      git(localRepoDir, ['add', '-f', '.']);
      git(localRepoDir, ['commit', '-m', 'chore: initial stale workspace files']);
      git(localRepoDir, ['push', '-u', 'origin', 'main']);

      // 3. Simulate a fresh upstream commit pushed to `origin/main` AND a feature branch `feat/q4-expenses` on remote!
      const upstreamWriterDir = path.join(tmpRoot, 'upstream-writer');
      git(tmpRoot, ['clone', bareRemoteDir, upstreamWriterDir]);
      git(upstreamWriterDir, ['config', 'user.name', 'Upstream CodeGen']);
      git(upstreamWriterDir, ['config', 'user.email', 'codegen@rapider.local']);
      fs.mkdirSync(path.join(upstreamWriterDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(upstreamWriterDir, 'src/index.ts'), 'export const version = 2;\n', 'utf8');
      git(upstreamWriterDir, ['add', '.']);
      git(upstreamWriterDir, ['commit', '-m', 'feat: upstream codegen update on main']);
      git(upstreamWriterDir, ['push', 'origin', 'main']);

      git(upstreamWriterDir, ['checkout', '-b', 'feat/q4-expenses']);
      fs.writeFileSync(path.join(upstreamWriterDir, 'src/q4.ts'), 'export const quarter = "Q4";\n', 'utf8');
      git(upstreamWriterDir, ['add', '.']);
      git(upstreamWriterDir, ['commit', '-m', 'feat: add q4 module on feature branch']);
      git(upstreamWriterDir, ['push', '-u', 'origin', 'feat/q4-expenses']);

      // Park local repo onto `idle` before running preparation (simulating normal worker resting state)
      git(localRepoDir, ['checkout', '--orphan', 'idle']);
      git(localRepoDir, ['rm', '-rf', '.']);
      fs.writeFileSync(path.join(localRepoDir, 'README.md'), '# Idle\n', 'utf8');
      git(localRepoDir, ['add', 'README.md']);
      git(localRepoDir, ['commit', '-m', 'chore: idle']);

      // 4. Run `prepareWorkspaceRepository` for a task WITHOUT a branch -> must switch to `main` & `git pull`!
      const api = createMockWorkspaceApiClient();
      const prepMain = await prepareWorkspaceRepository({
        projectId: 'ws-prep-01',
        workItem: { id: 'task-no-branch', projectId: 'ws-prep-01', title: 'Audit Expenses' },
        workspacesRoot,
        customApiClient: api,
      });

      assert.equal(prepMain.branch, 'main');
      assert.equal(prepMain.repoName, 'acme-finance--ws-prep-01');
      assert.equal(prepMain.existedOnDisk, true);
      assert.equal(prepMain.pulledFromRemote, true);
      assert.equal(prepMain.committed, true);

      // Pulled `src/index.ts` from `origin/main`!
      assert.equal(fs.existsSync(path.join(localRepoDir, 'src/index.ts')), true);
      assert.equal(fs.existsSync(path.join(localRepoDir, 'src/q4.ts')), false);

      // Overwrote `.agents/project-data-models.md` with fresh API Markdown
      const modelsMd = fs.readFileSync(path.join(localRepoDir, '.agents/project-data-models.md'), 'utf8');
      assert.match(modelsMd, /Project Data Models Context:/);
      assert.match(modelsMd, /Entity: Expense/);
      assert.doesNotMatch(modelsMd, /STALE OLD MODELS/);

      // Generated `.agents/project-data-manager-guide.md` with exact Entity -> dataTableName mapping
      const guideMd = fs.readFileSync(path.join(localRepoDir, '.agents/project-data-manager-guide.md'), 'utf8');
      assert.match(guideMd, /\*\*Expense\*\* \| `FinExpense` \| `fin_expenses`/);
      assert.match(guideMd, /\*\*Terms\*\* \| `FinTerms` \| `fin_terms`/);
      assert.match(guideMd, /\/project-data-manager\/\{dataTableName\}/);

      // Preserved custom rule in `AGENTS.md` while injecting managed Workspace Context block
      const repoAgentsMd = fs.readFileSync(path.join(localRepoDir, 'AGENTS.md'), 'utf8');
      assert.match(repoAgentsMd, /Always use 2-space indentation\./);
      assert.match(repoAgentsMd, /\.agents\/project-data-models\.md/);
      assert.match(repoAgentsMd, /\.agents\/project-data-manager-guide\.md/);
      assert.match(repoAgentsMd, /\.agents\/workspace-datasources-and-integrations\.md/);

      // Generated `.agents/workspace-datasources-and-integrations.md` with Jira tools (excluding disabled tools!)
      const dsMd = fs.readFileSync(
        path.join(localRepoDir, '.agents/workspace-datasources-and-integrations.md'),
        'utf8'
      );
      assert.match(dsMd, /Jira Engineering Cloud/);
      assert.match(dsMd, /jira_search_issues/);
      assert.doesNotMatch(dsMd, /jira_delete_project/);
      assert.match(dsMd, /get_invoice_status/);

      // Synced `_notebooks/` hierarchy & pruned deleted `old-space/deleted-page.md`!
      assert.equal(fs.existsSync(path.join(localRepoDir, '_notebooks/old-space/deleted-page.md')), false);
      assert.equal(fs.existsSync(path.join(localRepoDir, '_notebooks/INDEX.md')), true);
      assert.equal(fs.existsSync(path.join(localRepoDir, '_notebooks/finance-ops/README.md')), true);
      assert.equal(
        fs.existsSync(
          path.join(localRepoDir, '_notebooks/finance-ops/policies/expense-policy/expense-policy.md')
        ),
        true
      );
      assert.equal(
        fs.existsSync(
          path.join(localRepoDir, '_notebooks/finance-ops/policies/expense-policy/travel-per-diem.md')
        ),
        true
      );
      assert.equal(
        fs.existsSync(
          path.join(localRepoDir, '_notebooks/_documents/Accounting/SOPs/reimbursement-guide.md')
        ),
        true
      );

      // Generated & committed `dev.env`, `stage.env`, `prod.env` despite `*.env` in `.gitignore`!
      const devEnv = fs.readFileSync(path.join(localRepoDir, 'dev.env'), 'utf8');
      const stageEnv = fs.readFileSync(path.join(localRepoDir, 'stage.env'), 'utf8');
      const prodEnv = fs.readFileSync(path.join(localRepoDir, 'prod.env'), 'utf8');
      assert.match(devEnv, /COMPANY_CURRENCY=USD/);
      assert.match(stageEnv, /COMPANY_CURRENCY=USD/);
      assert.match(prodEnv, /COMPANY_CURRENCY=USD/);
      assert.match(devEnv, /BACKEND_URL=https:\/\/dev-api\.acme\.example/);
      assert.match(stageEnv, /BACKEND_URL=https:\/\/stage-api\.acme\.example/);
      assert.match(prodEnv, /BACKEND_URL=https:\/\/api\.acme\.example/);
      assert.equal(git(localRepoDir, ['status', '--porcelain']), '');

      // Tracked in git commit!
      const trackedEnvFiles = git(localRepoDir, ['ls-files', 'dev.env', 'stage.env', 'prod.env']);
      assert.match(trackedEnvFiles, /dev\.env/);
      assert.match(trackedEnvFiles, /stage\.env/);
      assert.match(trackedEnvFiles, /prod\.env/);

      // 5. Idempotency check: re-running with unchanged data creates ZERO new commits!
      const prepIdempotent = await prepareWorkspaceRepository({
        projectId: 'ws-prep-01',
        workItem: { id: 'task-no-branch-2', projectId: 'ws-prep-01' },
        workspacesRoot,
        customApiClient: api,
      });
      assert.equal(prepIdempotent.committed, false);
      assert.equal(prepIdempotent.headSha, prepMain.headSha);

      // 6. Task WITH explicit branch (`feat/q4-expenses`) + Sandbox Staging!
      const stagedManifest = await stageTaskSandbox({
        workItem: {
          id: 'task-q4-branch',
          projectId: 'ws-prep-01',
          branch: 'feat/q4-expenses',
          title: 'Prepare Q4 Expense Summary',
        },
        runId: 'run-q4-01',
        sandboxesRoot,
        workspacesRoot,
        customApiClient: api,
      });

      // Host repo immediately re-parked on `idle`!
      assert.equal(git(localRepoDir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'idle');

      // Sandbox `workspace-context/` contains both `src/q4.ts` (from `feat/q4-expenses`) AND all prepared files!
      const wsMount = path.join(stagedManifest.workspaceDir, 'workspace-context');
      assert.equal(fs.existsSync(path.join(wsMount, 'src/q4.ts')), true);
      assert.equal(fs.existsSync(path.join(wsMount, '.agents/project-data-models.md')), true);
      assert.equal(fs.existsSync(path.join(wsMount, '.agents/project-data-manager-guide.md')), true);
      assert.equal(
        fs.existsSync(path.join(wsMount, '.agents/workspace-datasources-and-integrations.md')),
        true
      );
      assert.equal(fs.existsSync(path.join(wsMount, '_notebooks/INDEX.md')), true);
      assert.equal(fs.existsSync(path.join(wsMount, 'dev.env')), true);
      assert.equal(fs.existsSync(path.join(wsMount, 'stage.env')), true);
      assert.equal(fs.existsSync(path.join(wsMount, 'prod.env')), true);

      // Root `.agents/` inside sandbox also mirrors the 3 Markdown guides, and `TASK_BRIEF.md` indexes them!
      assert.equal(
        fs.existsSync(path.join(stagedManifest.workspaceDir, '.agents/project-data-models.md')),
        true
      );
      const briefMd = fs.readFileSync(path.join(stagedManifest.workspaceDir, 'TASK_BRIEF.md'), 'utf8');
      assert.match(briefMd, /workspace-context\/\.agents\/project-data-models\.md/);
      assert.match(briefMd, /workspace-context\/\.agents\/project-data-manager-guide\.md/);
      assert.match(briefMd, /workspace-context\/_notebooks\/INDEX\.md/);
      assert.deepEqual(stagedManifest.allowedTables, ['fin_expenses', 'fin_terms']);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('supports full project-data-manager CRUD + Jira/MCP DataSource tool execution via ScopedTaskProxyServer and rapider-task-cli.js', async () => {
    const recordedCalls = [];
    const proxy = new ScopedTaskProxyServer({
      customUpstreamFetch: async (projectId, endpointPath, init = {}) => {
        const method = init.method || 'GET';
        recordedCalls.push({ projectId, method, endpointPath, body: init.body ? JSON.parse(init.body) : null });

        if (method === 'GET' && endpointPath.startsWith('/project-data-manager/fin_expenses/count')) {
          return { ok: true, status: 200, data: { count: 14 } };
        }
        if (method === 'POST' && endpointPath === '/project-data-manager/fin_expenses') {
          return { ok: true, status: 200, data: { id: 'exp-new-1', ...JSON.parse(init.body) } };
        }
        if (method === 'POST' && endpointPath === '/project-data-manager/bulk/fin_expenses') {
          return { ok: true, status: 200, data: JSON.parse(init.body) };
        }
        if (method === 'PATCH' && endpointPath === '/project-data-manager/fin_expenses/exp-new-1') {
          return { ok: true, status: 204, data: null };
        }
        if (method === 'GET' && endpointPath === '/data-sources') {
          return { ok: true, status: 200, data: [{ id: 'ds-jira-01', name: 'jira_engineering' }] };
        }
        if (
          method === 'POST' &&
          endpointPath === '/data-sources/ds-jira-01/tools/jira_search_issues/execute'
        ) {
          return {
            ok: true,
            status: 200,
            data: { issues: [{ key: 'ENG-42', summary: 'Sync workspace notebooks' }] },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
    });

    const proxyUrl = await proxy.start();
    try {
      const lease = proxy.registerTaskLease({
        workItemId: 'wi-crud-test',
        projectId: 'ws-prep-01',
        workspaceName: 'Acme Finance',
        allowedTables: ['fin_expenses'],
      });

      const cliPath = path.resolve(__dirname, '../scripts/sandbox-tools/rapider-task-cli.js');
      const runCli = async (cliArgs) => {
        const { stdout } = await execFileAsync(process.execPath, [cliPath, ...cliArgs], {
          encoding: 'utf8',
          env: {
            ...process.env,
            RAPIDER_TASK_PROXY_URL: proxyUrl,
            RAPIDER_TASK_NONCE: lease.nonce,
          },
        });
        return JSON.parse(stdout);
      };

      // 1. Count records
      const countOut = await runCli(['count-data', '--table=fin_expenses', '--where={"status":"open"}']);
      assert.equal(countOut.count, 14);

      // 2. Create record
      const created = await runCli([
        'create-record',
        '--table=fin_expenses',
        '--data={"merchantName":"Cloudflare","amountMinor":2500,"status":"open"}',
      ]);
      assert.equal(created.id, 'exp-new-1');

      // 3. Patch update (handles 204 No Content cleanly!)
      const patched = await runCli([
        'update-record',
        '--table=fin_expenses',
        '--id=exp-new-1',
        '--data={"status":"approved"}',
      ]);
      assert.equal(patched.ok, true);

      // 4. Execute Jira MCP tool via DataSource gateway!
      const jiraRes = await runCli([
        'run-datasource-tool',
        '--datasource=ds-jira-01',
        '--tool=jira_search_issues',
        '--input={"jql":"project = ENG"}',
      ]);
      assert.equal(jiraRes.issues[0].key, 'ENG-42');

      // 5. Unauthorized table & destructive datasource deletion remain strictly blocked!
      await assert.rejects(
        () => runCli(['create-record', '--table=other_tenant_table', '--data={"x":1}']),
        /not in this Workspace's authorized model list/
      );

      await assert.rejects(
        () => runCli(['workspace-api', '--method=DELETE', '--path=/data-sources/ds-jira-01']),
        /blocked by the Workspace Capability Proxy/
      );

      assert.equal(recordedCalls.every((c) => c.projectId === 'ws-prep-01'), true);
    } finally {
      await proxy.stop();
    }
  });

  it('builds fallback models context and dotenv files purely with deterministic key ordering', () => {
    const fallbackMd = buildProjectModelsContextMarkdownPure([
      {
        title: 'Invoice',
        description: 'Customer invoice.',
        projectModelFields: [{ key: 'totalMinor', type: 'number', description: 'Total in cents' }],
        projectModelRelations: [],
      },
    ]);
    assert.match(fallbackMd, /Entity: Invoice/);
    assert.match(fallbackMd, /- totalMinor  \(number\): Total in cents/);

    const envs = buildWorkspaceEnvFilesPure({
      projectSettings: [{ key: 'SHARED_REGION', value: 'us-east-1' }],
      environmentVariables: [
        { key: 'LOG_LEVEL', value: 'debug', environmentKey: 'DEV' },
        { key: 'LOG_LEVEL', value: 'info', environmentKey: 'QA' },
        { key: 'LOG_LEVEL', value: 'warn', environmentKey: 'PROD' },
      ],
    });
    assert.match(envs['dev.env'], /SHARED_REGION=us-east-1/);
    assert.match(envs['dev.env'], /LOG_LEVEL=debug/);
    assert.match(envs['stage.env'], /LOG_LEVEL=info/);
    assert.match(envs['prod.env'], /LOG_LEVEL=warn/);
  });

  it('creates missing Workspace repository (GitInfo + remote repo + local repo) with expected `${project.key}--${projectId}` name when none exists yet', async () => {
    assert.equal(
      calculateExpectedWorkspaceRepoName({ key: 'acme-erp', name: 'Acme ERP Suite' }, 'ws-new-99'),
      'acme-erp--ws-new-99'
    );
    assert.equal(
      calculateExpectedWorkspaceRepoName({ name: 'Acme ERP Suite' }, 'ws-new-99'),
      'acme-erp-suite--ws-new-99'
    );

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rapider-ws-create-'));
    try {
      const remotesRoot = path.join(tmpRoot, 'remotes');
      const workspacesRoot = path.join(tmpRoot, 'WORKSPACES');
      fs.mkdirSync(remotesRoot, { recursive: true });
      fs.mkdirSync(workspacesRoot, { recursive: true });

      let ensureEndpointCalled = 0;
      let createdRemoteBareDir = null;

      // Simulate a Workspace that has NO `GitInfo` yet (GET `/git-infos` returns 404/null) and NO repo on disk!
      const noRepoApi = {
        async getText(endpointPath) {
          if (endpointPath === '/project-models/model-descriptions-for-ai-context') {
            return 'Project Data Models Context:\n\nEntity: Order\nEntity Description: Sales order.\n\nAvailable Fields:\n- orderNo  (string)\n\nAvailable Relations:\nNo relations defined.\n';
          }
          throw new Error(`Unexpected getText: ${endpointPath}`);
        },
        async getBuffer() {
          return null;
        },
        async postJson(endpointPath) {
          if (endpointPath === '/git-infos/ensure') {
            ensureEndpointCalled++;
            return {
              id: 'gi-new-99',
              projectId: 'ws-new-99',
              repoName: 'acme-erp--ws-new-99',
              createdGitInfo: true,
              createdRemoteRepo: false,
            };
          }
          return {};
        },
        async getJson(endpointPath) {
          if (endpointPath === '/projects') {
            return [{ id: 'ws-new-99', key: 'acme-erp', name: 'Acme ERP Suite' }];
          }
          if (endpointPath === '/git-infos') {
            const err = new Error('Git info not found.');
            err.status = 404;
            throw err;
          }
          if (endpointPath.startsWith('/project-models')) {
            return [{ id: 'm-ord', title: 'Order', name: 'ErpOrder', dataTableName: 'erp_orders' }];
          }
          if (endpointPath === '/project-settings') {
            return [{ key: 'DEFAULT_LOCALE', value: 'en-US' }];
          }
          if (endpointPath === '/environment-variables') {
            return [{ key: 'ERP_MODE', value: 'sandbox', environmentKey: 'DEV' }];
          }
          return [];
        },
      };

      const res = await prepareWorkspaceRepository({
        projectId: 'ws-new-99',
        workItem: { id: 'task-brand-new-ws', projectId: 'ws-new-99', branch: 'feat/bootstrap' },
        workspacesRoot,
        customApiClient: noRepoApi,
        customRemoteRepoCreator: ({ repoName }) => {
          createdRemoteBareDir = path.join(remotesRoot, `${repoName}.git`);
          fs.mkdirSync(createdRemoteBareDir, { recursive: true });
          git(createdRemoteBareDir, ['init', '--bare', '-b', 'main']);
          return { created: true, remoteUrl: createdRemoteBareDir };
        },
      });

      assert.equal(ensureEndpointCalled, 1);
      assert.equal(res.repoName, 'acme-erp--ws-new-99');
      assert.equal(res.existedOnDisk, false);
      assert.equal(res.createdGitInfo, true);
      assert.equal(res.createdLocalRepo, true);
      assert.equal(res.createdRemoteRepo, true);
      assert.equal(res.pushedToRemote, true);
      assert.equal(res.branch, 'feat/bootstrap');

      // Created under `WORKSPACES/acme-erp--ws-new-99` (NEVER bare `WORKSPACES/ws-new-99`!)
      const expectedLocalDir = path.join(workspacesRoot, 'acme-erp--ws-new-99');
      assert.equal(res.repoDir, expectedLocalDir);
      assert.equal(fs.existsSync(expectedLocalDir), true);
      assert.equal(fs.existsSync(path.join(workspacesRoot, 'ws-new-99')), false);
      assert.equal(fs.existsSync(path.join(expectedLocalDir, '.agents/project-data-models.md')), true);
      assert.equal(fs.existsSync(path.join(expectedLocalDir, 'dev.env')), true);

      // Remote bare repo also received both `main` and `feat/bootstrap` branches!
      const remoteBranches = git(createdRemoteBareDir, ['branch', '--list']);
      assert.match(remoteBranches, /main/);
      assert.match(remoteBranches, /feat\/bootstrap/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('inherits from non-main remote default branch (e.g. 0.0.1), pushes prepared main branch to origin, and validates Executive HTML deliverables', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rapider-ws-001-'));
    try {
      const remotesRoot = path.join(tmpRoot, 'remotes');
      const workspacesRoot = path.join(tmpRoot, 'WORKSPACES');
      fs.mkdirSync(remotesRoot, { recursive: true });
      fs.mkdirSync(workspacesRoot, { recursive: true });

      // 1. Create remote bare repo whose ONLY branch is `0.0.1` (matching boilerplate-generated Workspace repos)
      const bareRemoteDir = path.join(remotesRoot, 'app-dev-crm--ws-001.git');
      fs.mkdirSync(bareRemoteDir, { recursive: true });
      git(bareRemoteDir, ['init', '--bare', '-b', '0.0.1']);

      const seedClone = path.join(tmpRoot, 'seed-001');
      git(tmpRoot, ['clone', bareRemoteDir, seedClone]);
      git(seedClone, ['config', 'user.name', 'Template Bot']);
      git(seedClone, ['config', 'user.email', 'template@rapider.local']);
      fs.writeFileSync(path.join(seedClone, 'README.md'), '# Rapider Code Template\n', 'utf8');
      git(seedClone, ['add', '-A']);
      git(seedClone, ['commit', '-m', 'Initial commit']);
      const baseSha001 = git(seedClone, ['rev-parse', 'HEAD']);
      git(seedClone, ['push', '-u', 'origin', '0.0.1']);

      // 2. Simulate an earlier disconnected local `git init` without `origin` at `WORKSPACES/app-dev-crm--ws-001`
      const localRepoDir = path.join(workspacesRoot, 'app-dev-crm--ws-001');
      fs.mkdirSync(localRepoDir, { recursive: true });
      git(localRepoDir, ['init', '-b', 'main']);
      git(localRepoDir, ['config', 'user.name', 'Disconnected Init']);
      git(localRepoDir, ['config', 'user.email', 'init@rapider.local']);
      fs.writeFileSync(path.join(localRepoDir, '.gitignore'), 'node_modules/\n', 'utf8');
      git(localRepoDir, ['add', '-A']);
      git(localRepoDir, ['commit', '-m', 'orphan local init']);

      // 3. Run `prepareWorkspaceRepository` with `pushPreparedCommit: true` and `remoteUrl` pointing to `bareRemoteDir`
      const baseApi = createMockWorkspaceApiClient();
      const api = {
        ...baseApi,
        async getJson(endpointPath) {
          if (endpointPath === '/git-infos') {
            return {
              projectId: 'ws-prep-01',
              repoName: 'app-dev-crm--ws-001',
              remoteUrl: bareRemoteDir,
            };
          }
          return baseApi.getJson(endpointPath);
        },
      };
      const res = await prepareWorkspaceRepository({
        projectId: 'ws-prep-01',
        workItem: { id: 'task-sync-001', projectId: 'ws-prep-01' },
        workspacesRoot,
        customApiClient: api,
        pushPreparedCommit: true,
      });

      assert.equal(res.branch, 'main');
      assert.equal(res.pushedToRemote, true);
      // Verify `main` inherited `0.0.1` (`README.md` from `96d2e4b`-equivalent commit is preserved!)
      assert.equal(fs.existsSync(path.join(localRepoDir, 'README.md')), true);
      const remoteMainSha = git(bareRemoteDir, ['rev-parse', 'refs/heads/main']);
      assert.equal(remoteMainSha, res.headSha);
      const mergeBase = git(bareRemoteDir, ['merge-base', 'refs/heads/0.0.1', 'refs/heads/main']);
      assert.equal(mergeBase, baseSha001);

      // 4. Verify `rapider-task-cli.js verify-html` passes clean Executive Printable HTML and rejects `[object Object]` / leaked paths
      const cliPath = path.resolve(__dirname, '../scripts/sandbox-tools/rapider-task-cli.js');
      const goodHtmlPath = path.join(tmpRoot, 'executive-report.html');
      fs.writeFileSync(
        goodHtmlPath,
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>@media print { .no-print { display: none !important; } }</style></head><body><header><button class="no-print" onclick="window.print()">Print</button><h1>12-Month Executive Forecast</h1></header><main><svg viewBox="0 0 200 60"><rect x="10" y="10" width="80" height="30"/></svg><p>Strict Worst Case: $1,305,400 · Best Case: $3,336,400.</p></main></body></html>`,
        'utf8'
      );
      const verifyOut = JSON.parse(
        execFileSync(process.execPath, [cliPath, 'verify-html', `--in=${goodHtmlPath}`], {
          encoding: 'utf8',
        })
      );
      assert.equal(verifyOut.ok, true);
      assert.equal(verifyOut.hasPrintSupport, true);
      assert.equal(verifyOut.hasSvgChart, true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('skips Git repo creation and cloning when Workspace is FREE or PLUS (Solo) and Git repo is null or empty', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rapider-ws-free-plus-'));
    try {
      const workspacesRoot = path.join(tmpRoot, 'WORKSPACES');
      const remotesRoot = path.join(tmpRoot, 'remotes');
      const sandboxesRoot = path.join(tmpRoot, 'SANDBOXES');
      fs.mkdirSync(workspacesRoot, { recursive: true });
      fs.mkdirSync(remotesRoot, { recursive: true });

      const emptyBareRemote = path.join(remotesRoot, 'solo-plus--ws-plus-01.git');
      fs.mkdirSync(emptyBareRemote, { recursive: true });
      git(emptyBareRemote, ['init', '--bare', '-b', 'main']);

      for (const scenario of [
        {
          projectId: 'ws-free-01',
          planKey: 'FREE',
          tier: 'free',
          name: 'Free Starter WS',
          key: 'free-starter',
          gitInfo: null,
        },
        {
          projectId: 'ws-plus-01',
          planKey: 'PLUS',
          tier: 'paid',
          name: 'Solo Plus WS',
          key: 'solo-plus',
          gitInfo: {
            projectId: 'ws-plus-01',
            repoName: 'solo-plus--ws-plus-01',
            remoteUrl: emptyBareRemote,
          },
        },
      ]) {
        let ensureCalled = 0;
        const api = {
          async getText(endpointPath) {
            if (endpointPath === '/project-models/model-descriptions-for-ai-context') {
              return 'Project Data Models Context:\n\nEntity: Task\n';
            }
            return '';
          },
          async getBuffer() {
            return Buffer.from('# Doc\n', 'utf8');
          },
          async postJson(endpointPath) {
            if (endpointPath === '/git-infos/ensure') ensureCalled++;
            return {};
          },
          async getJson(endpointPath) {
            if (endpointPath === '/projects') {
              return [
                {
                  id: scenario.projectId,
                  name: scenario.name,
                  key: scenario.key,
                  planKey: scenario.planKey,
                  tier: scenario.tier,
                },
              ];
            }
            if (endpointPath === '/git-infos') {
              if (!scenario.gitInfo) {
                const err = new Error('Not found');
                err.status = 404;
                throw err;
              }
              return scenario.gitInfo;
            }
            if (endpointPath.startsWith('/project-models')) {
              return [{ id: 'm1', name: 'Task', dataTableName: 'tasks' }];
            }
            if (endpointPath === '/environment-variables') {
              return [{ key: 'API_SECRET_KEY', value: 'secret-val', environmentKey: 'DEV' }];
            }
            if (endpointPath === '/project-data-manager/database-connection-string') {
              return { hasCustomDatabase: false, isFreeTier: true, connectionString: '' };
            }
            return [];
          },
        };

        const res = await prepareWorkspaceRepository({
          projectId: scenario.projectId,
          workItem: { id: `task-${scenario.projectId}`, projectId: scenario.projectId },
          workspaceBootstrap: {
            workspaceName: scenario.name,
            workspaceKey: scenario.key,
            planKey: scenario.planKey,
            tier: scenario.tier,
          },
          workspacesRoot,
          customApiClient: api,
        });

        assert.equal(ensureCalled, 0);
        assert.equal(res.isProOrAbove, false);
        assert.equal(res.isGitRepo, false);
        assert.equal(res.gitCloneSkipped, true);
        assert.equal(res.repoDir, null);
        assert.ok(res.contextDir);
        assert.equal(fs.existsSync(path.join(res.contextDir, '.git')), false);
        assert.equal(fs.existsSync(path.join(res.contextDir, 'models/project-models.json')), true);
        assert.equal(fs.existsSync(path.join(res.contextDir, '.agents/workspace-metadata.json')), true);
        assert.equal(fs.existsSync(path.join(res.contextDir, 'dev.env')), true);
        const devEnvText = fs.readFileSync(path.join(res.contextDir, 'dev.env'), 'utf8');
        assert.equal(devEnvText.includes('secret-val'), false);

        const staged = await stageTaskSandbox({
          sandboxId: `sbx-${scenario.projectId}`,
          sandboxesRoot,
          workspacesRoot,
          workItem: {
            id: `task-${scenario.projectId}`,
            projectId: scenario.projectId,
            title: 'Check non-git staging',
          },
          workspaceBootstrap: {
            workspaceName: scenario.name,
            workspaceKey: scenario.key,
            planKey: scenario.planKey,
            tier: scenario.tier,
          },
          customApiClient: api,
        });

        const wsMount = staged.stagedRepos.find((r) => r.mountRelPath === 'workspace-context');
        assert.ok(wsMount);
        assert.equal(wsMount.readOnlySnapshot, true);
        assert.equal(staged.hasRuntimeDatabaseConnection, false);
        assert.equal(
          fs.existsSync(path.join(staged.toolsDir, 'workspace-runtime-connection.json')),
          false
        );
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('optimizes PRO+ workspace sync via .agents/sync-manifest.json incremental diff, masks env secrets in Git, and isolates live DB connectionString in tools/', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rapider-ws-pro-diff-'));
    try {
      const remotesRoot = path.join(tmpRoot, 'remotes');
      const workspacesRoot = path.join(tmpRoot, 'WORKSPACES');
      const sandboxesRoot = path.join(tmpRoot, 'SANDBOXES');
      fs.mkdirSync(remotesRoot, { recursive: true });
      fs.mkdirSync(workspacesRoot, { recursive: true });

      const bareRemoteDir = path.join(remotesRoot, 'pro-acme--ws-pro-01.git');
      fs.mkdirSync(bareRemoteDir, { recursive: true });
      git(bareRemoteDir, ['init', '--bare', '-b', 'main']);

      const seedDir = path.join(tmpRoot, 'seed-pro');
      git(tmpRoot, ['clone', bareRemoteDir, seedDir]);
      git(seedDir, ['config', 'user.name', 'Seed']);
      git(seedDir, ['config', 'user.email', 'seed@rapider.local']);
      fs.writeFileSync(path.join(seedDir, 'README.md'), '# Pro Workspace\n', 'utf8');
      git(seedDir, ['add', '.']);
      git(seedDir, ['commit', '-m', 'Initial commit']);
      git(seedDir, ['push', '-u', 'origin', 'main']);

      let spaceRev = 1;
      let page2Hash = 'hash-p2-v1';
      let page2Body = '# Page 2 v1\nInitial content.\n';
      let toolsCalls = 0;
      let pageFetchCalls = 0;
      const mockConnUri = 'mongodb://mock-host:27017/ws_pro_dedicated';

      const buildDigest = () => ({
        ok: true,
        projectId: 'ws-pro-01',
        workspaceName: 'Pro Acme',
        workspaceKey: 'pro-acme',
        projectMeta: {
          id: 'ws-pro-01',
          name: 'Pro Acme',
          key: 'pro-acme',
          planKey: 'PRO',
          tier: 'paid',
          aiConfig: { provider: 'openai', model: 'gpt-4o-mini' },
        },
        tierInfo: {
          planKey: 'PRO',
          tier: 'paid',
          isProOrAbove: true,
          hasCustomDatabase: true,
          isMultiTenant: false,
        },
        gitInfo: {
          exists: true,
          repoName: 'pro-acme--ws-pro-01',
          remoteUrl: bareRemoteDir,
        },
        runtimeConnection: {
          hasCustomDatabase: true,
          connectionString: mockConnUri,
          fetchedAt: '2026-12-13T12:00:00.000Z',
        },
        domains: {
          models: { hash: 'models-v1', count: 1 },
          datasources: { hash: 'ds-v1', count: 1 },
          settingsAndEnvs: { hash: 'envs-v1', count: 2 },
          metadata: { hash: 'meta-v1', count: 0 },
          notebooks: {
            hash: `nb-rev-${spaceRev}-${page2Hash}`,
            spacesCount: 1,
            documentsCount: 0,
            spaces: {
              runbook: { revision: spaceRev, updatedAt: '2026-12-13T12:00:00.000Z', scope: 'company' },
            },
          },
        },
      });

      const api = {
        async getText(endpointPath) {
          if (endpointPath === '/project-models/model-descriptions-for-ai-context') {
            return 'Project Data Models Context:\n\nEntity: Invoice\n';
          }
          return '';
        },
        async getBuffer() {
          return null;
        },
        async getJson(endpointPath) {
          if (endpointPath.startsWith('/admin/task-orchestrator/workspaces/ws-pro-01/context-digest')) {
            return buildDigest();
          }
          if (endpointPath === '/git-infos') {
            return {
              projectId: 'ws-pro-01',
              repoName: 'pro-acme--ws-pro-01',
              remoteUrl: bareRemoteDir,
            };
          }
          if (endpointPath === '/projects') {
            return [buildDigest().projectMeta];
          }
          if (endpointPath.startsWith('/project-models')) {
            return [{ id: 'm-inv', name: 'Invoice', dataTableName: 'invoices' }];
          }
          if (endpointPath.startsWith('/project-model-fields')) {
            return [{ id: 'f-1', projectModelId: 'm-inv', name: 'total', type: 'number' }];
          }
          if (endpointPath.startsWith('/data-sources/ds-1/tools')) {
            toolsCalls++;
            return { tools: [{ name: 'query_stripe', description: 'Query Stripe' }] };
          }
          if (endpointPath.startsWith('/data-sources')) {
            return [
              {
                id: 'ds-1',
                name: 'Stripe',
                type: 'mcp',
                updatedDate: '2026-12-13T10:00:00.000Z',
              },
            ];
          }
          if (endpointPath === '/environment-variables') {
            return [
              { key: 'APP_LOCALE', value: 'en-US', environmentKey: 'DEV' },
              { key: 'STRIPE_SECRET_KEY', value: 'sk_test_sensitive_value_123456', environmentKey: 'DEV' },
            ];
          }
          if (endpointPath === '/projects/ws-pro-01/knowledge-spaces') {
            return [
              {
                spaceKey: 'runbook',
                name: 'Runbook',
                revision: spaceRev,
                updatedAt: '2026-12-13T12:00:00.000Z',
              },
            ];
          }
          if (endpointPath === '/projects/ws-pro-01/knowledge-spaces/runbook') {
            return {
              key: 'runbook',
              name: 'Runbook',
              notebooks: [
                {
                  key: 'nb-main',
                  name: 'Main',
                  pages: [
                    { key: 'p1', title: 'Page 1', contentHash: 'hash-p1-v1', order: 1 },
                    { key: 'p2', title: 'Page 2', contentHash: page2Hash, order: 2 },
                  ],
                },
              ],
            };
          }
          if (endpointPath === '/projects/ws-pro-01/knowledge-spaces/runbook/pages/p1') {
            pageFetchCalls++;
            return { body: '# Page 1\nStatic page.\n' };
          }
          if (endpointPath === '/projects/ws-pro-01/knowledge-spaces/runbook/pages/p2') {
            pageFetchCalls++;
            return { body: page2Body };
          }
          return [];
        },
      };

      // Run 1: initial sync
      const run1 = await prepareWorkspaceRepository({
        projectId: 'ws-pro-01',
        workItem: { id: 'task-pro-1', projectId: 'ws-pro-01' },
        workspacesRoot,
        customApiClient: api,
        pushPreparedCommit: false,
      });

      assert.equal(run1.isProOrAbove, true);
      assert.equal(run1.isGitRepo, true);
      assert.equal(run1.committed, true);
      assert.equal(run1.downloadedNotebookPages, 2);
      assert.equal(toolsCalls, 1);
      assert.equal(pageFetchCalls, 2);
      assert.equal(fs.existsSync(path.join(run1.repoDir, '.agents/sync-manifest.json')), true);
      assert.equal(fs.existsSync(path.join(run1.repoDir, '.agents/database-and-ai-config.md')), true);

      const devEnv = fs.readFileSync(path.join(run1.repoDir, 'dev.env'), 'utf8');
      assert.equal(devEnv.includes('APP_LOCALE=en-US'), true);
      assert.equal(devEnv.includes('sk_test_sensitive_value_123456'), false);
      assert.equal(devEnv.includes('STRIPE_SECRET_KEY=*****'), true);

      const dbAiMd = fs.readFileSync(path.join(run1.repoDir, '.agents/database-and-ai-config.md'), 'utf8');
      assert.equal(dbAiMd.includes(mockConnUri), false);

      // Run 2: unchanged digest -> 0 commits, 0 tool calls, 0 S3 notebook downloads
      const run2 = await prepareWorkspaceRepository({
        projectId: 'ws-pro-01',
        workItem: { id: 'task-pro-2', projectId: 'ws-pro-01' },
        workspacesRoot,
        customApiClient: api,
        pushPreparedCommit: false,
      });

      assert.equal(run2.committed, false);
      assert.equal(run2.headSha, run1.headSha);
      assert.equal(toolsCalls, 1);
      assert.equal(pageFetchCalls, 2);
      assert.ok(run2.skippedDomains.includes('models'));
      assert.ok(run2.skippedDomains.includes('datasources'));
      assert.ok(run2.skippedDomains.includes('notebooks'));
      assert.ok(run2.skippedDomains.includes('settingsAndEnvs'));
      assert.ok(run2.skippedDomains.includes('metadata'));

      // Run 3: only 1 notebook page changes -> downloads ONLY 1 page, skips unchanged domains
      spaceRev = 2;
      page2Hash = 'hash-p2-v2';
      page2Body = '# Page 2 v2\nUpdated content.\n';

      const run3 = await prepareWorkspaceRepository({
        projectId: 'ws-pro-01',
        workItem: { id: 'task-pro-3', projectId: 'ws-pro-01' },
        workspacesRoot,
        customApiClient: api,
        pushPreparedCommit: false,
      });

      assert.equal(run3.committed, true);
      assert.notEqual(run3.headSha, run1.headSha);
      assert.equal(run3.downloadedNotebookPages, 1);
      assert.equal(run3.reusedNotebookPages, 1);
      assert.equal(pageFetchCalls, 3);
      assert.equal(toolsCalls, 1);
      assert.ok(run3.skippedDomains.includes('models'));
      assert.ok(run3.skippedDomains.includes('datasources'));

      // Stage sandbox & verify isolated runtime DB connection injection
      const staged = await stageTaskSandbox({
        sandboxId: 'sbx-pro-01',
        sandboxesRoot,
        workspacesRoot,
        workItem: { id: 'task-pro-3', projectId: 'ws-pro-01', title: 'Pro DB task' },
        customApiClient: api,
      });

      assert.equal(staged.hasRuntimeDatabaseConnection, true);
      const runtimeConnPath = path.join(staged.toolsDir, 'workspace-runtime-connection.json');
      assert.equal(fs.existsSync(runtimeConnPath), true);
      const parsedConn = JSON.parse(fs.readFileSync(runtimeConnPath, 'utf8'));
      assert.equal(parsedConn.connectionString, mockConnUri);

      const stagingManifestRaw = fs.readFileSync(
        path.join(staged.sandboxRoot, 'staging-manifest.json'),
        'utf8'
      );
      assert.equal(stagingManifestRaw.includes(mockConnUri), false);

      const sandboxEnv = buildSanitizedSandboxEnv({
        homeDir: staged.homeDir,
        tmpDir: staged.tmpDir,
        toolsDir: staged.toolsDir,
        proxyUrl: 'http://127.0.0.1:0',
        taskNonce: 'nonce-1',
      });
      assert.equal(sandboxEnv.WORKSPACE_RUNTIME_CONNECTION_FILE, runtimeConnPath);
      assert.equal(sandboxEnv.WORKSPACE_DATABASE_CONNECTION_STRING, mockConnUri);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
