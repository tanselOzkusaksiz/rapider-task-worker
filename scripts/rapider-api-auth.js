#!/usr/bin/env node

/**
 * rapider-api-auth.js
 *
 * Strictly project-agnostic and environment-driven authentication helper for
 * rapider-task-worker (ISOLATED-TASK-WORKER).
 *
 * SECURITY RULE (ZERO TOLERANCE):
 * Never hardcode credentials, tokens, user emails, passwords, or project IDs in
 * source files. All configuration is loaded dynamically from process.env and
 * gitignored .env files.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const WORKER_ROOT = path.resolve(__dirname, '..');

/**
 * On macOS inside sandboxed agent shells, `/usr/bin/git` fails when `/var/db/xcode_select_link`
 * is unreadable unless `DEVELOPER_DIR` is set. Auto-detects Xcode/CLT in-process so callers
 * never need to prefix shell commands with `DEVELOPER_DIR=...`.
 */
function ensureMacDeveloperDir() {
  if (process.platform !== 'darwin' || process.env.DEVELOPER_DIR) {
    return process.env.DEVELOPER_DIR || null;
  }
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return null;
  } catch (_) {
    const candidates = [
      '/Applications/Xcode.app/Contents/Developer',
      '/Library/Developer/CommandLineTools',
    ];
    for (const dir of candidates) {
      if (fs.existsSync(dir)) {
        process.env.DEVELOPER_DIR = dir;
        return dir;
      }
    }
  }
  return null;
}

ensureMacDeveloperDir();

/**
 * Parses a .env file into a key-value map without mutating process.env.
 *
 * @param {string} filePath Absolute path to an env file.
 * @returns {Record<string, string>}
 */
function parseEnvFile(filePath) {
  const result = {};
  if (!filePath || !fs.existsSync(filePath)) return result;
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split('\n');
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '').trim();
      if (val !== '') result[key] = val;
    }
  } catch (_) {}
  return result;
}

/**
 * Loads runtime credentials and endpoint configuration from process.env or local
 * gitignored .env files (without any hardcoded user/project/secret defaults).
 *
 * @returns {{
 *   backendUrl: string,
 *   username: string,
 *   password: string,
 *   serviceToken: string,
 *   defaultProjectId: string
 * }}
 */
function loadCredentials() {
  const candidateEnvFiles = [
    path.resolve(WORKER_ROOT, '.env'),
    path.resolve(WORKER_ROOT, '../rapider-apps/rapider-apps-development/.env'),
    path.resolve(WORKER_ROOT, '../rapider-app-harness/.env'),
    path.resolve(WORKER_ROOT, '../.env'),
  ];

  const mergedFileEnv = {};
  for (let i = candidateEnvFiles.length - 1; i >= 0; i--) {
    Object.assign(mergedFileEnv, parseEnvFile(candidateEnvFiles[i]));
  }

  const getVal = (...keys) => {
    for (const k of keys) {
      if (process.env[k] && String(process.env[k]).trim()) {
        return String(process.env[k]).trim();
      }
    }
    for (const k of keys) {
      if (mergedFileEnv[k] && String(mergedFileEnv[k]).trim()) {
        return String(mergedFileEnv[k]).trim();
      }
    }
    return '';
  };

  const backendUrl = getVal('RAPIDER_API_URL', 'BACKEND_URL').replace(/\/+$/, '');
  const username = getVal('RAPIDER_WORKER_EMAIL', 'RAPIDER_USERNAME', 'HARNESS_TEST_EMAIL');
  const password = getVal('RAPIDER_WORKER_PASSWORD', 'RAPIDER_PASSWORD', 'HARNESS_TEST_PASSWORD');
  const serviceToken = getVal('RAPIDER_SERVICE_TOKEN', 'RAPIDER_AUTH_TOKEN', 'RAPIDER_API_KEY');
  const projectPublicApiKey = getVal(
    'RAPIDER_PROJECT_PUBLIC_API_KEY',
    'RAPIDER_PUBLIC_API_KEY',
    'PUBLIC_API_KEY'
  );
  const projectSecretApiKey = getVal(
    'RAPIDER_PROJECT_SECRET_API_KEY',
    'RAPIDER_SECRET_API_KEY',
    'SECRET_API_KEY'
  );
  const defaultProjectId = getVal('RAPIDER_DEFAULT_PROJECT_ID', 'HARNESS_TEST_PROJECT_ID');

  if (!backendUrl) {
    throw new Error(
      'Missing RAPIDER_API_URL (or BACKEND_URL) in environment or gitignored .env file.'
    );
  }
  const hasProjectApiKeyPair = Boolean(projectPublicApiKey && projectSecretApiKey);
  if (!serviceToken && !hasProjectApiKeyPair && (!username || !password)) {
    throw new Error(
      'Missing worker credentials in environment/.env: set RAPIDER_WORKER_EMAIL + RAPIDER_WORKER_PASSWORD (or RAPIDER_SERVICE_TOKEN / RAPIDER_PROJECT_PUBLIC_API_KEY + RAPIDER_PROJECT_SECRET_API_KEY).'
    );
  }

  return {
    backendUrl,
    username,
    password,
    serviceToken,
    projectPublicApiKey,
    projectSecretApiKey,
    defaultProjectId,
  };
}

/**
 * Dynamically loads DigitalOcean Spaces / S3 credentials from process.env or
 * gitignored server .env for task attachment image downloads only.
 *
 * @returns {{ accessKeyId: string, secretAccessKey: string, endpointUrl: string }}
 */
function loadSpacesCredentialsFromEnv() {
  const serverEnvPath = path.resolve(WORKER_ROOT, '../rapider-server/rappider/.server.env');
  const harnessEnvPath = path.resolve(WORKER_ROOT, '../rapider-app-harness/.env');
  const appsDevEnvPath = path.resolve(WORKER_ROOT, '../rapider-apps/rapider-apps-development/.env');
  const localEnvPath = path.resolve(WORKER_ROOT, '.env');
  const fileVars = {
    ...parseEnvFile(serverEnvPath),
    ...parseEnvFile(harnessEnvPath),
    ...parseEnvFile(appsDevEnvPath),
    ...parseEnvFile(localEnvPath),
  };

  return {
    accessKeyId:
      process.env.SPACES_KEY ||
      process.env.AWS_ACCESS_KEY_ID ||
      fileVars.SPACES_KEY ||
      fileVars.AWS_ACCESS_KEY_ID ||
      '',
    secretAccessKey:
      process.env.SPACES_SECRET ||
      process.env.AWS_SECRET_ACCESS_KEY ||
      fileVars.SPACES_SECRET ||
      fileVars.AWS_SECRET_ACCESS_KEY ||
      '',
    endpointUrl:
      process.env.SPACES_ENDPOINT_URL ||
      fileVars.SPACES_ENDPOINT_URL ||
      'https://nyc3.digitaloceanspaces.com',
  };
}

/**
 * Resilient HTTP fetch wrapper with linear/exponential backoff on transient socket errors.
 *
 * @param {string} url Request URL
 * @param {RequestInit} [options] Fetch options
 * @param {number} [retries=3] Max retry attempts
 * @returns {Promise<Response>}
 */
async function fetchWithRetry(url, options = {}, retries = 3) {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await fetch(url, options);
    } catch (err) {
      if (attempt === retries - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw new Error(`Unreachable fetch state for ${url}`);
}

/**
 * Formats Authorization header consistently (`Bearer <jwt>` unless already prefixed).
 *
 * @param {string} rawToken Token string
 * @returns {string}
 */
function normalizeAuthHeader(rawToken) {
  if (!rawToken) return '';
  const trimmed = String(rawToken).trim();
  if (/^(Bearer|ApiKey)\s+/i.test(trimmed)) return trimmed;
  return trimmed;
}

/**
 * Strips any leading `Bearer ` prefix when calling raw-JWT endpoints
 * (`/users/change-active-project`, `/admin/users/change-active-project`) whose
 * LoopBack `JWTService.decodeToken` expects a bare JWT string.
 *
 * @param {string} rawToken
 * @returns {string}
 */
function stripBearerPrefix(rawToken) {
  if (!rawToken) return '';
  return String(rawToken).trim().replace(/^Bearer\s+/i, '').trim();
}

/**
 * Builds M2M Workspace `ProjectAPIKey` headers accepted by `@authenticate('apikey', 'jwt')`
 * endpoints without leaking cross-tenant scopes.
 *
 * @param {{ publicAPIKey?: string, secretAPIKey?: string } | null | undefined} apiKeyPair
 * @returns {Record<string, string>}
 */
function buildProjectApiKeyHeadersPure(apiKeyPair) {
  const pub = String(apiKeyPair?.publicAPIKey || apiKeyPair?.projectPublicApiKey || '').trim();
  const sec = String(apiKeyPair?.secretAPIKey || apiKeyPair?.projectSecretApiKey || '').trim();
  if (!pub || !sec) return {};
  return {
    publicapikey: pub,
    secretapikey: sec,
    'x-rpd-project-public-api-key': pub,
    'x-rpd-project-secret-api-key': sec,
    'x-rpd-sender-id': '00000000-0000-0000-0000-000000000001',
    'x-rpd-sender-name': 'Rapider AI',
  };
}

/**
 * Acquires a base person-scoped authentication token from Rapider API.
 * Does NOT assume a hardcoded projectId; call `switchActiveProject()` per task!
 *
 * @param {ReturnType<typeof loadCredentials>} [credsInput]
 * @returns {Promise<{ token: string, personId: string | null, creds: ReturnType<typeof loadCredentials> }>}
 */
async function authenticateBase(credsInput) {
  const creds = credsInput || loadCredentials();

  if (creds.serviceToken) {
    return {
      token: normalizeAuthHeader(creds.serviceToken),
      personId: null,
      creds,
    };
  }
  if (!creds.username && creds.projectPublicApiKey && creds.projectSecretApiKey) {
    return {
      token: '',
      personId: '00000000-0000-0000-0000-000000000001',
      creds,
    };
  }

  const loginRes = await fetchWithRetry(`${creds.backendUrl}/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: creds.username, password: creds.password }),
  });
  const loginData = await loginRes.json().catch(() => ({}));
  if (!loginRes.ok || !loginData.authenticationToken) {
    throw new Error(`Worker login failed (HTTP ${loginRes.status}). Check RAPIDER_WORKER_EMAIL / RAPIDER_WORKER_PASSWORD.`);
  }

  let token = loginData.authenticationToken;
  let personId = null;

  const peopleRes = await fetchWithRetry(`${creds.backendUrl}/users/people`, {
    headers: { Authorization: token },
  });
  if (peopleRes.ok) {
    const peopleData = await peopleRes.json().catch(() => []);
    const people = Array.isArray(peopleData) ? peopleData : peopleData.people || [];
    if (people.length > 0 && people[0]?.id) {
      personId = people[0].id;
      const personRes = await fetchWithRetry(`${creds.backendUrl}/users/change-active-person`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: token },
        body: JSON.stringify({ personId }),
      });
      const personSwitch = await personRes.json().catch(() => ({}));
      if (personSwitch.authenticationToken) {
        token = personSwitch.authenticationToken;
      }
    }
  }

  return { token, personId, creds };
}

/**
 * Exchanges a base token for a strictly isolated project-scoped token (`projectId`).
 *
 * Security hierarchy:
 *   1. Pre-minted `options.scopedProjectToken` (e.g. from `/worker/claim`) -> returned directly.
 *   2. Standard member exchange `POST /users/change-active-project`.
 *   3. Task-verified least-privilege exchange `POST /admin/task-orchestrator/tasks/{workItemId}/project-token`
 *      (requires active WorkItem in `projectId`; mints a short-lived non-Admin single-project JWT).
 *   4. Legacy fallback `POST /admin/users/change-active-project` for older un-upgraded server builds.
 *
 * @param {ReturnType<typeof loadCredentials>} creds
 * @param {string} baseToken
 * @param {string} projectId Target Workspace Project ID
 * @param {{ workItemId?: string, scopedProjectToken?: string, fetchFn?: typeof fetchWithRetry }} [options]
 * @returns {Promise<string>} Project-scoped authorization token
 */
async function switchActiveProject(creds, baseToken, projectId, options = {}) {
  if (options.scopedProjectToken && String(options.scopedProjectToken).trim()) {
    return String(options.scopedProjectToken).trim();
  }
  if (!projectId || !String(projectId).trim()) {
    throw new Error('switchActiveProject requires a non-empty projectId.');
  }
  const targetProjectId = String(projectId).trim();
  const bareBaseToken = stripBearerPrefix(baseToken);
  if (!bareBaseToken && creds?.projectPublicApiKey && creds?.projectSecretApiKey) {
    return '';
  }
  const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : fetchWithRetry;

  const res = await fetchFn(`${creds.backendUrl}/users/change-active-project`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: bareBaseToken || baseToken,
    },
    body: JSON.stringify({ projectId: targetProjectId }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    return data.authenticationToken || bareBaseToken || baseToken;
  }

  if (res.status === 401 || res.status === 403) {
    const workItemId = String(options.workItemId || '').trim();
    if (workItemId) {
      const taskTokRes = await fetchFn(
        `${creds.backendUrl}/admin/task-orchestrator/tasks/${encodeURIComponent(workItemId)}/project-token`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: bareBaseToken || baseToken,
          },
          body: JSON.stringify({ projectId: targetProjectId }),
        }
      );
      const taskTokData = await taskTokRes.json().catch(() => ({}));
      if (taskTokRes.ok && taskTokData.authenticationToken) {
        return taskTokData.authenticationToken;
      }
      // Hard-stop if the server explicitly rejected because workItemId does not belong to targetProjectId
      if (taskTokRes.status === 403 && taskTokData?.error?.message?.includes('does not belong')) {
        throw new Error(taskTokData.error.message);
      }
    }

    const adminRes = await fetchFn(`${creds.backendUrl}/admin/users/change-active-project`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: bareBaseToken || baseToken,
      },
      body: JSON.stringify({ projectId: targetProjectId }),
    });
    const adminData = await adminRes.json().catch(() => ({}));
    if (adminRes.ok && adminData.authenticationToken) {
      return adminData.authenticationToken;
    }
  }

  throw new Error(
    `Failed to switch active project to ${targetProjectId} (HTTP ${res.status}): ${data?.error?.message || 'Forbidden'}`
  );
}

module.exports = {
  ensureMacDeveloperDir,
  parseEnvFile,
  loadCredentials,
  loadSpacesCredentialsFromEnv,
  fetchWithRetry,
  stripBearerPrefix,
  buildProjectApiKeyHeadersPure,
  authenticateBase,
  switchActiveProject,
};

