const test = require('node:test');
const assert = require('node:assert/strict');

const {
  filterWorkspacesCreatedAfterPure,
} = require('../scripts/fetch-and-validate-tasks');

test('filterWorkspacesCreatedAfterPure includes only Workspaces strictly created after cutoff', () => {
  const cutoff = '2026-11-01T00:00:00.000Z';
  const input = [
    { id: 'ws-before', name: 'Old Workspace', createdDate: '2026-10-06T13:59:15.263Z' },
    { id: 'ws-exact', name: 'Exact Cutoff', createdDate: '2026-11-01T00:00:00.000Z' },
    { id: 'ws-after-1', name: 'Nov Workspace', createdDate: '2026-11-01T00:00:01.000Z' },
    { id: 'ws-after-2', name: 'Dec Workspace', createdDate: '2026-12-08T09:11:09.523Z' },
    { id: 'ws-missing', name: 'No CreatedDate' },
  ];

  const filtered = filterWorkspacesCreatedAfterPure(input, cutoff);
  assert.deepEqual(
    filtered.map((p) => p.id),
    ['ws-after-1', 'ws-after-2']
  );
});

test('filterWorkspacesCreatedAfterPure returns original array when cutoff is empty or invalid', () => {
  const input = [{ id: 'ws-1', createdDate: '2026-10-01T00:00:00.000Z' }];
  assert.deepEqual(filterWorkspacesCreatedAfterPure(input, ''), input);
  assert.deepEqual(filterWorkspacesCreatedAfterPure(input, 'not-a-date'), input);
});
