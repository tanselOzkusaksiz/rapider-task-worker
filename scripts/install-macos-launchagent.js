#!/usr/bin/env node

/**
 * install-macos-launchagent.js
 *
 * Generates and optionally loads ~/Library/LaunchAgents/com.rapider.task-orchestrator.plist
 * from deploy/com.rapider.task-orchestrator.plist.template without hardcoding any user paths.
 *
 * Usage:
 *   node scripts/install-macos-launchagent.js [--load] [--dry-run]
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const WORKER_ROOT = path.resolve(__dirname, '..');
const TEMPLATE_PATH = path.join(WORKER_ROOT, 'deploy/com.rapider.task-orchestrator.plist.template');
const LABEL = 'com.rapider.task-orchestrator';

function renderLaunchAgentPlist(options = {}) {
  const home = options.home || os.homedir();
  const workerRoot = options.workerRoot || WORKER_ROOT;
  const nodeBin = options.nodeBin || process.execPath;
  const logDir = options.logDir || path.join(workerRoot, 'logs');
  const orchestratorScript = path.join(workerRoot, 'scripts/isolated-task-orchestrator.js');
  const pathEnv = options.pathEnv || [
    path.dirname(nodeBin),
    path.join(home, '.gemini/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ].join(':');

  const tpl = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  return tpl
    .replace(/\{\{LABEL\}\}/g, LABEL)
    .replace(/\{\{NODE_BIN\}\}/g, nodeBin)
    .replace(/\{\{ORCHESTRATOR_SCRIPT\}\}/g, orchestratorScript)
    .replace(/\{\{WORKER_ROOT\}\}/g, workerRoot)
    .replace(/\{\{PATH\}\}/g, pathEnv)
    .replace(/\{\{HOME\}\}/g, home)
    .replace(/\{\{LOG_DIR\}\}/g, logDir);
}

if (require.main === module) {
  if (process.platform !== 'darwin') {
    console.error('macOS LaunchAgent installer is only supported on darwin.');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const shouldLoad = args.includes('--load');

  const logDir = path.join(WORKER_ROOT, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const plistContent = renderLaunchAgentPlist();
  const destDir = path.join(os.homedir(), 'Library/LaunchAgents');
  const destPath = path.join(destDir, `${LABEL}.plist`);

  if (dryRun) {
    console.log(plistContent);
    process.exit(0);
  }

  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(destPath, plistContent, 'utf8');
  console.log(`Wrote LaunchAgent plist: ${destPath}`);

  if (shouldLoad) {
    try {
      execFileSync('launchctl', ['unload', destPath], { stdio: 'ignore' });
    } catch (_) {}
    execFileSync('launchctl', ['load', '-w', destPath], { stdio: 'inherit' });
    console.log(`Loaded LaunchAgent ${LABEL}`);
  } else {
    console.log(`To enable now: launchctl load -w "${destPath}"`);
  }
}

module.exports = {
  renderLaunchAgentPlist,
};
