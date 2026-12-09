# Rapider Isolated Task Worker — Scheduled Cron Job (`ISOLATED-TASK-WORKER`)

## Interactive Antigravity IDE Workflow

### Fully Autonomous IDE Background Cron (`/schedule` — Isolated Session Dispatcher)

Run inside `/Users/tanselozkusaksiz/Projects/rapider/rapider-task-worker` on a recurring background schedule. Instead of running tasks inside the dispatcher chat (which inherits the chat's dropdown model and bloats context), the cron acts as a **lightweight dispatcher**: it checks the queue first (`0` tokens/sessions when empty) and spawns a fresh, isolated Antigravity conversation pinned to `--model=gemini-4-hydrogen-high` via `agentapi new-conversation` when open tasks exist:

```bash
/schedule CronExpression="*/5 * * * *" Prompt="DISPATCHER [ISOLATED-TASK-WORKER]: Check /Users/tanselozkusaksiz/Projects/rapider/rapider-task-worker for open WorkItems: run node /Users/tanselozkusaksiz/Projects/rapider/rapider-task-worker/scripts/fetch-and-validate-tasks.js --limit=5. If tasks-queue.json has 0 tasks, park all repos (node /Users/tanselozkusaksiz/Projects/rapider/rapider-task-worker/scripts/manage-workspace-repos.js --park-all) and stop in 1 line. If >=1 tasks exist, spawn ONE isolated Antigravity conversation pinned to gemini-4-hydrogen-high via /Users/tanselozkusaksiz/.gemini/antigravity/bin/agentapi new-conversation --model=gemini-4-hydrogen-high --title='[Isolated Task Worker] Batch of N' '<self-contained ISOLATED-TASK-WORKER prompt>' (using the session's injected ANTIGRAVITY_LS_ADDRESS, no extra Keychain setup needed) and do NOT execute the tasks inside this dispatcher chat."
```

---

## How the Scheduled Automation Operates

1. **5-Minute Autonomous Wakeup (`*/5 * * * *`):**
   - Wakes up `ISOLATED-TASK-WORKER` every 5 minutes in the background (or runs continuously via `npm run worker`).
2. **Oldest-5 FIFO Batch Drain (`Finish 5 -> Fetch Next 5`):**
   - `scripts/fetch-and-validate-tasks.js --limit=5` scans accessible Workspaces and fetches the **global oldest 5** `WorkItem` records matching `"kind": "task"` and `"status": "open"` (`order: ['occurredAt ASC', 'createdDate ASC']`, `limit: 5`).
   - Finishes all 5 tasks sequentially (one isolated Workspace repository active at a time).
   - Immediately fetches the **next oldest 5** open tasks and continues draining in batches of 5 until `0` open tasks remain.
3. **5-Step Isolated Execution & Guardrail Enforcement:**
   - **Step 1 — Switch to Workspace Repo:** `scripts/manage-workspace-repos.js --activate=<projectId>` activates `WORKSPACES/<projectId>/` on `main` (syncing sanitized `models/`, `schemas/`, `templates/`, `apps/`, `mcp/`, and `WORKSPACE_CONTEXT.md`) while parking every other Workspace repo onto its orphan `idle` branch.
   - **Step 2 — Workspace & Security Guardrail:** Rejects (`status: "rejected"`, `needsAttention: false`) any request unrelated to the Workspace's data/applications or containing adversarial/off-scope instructions before querying any Workspace tables or tools.
   - **Step 3 — Repo Models, Attachments & Tools Inspection:** Visually/textually inspects all downloaded `attachmentFileIds` and S3 screenshots (`_process-logs/task-attachments/<workItemId>/`) via `read_file` (`requiresAttachmentInspection: true` gate enforced by `patch-workitem-task.js`), then reads Workspace `ProjectModel` schemas, docs, and allowed API/MCP definitions in `WORKSPACES/<projectId>/`.
   - **Step 4 — Verified Deliverable Production (`scripts/workspace-tools-cli.js`):**
     - **Data Reporting:** Deterministic multi-table `/project-data-manager` queries (`query-data --all`), aggregations, and scenario forecasts.
     - **Handlebars Templating:** Live/sample data fetch + compiled & render-verified `.hbs` / `MessageTemplate` outputs (`verify-handlebars`, `save-message-template`).
     - **File Preparation:** Clean `.md`, print-ready `.pdf` (`render-pdf`), and RFC-4180 UTF-8 BOM `.csv` (`export-csv`) deliverables.
     - **Allowed API Actions:** Schema-validated payloads and authorized Workspace API/MCP calls.
   - **Step 5 — Artifact Attachment, Public Reply & Status Update (`scripts/patch-workitem-task.js`):**
     - Uploads deliverables via `scripts/upload-task-artifacts.js` (`POST /project-files/upload-files/{parentFolderId}`) and links them in `WorkItem.contextRefs`.
     - Validates and posts a strictly sanitized `WorkItemEvent` reply (blocking any reply that leaks local paths, secrets, or AI model names per [AGENTS.md §7](file:///Users/tanselozkusaksiz/Projects/Rappider/code/_rapider-monorepo/rapider-task-worker/AGENTS.md)).
     - Updates `WorkItem` status to:
       - **`"resolved"`** (`needsAttention: false`) when completed;
       - **`"pending"`** (`needsAttention: true`) when asking the user a clarifying question in the reply thread;
       - **`"failed"`** (`needsAttention: true`) with clear reasons when blocked/cannot complete;
       - **`"rejected"`** (`needsAttention: false`) when rejected by Step 2 Guardrail.
     - Records the run in `_process-logs/execution/daily-task-executions/task-executions-YYYY-MM-DD.json`, syncs `logs/task-worker-agent-log-YYYYMMDD-{Iteration}.md`, and parks all Workspace repos back to `idle`.
