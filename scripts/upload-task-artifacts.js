#!/usr/bin/env node

/**
 * upload-task-artifacts.js
 *
 * Uploads one or more generated task deliverables (.md, .pdf, .csv, .hbs, .json, .html)
 * to the target Workspace's ProjectFile storage (`POST /project-files/upload-files/{folderId}`)
 * under the Workspace's "Task Outputs" folder, returning normalized `WorkItem.contextRefs`
 * entries ready to attach to the WorkItem and WorkItemEvent.
 *
 * Usage:
 *   node scripts/upload-task-artifacts.js --project=<projectId> --id=<workItemId> --file=_artifacts/<id>/report.pdf
 */

const fs = require('fs');
const path = require('path');
const {
  authenticateBase,
  switchActiveProject,
  buildProjectApiKeyHeadersPure,
  fetchWithRetry,
} = require('./rapider-api-auth');

const MIME_BY_EXT = {
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
  '.hbs': 'text/x-handlebars-template',
  '.handlebars': 'text/x-handlebars-template',
  '.html': 'text/html',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

function guessMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function extractExtensionPure(fileNameOrPath) {
  const ext = path.extname(String(fileNameOrPath || '').trim()).toLowerCase();
  return ext.startsWith('.') ? ext.slice(1) : ext;
}

/**
 * Pure helper building a canonical `WorkItem.contextRefs` deliverable entry while
 * preserving the backend S3 storage key (`pf.path`) and marking `role: 'deliverable'`.
 */
function normalizeUploadedArtifactRefPure(pf = {}, localFilePath = '', folderName = 'Task Outputs') {
  const fallbackName = path.basename(localFilePath || pf.name || pf.title || 'artifact');
  const resolvedName = String(pf.name || pf.title || fallbackName).trim() || fallbackName;
  const resolvedExt =
    (typeof pf.extension === 'string' && pf.extension.trim().replace(/^\./, '').toLowerCase()) ||
    extractExtensionPure(resolvedName) ||
    extractExtensionPure(localFilePath);
  const resolvedMime =
    (typeof pf.mimeType === 'string' && pf.mimeType.trim()) ||
    (typeof pf.type === 'string' && pf.type.includes('/') && pf.type.trim()) ||
    guessMimeType(localFilePath || resolvedName);
  const resolvedPath =
    typeof pf.path === 'string' && pf.path.trim()
      ? pf.path.trim()
      : `/${folderName || 'Task Outputs'}/${resolvedName}`;
  let resolvedSize = typeof pf.size === 'number' && Number.isFinite(pf.size) ? pf.size : undefined;
  if (resolvedSize === undefined && localFilePath && fs.existsSync(localFilePath)) {
    try {
      resolvedSize = fs.statSync(localFilePath).size;
    } catch (_) {}
  }

  return {
    type: 'projectFile',
    role: 'deliverable',
    id: pf.id,
    name: resolvedName,
    ...(resolvedExt ? { extension: resolvedExt } : {}),
    mimeType: resolvedMime,
    path: resolvedPath,
    ...(typeof resolvedSize === 'number' ? { size: resolvedSize } : {}),
  };
}

/**
 * Resolves or creates a `"Task Outputs"` ProjectFolder in the target Workspace.
 */
async function ensureWorkspaceTaskOutputsFolder(
  backendUrl,
  projectTokenOrHeaders,
  folderName = 'Task Outputs',
  fetchFn = fetchWithRetry
) {
  const authHeaders =
    typeof projectTokenOrHeaders === 'string'
      ? { Authorization: projectTokenOrHeaders }
      : { ...(projectTokenOrHeaders || {}) };

  const listRes = await fetchFn(`${backendUrl}/project-folders`, {
    headers: authHeaders,
  });
  if (!listRes.ok) {
    throw new Error(`Unable to list Workspace ProjectFolders (HTTP ${listRes.status}).`);
  }
  const folders = await listRes.json().catch(() => []);
  const folderList = Array.isArray(folders) ? folders : [];

  const existingTarget = folderList.find(
    (f) => f && !f.isDeleted && String(f.name || '').toLowerCase() === folderName.toLowerCase()
  );
  if (existingTarget && existingTarget.id) {
    return existingTarget;
  }

  // Locate root folder (no parentFolderId, or '/' / first available folder)
  const rootFolder =
    folderList.find((f) => f && !f.parentFolderId) ||
    folderList.find((f) => f && (f.name === '/' || f.name === 'root')) ||
    folderList[0];

  if (!rootFolder || !rootFolder.id) {
    try {
      const createRootRes = await fetchFn(`${backendUrl}/project-folders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({
          name: folderName,
          isPublic: false,
        }),
      });
      if (createRootRes.ok) {
        const createdRoot = await createRootRes.json().catch(() => null);
        if (createdRoot && createdRoot.id) return createdRoot;
      } else {
        const errText = await createRootRes.text().catch(() => '');
        throw new Error(`HTTP ${createRootRes.status}: ${errText}`);
      }
    } catch (err) {
      throw new Error(
        `Workspace has no root ProjectFolder and creating "${folderName}" failed (${err.message}).`
      );
    }
    throw new Error('Workspace has no root ProjectFolder available for uploading artifacts.');
  }

  // Attempt to create "Task Outputs" child folder; fall back to rootFolder if restricted
  try {
    const createRes = await fetchFn(`${backendUrl}/project-folders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({
        name: folderName,
        parentFolderId: rootFolder.id,
        isPublic: false,
      }),
    });
    if (createRes.ok) {
      const created = await createRes.json().catch(() => null);
      if (created && created.id) return created;
    }
  } catch (_) {}

  return rootFolder;
}

/**
 * Uploads local artifact files to Workspace ProjectFile storage and returns
 * normalized contextRef descriptors.
 *
 * @param {{
 *   projectId: string,
 *   workItemId?: string,
 *   filePaths: string[],
 *   folderName?: string
 * }} params
 * @returns {Promise<Array<{ type: 'projectFile', id: string, name: string, mimeType: string, path: string, size?: number }>>}
 */
async function uploadTaskArtifacts({
  projectId,
  workItemId = '',
  filePaths = [],
  folderName = 'Task Outputs',
  scopedProjectToken = '',
  projectApiKey = null,
  fetchFn = fetchWithRetry,
  authFn = authenticateBase,
  switchProjectFn = switchActiveProject,
}) {
  if (!projectId && !workItemId && !projectApiKey) {
    throw new Error('uploadTaskArtifacts requires projectId, workItemId, or projectApiKey.');
  }
  const validFiles = (filePaths || []).map((p) => path.resolve(p));
  for (const fp of validFiles) {
    if (!fs.existsSync(fp)) {
      throw new Error(`Artifact file does not exist: ${fp}`);
    }
    const lstat = fs.lstatSync(fp);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      throw new Error(`Artifact file must be a regular non-symlink file: ${fp}`);
    }
  }
  if (validFiles.length === 0) return [];

  const { token: baseToken, creds } = await authFn();

  // 1. Prefer admin orchestrator deliverable upload endpoint when workItemId + admin JWT are present
  //    (zero PersonProject membership requirement, strict WorkItem.projectId verification, "Rapider AI" attribution).
  if (workItemId && baseToken) {
    try {
      const adminFilesPayload = validFiles.map((fp) => ({
        fileName: path.basename(fp),
        mimeType: guessMimeType(fp),
        contentBase64: fs.readFileSync(fp).toString('base64'),
      }));
      const adminRes = await fetchFn(
        `${creds.backendUrl}/admin/task-orchestrator/tasks/${encodeURIComponent(workItemId)}/deliverables`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: baseToken,
          },
          body: JSON.stringify({
            ...(projectId ? { projectId } : {}),
            folderName,
            attachToWorkItem: false,
            files: adminFilesPayload,
          }),
        }
      );
      if (adminRes.ok) {
        const adminData = await adminRes.json().catch(() => ({}));
        const rawRefs = Array.isArray(adminData?.attachedFiles)
          ? adminData.attachedFiles
          : Array.isArray(adminData)
            ? adminData
            : [];
        if (rawRefs.length > 0) {
          return rawRefs.map((pf, idx) =>
            normalizeUploadedArtifactRefPure(pf, validFiles[idx] || '', folderName)
          );
        }
      } else if (![404, 405, 501].includes(adminRes.status) && !projectId && !projectApiKey) {
        const errText = await adminRes.text().catch(() => '');
        throw new Error(
          `Admin deliverable upload failed (HTTP ${adminRes.status}): ${errText}`
        );
      }
    } catch (err) {
      if (!projectId && !projectApiKey) throw err;
    }
  }

  // 2. Project-scoped upload using either a Workspace ProjectAPIKey OR a project-scoped JWT
  const apiKeyHeaders = buildProjectApiKeyHeadersPure(projectApiKey || creds);
  let projectAuthHeaders = apiKeyHeaders;

  if (Object.keys(projectAuthHeaders).length === 0) {
    if (!projectId) {
      throw new Error(
        'uploadTaskArtifacts requires projectId or projectApiKey when admin deliverable endpoint is unavailable.'
      );
    }
    const projectToken = await switchProjectFn(creds, baseToken, projectId, {
      workItemId,
      scopedProjectToken,
      fetchFn,
    });
    projectAuthHeaders = { Authorization: projectToken };
  }

  const targetFolder = await ensureWorkspaceTaskOutputsFolder(
    creds.backendUrl,
    projectAuthHeaders,
    folderName,
    fetchFn
  );

  const form = new FormData();
  const titles = [];
  const metadata = [];

  for (const fp of validFiles) {
    const fileName = path.basename(fp);
    const mimeType = guessMimeType(fp);
    const buf = fs.readFileSync(fp);
    form.append('files', new Blob([buf], { type: mimeType }), fileName);
    titles.push(fileName);
    metadata.push(
      workItemId
        ? [
            { key: 'workItemId', value: String(workItemId) },
            { key: 'generatedBy', value: 'task-worker' },
          ]
        : [{ key: 'generatedBy', value: 'task-worker' }]
    );
  }

  form.append('content', JSON.stringify({ titles, metadata }));

  const uploadRes = await fetchFn(
    `${creds.backendUrl}/project-files/upload-files/${encodeURIComponent(targetFolder.id)}`,
    {
      method: 'POST',
      headers: {
        ...projectAuthHeaders,
      },
      body: form,
    }
  );

  if (!uploadRes.ok) {
    const errText = await uploadRes.text().catch(() => '');
    throw new Error(`Failed to upload task artifacts (HTTP ${uploadRes.status}): ${errText}`);
  }

  const uploaded = await uploadRes.json().catch(() => []);
  const uploadedArr = Array.isArray(uploaded) ? uploaded : [uploaded].filter(Boolean);

  return uploadedArr.map((pf, idx) =>
    normalizeUploadedArtifactRefPure(
      pf,
      validFiles[idx] || '',
      targetFolder.name || folderName || 'Task Outputs'
    )
  );
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const prefix = `--${name}=`;
    const hit = args.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : null;
  };

  const projectId = getArg('project');
  const workItemId = getArg('id') || getArg('workItemId') || '';
  const filesRaw = getArg('files') || getArg('file') || '';
  const filePaths = filesRaw.split(',').map((s) => s.trim()).filter(Boolean);

  if ((!projectId && !workItemId) || filePaths.length === 0) {
    console.error(
      'Usage: node scripts/upload-task-artifacts.js [--project=<projectId>] [--id=<workItemId>] --file=<path1[,path2]>'
    );
    process.exit(1);
  }

  uploadTaskArtifacts({ projectId, workItemId, filePaths })
    .then((refs) => {
      console.log(
        `[Artifacts] Uploaded ${refs.length} artifact(s) to Workspace ${projectId || `(WorkItem ${workItemId})`}:`
      );
      console.log(JSON.stringify(refs, null, 2));
    })
    .catch((err) => {
      console.error(`[Artifacts] Error: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  guessMimeType,
  extractExtensionPure,
  normalizeUploadedArtifactRefPure,
  ensureWorkspaceTaskOutputsFolder,
  uploadTaskArtifacts,
};

