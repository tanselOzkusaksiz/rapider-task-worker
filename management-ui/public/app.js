/* global window, document, sessionStorage, fetch */

/**
 * Rapider Isolated Task Orchestrator — Standalone Admin Console Client
 *
 * Strictly zero hardcoded secrets, tokens, or project IDs.
 * Authenticates via Rapider `/api/users/login` -> `/api/users/people` ->
 * `/api/users/change-active-person` and verifies `admin` permission scope
 * via `/api/admin/task-orchestrator/me`.
 */

(function () {
  const SESSION_TOKEN_KEY = 'rapider_task_orch_admin_jwt';
  const DEFAULT_MODEL_ID = 'gemini-4-hydrogen-high';
  const FALLBACK_MODELS = [
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
    { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
    { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
    { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
    { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
    { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low)' },
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
    { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
    { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
    { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
    { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)' },
    { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
    { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
    { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
  ];

  const state = {
    token: sessionStorage.getItem(SESSION_TOKEN_KEY) || '',
    adminProfile: null,
    activeTab: 'queue',
    workspaceScope: 'mine',
    selectedProjectId: '',
    overview: null,
    history: [],
    workers: [],
    queueSearch: '',
    historySearch: '',
    draggingWorkItemId: null,
    pollTimer: null,
    logViewer: {
      open: false,
      workItemId: null,
      title: '',
      type: 'details',
      selectedRunId: null,
      detailData: null,
    },
  };

  function escapeHtml(raw) {
    return String(raw == null ? '' : raw)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getAvailableModels() {
    const serverModels = state.overview?.availableModels;
    return Array.isArray(serverModels) && serverModels.length > 0
      ? serverModels
      : FALLBACK_MODELS;
  }

  function getCurrentDefaultModel() {
    return (
      String(state.overview?.state?.defaultModel || '').trim() ||
      DEFAULT_MODEL_ID
    );
  }

  function formatModelLabel(modelId) {
    const id = String(modelId || '').trim();
    if (!id) return '';
    const hit = getAvailableModels().find((m) => m.id === id);
    return hit ? hit.label : id;
  }

  function buildModelOptionsHtml({
    selectedValue = '',
    includeDefaultOption = false,
    defaultLabelPrefix = 'Default',
    defaultModelId = DEFAULT_MODEL_ID,
  } = {}) {
    const models = getAvailableModels();
    const selected = String(selectedValue || '').trim();
    const options = [];

    if (includeDefaultOption) {
      const defLabel = formatModelLabel(defaultModelId) || defaultModelId;
      options.push(
        `<option value=""${selected === '' ? ' selected' : ''}>${escapeHtml(defaultLabelPrefix)} (${escapeHtml(defLabel)})</option>`
      );
    }

    let seenSelected = selected === '';
    for (const m of models) {
      const isSelected = m.id === selected;
      if (isSelected) seenSelected = true;
      options.push(
        `<option value="${escapeHtml(m.id)}"${isSelected ? ' selected' : ''}>${escapeHtml(m.label)}</option>`
      );
    }

    if (!seenSelected && selected) {
      options.push(
        `<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>`
      );
    }

    return options.join('');
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString([], {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function formatDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n < 1000) return `${Math.round(n)}ms`;
    const s = Math.round(n / 1000);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}m ${rem}s`;
  }

  function statusBadgeHtml(status) {
    const s = String(status || 'open').toLowerCase();
    const styles = {
      running: 'bg-blue-100 text-blue-800 border-blue-200',
      staging: 'bg-indigo-100 text-indigo-800 border-indigo-200',
      claimed: 'bg-blue-100 text-blue-800 border-blue-200',
      harvesting: 'bg-blue-100 text-blue-800 border-blue-200',
      queued: 'bg-indigo-50 text-indigo-800 border-indigo-200',
      open: 'bg-indigo-50 text-indigo-800 border-indigo-200',
      draft: 'bg-slate-100 text-slate-700 border-slate-300',
      on_hold: 'bg-slate-100 text-slate-700 border-slate-300',
      stopped: 'bg-amber-50 text-amber-800 border-amber-200',
      lost: 'bg-rose-100 text-rose-800 border-rose-300',
      resolved: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      completed: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      pending: 'bg-amber-100 text-amber-800 border-amber-200',
      failed: 'bg-red-100 text-red-800 border-red-200',
      killed: 'bg-red-100 text-red-800 border-red-200',
      rejected: 'bg-red-100 text-red-800 border-red-200',
      cancelled: 'bg-slate-100 text-slate-600 border-slate-200',
    };
    const cls = styles[s] || 'bg-slate-100 text-slate-700 border-slate-200';
    return `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${cls}">${escapeHtml(s.toUpperCase())}</span>`;
  }

  /**
   * Strips Markdown tokens into clean readable plain text for compact previews.
   */
  function stripMarkdownText(raw, maxChars = 180) {
    const text = String(raw == null ? '' : raw)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/^#{1,6}\s*(Task Description|Original User Request)\s*$/gim, '')
      .replace(/^\|?[\s:-]+\|[\s|:-]*$/gm, ' ')
      .replace(/\|/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!\[[^\]]*]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
      .replace(/^[#>*\-\s]+/gm, '')
      .replace(/[*_~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!maxChars || text.length <= maxChars) return text;
    return `${text.slice(0, maxChars - 1).trimEnd()}…`;
  }

  /**
   * Extracts the verbatim user prompt (`source.exactUserRequest`, `facts`, or `## Original User Request`).
   */
  function extractExactUserRequest(item) {
    if (!item || typeof item !== 'object') return '';
    const src = item.source && typeof item.source === 'object' ? item.source : {};
    if (typeof src.exactUserRequest === 'string' && src.exactUserRequest.trim()) {
      return src.exactUserRequest.trim();
    }
    if (Array.isArray(item.facts)) {
      const fact = item.facts.find((f) => f && f.key === 'exactUserRequest' && f.value);
      if (fact) return String(fact.value).trim();
    }
    const body = String(item.bodyMarkdown || '');
    const match = body.match(
      /##\s+Original User Request\s*\n+((?:>\s?.*(?:\n|$))+)/i
    );
    if (match && match[1]) {
      return match[1]
        .split('\n')
        .map((l) => l.replace(/^>\s?/, ''))
        .join('\n')
        .trim();
    }
    return '';
  }

  /**
   * Extracts a clean description preview (preferring `summary` or the `## Task Description` section).
   */
  function extractTaskDescriptionPreview(item, maxChars = 180) {
    if (!item || typeof item !== 'object') return '';
    const body = String(item.bodyMarkdown || '');
    const descMatch = body.match(/##\s+Task Description\s*\n+([\s\S]*?)(?=\n+##\s+|\n+---\s*\n|$)/i);
    if (descMatch && descMatch[1] && descMatch[1].trim()) {
      return stripMarkdownText(descMatch[1], maxChars);
    }
    if (item.summary && String(item.summary).trim() && item.summary !== item.title) {
      return stripMarkdownText(item.summary, maxChars);
    }
    return stripMarkdownText(body || item.summary || '', maxChars);
  }

  const privateFileUrlCache = new Map();
  const PRIVATE_FILE_CACHE_TTL_MS = 10 * 60 * 1000;
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function parseRapiderPrivateFileRef(raw) {
    if (!raw || typeof raw !== 'string') return null;
    let val = raw.trim();
    if (/^unsafe:/i.test(val)) val = val.replace(/^unsafe:/i, '').trim();
    const origin = window.location ? window.location.origin : '';
    if (origin && val.startsWith(`${origin}/rapider-private-file/`)) {
      val = val.slice(origin.length);
    }
    const m = val.match(/^(?:rapider-private-file:\/\/|rapider-private-file:\/?|(?:\.?\/)?rapider-private-file\/)(.+)$/i);
    if (!m || !m[1]) return null;
    let rest = m[1].trim().replace(/^s3:\/\/[^/]+\//i, '').split(/[?#]/)[0].replace(/^\/+/, '');
    if (/%[0-9a-f]{2}/i.test(rest)) {
      try { rest = decodeURIComponent(rest); } catch {}
    }
    if (!rest || rest.split('/').some((s) => s === '..' || s === '.')) return null;
    const isUuid = UUID_REGEX.test(rest);
    const lastSeg = rest.split('/').pop() || 'download';
    const fileName = lastSeg.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_/i, '') || lastSeg;
    return { keyOrId: rest, isProjectFileId: isUuid, fileName };
  }

  async function resolvePrivateFileUrl(rawRef) {
    const parsed = parseRapiderPrivateFileRef(rawRef);
    const target = parsed ? parsed.keyOrId : String(rawRef || '').trim().replace(/^s3:\/\/[^/]+\//i, '').replace(/^\/+/, '');
    if (!target) throw new Error('Invalid private file reference');
    if (!parsed && /^https?:\/\//i.test(target)) return target;

    const cached = privateFileUrlCache.get(target);
    if (cached && cached.expiresAt > Date.now()) return cached.url;

    const isUuid = parsed ? parsed.isProjectFileId : UUID_REGEX.test(target);
    const endpoint = isUuid
      ? `/file-management/download-private-project-file-by-id/${encodeURIComponent(target)}`
      : `/file-management/private-download-url/${encodeURIComponent(target)}`;
    const res = await apiFetch(endpoint);
    if (!res || !res.downloadUrl) throw new Error('Failed to resolve pre-signed URL');
    privateFileUrlCache.set(target, { url: res.downloadUrl, expiresAt: Date.now() + PRIVATE_FILE_CACHE_TTL_MS });
    return res.downloadUrl;
  }

  async function downloadPrivateFile(rawRef, preferredName) {
    const parsed = parseRapiderPrivateFileRef(rawRef);
    const fileName = (preferredName || parsed?.fileName || String(rawRef || '').split('/').pop()?.split(/[?#]/)[0] || 'download').trim();
    const signedUrl = await resolvePrivateFileUrl(rawRef);
    try {
      const resp = await fetch(signedUrl);
      if (resp.ok) {
        const blob = await resp.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = fileName;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        return;
      }
    } catch {}
    const a = document.createElement('a');
    a.href = signedUrl;
    a.download = fileName;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function resolvePrivateMediaIn(root) {
    if (!root) return;
    root.querySelectorAll('img[src]').forEach((img) => {
      const rawSrc = img.getAttribute('src');
      if (!rawSrc || !parseRapiderPrivateFileRef(rawSrc) || img.dataset.rapiderResolving === 'true') return;
      img.dataset.rapiderResolving = 'true';
      resolvePrivateFileUrl(rawSrc)
        .then((url) => { img.src = url; })
        .catch(() => {})
        .finally(() => { delete img.dataset.rapiderResolving; });
    });
  }

  document.addEventListener('click', (event) => {
    const deliverableBtn = event.target?.closest?.('button[data-deliverable-ref]');
    if (deliverableBtn) {
      const ref = deliverableBtn.getAttribute('data-deliverable-ref');
      const name = deliverableBtn.getAttribute('data-deliverable-name') || undefined;
      if (ref) {
        event.preventDefault();
        downloadPrivateFile(ref, name).catch((err) => alert(`Download failed: ${err.message}`));
      }
      return;
    }
    const anchor = event.target?.closest?.('a[href], a[data-rapider-private-file]');
    if (!anchor) return;
    const rawHref = anchor.getAttribute('data-rapider-private-file') || anchor.getAttribute('href') || '';
    if (!parseRapiderPrivateFileRef(rawHref)) return;
    event.preventDefault();
    event.stopPropagation();
    downloadPrivateFile(rawHref, anchor.getAttribute('download') || undefined).catch((err) => {
      alert(`Failed to download private file: ${err.message}`);
    });
  }, true);

  /**
   * XSS-safe GFM Markdown renderer supporting headings, blockquotes, lists, tables,
   * fenced code blocks, inline code, links, bold/italic, and horizontal rules.
   */
  function renderInlineMarkdown(escapedLine) {
    const codeTokens = [];
    let out = escapedLine.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeTokens.push(`<code>${code}</code>`) - 1;
      return `@@INLINECODE_${idx}@@`;
    });

    out = out.replace(
      /!\[([^\]]*)]\(((?:https?:\/\/|rapider-private-file:\/\/|\.?\/?rapider-private-file\/)[^\s)]+)\)/gi,
      '<img src="$2" alt="$1" class="max-w-full rounded-lg border border-slate-200 my-2" />'
    );
    out = out.replace(
      /\[([^\]]+)]\(((?:rapider-private-file:\/\/|\.?\/?rapider-private-file\/)[^\s)]+)\)/gi,
      '<a href="$2" data-rapider-private-file="$2" class="text-blue-600 underline cursor-pointer">$1</a>'
    );
    out = out.replace(
      /\[([^\]]+)]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    );
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

    out = out.replace(/@@INLINECODE_(\d+)@@/g, (_, idx) => codeTokens[Number(idx)] || '');
    return out;
  }

  function renderSafeMarkdown(rawMarkdown) {
    const text = String(rawMarkdown == null ? '' : rawMarkdown).replace(/\r\n/g, '\n').trim();
    if (!text) {
      return '<p class="text-slate-400 italic">No markdown description provided.</p>';
    }

    const lines = text.split('\n');
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // Fenced code block ```
      if (trimmed.startsWith('```')) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(escapeHtml(lines[i]));
          i += 1;
        }
        if (i < lines.length) i += 1;
        blocks.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
        continue;
      }

      // Horizontal rule
      if (/^(---+|\*\*\*+|___+)$/.test(trimmed)) {
        blocks.push('<hr />');
        i += 1;
        continue;
      }

      // Heading # .. ####
      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        blocks.push(
          `<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level}>`
        );
        i += 1;
        continue;
      }

      // GFM Table
      if (
        trimmed.includes('|') &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      ) {
        const parseCells = (rowStr) =>
          rowStr
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => renderInlineMarkdown(escapeHtml(c.trim())));

        const headers = parseCells(lines[i]);
        i += 2; // skip header + separator
        const bodyRows = [];
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
          bodyRows.push(parseCells(lines[i]));
          i += 1;
        }
        const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
        const tbody = `<tbody>${bodyRows
          .map(
            (r) =>
              `<tr>${headers
                .map((_, colIdx) => `<td>${r[colIdx] !== undefined ? r[colIdx] : ''}</td>`)
                .join('')}</tr>`
          )
          .join('')}</tbody>`;
        blocks.push(`<div class="task-md-table-wrap"><table>${thead}${tbody}</table></div>`);
        continue;
      }

      // Blockquote >
      if (trimmed.startsWith('>')) {
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoteLines.push(escapeHtml(lines[i].trim().replace(/^>\s?/, '')));
          i += 1;
        }
        blocks.push(
          `<blockquote><p>${quoteLines.map((ql) => renderInlineMarkdown(ql)).join('<br />')}</p></blockquote>`
        );
        continue;
      }

      // Unordered list
      if (/^[-*+]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          const itemText = lines[i].trim().replace(/^[-*+]\s+/, '');
          items.push(`<li>${renderInlineMarkdown(escapeHtml(itemText))}</li>`);
          i += 1;
        }
        blocks.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          const itemText = lines[i].trim().replace(/^\d+\.\s+/, '');
          items.push(`<li>${renderInlineMarkdown(escapeHtml(itemText))}</li>`);
          i += 1;
        }
        blocks.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !lines[i].trim().startsWith('```') &&
        !lines[i].trim().startsWith('>') &&
        !/^(#{1,4})\s+/.test(lines[i].trim()) &&
        !/^[-*+]\s+/.test(lines[i].trim()) &&
        !/^\d+\.\s+/.test(lines[i].trim()) &&
        !/^(---+|\*\*\*+|___+)$/.test(lines[i].trim())
      ) {
        paraLines.push(renderInlineMarkdown(escapeHtml(lines[i].trim())));
        i += 1;
      }
      blocks.push(`<p>${paraLines.join(' ')}</p>`);
    }

    return blocks.join('\n');
  }

  function findTaskById(workItemId) {
    if (!workItemId) return null;
    const active = Array.isArray(state.overview?.activeTasks)
      ? state.overview.activeTasks
      : [];
    const queued = Array.isArray(state.overview?.nextQueue)
      ? state.overview.nextQueue
      : [];
    const past = Array.isArray(state.history) ? state.history : [];
    return (
      active.find((t) => t.id === workItemId) ||
      queued.find((t) => t.id === workItemId) ||
      past.find((t) => t.id === workItemId) ||
      null
    );
  }

  function showToast(message, variant = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    const bg =
      variant === 'error'
        ? 'bg-red-600 !text-white text-white'
        : variant === 'success'
          ? 'bg-emerald-600 !text-white text-white'
          : 'bg-slate-900 !text-white text-white';
    el.className = `rounded-xl px-4 py-2.5 text-xs font-medium shadow-lg transition ${bg}`;
    el.style.setProperty('color', '#ffffff', 'important');
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3600);
  }

  async function apiFetch(endpointPath, options = {}) {
    const headers = {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    };
    const tok = options.tokenOverride !== undefined ? options.tokenOverride : state.token;
    if (tok) {
      headers.Authorization = tok;
    }

    const res = await fetch(`/api${endpointPath}`, {
      method: options.method || 'GET',
      headers,
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(
        data?.error?.message || data?.message || `HTTP ${res.status}`
      );
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------------------------------------------------------------------------
  // Authentication & Strict Admin Gate
  // ---------------------------------------------------------------------------
  function showAuthScreen({ forbiddenMsg = '', errorMsg = '' } = {}) {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    closeLogDrawer();
    document.getElementById('dashboardView').classList.add('hidden');
    document.getElementById('authView').classList.remove('hidden');

    const fbBanner = document.getElementById('authForbiddenBanner');
    const errBanner = document.getElementById('authErrorBanner');

    if (forbiddenMsg) {
      document.getElementById('authForbiddenMessage').textContent = forbiddenMsg;
      fbBanner.classList.remove('hidden');
    } else {
      fbBanner.classList.add('hidden');
    }

    if (errorMsg) {
      errBanner.textContent = errorMsg;
      errBanner.classList.remove('hidden');
    } else {
      errBanner.classList.add('hidden');
    }
  }

  async function verifySessionAndEnterDashboard(candidateToken) {
    const me = await apiFetch('/admin/task-orchestrator/me', {
      tokenOverride: candidateToken,
    });
    state.token = candidateToken;
    state.adminProfile = me;
    sessionStorage.setItem(SESSION_TOKEN_KEY, candidateToken);

    document.getElementById('authView').classList.add('hidden');
    document.getElementById('dashboardView').classList.remove('hidden');
    document.getElementById('adminIdentityLabel').textContent =
      me.personFullName || me.username || 'Admin';

    await refreshAllData();
    if (!state.pollTimer) {
      state.pollTimer = setInterval(() => {
        refreshAllData({ silent: true }).catch(() => {});
      }, 5000);
    }
  }

  async function handleLoginSubmit(ev) {
    ev.preventDefault();
    const btn = document.getElementById('loginSubmitBtn');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1.5"></i> Verifying Admin Access...';
    btn.style.setProperty('color', '#ffffff', 'important');

    try {
      const username = document.getElementById('loginEmail').value.trim();
      const password = document.getElementById('loginPassword').value;

      const loginData = await apiFetch('/users/login', {
        method: 'POST',
        tokenOverride: '',
        body: { username, password },
      });

      let token = loginData.authenticationToken;
      if (!token) {
        throw new Error('Authentication failed: no token returned.');
      }

      // Upgrade to active Person profile when available so personFullName/personId are populated
      try {
        const peopleData = await apiFetch('/users/people', { tokenOverride: token });
        const people = Array.isArray(peopleData)
          ? peopleData
          : peopleData.people || [];
        if (people.length > 0 && people[0].id) {
          const switched = await apiFetch('/users/change-active-person', {
            method: 'POST',
            tokenOverride: token,
            body: { personId: people[0].id },
          });
          if (switched && switched.authenticationToken) {
            token = switched.authenticationToken;
          }
        }
      } catch (_) {}

      await verifySessionAndEnterDashboard(token);
      document.getElementById('loginPassword').value = '';
      showToast('Signed in to Task Orchestrator Admin Console.', 'success');
    } catch (err) {
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
      state.token = '';
      if (err.status === 403) {
        showAuthScreen({
          forbiddenMsg:
            err.message ||
            'Access denied: only Rapider users with the "admin" permission scope may use this console.',
        });
      } else {
        showAuthScreen({ errorMsg: err.message || 'Sign-in failed.' });
      }
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
      btn.style.setProperty('color', '#ffffff', 'important');
    }
  }

  // ---------------------------------------------------------------------------
  // Data Fetching & Rendering
  // ---------------------------------------------------------------------------
  async function refreshAllData(opts = {}) {
    if (!state.token) return;
    try {
      const qs = new URLSearchParams({
        workspaceScope: state.workspaceScope || 'mine',
      });
      if (state.selectedProjectId) {
        qs.set('projectId', state.selectedProjectId);
      }

      const [overview, historyRes, workersRes] = await Promise.all([
        apiFetch(`/admin/task-orchestrator/overview?queueLimit=20&${qs.toString()}`),
        apiFetch(`/admin/task-orchestrator/history?limit=20&${qs.toString()}`),
        state.activeTab === 'workers'
          ? apiFetch('/admin/task-orchestrator/workers').catch(() => null)
          : Promise.resolve(null),
      ]);
      state.overview = overview;
      state.history = Array.isArray(historyRes.history) ? historyRes.history : [];
      if (workersRes && Array.isArray(workersRes.workers)) {
        state.workers = workersRes.workers;
      } else if (Array.isArray(overview?.state?.workers)) {
        state.workers = overview.state.workers;
      }

      renderHeaderAndWorkers();
      renderActiveTasks();
      renderQueueTable(opts);
      renderDraftTasks();
      renderHistoryTable();
      if (state.activeTab === 'workers') {
        renderWorkerFleet();
      }
      populateWorkspaceFilterDropdown();
      populateWorkspaceDropdown();

      if (state.logViewer.open && (state.logViewer.type === 'details' || state.logViewer.type === 'aiHistory')) {
        await fetchAndSyncDrawerTaskDetails(opts);
      }

      document.getElementById('lastSyncedLabel').textContent =
        `Synced ${new Date().toLocaleTimeString()}`;
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        state.token = '';
        showAuthScreen({
          forbiddenMsg:
            err.status === 403 ? err.message : '',
          errorMsg:
            err.status === 401 ? 'Session expired. Please sign in again.' : '',
        });
      } else if (!opts.silent) {
        showToast(err.message, 'error');
      }
    }
  }

  function renderHeaderAndWorkers() {
    const ov = state.overview;
    if (!ov) return;

    const badge = document.getElementById('globalStateBadge');
    const pauseBtn = document.getElementById('togglePauseBtn');

    if (ov.state.hardPaused) {
      badge.className = 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-100 text-red-800';
      badge.textContent = 'HARD STOPPED';
      pauseBtn.innerHTML = '<i class="fas fa-play mr-1 text-emerald-600"></i>Resume';
    } else if (ov.state.paused) {
      badge.className = 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800';
      badge.textContent = 'PAUSED (DRAINING)';
      pauseBtn.innerHTML = '<i class="fas fa-play mr-1 text-emerald-600"></i>Resume';
    } else {
      badge.className = 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800';
      badge.textContent = 'RUNNING';
      pauseBtn.innerHTML = '<i class="fas fa-pause mr-1"></i>Pause';
    }

    document.getElementById('slotGaugeText').textContent =
      `${ov.metrics.activeCount} / ${ov.metrics.maxConcurrent}`;
    document.getElementById('queuedCountText').textContent =
      String(ov.metrics.totalQueuedCount || 0);

    const maxInput = document.getElementById('maxConcurrentInput');
    if (document.activeElement !== maxInput) {
      maxInput.value = String(ov.metrics.maxConcurrent);
    }

    const defaultModelSelect = document.getElementById('defaultModelSelect');
    if (defaultModelSelect && document.activeElement !== defaultModelSelect) {
      const currentModel = getCurrentDefaultModel();
      defaultModelSelect.innerHTML = buildModelOptionsHtml({
        selectedValue: currentModel,
        includeDefaultOption: false,
      });
      defaultModelSelect.value = currentModel;
    }

    const workersStrip = document.getElementById('workersStrip');
    const workers = Array.isArray(ov.state.workers) ? ov.state.workers : [];
    if (workers.length === 0) {
      workersStrip.innerHTML =
        '<span class="text-slate-400"><i class="fas fa-circle text-[9px] mr-1"></i>No worker daemon heartbeats yet (run <code>npm run orchestrator</code>)</span>';
    } else {
      workersStrip.innerHTML = workers
        .map((w) => {
          const online = w.status === 'online';
          const dotCls = online ? 'bg-emerald-500' : 'bg-slate-300';
          const osIcon =
            w.platform === 'darwin'
              ? 'fab fa-apple'
              : w.platform === 'linux'
                ? 'fab fa-linux'
                : 'fas fa-server';
          const modelNote = w.defaultModelObserved ? ` • ${w.defaultModelObserved}` : '';
          return `<span class="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-700" title="Last heartbeat: ${escapeHtml(formatDateTime(w.lastHeartbeatAt))}${escapeHtml(modelNote)}">
            <span class="w-2 h-2 rounded-full ${dotCls}"></span>
            <i class="${osIcon}"></i>
            <span class="font-semibold">${escapeHtml(w.workerId)}</span>
            <span class="text-slate-400">(${w.activeCount || 0} active)</span>
          </span>`;
        })
        .join('');
    }
  }

  function renderActiveTasks() {
    const ov = state.overview;
    const list = Array.isArray(ov?.activeTasks) ? ov.activeTasks : [];
    document.getElementById('activeTasksBadge').textContent = String(list.length);
    const container = document.getElementById('activeTasksContainer');

    if (list.length === 0) {
      container.innerHTML = `
        <div class="text-center py-6 text-xs text-slate-500">
          <i class="fas fa-check-circle text-slate-300 text-xl mb-1.5 block"></i>
          No tasks are currently executing. Workers will automatically claim tasks from the queue below.
        </div>`;
      return;
    }

    container.innerHTML = `<div class="active-tasks-grid">
      ${list
        .map((t) => {
          const run = t.execution || {};
          const startedMs = run.startedAt ? new Date(run.startedAt).getTime() : 0;
          const elapsed = startedMs ? formatDuration(Date.now() - startedMs) : '—';
          const repos = Array.isArray(run.stagedRepos) ? run.stagedRepos : [];
          const repoChips = repos
            .map(
              (r) =>
                `<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px]">${escapeHtml(r.mountRelPath || r.repoKey)}</span>`
            )
            .join(' ');
          const exactPrompt = extractExactUserRequest(t);
          const descPreview = extractTaskDescriptionPreview(t, 220);
          const tail = escapeHtml(
            (run.logTail || 'Staging sandbox...').trim().split('\n').slice(-5).join('\n')
          );
          const isSelected = state.logViewer.open && state.logViewer.workItemId === t.id;
          const activeModelId = run.resolvedModel || t.preferredModel || getCurrentDefaultModel();
          const activeModelLabel = formatModelLabel(activeModelId);
          const hasOverride = Boolean(t.preferredModel);
          const aiHistory = Array.isArray(run.aiHistory) && run.aiHistory.length > 0
            ? run.aiHistory
            : Array.isArray(t.aiHistory)
              ? t.aiHistory
              : [];
          const latestAiTick = aiHistory.length > 0 ? aiHistory[aiHistory.length - 1] : null;
          const isStuck = Boolean(run.isStuckSuspected || latestAiTick?.activityState === 'possibly_stuck');

          return `<div
            data-task-card-id="${escapeHtml(t.id)}"
            class="rounded-xl border ${isStuck ? 'border-amber-300 bg-amber-50/30' : 'border-blue-200 bg-blue-50/20'} p-4 flex flex-col gap-3 min-w-0 ${isSelected ? 'task-card-selected' : ''}"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2 mb-1">
                  ${statusBadgeHtml(run.status || t.status)}
                  ${run.attemptNo ? `<span class="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">Attempt #${escapeHtml(run.attemptNo)}</span>` : ''}
                  ${isStuck ? `<span class="rounded bg-amber-100 border border-amber-300 px-2 py-0.5 text-[10px] font-bold text-amber-900"><i class="fas fa-exclamation-triangle mr-1"></i>POSSIBLY STUCK</span>` : ''}
                  <span class="text-[11px] font-semibold text-slate-600">${escapeHtml(t.workspaceName)}</span>
                  <span class="inline-flex items-center gap-1 rounded-md border ${hasOverride ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600'} px-2 py-0.5 text-[10px] font-semibold" title="Model: ${escapeHtml(activeModelId)}">
                    <i class="fas fa-robot"></i>${escapeHtml(activeModelLabel)}${hasOverride ? ' (Override)' : ''}
                  </span>
                  <span class="text-[11px] text-slate-400">• ${escapeHtml(elapsed)}</span>
                </div>
                <button
                  type="button"
                  data-open-details="${escapeHtml(t.id)}"
                  data-task-title="${escapeHtml(t.title)}"
                  class="font-semibold text-blue-600 hover:underline text-sm text-left cursor-pointer"
                >
                  ${escapeHtml(t.title)}
                </button>
                <div class="text-[11px] text-slate-500 mt-0.5">
                  Worker: <code>${escapeHtml(run.workerId || 'claiming')}</code>
                  ${run.workerPid ? `• PID <code>${escapeHtml(run.workerPid)}</code>` : ''}
                </div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-open-details="${escapeHtml(t.id)}"
                  data-task-title="${escapeHtml(t.title)}"
                  class="rounded-lg border border-blue-200 bg-white hover:bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 cursor-pointer"
                  title="View full user request &amp; task context"
                >
                  <i class="fas fa-align-left mr-1"></i>Context
                </button>
                <button
                  type="button"
                  data-open-logs="${escapeHtml(t.id)}"
                  data-task-title="${escapeHtml(t.title)}"
                  class="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  <i class="fas fa-terminal mr-1"></i>Logs
                </button>
                <button
                  type="button"
                  data-stop-task="${escapeHtml(t.id)}"
                  class="rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800 cursor-pointer"
                  title="Stop task and move to Stopped state"
                >
                  <i class="fas fa-pause-circle mr-1"></i>Stop
                </button>
                <button
                  type="button"
                  data-kill-task="${escapeHtml(t.id)}"
                  class="btn-danger-strict rounded-lg bg-red-600 px-2.5 py-1 text-xs font-semibold !text-white text-white cursor-pointer"
                  style="color: #ffffff !important;"
                >
                  <i class="fas fa-stop-circle mr-1"></i>Kill
                </button>
              </div>
            </div>
            ${
              latestAiTick
                ? `<div class="rounded-lg border ${isStuck ? 'border-amber-200 bg-amber-50/70 text-amber-900' : 'border-emerald-200 bg-emerald-50/60 text-emerald-950'} px-3 py-2 text-xs">
                    <div class="font-semibold text-[10px] uppercase tracking-wider mb-0.5">
                      <i class="fas fa-clock mr-1"></i>1m AI Update (#${escapeHtml(latestAiTick.index)} • ${escapeHtml((latestAiTick.activityState || 'active').toUpperCase())})
                    </div>
                    <div class="text-[11px] leading-snug">${escapeHtml(latestAiTick.summary)}</div>
                  </div>`
                : ''
            }
            ${
              exactPrompt || descPreview
                ? `<div class="rounded-lg border border-slate-200 bg-white/90 px-3 py-2 text-xs space-y-1">
                    ${
                      exactPrompt
                        ? `<div>
                            <span class="font-semibold text-[10px] uppercase tracking-wider text-blue-700 mr-1.5"><i class="fas fa-comment-dots mr-1"></i>User Asked:</span>
                            <span class="text-slate-800 italic">&ldquo;${escapeHtml(exactPrompt)}&rdquo;</span>
                          </div>`
                        : ''
                    }
                    ${
                      descPreview && descPreview !== exactPrompt
                        ? `<div class="text-[11px] text-slate-600 line-clamp-2">
                            <span class="font-semibold text-slate-700">Task Context:</span> ${escapeHtml(descPreview)}
                          </div>`
                        : ''
                    }
                  </div>`
                : ''
            }
            ${repoChips ? `<div class="flex flex-wrap gap-1">${repoChips}</div>` : ''}
            <pre class="terminal-pre rounded-lg p-2.5 max-h-28 overflow-auto whitespace-pre-wrap m-0">${tail}</pre>
          </div>`;
        })
        .join('')}
    </div>`;
  }

  function renderFilterBar(barId, queryValue, onClearAttr) {
    const bar = document.getElementById(barId);
    if (!queryValue) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('hidden');
    bar.innerHTML = `
      <span class="text-slate-500 font-medium text-[11px] uppercase tracking-wider">Active:</span>
      <span class="inline-flex items-center gap-1.5 rounded-full bg-blue-50 border border-blue-200 px-2.5 py-0.5 text-xs text-blue-800">
        Search: "${escapeHtml(queryValue)}"
        <button type="button" ${onClearAttr}="1" class="text-blue-600 hover:text-blue-900 cursor-pointer" aria-label="Remove search filter">
          <i class="fas fa-times"></i>
        </button>
      </span>
      <button type="button" ${onClearAttr}="1" class="text-xs text-blue-600 hover:underline font-semibold cursor-pointer ml-auto">
        <i class="fas fa-times-circle mr-1"></i>Clear all
      </button>
    `;
  }

  function renderQueueTable(opts = {}) {
    const tbody = document.getElementById('queueTableBody');
    if (
      opts.silent &&
      document.activeElement &&
      document.activeElement.hasAttribute('data-task-model-select') &&
      tbody &&
      tbody.contains(document.activeElement)
    ) {
      return;
    }

    const rawQueue = Array.isArray(state.overview?.nextQueue)
      ? state.overview.nextQueue
      : [];
    const term = state.queueSearch.trim().toLowerCase();

    renderFilterBar('activeFilterTagsBar', state.queueSearch.trim(), 'data-clear-queue-search');

    const filtered = !term
      ? rawQueue
      : rawQueue.filter((item) => {
          const hay = [
            item.title,
            item.summary,
            item.bodyMarkdown,
            extractExactUserRequest(item),
            item.workspaceName,
            item.preferredModel,
            item.status,
            item.id,
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(term);
        });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr>
        <td colspan="7" class="py-10 text-center text-xs text-slate-500">
          ${term ? 'No queued tasks match your active search filter.' : 'No tasks waiting in the queue. Click <strong>+ New Task</strong> to enqueue one.'}
        </td>
      </tr>`;
      return;
    }

    const currentDefaultModel = getCurrentDefaultModel();

    tbody.innerHTML = filtered
      .map((item) => {
        const exactPrompt = extractExactUserRequest(item);
        const descPreview = extractTaskDescriptionPreview(item, 170);
        const isSelected = state.logViewer.open && state.logViewer.workItemId === item.id;
        const selectedTaskModel = String(item.preferredModel || '').trim();
        const modelSelectCls = selectedTaskModel
          ? 'border-indigo-300 bg-indigo-50/70 text-indigo-900 font-semibold'
          : 'border-slate-200 bg-white text-slate-600';

        return `<tr
          draggable="${term ? 'false' : 'true'}"
          data-queue-row-id="${escapeHtml(item.id)}"
          class="hover:bg-slate-50/90 transition ${isSelected ? 'task-row-selected' : ''}"
        >
          <td class="py-3 px-3.5 font-bold text-slate-700 whitespace-nowrap">
            <span class="inline-flex items-center gap-1.5 cursor-grab text-slate-400 mr-1" title="Drag row to reorder">
              <i class="fas fa-grip-vertical"></i>
            </span>
            #${escapeHtml(item.rank)}
          </td>
          <td class="py-3 px-3.5 min-w-[200px] max-w-md">
            <button
              type="button"
              data-open-details="${escapeHtml(item.id)}"
              data-task-title="${escapeHtml(item.title)}"
              class="font-semibold text-blue-600 hover:underline cursor-pointer text-left block"
            >
              ${escapeHtml(item.title)}
            </button>
            ${
              exactPrompt
                ? `<div class="text-[11px] text-slate-700 line-clamp-1 mt-0.5">
                    <span class="font-semibold text-blue-700">User asked:</span> &ldquo;${escapeHtml(exactPrompt)}&rdquo;
                  </div>`
                : ''
            }
            <div class="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
              ${escapeHtml(descPreview || '—')}
            </div>
          </td>
          <td class="py-3 px-3.5 font-medium text-slate-700">${escapeHtml(item.workspaceName)}</td>
          <td class="py-3 px-3.5">
            <select
              data-task-model-select="${escapeHtml(item.id)}"
              aria-label="Model for ${escapeHtml(item.title)}"
              class="w-full max-w-[185px] rounded-md border ${modelSelectCls} px-2 py-1 text-[11px] focus:border-blue-600 focus:outline-none cursor-pointer"
            >
              ${buildModelOptionsHtml({
                selectedValue: selectedTaskModel,
                includeDefaultOption: true,
                defaultLabelPrefix: 'Default',
                defaultModelId: currentDefaultModel,
              })}
            </select>
          </td>
          <td class="py-3 px-3.5 whitespace-nowrap">${statusBadgeHtml(item.status)}</td>
          <td class="py-3 px-3.5 text-slate-500 whitespace-nowrap">${escapeHtml(formatDateTime(item.occurredAt || item.createdDate))}</td>
          <td class="py-3 px-3.5 text-right whitespace-nowrap">
            <div class="inline-flex items-center gap-1">
              <button
                type="button"
                data-open-details="${escapeHtml(item.id)}"
                data-task-title="${escapeHtml(item.title)}"
                title="Inspect user request &amp; task context"
                class="rounded border border-slate-200 bg-white hover:bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-700 cursor-pointer"
              >
                <i class="fas fa-align-left mr-0.5"></i>Context
              </button>
              <button
                type="button"
                data-reorder-op="pin_top"
                data-task-id="${escapeHtml(item.id)}"
                title="Pin to Top (#1)"
                class="rounded border border-blue-200 bg-blue-50 hover:bg-blue-100 px-2 py-1 text-[11px] font-semibold text-blue-700 cursor-pointer"
              >
                <i class="fas fa-angle-double-up mr-0.5"></i>#1
              </button>
              <button
                type="button"
                data-reorder-op="move_up"
                data-task-id="${escapeHtml(item.id)}"
                title="Move Up"
                class="rounded border border-slate-200 bg-white hover:bg-slate-100 px-2 py-1 text-slate-600 cursor-pointer"
              >
                <i class="fas fa-arrow-up"></i>
              </button>
              <button
                type="button"
                data-reorder-op="move_down"
                data-task-id="${escapeHtml(item.id)}"
                title="Move Down"
                class="rounded border border-slate-200 bg-white hover:bg-slate-100 px-2 py-1 text-slate-600 cursor-pointer"
              >
                <i class="fas fa-arrow-down"></i>
              </button>
              <button
                type="button"
                data-cancel-task="${escapeHtml(item.id)}"
                title="Cancel queued task"
                aria-label="Delete"
                class="rounded border border-red-200 bg-red-50 hover:bg-red-100 px-2 py-1 text-red-600 cursor-pointer"
              >
                <i class="fas fa-trash-alt"></i>
              </button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  function renderHistoryTable() {
    const rawHistory = state.history || [];
    const term = state.historySearch.trim().toLowerCase();

    renderFilterBar('historyFilterTagsBar', state.historySearch.trim(), 'data-clear-history-search');

    const filtered = !term
      ? rawHistory
      : rawHistory.filter((item) => {
          const run = item.execution || {};
          const hay = [
            item.title,
            item.summary,
            item.bodyMarkdown,
            extractExactUserRequest(item),
            item.outcome,
            item.workspaceName,
            item.preferredModel,
            run.resolvedModel,
            item.status,
            item.id,
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(term);
        });

    const tbody = document.getElementById('historyTableBody');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr>
        <td colspan="6" class="py-10 text-center text-xs text-slate-500">
          ${term ? 'No past tasks match your filter.' : 'No finished tasks recorded yet.'}
        </td>
      </tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((item) => {
        const run = item.execution || {};
        const filesCount = Array.isArray(run.attachedFiles)
          ? run.attachedFiles.length
          : Array.isArray(item.contextRefs)
            ? item.contextRefs.length
            : 0;
        const branches = Array.isArray(run.pushedBranches)
          ? run.pushedBranches.filter((b) => b && b.branch)
          : [];
        const duration = run.durationMs ? formatDuration(run.durationMs) : '';
        const exactPrompt = extractExactUserRequest(item);
        const outcomeText = stripMarkdownText(
          item.outcome || run.resultSummary || run.errorReason || '',
          160
        );

        const isSelected = state.logViewer.open && state.logViewer.workItemId === item.id;

        return `<tr
          data-history-row-id="${escapeHtml(item.id)}"
          class="hover:bg-slate-50/90 transition ${isSelected ? 'task-row-selected' : ''}"
        >
          <td class="py-3 px-3.5 min-w-[200px] max-w-md">
            <button
              type="button"
              data-open-details="${escapeHtml(item.id)}"
              data-task-title="${escapeHtml(item.title)}"
              class="font-semibold text-blue-600 hover:underline cursor-pointer text-left block"
            >
              ${escapeHtml(item.title)}
            </button>
            ${
              exactPrompt
                ? `<div class="text-[11px] text-slate-700 line-clamp-1 mt-0.5">
                    <span class="font-semibold text-blue-700">User asked:</span> &ldquo;${escapeHtml(exactPrompt)}&rdquo;
                  </div>`
                : ''
            }
            <div class="text-[11px] text-slate-500 line-clamp-2 mt-0.5">
              ${escapeHtml(outcomeText || extractTaskDescriptionPreview(item, 150) || '—')}
            </div>
          </td>
          <td class="py-3 px-3.5 font-medium text-slate-700">${escapeHtml(item.workspaceName)}</td>
          <td class="py-3 px-3.5 whitespace-nowrap">
            ${statusBadgeHtml(item.status)}
            ${duration ? `<div class="text-[10px] text-slate-400 mt-0.5">${escapeHtml(duration)}</div>` : ''}
            ${
              run.resolvedModel || item.preferredModel
                ? `<div class="mt-1"><span class="inline-flex items-center gap-1 rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600" title="${escapeHtml(run.resolvedModel || item.preferredModel)}"><i class="fas fa-robot text-[9px]"></i>${escapeHtml(formatModelLabel(run.resolvedModel || item.preferredModel))}</span></div>`
                : ''
            }
          </td>
          <td class="py-3 px-3.5">
            <div class="flex flex-col gap-1">
              <span class="text-[11px] text-slate-600">
                <i class="fas fa-paperclip text-slate-400 mr-1"></i>${filesCount} file(s)
              </span>
              ${branches
                .map(
                  (b) =>
                    `<span class="inline-block rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono text-[10px] text-emerald-800 truncate max-w-[140px]" title="${escapeHtml(b.branch)}">${escapeHtml(b.branch)}</span>`
                )
                .join('')}
            </div>
          </td>
          <td class="py-3 px-3.5 text-slate-500 whitespace-nowrap">${escapeHtml(formatDateTime(run.finishedAt || item.updatedDate || item.createdDate))}</td>
          <td class="py-3 px-3.5 text-right whitespace-nowrap">
            <div class="inline-flex items-center gap-1.5">
              <button
                type="button"
                data-open-details="${escapeHtml(item.id)}"
                data-task-title="${escapeHtml(item.title)}"
                class="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 cursor-pointer"
              >
                <i class="fas fa-align-left mr-1"></i>Context
              </button>
              <button
                type="button"
                data-open-logs="${escapeHtml(item.id)}"
                data-task-title="${escapeHtml(item.title)}"
                class="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 cursor-pointer"
              >
                <i class="fas fa-file-code mr-1"></i>S3 Logs
              </button>
              <button
                type="button"
                data-requeue-top="${escapeHtml(item.id)}"
                class="rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 px-2.5 py-1 text-xs font-semibold text-blue-700 cursor-pointer"
              >
                <i class="fas fa-redo mr-1"></i>Re-queue #1
              </button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  function renderDraftTasks() {
    const section = document.getElementById('draftsSection');
    const badge = document.getElementById('draftTasksBadge');
    const container = document.getElementById('draftTasksContainer');
    if (!section || !container) return;

    const drafts = Array.isArray(state.overview?.draftTasks)
      ? state.overview.draftTasks
      : [];
    badge.textContent = String(drafts.length);
    if (drafts.length === 0) {
      section.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    section.classList.remove('hidden');
    container.innerHTML = drafts
      .map((item) => {
        const preview = extractTaskDescriptionPreview(item, 150);
        return `<div class="px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/80">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              ${statusBadgeHtml(item.status)}
              <button
                type="button"
                data-open-details="${escapeHtml(item.id)}"
                data-task-title="${escapeHtml(item.title)}"
                class="font-semibold text-blue-600 hover:underline text-left cursor-pointer"
              >
                ${escapeHtml(item.title)}
              </button>
              <span class="text-[11px] font-medium text-slate-500">${escapeHtml(item.workspaceName || item.projectId)}</span>
            </div>
            ${preview ? `<div class="text-[11px] text-slate-500 mt-0.5 line-clamp-1">${escapeHtml(preview)}</div>` : ''}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-start-task="${escapeHtml(item.id)}"
              class="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1 text-xs font-semibold !text-white text-white cursor-pointer"
              style="color: #ffffff !important;"
            >
              <i class="fas fa-play mr-1"></i>Start
            </button>
            <button
              type="button"
              data-start-top-task="${escapeHtml(item.id)}"
              class="rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 px-2.5 py-1 text-xs font-semibold text-blue-700 cursor-pointer"
            >
              <i class="fas fa-angle-double-up mr-1"></i>Start #1
            </button>
            <button
              type="button"
              data-cancel-task="${escapeHtml(item.id)}"
              title="Cancel task"
              aria-label="Cancel"
              class="rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 px-2 py-1 text-red-600 cursor-pointer"
            >
              <i class="fas fa-trash-alt"></i>
            </button>
          </div>
        </div>`;
      })
      .join('');
  }

  function renderWorkerFleet() {
    const container = document.getElementById('workerFleetContainer');
    if (!container) return;
    const workers = Array.isArray(state.workers) ? state.workers : [];
    if (workers.length === 0) {
      container.innerHTML = `<div class="col-span-full py-10 text-center text-xs text-slate-500">
        No worker nodes registered yet. Start an orchestrator daemon with <code>npm run orchestrator</code>.
      </div>`;
      return;
    }

    container.innerHTML = workers
      .map((w) => {
        const isOnline = w.status === 'online';
        const isDraining = Boolean(w.draining || w.status === 'draining');
        const badgeCls = isOnline
          ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
          : isDraining
            ? 'bg-amber-100 text-amber-800 border-amber-200'
            : 'bg-slate-100 text-slate-600 border-slate-200';
        const labels = Array.isArray(w.labels) ? w.labels : [];
        return `<div class="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="flex items-center gap-2">
                <span class="font-bold text-sm text-slate-900">${escapeHtml(w.workerId)}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold border ${badgeCls}">
                  ${escapeHtml((w.status || 'online').toUpperCase())}
                </span>
              </div>
              <div class="text-[11px] text-slate-500 mt-0.5">
                Host: <code>${escapeHtml(w.hostname || 'localhost')}</code> • Platform: <code>${escapeHtml(w.platform || 'unknown')}</code> • PID <code>${escapeHtml(w.pid || 0)}</code>
              </div>
            </div>
            <button
              type="button"
              data-drain-worker="${escapeHtml(w.workerId)}"
              data-drain-next="${isDraining ? 'false' : 'true'}"
              class="rounded-lg border ${isDraining ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100' : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'} px-2.5 py-1 text-xs font-semibold cursor-pointer"
            >
              <i class="fas ${isDraining ? 'fa-play' : 'fa-pause'} mr-1"></i>${isDraining ? 'Resume' : 'Drain'}
            </button>
          </div>
          <div class="grid grid-cols-3 gap-2 text-[11px] pt-2 border-t border-slate-100">
            <div>
              <span class="text-slate-400 block text-[10px] uppercase font-semibold">Active</span>
              <span class="font-bold text-slate-800">${escapeHtml(w.activeCount || 0)} / ${escapeHtml(w.maxConcurrency || w.maxConcurrentObserved || 5)}</span>
            </div>
            <div>
              <span class="text-slate-400 block text-[10px] uppercase font-semibold">Model</span>
              <span class="font-mono text-slate-700 truncate block">${escapeHtml(w.defaultModelObserved || '—')}</span>
            </div>
            <div>
              <span class="text-slate-400 block text-[10px] uppercase font-semibold">Heartbeat</span>
              <span class="text-slate-700">${escapeHtml(formatDateTime(w.lastHeartbeatAt))}</span>
            </div>
          </div>
          ${
            labels.length > 0
              ? `<div class="flex flex-wrap gap-1 pt-1">
                  ${labels.map((l) => `<span class="rounded bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-mono text-slate-600">${escapeHtml(l)}</span>`).join('')}
                </div>`
              : ''
          }
        </div>`;
      })
      .join('');
  }

  function getScopedWorkspacesList(showAllOverride = null) {
    const all = Array.isArray(state.overview?.workspaces)
      ? state.overview.workspaces
      : [];
    const wantAll =
      showAllOverride !== null ? showAllOverride : state.workspaceScope === 'all';
    if (wantAll) return all;
    const mine = all.filter((w) => w.isMember);
    return mine.length > 0 ? mine : all;
  }

  function populateWorkspaceFilterDropdown() {
    const select = document.getElementById('workspaceFilterSelect');
    if (!select) return;
    const workspaces = getScopedWorkspacesList();
    const prevVal = state.selectedProjectId || '';
    select.innerHTML = [
      '<option value="">All Selected Scope</option>',
      ...workspaces.map(
        (w) =>
          `<option value="${escapeHtml(w.id)}">${escapeHtml(w.name)}${w.isMember ? ' ★' : ''}</option>`
      ),
    ].join('');
    if (prevVal && workspaces.some((w) => w.id === prevVal)) {
      select.value = prevVal;
    } else {
      select.value = '';
      state.selectedProjectId = '';
    }
  }

  function populateWorkspaceDropdown() {
    const select = document.getElementById('newTaskWorkspace');
    if (!select) return;
    const showAll = Boolean(document.getElementById('newTaskShowAllWorkspaces')?.checked);
    const workspaces = getScopedWorkspacesList(showAll);
    const prevVal = select.value;
    select.innerHTML = workspaces
      .map(
        (w) =>
          `<option value="${escapeHtml(w.id)}">${escapeHtml(w.name)}${w.isMember ? ' (My Workspace)' : ''}</option>`
      )
      .join('');
    if (prevVal && workspaces.some((w) => w.id === prevVal)) {
      select.value = prevVal;
    }
  }

  function populateNewTaskModelDropdown() {
    const select = document.getElementById('newTaskModel');
    if (!select) return;
    const prevVal = select.value || '';
    select.innerHTML = buildModelOptionsHtml({
      selectedValue: prevVal,
      includeDefaultOption: true,
      defaultLabelPrefix: 'Use Default',
      defaultModelId: getCurrentDefaultModel(),
    });
    select.value = prevVal;
  }

  // ---------------------------------------------------------------------------
  // Slide-Over Task Request/Context & Private S3 Log Inspector Drawer
  // ---------------------------------------------------------------------------
  function syncDrawerTabStyles(selectedType) {
    document.querySelectorAll('.log-tab-btn').forEach((btn) => {
      const isSelected = btn.getAttribute('data-log-type') === selectedType;
      if (isSelected) {
        btn.className = 'log-tab-btn px-3 py-1 rounded-md text-xs font-semibold bg-blue-600 !text-white text-white cursor-pointer';
        btn.style.setProperty('color', '#ffffff', 'important');
      } else {
        btn.className = 'log-tab-btn px-3 py-1 rounded-md text-xs font-semibold bg-white border border-slate-200 text-slate-700 cursor-pointer';
        btn.style.removeProperty('color');
      }
    });
  }

  function renderDrawerTaskDetails(opts = {}) {
    const { workItemId } = state.logViewer;
    const panel = document.getElementById('taskDetailsPanel');
    const pre = document.getElementById('logContentPre');
    const badge = document.getElementById('logSourceBadge');

    if (
      opts.silent &&
      document.activeElement &&
      document.activeElement.hasAttribute('data-task-model-select') &&
      panel &&
      panel.contains(document.activeElement)
    ) {
      return;
    }

    pre.classList.add('hidden');
    panel.classList.remove('hidden');

    const item = findTaskById(workItemId);
    if (!item) {
      badge.textContent = 'Source: WorkItem';
      panel.innerHTML = `<div class="rounded-xl border border-slate-200 bg-white p-5 text-xs text-slate-500">
        Task details are not currently loaded in memory. Click <strong>Refresh</strong> above to reload.
      </div>`;
      return;
    }

    const run = item.execution || {};
    const src = item.source && typeof item.source === 'object' ? item.source : {};
    const exactPrompt = extractExactUserRequest(item);
    const priorContext =
      typeof src.priorStepFindingsSummary === 'string' && src.priorStepFindingsSummary.trim()
        ? src.priorStepFindingsSummary.trim()
        : '';
    const attachedFiles =
      Array.isArray(run.attachedFiles) && run.attachedFiles.length > 0
        ? run.attachedFiles
        : Array.isArray(item.contextRefs)
          ? item.contextRefs
          : [];
    const stagedRepos = Array.isArray(run.stagedRepos) ? run.stagedRepos : [];
    const pushedBranches = Array.isArray(run.pushedBranches)
      ? run.pushedBranches.filter((b) => b && b.branch)
      : [];

    badge.textContent = `Workspace: ${item.workspaceName || item.projectId || '—'}`;

    panel.innerHTML = `
      <!-- Metadata Summary Card -->
      <section class="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            ${statusBadgeHtml(run.status || item.status)}
            <span class="text-xs font-semibold text-slate-800">${escapeHtml(item.workspaceName || 'Workspace')}</span>
            ${
              src.description || src.type
                ? `<span class="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">${escapeHtml(src.description || src.type)}</span>`
                : ''
            }
          </div>
          <span class="text-[11px] font-mono text-slate-400">Priority P${escapeHtml(item.priority ?? 2)}</span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-[11px]">
          <div>
            <div class="text-slate-400 uppercase font-semibold text-[10px]">Queued / Created</div>
            <div class="text-slate-700 font-medium mt-0.5">${escapeHtml(formatDateTime(item.occurredAt || item.createdDate))}</div>
          </div>
          <div>
            <div class="text-slate-400 uppercase font-semibold text-[10px]">Started</div>
            <div class="text-slate-700 font-medium mt-0.5">${escapeHtml(formatDateTime(run.startedAt))}</div>
          </div>
          <div>
            <div class="text-slate-400 uppercase font-semibold text-[10px]">Finished / Duration</div>
            <div class="text-slate-700 font-medium mt-0.5">
              ${run.finishedAt ? escapeHtml(formatDateTime(run.finishedAt)) : '—'}
              ${run.durationMs ? ` (${escapeHtml(formatDuration(run.durationMs))})` : ''}
            </div>
          </div>
          <div>
            <div class="text-slate-400 uppercase font-semibold text-[10px]">Worker</div>
            <div class="text-slate-700 font-mono truncate mt-0.5" title="${escapeHtml(run.workerId || '—')}">${escapeHtml(run.workerId || '—')}</div>
          </div>
        </div>

        <div class="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div class="flex items-center gap-2 flex-wrap">
            <label class="text-slate-500 font-semibold uppercase text-[10px]">Task Model:</label>
            <select
              data-task-model-select="${escapeHtml(item.id)}"
              aria-label="Override task model"
              class="rounded-md border ${item.preferredModel ? 'border-indigo-300 bg-indigo-50 text-indigo-900 font-semibold' : 'border-slate-300 bg-white text-slate-700'} px-2 py-1 text-xs focus:border-blue-600 focus:outline-none cursor-pointer"
            >
              ${buildModelOptionsHtml({
                selectedValue: String(item.preferredModel || '').trim(),
                includeDefaultOption: true,
                defaultLabelPrefix: 'Use Default',
                defaultModelId: getCurrentDefaultModel(),
              })}
            </select>
          </div>
          ${
            run.resolvedModel
              ? `<div class="text-slate-500">Executed Model: <code class="text-slate-700 font-semibold">${escapeHtml(run.resolvedModel)}</code></div>`
              : `<div class="text-slate-500">Effective: <code class="text-slate-700 font-semibold">${escapeHtml(item.preferredModel || getCurrentDefaultModel())}</code></div>`
          }
        </div>

        ${
          stagedRepos.length > 0 || pushedBranches.length > 0
            ? `<div class="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span class="text-slate-400 font-semibold uppercase text-[10px] mr-1">Repositories:</span>
                ${stagedRepos
                  .map(
                    (r) =>
                      `<span class="rounded bg-slate-100 border border-slate-200 px-2 py-0.5 font-mono text-[10px] text-slate-700">${escapeHtml(r.mountRelPath || r.repoKey || r.repoName)}${r.branch ? ` (${escapeHtml(r.branch)})` : ''}</span>`
                  )
                  .join('')}
                ${pushedBranches
                  .map(
                    (b) =>
                      `<span class="rounded bg-emerald-50 border border-emerald-200 px-2 py-0.5 font-mono text-[10px] text-emerald-800"><i class="fas fa-code-branch mr-1"></i>${escapeHtml(b.branch)}</span>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      </section>

      ${
        exactPrompt
          ? `<section class="rounded-xl border border-blue-200 bg-blue-50/70 p-4 shadow-2xs">
              <div class="text-[11px] font-bold uppercase tracking-wider text-blue-800 mb-1.5">
                <i class="fas fa-comment-dots mr-1"></i>Original User Request (Verbatim)
              </div>
              <div class="text-sm text-slate-900 font-medium leading-relaxed whitespace-pre-wrap">${escapeHtml(exactPrompt)}</div>
            </section>`
          : ''
      }

      ${
        (item.summary && item.summary !== item.title) || item.expectedOutcome || priorContext
          ? `<section class="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-2.5 text-xs">
              ${
                item.summary && item.summary !== item.title
                  ? `<div>
                      <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Synthesized Task Summary</div>
                      <div class="text-slate-700 leading-relaxed">${escapeHtml(item.summary)}</div>
                    </div>`
                  : ''
              }
              ${
                item.expectedOutcome
                  ? `<div>
                      <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Expected Outcome</div>
                      <div class="text-slate-700 leading-relaxed">${escapeHtml(item.expectedOutcome)}</div>
                    </div>`
                  : ''
              }
              ${
                priorContext
                  ? `<div>
                      <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Prior Step Context</div>
                      <div class="text-slate-700 leading-relaxed whitespace-pre-wrap">${escapeHtml(priorContext)}</div>
                    </div>`
                  : ''
              }
            </section>`
          : ''
      }

      <!-- Full Task Description, Context & Worker Update (Rendered Markdown) -->
      <section class="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-3">
          <i class="fas fa-file-alt mr-1"></i>Full Task Description &amp; Context
        </div>
        <div class="task-md">
          ${renderSafeMarkdown(item.bodyMarkdown || item.summary || '')}
        </div>
      </section>

      ${
        item.outcome || run.resultSummary || run.errorReason
          ? `<section class="rounded-xl border ${
              run.errorReason && !item.outcome
                ? 'border-red-200 bg-red-50/60'
                : 'border-emerald-200 bg-emerald-50/50'
            } p-4 shadow-2xs">
              <div class="text-[11px] font-bold uppercase tracking-wider ${
                run.errorReason && !item.outcome ? 'text-red-800' : 'text-emerald-800'
              } mb-1.5">
                <i class="fas ${
                  run.errorReason && !item.outcome ? 'fa-exclamation-triangle' : 'fa-check-circle'
                } mr-1"></i>Execution Outcome
              </div>
              <div class="task-md">
                ${renderSafeMarkdown(item.outcome || run.resultSummary || run.errorReason || '')}
              </div>
            </section>`
          : ''
      }

      ${
        attachedFiles.length > 0
          ? `<section class="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2.5">
                <i class="fas fa-paperclip mr-1"></i>Attached Deliverables (${attachedFiles.length})
              </div>
              <div class="flex flex-wrap gap-2">
                ${attachedFiles
                  .map((f) => {
                    const name = f.name || f.fileName || f.title || f.id || 'Deliverable';
                    const folder = f.folderPath || '/Task Outputs';
                    const ref = f.url || f.path || f.id || '';
                    return `<button type="button" data-deliverable-ref="${escapeHtml(ref)}" data-deliverable-name="${escapeHtml(name)}" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 px-2.5 py-1.5 text-xs text-slate-700 cursor-pointer transition-colors" title="Download ${escapeHtml(`${folder}/${name}`)}">
                      <i class="fas fa-file-download text-blue-600"></i>
                      <span class="font-medium">${escapeHtml(name)}</span>
                    </button>`;
                  })
                  .join('')}
              </div>
            </section>`
          : ''
      }
    `;
    resolvePrivateMediaIn(panel);
  }

  async function fetchAndSyncDrawerTaskDetails(opts = {}) {
    const { workItemId } = state.logViewer;
    if (!workItemId) return;
    try {
      const detail = await apiFetch(
        `/admin/task-orchestrator/tasks/${encodeURIComponent(workItemId)}`
      );
      state.logViewer.detailData = detail;
      const attemptSelect = document.getElementById('drawerAttemptSelect');
      if (attemptSelect) {
        const attempts = Array.isArray(detail.attempts) ? detail.attempts : [];
        if (attempts.length > 0) {
          attemptSelect.classList.remove('hidden');
          const activeRunId = state.logViewer.selectedRunId || attempts[0].id;
          state.logViewer.selectedRunId = activeRunId;
          attemptSelect.innerHTML = attempts
            .map(
              (a, i) =>
                `<option value="${escapeHtml(a.id)}"${a.id === activeRunId ? ' selected' : ''}>Attempt #${escapeHtml(a.attemptNo || attempts.length - i)} (${escapeHtml(a.status || '—')})</option>`
            )
            .join('');
        } else {
          attemptSelect.classList.add('hidden');
          attemptSelect.innerHTML = '';
        }
      }
    } catch (_) {}

    if (state.logViewer.type === 'details') {
      renderDrawerTaskDetails(opts);
    } else if (state.logViewer.type === 'aiHistory') {
      renderDrawerAiHistory();
    } else if (state.logViewer.type === 'artifacts') {
      renderDrawerArtifacts();
    }
  }

  function renderDrawerAiHistory() {
    const panel = document.getElementById('taskDetailsPanel');
    const pre = document.getElementById('logContentPre');
    const badge = document.getElementById('logSourceBadge');
    pre.classList.add('hidden');
    panel.classList.remove('hidden');

    const detail = state.logViewer.detailData;
    const attempts = Array.isArray(detail?.attempts) ? detail.attempts : [];
    const selectedAttempt =
      attempts.find((a) => a.id === state.logViewer.selectedRunId) || attempts[0];
    const entries =
      (Array.isArray(selectedAttempt?.aiHistory) && selectedAttempt.aiHistory.length > 0
        ? selectedAttempt.aiHistory
        : detail?.aiHistory) || [];

    badge.textContent = `1-Minute AI History (${entries.length} update${entries.length === 1 ? '' : 's'})`;

    if (entries.length === 0) {
      panel.innerHTML = `<div class="rounded-xl border border-slate-200 bg-white p-5 text-xs text-slate-500">
        No 1-minute AI progress updates recorded yet for this attempt.
      </div>`;
      return;
    }

    panel.innerHTML = `<div class="space-y-2.5">
      ${entries
        .slice()
        .reverse()
        .map((e) => {
          const isStuck = e.activityState === 'possibly_stuck';
          const isIdle = e.activityState === 'idle';
          const borderCls = isStuck
            ? 'border-amber-300 bg-amber-50/70'
            : isIdle
              ? 'border-slate-200 bg-slate-50'
              : 'border-emerald-200 bg-white';
          const pillCls = isStuck
            ? 'bg-amber-100 text-amber-900 border-amber-300'
            : isIdle
              ? 'bg-slate-200 text-slate-700 border-slate-300'
              : 'bg-emerald-100 text-emerald-800 border-emerald-200';
          const tools = Array.isArray(e.recentToolCalls) ? e.recentToolCalls : [];
          const files = Array.isArray(e.filesTouched) ? e.filesTouched : [];
          return `<div class="rounded-xl border ${borderCls} p-3.5 shadow-2xs space-y-2 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="font-bold text-slate-900">Minute #${escapeHtml(e.index)}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold border ${pillCls}">${escapeHtml((e.activityState || 'active').toUpperCase())}</span>
                <span class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">${escapeHtml(e.phase || 'running')}</span>
              </div>
              <span class="text-[11px] text-slate-500">${escapeHtml(formatDateTime(e.timestamp))} • ${escapeHtml(e.elapsedSeconds || 0)}s elapsed</span>
            </div>
            <div class="text-slate-800 leading-relaxed">${escapeHtml(e.summary)}</div>
            ${
              tools.length > 0 || files.length > 0
                ? `<div class="flex flex-wrap gap-1 pt-1">
                    ${tools.map((t) => `<span class="rounded bg-blue-50 border border-blue-200 px-1.5 py-0.5 font-mono text-[10px] text-blue-800"><i class="fas fa-wrench mr-1"></i>${escapeHtml(t)}</span>`).join('')}
                    ${files.map((f) => `<span class="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"><i class="fas fa-file mr-1"></i>${escapeHtml(f)}</span>`).join('')}
                  </div>`
                : ''
            }
          </div>`;
        })
        .join('')}
    </div>`;
  }

  function renderDrawerArtifacts() {
    const panel = document.getElementById('taskDetailsPanel');
    const pre = document.getElementById('logContentPre');
    const badge = document.getElementById('logSourceBadge');
    pre.classList.add('hidden');
    panel.classList.remove('hidden');

    const detail = state.logViewer.detailData;
    const deliverables = Array.isArray(detail?.deliverables) ? detail.deliverables : [];
    badge.textContent = `${deliverables.length} Artifact(s)`;

    if (deliverables.length === 0) {
      panel.innerHTML = `<div class="rounded-xl border border-slate-200 bg-white p-5 text-xs text-slate-500">
        No deliverables or artifacts attached to this task yet.
      </div>`;
      return;
    }

    panel.innerHTML = `
      <div class="space-y-3">
        ${deliverables
          .map((f) => {
            const name = f.name || f.fileName || f.title || f.id || 'Deliverable';
            const fileId = f.id || '';
            const ref = f.url || f.path || f.id || '';
            const sizeLabel = f.size ? `${Math.round(f.size / 1024)} KB` : '';
            return `<div class="rounded-xl border border-slate-200 bg-white p-3.5 flex flex-wrap items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="font-semibold text-xs text-slate-900 truncate">${escapeHtml(name)}</div>
                <div class="text-[11px] text-slate-500">${escapeHtml(f.mimeType || f.extension || 'file')} ${sizeLabel ? `• ${escapeHtml(sizeLabel)}` : ''}</div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                ${
                  fileId
                    ? `<button type="button" data-preview-artifact="${escapeHtml(fileId)}" data-artifact-name="${escapeHtml(name)}" class="rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 px-2.5 py-1 text-xs font-semibold text-blue-700 cursor-pointer">
                        <i class="fas fa-eye mr-1"></i>Preview
                      </button>`
                    : ''
                }
                <button type="button" data-deliverable-ref="${escapeHtml(ref)}" data-deliverable-name="${escapeHtml(name)}" class="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 cursor-pointer">
                  <i class="fas fa-download mr-1"></i>Download
                </button>
              </div>
            </div>`;
          })
          .join('')}
        <div id="artifactPreviewContainer" class="hidden rounded-xl border border-slate-200 bg-white p-4 space-y-2"></div>
      </div>`;
  }

  async function loadAndRenderDrawerLog() {
    const { workItemId, type, selectedRunId } = state.logViewer;
    if (!workItemId) return;

    syncDrawerTabStyles(type);

    if (type === 'details' || type === 'aiHistory' || type === 'artifacts') {
      await fetchAndSyncDrawerTaskDetails();
      return;
    }

    const panel = document.getElementById('taskDetailsPanel');
    const pre = document.getElementById('logContentPre');
    const badge = document.getElementById('logSourceBadge');

    panel.classList.add('hidden');
    pre.classList.remove('hidden');
    pre.textContent = 'Fetching private execution artifact via s3-file.service.ts...';

    try {
      const qs = new URLSearchParams({ type });
      if (selectedRunId) qs.set('runId', selectedRunId);
      const data = await apiFetch(
        `/admin/task-orchestrator/tasks/${encodeURIComponent(workItemId)}/logs?${qs.toString()}`
      );
      badge.textContent = data.s3Key
        ? `S3 Private Key: ${data.s3Key}`
        : `Source: ${data.source || 'n/a'}`;
      pre.textContent = data.content || '(empty)';
    } catch (err) {
      pre.textContent = `Error loading ${type}: ${err.message}`;
    }
  }

  function syncSelectedTaskHighlight() {
    const activeId = state.logViewer.open ? state.logViewer.workItemId : '';
    document.querySelectorAll('[data-queue-row-id]').forEach((row) => {
      row.classList.toggle(
        'task-row-selected',
        Boolean(activeId && row.getAttribute('data-queue-row-id') === activeId)
      );
    });
    document.querySelectorAll('[data-history-row-id]').forEach((row) => {
      row.classList.toggle(
        'task-row-selected',
        Boolean(activeId && row.getAttribute('data-history-row-id') === activeId)
      );
    });
    document.querySelectorAll('[data-task-card-id]').forEach((card) => {
      card.classList.toggle(
        'task-card-selected',
        Boolean(activeId && card.getAttribute('data-task-card-id') === activeId)
      );
    });
  }

  function openLogDrawer(workItemId, title, initialType = 'details') {
    const task = findTaskById(workItemId);
    state.logViewer = {
      open: true,
      workItemId,
      title: title || task?.title || workItemId,
      type: initialType || 'details',
      selectedRunId: null,
      detailData: null,
    };
    document.getElementById('logDrawerTitle').textContent =
      title || task?.title || 'Task Details & Execution Logs';
    document.getElementById('logDrawerSubtitle').textContent = `Task ID: ${workItemId}`;
    document.getElementById('logDrawerBackdrop').classList.remove('hidden');
    document.getElementById('dashboardView').classList.add('drawer-open');
    syncSelectedTaskHighlight();
    loadAndRenderDrawerLog();
  }

  function closeLogDrawer() {
    state.logViewer.open = false;
    document.getElementById('logDrawerBackdrop').classList.add('hidden');
    document.getElementById('dashboardView').classList.remove('drawer-open');
    syncSelectedTaskHighlight();
  }

  // ---------------------------------------------------------------------------
  // Event Listeners & Drag-and-Drop Queue Reordering
  // ---------------------------------------------------------------------------
  function bindEvents() {
    document
      .getElementById('loginForm')
      .addEventListener('submit', handleLoginSubmit);

    document.getElementById('logoutBtn').addEventListener('click', () => {
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
      state.token = '';
      showAuthScreen();
    });

    document.getElementById('manualRefreshBtn').addEventListener('click', () => {
      refreshAllData();
    });

    // Tab switching
    const switchTab = (tab) => {
      state.activeTab = tab;
      document.getElementById('tabPanelQueue').classList.toggle('hidden', tab !== 'queue');
      document.getElementById('tabPanelHistory').classList.toggle('hidden', tab !== 'history');
      document.getElementById('tabPanelWorkers').classList.toggle('hidden', tab !== 'workers');
      const activeCls = 'px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 border-blue-600 text-blue-600 cursor-pointer';
      const idleCls = 'px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 border-transparent text-slate-500 hover:text-slate-800 cursor-pointer';
      document.getElementById('tabBtnQueue').className = tab === 'queue' ? activeCls : idleCls;
      document.getElementById('tabBtnHistory').className = tab === 'history' ? activeCls : idleCls;
      document.getElementById('tabBtnWorkers').className = tab === 'workers' ? activeCls : idleCls;
      if (tab === 'workers') {
        refreshAllData({ silent: true });
      }
    };
    document.getElementById('tabBtnQueue').addEventListener('click', () => switchTab('queue'));
    document.getElementById('tabBtnHistory').addEventListener('click', () => switchTab('history'));
    document.getElementById('tabBtnWorkers').addEventListener('click', () => switchTab('workers'));
    document.getElementById('refreshWorkersBtn')?.addEventListener('click', () => refreshAllData());

    // Workspace scope toggle & filter
    const syncScopeButtons = () => {
      const isMine = state.workspaceScope === 'mine';
      const mineBtn = document.getElementById('scopeMineBtn');
      const allBtn = document.getElementById('scopeAllBtn');
      if (mineBtn && allBtn) {
        if (isMine) {
          mineBtn.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-blue-600 !text-white text-white cursor-pointer';
          mineBtn.style.setProperty('color', '#ffffff', 'important');
          allBtn.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer';
          allBtn.style.removeProperty('color');
        } else {
          allBtn.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-blue-600 !text-white text-white cursor-pointer';
          allBtn.style.setProperty('color', '#ffffff', 'important');
          mineBtn.className = 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer';
          mineBtn.style.removeProperty('color');
        }
      }
    };
    document.getElementById('scopeMineBtn')?.addEventListener('click', () => {
      state.workspaceScope = 'mine';
      state.selectedProjectId = '';
      syncScopeButtons();
      refreshAllData();
    });
    document.getElementById('scopeAllBtn')?.addEventListener('click', () => {
      state.workspaceScope = 'all';
      state.selectedProjectId = '';
      syncScopeButtons();
      refreshAllData();
    });
    document.getElementById('workspaceFilterSelect')?.addEventListener('change', (e) => {
      state.selectedProjectId = e.target.value || '';
      refreshAllData();
    });
    document.getElementById('newTaskShowAllWorkspaces')?.addEventListener('change', () => {
      populateWorkspaceDropdown();
    });

    // Live MAX_CONCURRENT update
    document.getElementById('applyConcurrencyBtn').addEventListener('click', async () => {
      const btn = document.getElementById('applyConcurrencyBtn');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '...';
      btn.style.setProperty('color', '#ffffff', 'important');
      try {
        const val = parseInt(document.getElementById('maxConcurrentInput').value, 10);
        await apiFetch('/admin/task-orchestrator/config', {
          method: 'PATCH',
          body: { maxConcurrent: val },
        });
        showToast(`Live MAX_CONCURRENT updated to ${val}.`, 'success');
        await refreshAllData();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
        btn.style.setProperty('color', '#ffffff', 'important');
      }
    });

    // Live Default Model update
    const defaultModelSelect = document.getElementById('defaultModelSelect');
    if (defaultModelSelect) {
      defaultModelSelect.addEventListener('change', async () => {
        const nextModel = defaultModelSelect.value;
        defaultModelSelect.disabled = true;
        try {
          await apiFetch('/admin/task-orchestrator/config', {
            method: 'PATCH',
            body: { defaultModel: nextModel },
          });
          showToast(
            `Default model updated to ${formatModelLabel(nextModel)}.`,
            'success'
          );
          await refreshAllData();
        } catch (err) {
          showToast(err.message, 'error');
          await refreshAllData({ silent: true });
        } finally {
          defaultModelSelect.disabled = false;
        }
      });
    }

    // Soft Pause / Resume
    document.getElementById('togglePauseBtn').addEventListener('click', async () => {
      try {
        const isPaused = Boolean(
          state.overview?.state?.paused || state.overview?.state?.hardPaused
        );
        await apiFetch('/admin/task-orchestrator/config', {
          method: 'PATCH',
          body: { paused: !isPaused, hardPaused: false },
        });
        showToast(isPaused ? 'Orchestrator resumed.' : 'Orchestrator paused.', 'success');
        await refreshAllData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Hard Stop
    document.getElementById('hardPauseBtn').addEventListener('click', async () => {
      try {
        await apiFetch('/admin/task-orchestrator/config', {
          method: 'PATCH',
          body: { paused: true, hardPaused: true },
        });
        showToast('Hard Stop activated — active worker tasks signaled to terminate.', 'info');
        await refreshAllData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Search filters + Clear all
    document.getElementById('queueSearchInput').addEventListener('input', (e) => {
      state.queueSearch = e.target.value;
      renderQueueTable();
    });
    document.getElementById('historySearchInput').addEventListener('input', (e) => {
      state.historySearch = e.target.value;
      renderHistoryTable();
    });

    // New Task Modal lifecycle (AGENTS.md Auto-Close + finally button reset)
    const modal = document.getElementById('newTaskModal');
    const closeModal = () => modal.classList.add('hidden');
    document.getElementById('openNewTaskModalBtn').addEventListener('click', () => {
      populateWorkspaceDropdown();
      populateNewTaskModelDropdown();
      modal.classList.remove('hidden');
    });
    document.getElementById('closeNewTaskModalBtn').addEventListener('click', closeModal);
    document.getElementById('cancelNewTaskBtn').addEventListener('click', closeModal);

    document.getElementById('newTaskForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = document.getElementById('submitNewTaskBtn');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Saving...';
      btn.style.setProperty('color', '#ffffff', 'important');
      try {
        const projectId = document.getElementById('newTaskWorkspace').value;
        const preferredModel = (document.getElementById('newTaskModel')?.value || '').trim() || null;
        const priority = parseInt(document.getElementById('newTaskPriority')?.value || '2', 10) || 2;
        const labelsRaw = (document.getElementById('newTaskLabels')?.value || '').trim();
        const requiredLabels = labelsRaw
          ? labelsRaw.split(',').map((s) => s.trim()).filter(Boolean)
          : undefined;
        const title = document.getElementById('newTaskTitle').value.trim();
        const bodyMarkdown = document.getElementById('newTaskBody').value.trim();
        const pinToTop = document.getElementById('newTaskPinTop').checked;
        const startImmediately = document.getElementById('newTaskStartNow')?.checked !== false;

        await apiFetch('/admin/task-orchestrator/queue/tasks', {
          method: 'POST',
          body: {
            projectId,
            title,
            summary: title,
            bodyMarkdown,
            priority,
            pinToTop,
            startImmediately,
            ...(requiredLabels && requiredLabels.length > 0 ? { requiredLabels } : {}),
            ...(preferredModel ? { preferredModel } : {}),
          },
        });
        document.getElementById('newTaskTitle').value = '';
        document.getElementById('newTaskBody').value = '';
        if (document.getElementById('newTaskLabels')) {
          document.getElementById('newTaskLabels').value = '';
        }
        if (document.getElementById('newTaskModel')) {
          document.getElementById('newTaskModel').value = '';
        }
        closeModal();
        showToast(
          !startImmediately
            ? 'Task saved as Draft.'
            : pinToTop
              ? 'Task pinned at Rank #1!'
              : 'Task added to queue.',
          'success'
        );
        await refreshAllData();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
        btn.style.setProperty('color', '#ffffff', 'important');
      }
    });

    // Right push drawer events & drag-resize handle
    document.getElementById('closeLogDrawerBtn').addEventListener('click', closeLogDrawer);
    try {
      const savedDrawerWidth = parseInt(
        localStorage.getItem('rapider_task_inspector_width') || '',
        10
      );
      if (Number.isFinite(savedDrawerWidth) && savedDrawerWidth >= 360) {
        document.documentElement.style.setProperty(
          '--inspector-drawer-width',
          `${savedDrawerWidth}px`
        );
      }
    } catch (_) {}

    const resizeHandle = document.getElementById('logDrawerResizeHandle');
    if (resizeHandle) {
      resizeHandle.addEventListener('mousedown', (startEv) => {
        if (window.innerWidth < 768) return;
        startEv.preventDefault();
        resizeHandle.classList.add('is-resizing');
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';

        const onMouseMove = (moveEv) => {
          const maxWidth = Math.floor(window.innerWidth * 0.58);
          const nextWidth = Math.max(
            360,
            Math.min(maxWidth, window.innerWidth - moveEv.clientX)
          );
          document.documentElement.style.setProperty(
            '--inspector-drawer-width',
            `${nextWidth}px`
          );
        };

        const onMouseUp = () => {
          resizeHandle.classList.remove('is-resizing');
          document.body.style.userSelect = '';
          document.body.style.cursor = '';
          window.removeEventListener('mousemove', onMouseMove);
          window.removeEventListener('mouseup', onMouseUp);
          try {
            const currentWidth = document
              .getElementById('logDrawerBackdrop')
              ?.getBoundingClientRect().width;
            if (currentWidth && currentWidth >= 360) {
              localStorage.setItem(
                'rapider_task_inspector_width',
                String(Math.round(currentWidth))
              );
            }
          } catch (_) {}
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
      });
    }
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && state.logViewer.open) {
        closeLogDrawer();
      }
    });
    document.getElementById('refreshLogBtn').addEventListener('click', async () => {
      if (state.logViewer.type === 'details') {
        await refreshAllData({ silent: true });
      }
      await loadAndRenderDrawerLog();
    });
    document.querySelectorAll('.log-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.logViewer.type = btn.getAttribute('data-log-type') || 'details';
        loadAndRenderDrawerLog();
      });
    });
    document.getElementById('drawerAttemptSelect')?.addEventListener('change', (e) => {
      state.logViewer.selectedRunId = e.target.value || null;
      loadAndRenderDrawerLog();
    });

    // Delegated per-task model override changes (Queue rows & Task Inspector Drawer)
    document.body.addEventListener('change', async (ev) => {
      const modelSelect = ev.target.closest('[data-task-model-select]');
      if (!modelSelect) return;
      const workItemId = modelSelect.getAttribute('data-task-model-select');
      if (!workItemId) return;
      const preferredModel = (modelSelect.value || '').trim() || null;

      modelSelect.disabled = true;
      try {
        await apiFetch(
          `/admin/task-orchestrator/tasks/${encodeURIComponent(workItemId)}/model`,
          {
            method: 'PATCH',
            body: { preferredModel },
          }
        );
        showToast(
          preferredModel
            ? `Task pinned to ${formatModelLabel(preferredModel)}.`
            : `Task reset to default model (${formatModelLabel(getCurrentDefaultModel())}).`,
          'success'
        );
        await refreshAllData();
      } catch (err) {
        showToast(err.message, 'error');
        await refreshAllData({ silent: true });
      } finally {
        modelSelect.disabled = false;
      }
    });

    // Delegated actions across tables/cards
    document.body.addEventListener('click', async (ev) => {
      const clearQ = ev.target.closest('[data-clear-queue-search]');
      if (clearQ) {
        state.queueSearch = '';
        document.getElementById('queueSearchInput').value = '';
        renderQueueTable();
        return;
      }
      const clearH = ev.target.closest('[data-clear-history-search]');
      if (clearH) {
        state.historySearch = '';
        document.getElementById('historySearchInput').value = '';
        renderHistoryTable();
        return;
      }

      const detailsBtn = ev.target.closest('[data-open-details]');
      if (detailsBtn) {
        openLogDrawer(
          detailsBtn.getAttribute('data-open-details'),
          detailsBtn.getAttribute('data-task-title'),
          'details'
        );
        return;
      }

      const logBtn = ev.target.closest('[data-open-logs]');
      if (logBtn) {
        openLogDrawer(
          logBtn.getAttribute('data-open-logs'),
          logBtn.getAttribute('data-task-title'),
          'log'
        );
        return;
      }

      const reorderBtn = ev.target.closest('[data-reorder-op]');
      if (reorderBtn) {
        const workItemId = reorderBtn.getAttribute('data-task-id');
        const operation = reorderBtn.getAttribute('data-reorder-op');
        try {
          await apiFetch('/admin/task-orchestrator/queue/reorder', {
            method: 'PATCH',
            body: { workItemId, operation },
          });
          await refreshAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const cancelBtn = ev.target.closest('[data-cancel-task]');
      if (cancelBtn) {
        const id = cancelBtn.getAttribute('data-cancel-task');
        // Optimistic UI removal from queue
        if (state.overview && Array.isArray(state.overview.nextQueue)) {
          state.overview.nextQueue = state.overview.nextQueue.filter((i) => i.id !== id);
          renderQueueTable();
        }
        try {
          await apiFetch(`/admin/task-orchestrator/tasks/${encodeURIComponent(id)}/control`, {
            method: 'POST',
            body: { action: 'cancel' },
          });
          showToast('Task cancelled from queue.', 'success');
          await refreshAllData();
        } catch (err) {
          showToast(err.message, 'error');
          await refreshAllData();
        }
        return;
      }

      const killBtn = ev.target.closest('[data-kill-task]');
      if (killBtn) {
        const id = killBtn.getAttribute('data-kill-task');
        try {
          await apiFetch(`/admin/task-orchestrator/tasks/${encodeURIComponent(id)}/control`, {
            method: 'POST',
            body: { action: 'kill' },
          });
          showToast('Kill signal sent to worker.', 'info');
          await refreshAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const requeueBtn = ev.target.closest('[data-requeue-top]');
      if (requeueBtn) {
        const id = requeueBtn.getAttribute('data-requeue-top');
        try {
          await apiFetch(`/admin/task-orchestrator/tasks/${encodeURIComponent(id)}/control`, {
            method: 'POST',
            body: { action: 'requeue_top' },
          });
          showToast('Task re-queued at Rank #1!', 'success');
          switchTab('queue');
          await refreshAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const startBtn = ev.target.closest('[data-start-task], [data-start-top-task]');
      if (startBtn) {
        const isTop = startBtn.hasAttribute('data-start-top-task');
        const id = startBtn.getAttribute(isTop ? 'data-start-top-task' : 'data-start-task');
        try {
          await apiFetch(`/admin/task-orchestrator/tasks/${encodeURIComponent(id)}/control`, {
            method: 'POST',
            body: { action: isTop ? 'start_top' : 'start' },
          });
          showToast(isTop ? 'Task started at Rank #1!' : 'Task started and queued.', 'success');
          await refreshAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const stopBtn = ev.target.closest('[data-stop-task]');
      if (stopBtn) {
        const id = stopBtn.getAttribute('data-stop-task');
        try {
          await apiFetch(`/admin/task-orchestrator/tasks/${encodeURIComponent(id)}/control`, {
            method: 'POST',
            body: { action: 'stop' },
          });
          showToast('Task stopped.', 'info');
          await refreshAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const drainBtn = ev.target.closest('[data-drain-worker]');
      if (drainBtn) {
        const workerId = drainBtn.getAttribute('data-drain-worker');
        const draining = drainBtn.getAttribute('data-drain-next') === 'true';
        try {
          await apiFetch(`/admin/task-orchestrator/workers/${encodeURIComponent(workerId)}/drain`, {
            method: 'POST',
            body: { draining },
          });
          showToast(draining ? `Worker ${workerId} draining.` : `Worker ${workerId} resumed.`, 'success');
          await refreshAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const previewBtn = ev.target.closest('[data-preview-artifact]');
      if (previewBtn && state.logViewer.workItemId) {
        const fileId = previewBtn.getAttribute('data-preview-artifact');
        const fileName = previewBtn.getAttribute('data-artifact-name') || 'Preview';
        const box = document.getElementById('artifactPreviewContainer');
        if (box) {
          box.classList.remove('hidden');
          box.innerHTML = '<div class="text-xs text-slate-500">Loading preview...</div>';
          try {
            const res = await apiFetch(
              `/admin/task-orchestrator/tasks/${encodeURIComponent(state.logViewer.workItemId)}/deliverables/${encodeURIComponent(fileId)}/content`
            );
            if (res.extension === 'html' || res.extension === 'htm') {
              const safeDoc = escapeHtml(res.textContent || '');
              box.innerHTML = `<div class="text-xs font-bold text-slate-700">${escapeHtml(fileName)}</div>
                <iframe sandbox="allow-scripts" class="w-full h-96 border border-slate-200 rounded-lg bg-white" srcdoc="${safeDoc}"></iframe>`;
            } else if (res.textContent !== undefined) {
              box.innerHTML = `<div class="text-xs font-bold text-slate-700">${escapeHtml(fileName)}</div>
                <pre class="terminal-pre rounded-lg p-3 max-h-80 overflow-auto whitespace-pre-wrap text-xs">${escapeHtml(res.textContent)}</pre>`;
            } else if (String(res.mimeType || '').startsWith('image/')) {
              box.innerHTML = `<div class="text-xs font-bold text-slate-700">${escapeHtml(fileName)}</div>
                <img src="data:${escapeHtml(res.mimeType)};base64,${res.contentBase64}" class="max-w-full rounded-lg border border-slate-200" />`;
            } else {
              box.innerHTML = `<div class="text-xs text-slate-600">Binary file (${escapeHtml(res.mimeType)}). Use Download to open.</div>`;
            }
          } catch (err) {
            box.innerHTML = `<div class="text-xs text-red-600">Preview failed: ${escapeHtml(err.message)}</div>`;
          }
        }
      }
    });

    // HTML5 Drag-and-Drop Queue Reordering
    const tbody = document.getElementById('queueTableBody');
    tbody.addEventListener('dragstart', (ev) => {
      const row = ev.target.closest('[data-queue-row-id]');
      if (!row) return;
      state.draggingWorkItemId = row.getAttribute('data-queue-row-id');
      row.classList.add('queue-row-dragging');
      ev.dataTransfer.effectAllowed = 'move';
    });

    tbody.addEventListener('dragend', (ev) => {
      const row = ev.target.closest('[data-queue-row-id]');
      if (row) row.classList.remove('queue-row-dragging');
      tbody
        .querySelectorAll('.queue-row-drop-target')
        .forEach((el) => el.classList.remove('queue-row-drop-target'));
      state.draggingWorkItemId = null;
    });

    tbody.addEventListener('dragover', (ev) => {
      const row = ev.target.closest('[data-queue-row-id]');
      if (!row || !state.draggingWorkItemId) return;
      ev.preventDefault();
      tbody
        .querySelectorAll('.queue-row-drop-target')
        .forEach((el) => el.classList.remove('queue-row-drop-target'));
      row.classList.add('queue-row-drop-target');
    });

    tbody.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      const targetRow = ev.target.closest('[data-queue-row-id]');
      const draggedId = state.draggingWorkItemId;
      if (!targetRow || !draggedId) return;
      const targetId = targetRow.getAttribute('data-queue-row-id');
      if (!targetId || targetId === draggedId) return;

      const list = Array.isArray(state.overview?.nextQueue)
        ? [...state.overview.nextQueue]
        : [];
      const fromIdx = list.findIndex((i) => i.id === draggedId);
      const toIdx = list.findIndex((i) => i.id === targetId);
      if (fromIdx < 0 || toIdx < 0) return;

      // Optimistic reorder
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved);
      list.forEach((item, idx) => {
        item.rank = idx + 1;
      });
      state.overview.nextQueue = list;
      renderQueueTable();

      try {
        await apiFetch('/admin/task-orchestrator/queue/reorder', {
          method: 'PATCH',
          body: { orderedWorkItemIds: list.map((i) => i.id) },
        });
        showToast('Queue order updated.', 'success');
        await refreshAllData({ silent: true });
      } catch (err) {
        showToast(err.message, 'error');
        await refreshAllData();
      }
    });
  }

  // Bootstrap
  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    if (state.token) {
      try {
        await verifySessionAndEnterDashboard(state.token);
      } catch (_) {
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        state.token = '';
        showAuthScreen();
      }
    } else {
      showAuthScreen();
    }
  });
})();
