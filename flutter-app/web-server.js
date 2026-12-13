#!/usr/bin/env node

/**
 * flutter-app/web-server.js
 *
 * Serves the compiled Flutter Web bundle (`flutter-app/build/web`) and proxies
 * `/api/*` requests to `RAPIDER_BACKEND_URL` / `BACKEND_URL` (defaulting to
 * `http://localhost:8081`) forwarding ONLY the caller's Authorization header.
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const { loadCredentials } = require('../scripts/rapider-api-auth');

const DEFAULT_WEB_BUILD_DIR = path.resolve(__dirname, 'build', 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function resolveBackendBaseUrl() {
  let creds = {};
  try {
    creds = loadCredentials();
  } catch (_) {
    creds = {};
  }
  return (
    process.env.RAPIDER_SERVER_URL ||
    process.env.RAPIDER_API_URL ||
    process.env.RAPIDER_BACKEND_URL ||
    process.env.BACKEND_URL ||
    creds.backendUrl ||
    'https://dev.api.rappider.com'
  ).replace(/\/+$/, '');
}

function createFlutterWebServer(options = {}) {
  const backendBaseUrl = (options.backendBaseUrl || resolveBackendBaseUrl()).replace(
    /\/+$/,
    ''
  );
  const webBuildDir = path.resolve(options.webBuildDir || DEFAULT_WEB_BUILD_DIR);

  return http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');

      if (parsed.pathname === '/healthz') {
        const body = JSON.stringify({
          ok: true,
          service: 'rapider-task-manager-flutter-web',
          backendBaseUrl,
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(body);
        return;
      }

      if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) {
        if ((req.method || 'GET').toUpperCase() === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization,Content-Type,Accept',
          });
          res.end();
          return;
        }

        const upstreamPath = parsed.pathname.slice(4) || '/';
        const targetUrl = `${backendBaseUrl}${upstreamPath}${parsed.search || ''}`;

        const chunks = [];
        for await (const chunk of req) {
          chunks.push(chunk);
        }
        const rawBody = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

        const forwardHeaders = {
          Accept: req.headers['accept'] || 'application/json',
        };
        if (req.headers['content-type']) {
          forwardHeaders['Content-Type'] = req.headers['content-type'];
        }
        if (req.headers['authorization']) {
          forwardHeaders['Authorization'] = req.headers['authorization'];
        }

        const upstreamRes = await fetch(targetUrl, {
          method: req.method || 'GET',
          headers: forwardHeaders,
          ...(rawBody && !['GET', 'HEAD'].includes((req.method || 'GET').toUpperCase())
            ? { body: rawBody }
            : {}),
        });

        const respBuf = Buffer.from(await upstreamRes.arrayBuffer());
        res.writeHead(upstreamRes.status, {
          'Content-Type':
            upstreamRes.headers.get('content-type') ||
            'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(respBuf);
        return;
      }

      const relPath =
        parsed.pathname === '/'
          ? 'index.html'
          : parsed.pathname.replace(/^\/+/, '');
      const safeTarget = path.resolve(webBuildDir, relPath);
      if (!safeTarget.startsWith(webBuildDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      let fileToServe = safeTarget;
      if (!fs.existsSync(fileToServe) || fs.statSync(fileToServe).isDirectory()) {
        fileToServe = path.join(webBuildDir, 'index.html');
      }

      if (!fs.existsSync(fileToServe)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Flutter web build not found. Run: npm run flutter:build:web');
        return;
      }

      const ext = path.extname(fileToServe).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(fileToServe);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
      res.end(content);
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { message: err.message } }));
    }
  });
}

if (require.main === module) {
  const port = parseInt(process.env.FLUTTER_WEB_PORT || '4320', 10) || 4320;
  const host = process.env.FLUTTER_WEB_HOST || '0.0.0.0';
  const backendBaseUrl = resolveBackendBaseUrl();
  const server = createFlutterWebServer({ backendBaseUrl });
  server.listen(port, host, () => {
    console.log(
      `[FlutterTaskManagerWeb] Listening on http://localhost:${port} (proxying /api -> ${backendBaseUrl})`
    );
  });
}

module.exports = {
  createFlutterWebServer,
};
