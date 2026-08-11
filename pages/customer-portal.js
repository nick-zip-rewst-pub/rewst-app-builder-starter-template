// ============================================================
// CUSTOMER PORTAL
//
// End-customer facing portal. Rewst MSP customers use this to
// give their customers a branded, curated service catalog —
// submit forms without Rewst access, track org-wide history.
//
// Data flow:
//   loadConfig()  → reads `customer_portal_config` org variable
//   loadData()    → getAllForms() filtered to config IDs
//                   + trigger resolution (for history filtering
//                   and passing triggerId to createForm)
//   showView()    → toggles between catalog / history
//   openForm()    → RewstDOM.createForm inline in portal
//   loadHistory() → getRecentExecutions scoped to portal workflows
//   showExecDetail() → in-portal execution detail, back returns to history
//
// rewst.orgId is the end-customer's own org — no switching needed.
// All API calls run in their context automatically.
//
// customer_portal_config shape:
//   {
//     "portalName":    "IT Help Desk",
//     "logoUrl":       "https://...",
//     "primaryColor":  "#6366f1",
//     "announcement":  "Maintenance window June 15, 2-4 AM.",
//     "catalogSubtitle": "Submit a request from the catalog below.",
//     "forms": [
//       { "id": "form-id", "label": "New User Request",
//         "description": "...", "category": "Onboarding", "icon": "person_add" }
//     ]
//   }
// ============================================================

registerPage('customer-portal', async function(container) {

  // ─────────────────────────────────────────────────────────
  //  RUNTIME CONFIG & THEME
  //  Populated by loadConfig() before shell is built.
  // ─────────────────────────────────────────────────────────
  let CFG = null;   // parsed customer_portal_config
  let T   = null;   // color/shadow token map

  // ─────────────────────────────────────────────────────────
  //  DATA STATE
  // ─────────────────────────────────────────────────────────
  let catalogForms       = [];       // enriched entries merged from config + live forms
  let dataLoaded         = false;    // true once loadData() finishes
  const formWorkflowIds  = new Set(); // workflow IDs backing portal forms — history filter
  const workflowToFormId = new Map(); // wfId → catalogForm.id

  // ─────────────────────────────────────────────────────────
  //  UI STATE
  // ─────────────────────────────────────────────────────────
  let currentView    = 'catalog';  // 'catalog' | 'form' | 'history' | 'exec-detail'
  let selectedFormId = null;
  let selectedExecId = null;
  let catalogQuery   = '';
  let bannerDismissed = false;
  let isDark = true;   // default dark; toggled by the theme button, persisted in localStorage

  // ─────────────────────────────────────────────────────────
  //  HISTORY CACHE
  // ─────────────────────────────────────────────────────────
  let historyCache = { items: [], loadedAt: 0, loading: false, error: null };
  const HISTORY_DAYS  = 30;
  const HISTORY_LIMIT = 200;

  // ─────────────────────────────────────────────────────────
  //  UTILITIES
  // ─────────────────────────────────────────────────────────

  function hexToRgba(hex, alpha) {
    const h = (hex || '#009490').replace('#', '');
    const r = parseInt(h.slice(0, 2), 16) || 0;
    const g = parseInt(h.slice(2, 4), 16) || 0;
    const b = parseInt(h.slice(4, 6), 16) || 0;
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function escapeText(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
  function escapeAttr(s) { return escapeText(s); }

  // Defensive timestamp parser — handles ISO strings, epoch ms, epoch seconds,
  // stringified numbers. Returns null for anything unparseable.
  function parseTimestamp(v) {
    if (v == null) return null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === 'number') {
      const d = new Date(v < 1e12 ? v * 1000 : v);
      return isNaN(d.getTime()) ? null : d;
    }
    if (typeof v === 'string') {
      let d = new Date(v);
      if (!isNaN(d.getTime())) return d;
      const n = parseFloat(v);
      if (!isNaN(n)) {
        d = new Date(n < 1e12 ? n * 1000 : n);
        if (!isNaN(d.getTime())) return d;
      }
    }
    return null;
  }

  // Relative time: "just now", "3m ago", "2h ago", "Mon", "Jun 4"
  function timeAgo(v) {
    const d = parseTimestamp(v);
    if (!d) return '';
    const sec = (Date.now() - d.getTime()) / 1000;
    if (sec < 45)        return 'just now';
    if (sec < 90)        return '1m ago';
    if (sec < 3600)      return Math.round(sec / 60) + 'm ago';
    if (sec < 86400)     return Math.round(sec / 3600) + 'h ago';
    if (sec < 86400 * 6) return d.toLocaleDateString(undefined, { weekday: 'short' });
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // Returns { label, color, bg, bdr } for a given execution status string.
  // Translates Rewst's internal status values to plain customer-facing language.
  function statusInfo(rawStatus) {
    const s = (rawStatus || '').toLowerCase();
    if (s === 'succeeded' || s === 'success' || s === 'completed') {
      return { label: 'Completed', color: T.green, bg: T.greenBg, bdr: T.greenBdr };
    }
    if (s === 'failed' || s === 'error') {
      return { label: 'Failed', color: T.red, bg: T.redBg, bdr: T.redBdr };
    }
    // running / pending / queued / anything else → In Progress
    return { label: 'In Progress', color: T.amber, bg: T.amberBg, bdr: T.amberBdr };
  }

  // "mailbox_owner" → "Mailbox Owner"
  function humanizeKey(k) {
    return String(k).replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();
  }

  // "1.2s" / "3m 12s" / "1h 14m"
  function formatDuration(ms) {
    const totalSec = Math.round(ms / 1000);
    if (totalSec < 60) return (ms / 1000).toFixed(1) + 's';
    const minutes = Math.floor(totalSec / 60);
    if (minutes < 60)  return `${minutes}m ${totalSec % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }

  // Minimal CSS.escape polyfill for attribute selectors with UUID-shaped IDs.
  function cssEscape(s) {
    return (typeof CSS !== 'undefined' && CSS.escape)
      ? CSS.escape(s)
      : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  // Smart value renderer for key/value tables in execution detail.
  // Handles null, scalars, arrays of scalars (chips), arrays of objects,
  // and plain objects. Caps recursion at depth 3 to prevent layout blowup.
  function renderValueHTML(value, depth = 0) {
    if (value === null || value === undefined || value === '') {
      return `<span style="color:${T.t3};">—</span>`;
    }
    if (typeof value !== 'object') return escapeText(String(value));
    if (depth >= 3) {
      return `<pre style="margin:0;font-family:'SF Mono',Menlo,monospace;font-size:11px;white-space:pre-wrap;word-break:break-word;color:${T.t1};">${escapeText(JSON.stringify(value, null, 2))}</pre>`;
    }
    if (Array.isArray(value)) {
      if (!value.length) return `<span style="color:${T.t3};">empty</span>`;
      const allScalar = value.every(v => v === null || typeof v !== 'object');
      if (allScalar) {
        return value.map(v =>
          `<span style="display:inline-block;background:${T.surface};border:1px solid ${T.border};border-radius:4px;padding:1px 7px;margin:0 3px 3px 0;font-size:12px;">${escapeText(String(v ?? '—'))}</span>`
        ).join('');
      }
      return `<div style="display:flex;flex-direction:column;gap:5px;">${value.map((item, i) =>
        `<div style="background:${T.surface};border:1px solid ${T.border};border-radius:6px;padding:8px 10px;">
          <div style="font-size:10px;font-weight:600;color:${T.t3};text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Item ${i + 1}</div>
          ${renderValueHTML(item, depth + 1)}
        </div>`
      ).join('')}</div>`;
    }
    const entries = Object.entries(value);
    if (!entries.length) return `<span style="color:${T.t3};">empty</span>`;
    return `<div style="display:flex;flex-direction:column;gap:3px;">${entries.map(([k, v]) =>
      `<div style="display:flex;align-items:flex-start;gap:8px;">
        <div style="font-size:11px;color:${T.t3};min-width:120px;max-width:160px;flex-shrink:0;word-break:break-word;">${escapeText(humanizeKey(k))}</div>
        <div style="flex:1;font-size:12px;color:${T.t1};word-break:break-word;">${renderValueHTML(v, depth + 1)}</div>
      </div>`
    ).join('')}</div>`;
  }

  // ─────────────────────────────────────────────────────────
  //  CONFIG LOADING
  // ─────────────────────────────────────────────────────────

  async function loadConfig() {
    try {
      // getOrgVariable() internally uses the cascade-safe getOrgVariablesWithOrgByName
      // so it bypasses the 500-variable ceiling that bit production orgs.
      const raw = await rewst.getOrgVariable('customer_portal_config');
      if (!raw) return null;
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      console.error('[CustomerPortal] loadConfig failed:', e);
      return null;
    }
  }

  // Build the full color/shadow token map.
  // Takes primaryColor (from MSP config) and isDark flag.
  // Called once on boot and again whenever the user toggles the theme.
  function buildTheme(primaryColor, dark) {
    const P = primaryColor || '#009490';
    if (dark) {
      return {
        page:    '#0a0d14',
        panel:   '#0e1220',
        card:    '#121827',
        hover:   '#171f30',
        surface: '#1c2538',
        input:   '#0c1422',
        border:  '#1e2a3e',
        bsub:    '#111c2e',
        t1: '#dce8f8',
        t2: '#8096b4',
        t3: '#3e526a',
        t4: '#243044',
        primary:      P,
        primaryBg:    hexToRgba(P, 0.12),
        primaryBdr:   hexToRgba(P, 0.35),
        primaryHover: hexToRgba(P, 0.20),
        green:    '#34d399',
        greenBg:  'rgba(52,211,153,0.10)',
        greenBdr: 'rgba(52,211,153,0.30)',
        red:      '#f87171',
        redBg:    'rgba(248,113,113,0.10)',
        redBdr:   'rgba(248,113,113,0.30)',
        amber:    '#fbbf24',
        amberBg:  'rgba(251,191,36,0.10)',
        amberBdr: 'rgba(251,191,36,0.30)',
        shadow:   '0 1px 4px rgba(0,0,0,0.4)',
        shadowMd: '0 4px 12px rgba(0,0,0,0.35)',
      };
    }
    // Light mode
    return {
      page:    '#f8fafc',
      panel:   '#ffffff',
      card:    '#ffffff',
      hover:   '#f8fafc',
      surface: '#f1f5f9',
      input:   '#f8fafc',
      border:  '#e2e8f0',
      bsub:    '#f1f5f9',
      t1: '#0f172a',
      t2: '#475569',
      t3: '#94a3b8',
      t4: '#cbd5e1',
      primary:      P,
      primaryBg:    hexToRgba(P, 0.08),
      primaryBdr:   hexToRgba(P, 0.25),
      primaryHover: hexToRgba(P, 0.15),
      green:    '#059669',
      greenBg:  'rgba(5,150,105,0.08)',
      greenBdr: 'rgba(5,150,105,0.25)',
      red:      '#dc2626',
      redBg:    'rgba(220,38,38,0.08)',
      redBdr:   'rgba(220,38,38,0.25)',
      amber:    '#d97706',
      amberBg:  'rgba(217,119,6,0.08)',
      amberBdr: 'rgba(217,119,6,0.25)',
      shadow:   '0 1px 3px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.04)',
      shadowMd: '0 4px 6px rgba(0,0,0,0.06), 0 2px 4px rgba(0,0,0,0.04)',
    };
  }

  // ─────────────────────────────────────────────────────────
  //  DATA LOADING
  // ─────────────────────────────────────────────────────────

  async function loadData() {
    // getAllForms() queries forms owned by the current org. MSP-level forms
    // cascaded down to a customer org won't appear in that query, so we do a
    // two-pass approach: use the bulk list where we can, then fall back to
    // fetching each missing config form individually via _getForm (which uses
    // orgContextId and resolves correctly across org boundaries).
    const allForms   = await rewst.getAllForms() || [];
    const configIds  = new Set((CFG.forms || []).map(f => f.id));
    const formObjMap = new Map(allForms.filter(f => configIds.has(f.id)).map(f => [f.id, f]));

    // For any config form IDs not found in the bulk list, fetch individually.
    const missingIds = [...configIds].filter(id => !formObjMap.has(id));
    if (missingIds.length > 0) {
      const fetched = await Promise.allSettled(missingIds.map(id => rewst._getForm(id)));
      fetched.forEach((result, i) => {
        if (result.status === 'fulfilled' && result.value) {
          formObjMap.set(missingIds[i], result.value);
        }
      });
    }

    // Merge config metadata (label, description, category, icon) with live form objects.
    // If the form schema isn't readable from this org's session (e.g. MSP-level forms
    // not accessible via customer GraphQL), create a stub _formObj so the card still
    // appears in the catalog. Rendering will fall back to an iframe in that case.
    catalogForms = (CFG.forms || []).map(cfgForm => {
      const formObj = formObjMap.get(cfgForm.id) || {
        id:       cfgForm.id,
        name:     cfgForm.label || cfgForm.id,
        description: cfgForm.description || '',
        triggers: [],
        fields:   [],
        _stub:    true,   // flag: schema not available, use iframe fallback when opening
      };
      return {
        id:          cfgForm.id,
        label:       cfgForm.label       || formObj.name        || cfgForm.id,
        description: cfgForm.description || formObj.description || '',
        category:    cfgForm.category    || '',
        icon:        cfgForm.icon        || 'description',
        _formObj:    formObj,
        _triggerId:  null,
      };
    });

    // Trigger resolution:
    // 1. Collect all trigger IDs from form objects
    // 2. Resolve each to a workflowId via _getTriggerInfo
    // 3. Fetch full trigger objects via getWorkflowTriggers
    // 4. Find the trigger instance matching rewst.orgId (current customer org)
    // 5. Store triggerId per catalogForm (passed to createForm for option generators)
    //    and workflowId in formWorkflowIds (used by getRecentExecutions filter)
    const allTriggerIds = [];
    catalogForms.forEach(cf => (cf._formObj.triggers || []).forEach(t => allTriggerIds.push(t.id)));

    if (allTriggerIds.length > 0) {
      const uniqueTids  = [...new Set(allTriggerIds)];
      const triggerInfos = await Promise.all(
        uniqueTids.map(id => rewst._getTriggerInfo(id).catch(() => null))
      );

      const tidToWfId = {};
      uniqueTids.forEach((id, i) => {
        if (triggerInfos[i]?.workflowId) tidToWfId[id] = triggerInfos[i].workflowId;
      });

      const uniqueWfIds    = [...new Set(Object.values(tidToWfId))];
      const wfTriggerLists = await Promise.all(
        uniqueWfIds.map(wfId => rewst.getWorkflowTriggers(wfId).catch(() => []))
      );
      const wfToTriggers = {};
      uniqueWfIds.forEach((wfId, i) => { wfToTriggers[wfId] = wfTriggerLists[i]; });

      const orgId = rewst.getOrgId();

      catalogForms.forEach(cf => {
        (cf._formObj.triggers || []).forEach(t => {
          const wfId = tidToWfId[t.id];
          if (!wfId) return;

          // Register for history filtering
          formWorkflowIds.add(wfId);
          workflowToFormId.set(wfId, cf.id);

          // Find the trigger scoped to this org
          if (!cf._triggerId) {
            const wfTriggers = wfToTriggers[wfId] || [];
            const match = wfTriggers.find(wt =>
              wt.orgInstances?.some(inst => inst.orgId === orgId)
            );
            cf._triggerId = (match || wfTriggers[0])?.id || null;
          }
        });
      });
    }

    dataLoaded = true;
    renderCatalog();
  }

  // ─────────────────────────────────────────────────────────
  //  HISTORY
  // ─────────────────────────────────────────────────────────

  async function loadHistory({ force = false } = {}) {
    const FRESH_MS = 60_000;
    if (!force && historyCache.items.length && (Date.now() - historyCache.loadedAt) < FRESH_MS) {
      return historyCache.items;
    }
    historyCache = { ...historyCache, loading: true };
    renderHistoryBody();   // immediate loading state

    try {
      // FAST PATH: pass priorityWorkflowIds so the backend scopes the query
      // to just our portal's workflows — avoids pulling every execution in the
      // org and discarding 90%+ client-side. See portal.js for full rationale.
      const formWfIds = Array.from(formWorkflowIds);
      const fetchOpts = formWfIds.length ? { priorityWorkflowIds: formWfIds } : {};

      const execs = await rewst.getRecentExecutions(
        false,            // includeTriggerInfo — skip for speed, enriched separately
        HISTORY_DAYS,
        null,             // any workflow; priorityWorkflowIds does the scoping
        false,
        [rewst.getOrgId()],
        fetchOpts
      );

      const items = (execs || [])
        .filter(e => formWorkflowIds.has(e.workflow?.id))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, HISTORY_LIMIT);

      historyCache = { items, loadedAt: Date.now(), loading: false, error: null };
      enrichHistoryWithUsers();
    } catch (err) {
      console.error('[CustomerPortal] loadHistory failed:', err);
      historyCache = { ...historyCache, loading: false, error: err.message };
    }

    renderHistoryBody();
    // Also refresh the active requests banner on the catalog page if
    // the user is there (background load case).
    patchActiveRequests();
    return historyCache.items;
  }

  // Background-enrich history items with submitter names. Runs after the
  // main fetch. Patches each row's DOM span in-place as names arrive so
  // the list doesn't re-render (preserving scroll position).
  async function enrichHistoryWithUsers() {
    const items = historyCache.items;
    if (!items.length) return;
    const needsEnrichment = items.filter(it => !it._userResolved);
    if (!needsEnrichment.length) return;

    const BATCH = 6;
    for (let i = 0; i < needsEnrichment.length; i += BATCH) {
      if (currentView !== 'history') return;   // bail if user navigated away
      const batch = needsEnrichment.slice(i, i + BATCH);
      await Promise.all(batch.map(async (item) => {
        try {
          const info = await rewst.getExecutionTriggerInfo(item.id, false, { timeout: 8000 });
          item._userResolved = true;
          item._enrichedUser = info?.user || null;
          patchHistoryRowUser(item.id, item._enrichedUser);
        } catch {
          item._userResolved = true;
          item._enrichedUser = null;
        }
      }));
    }
  }

  // Update a single history row's submitter span without a full re-render.
  function patchHistoryRowUser(execId, user) {
    if (!user) return;
    const span = document.querySelector(`[data-user-eid="${cssEscape(execId)}"]`);
    if (!span) return;
    const name = user.firstName && user.lastName
      ? `${user.firstName} ${user.lastName}`
      : (user.username || user.email || '');
    if (name) span.textContent = `· by ${name}`;
  }

  // ─────────────────────────────────────────────────────────
  //  SHELL
  // ─────────────────────────────────────────────────────────

  // Writes a minimal loading spinner into the container. Used during the
  // brief window between the template overlay fading and config loading.
  function buildLoadingShell() {
    container.style.cssText = 'min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0d14;';
    container.innerHTML = `
      <div style="text-align:center;">
        <div style="width:30px;height:30px;border:3px solid rgba(255,255,255,0.08);border-top-color:#009490;border-radius:50%;animation:cp-spin 0.75s linear infinite;margin:0 auto 12px;"></div>
        <div style="font-size:13px;color:#3e526a;font-family:Inter,sans-serif;">Loading portal…</div>
      </div>
      <style>@keyframes cp-spin { to { transform: rotate(360deg); } }</style>
    `;
  }

  // Builds the full portal shell: sticky header with branding + nav tabs,
  // optional announcement banner, scrollable content area, toast.
  // Called once CFG + T are populated so branding is applied immediately.
  function buildShell() {
    const cfg     = CFG || {};
    const orgName = rewst._currentOrgName || '';

    container.style.cssText = `min-height:100vh;display:flex;flex-direction:column;background:${T.page};font-family:'Inter',-apple-system,BlinkMacSystemFont,sans-serif;`;

    container.innerHTML = `
      <style>
        @keyframes cp-spin { to { transform: rotate(360deg); } }
        @keyframes cp-slide-in { from { opacity:0; transform:translateY(-5px); } to { opacity:1; transform:translateY(0); } }

        /* ── Form overrides ────────────────────────────────────────
           RewstDOM.createForm renders with Tailwind light-mode classes.
           We override every surface, input, text, and border token so
           the form matches the portal's current dark/light theme.
           !important throughout because Tailwind inline classes win
           at equal specificity.
           sanitizeFormMarkup() handles JS-side cleanup (Jinja artifacts,
           empty option disabling) after the form element resolves. */

        /* Color scheme — fixes native checkbox/radio backgrounds in dark mode */
        #cp-form-mount { --rewst-teal: ${T.primary}; color-scheme: ${isDark ? 'dark' : 'light'}; }

        /* Strip the form's own card/title/submit — we provide our own */
        #cp-form-mount form[class] { background:transparent !important; border:none !important; box-shadow:none !important; padding:0 !important; }
        #cp-form-mount h2 { display:none !important; }
        #cp-form-mount .btn-primary { display:none !important; }
        #cp-form-mount .mb-8 { margin-bottom:16px !important; }

        /* ── Text inputs & textareas ── */
        #cp-form-mount input:not([type=checkbox]):not([type=radio]):not([type=color]),
        #cp-form-mount textarea {
          background:${T.input} !important;
          color:${T.t1} !important;
          border:1px solid ${T.border} !important;
          border-radius:7px !important;
        }
        #cp-form-mount input::placeholder,
        #cp-form-mount textarea::placeholder { color:${T.t3} !important; opacity:1 !important; }

        /* ── Select — custom chevron, no browser chrome ── */
        #cp-form-mount select {
          background-color:${T.input} !important;
          color:${T.t1} !important;
          border:1px solid ${T.border} !important;
          border-radius:7px !important;
          -webkit-appearance:none !important;
          appearance:none !important;
          background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='${T.t3.replace('#','%23')}' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E") !important;
          background-repeat:no-repeat !important;
          background-position:right 10px center !important;
          padding-right:32px !important;
          cursor:pointer !important;
        }
        #cp-form-mount select option {
          background:${T.panel} !important;
          color:${T.t1} !important;
        }
        /* Disabled / empty options styled distinctly so it's clear they can't be chosen */
        #cp-form-mount select option:disabled {
          color:${T.t4} !important;
          font-style:italic !important;
        }

        /* ── Focus ring (inputs, selects, textareas) ── */
        #cp-form-mount input:focus,
        #cp-form-mount select:focus,
        #cp-form-mount textarea:focus {
          border-color:${T.primary} !important;
          box-shadow:0 0 0 3px ${T.primaryBg} !important;
          outline:none !important;
        }

        /* ── Checkbox / radio ── */
        #cp-form-mount input[type=checkbox],
        #cp-form-mount input[type=radio] {
          accent-color:${T.primary} !important;
          /* color-scheme on #cp-form-mount handles the background */
        }

        /* ── Required field asterisk — must be red, not gray ── */
        #cp-form-mount [class*="text-red"],
        #cp-form-mount .text-red-500,
        #cp-form-mount .text-red-400,
        #cp-form-mount .text-rewst-error {
          color:${T.red} !important;
        }

        /* ── Labels ── */
        #cp-form-mount label {
          color:${T.t2} !important;
          font-size:12px !important;
          font-weight:600 !important;
        }
        #cp-form-mount .flex.items-start label,
        #cp-form-mount .flex.items-center label {
          font-size:14px !important;
          font-weight:400 !important;
          color:${T.t1} !important;
        }

        /* ── Body text, descriptions, helpers ── */
        #cp-form-mount p[class],
        #cp-form-mount span[class*="text-"],
        #cp-form-mount [class*="text-gray"],
        #cp-form-mount [class*="text-rewst-dark-gray"],
        #cp-form-mount [class*="text-rewst-gray"] { color:${T.t2} !important; }
        #cp-form-mount .text-sm  { color:${T.t2} !important; }
        #cp-form-mount .text-xs  { color:${T.t3} !important; }
        #cp-form-mount .font-semibold,
        #cp-form-mount .font-bold { color:${T.t1} !important; }
        #cp-form-mount hr { border-color:${T.border} !important; }

        /* ── Autocomplete / custom listboxes ── */
        #cp-form-mount [class*="bg-white"],
        #cp-form-mount [class*="bg-gray-50"],
        #cp-form-mount [class*="bg-gray-100"] { background-color:${T.card} !important; }

        /* ── Nested card wrappers ── */
        #cp-form-mount .shadow-rewst, #cp-form-mount .shadow-lg {
          background:${T.card} !important;
          border:1px solid ${T.border} !important;
          box-shadow:${T.shadow} !important;
        }

        /* ── Round icon buttons (multi-select chip remove, etc.) ── */
        #cp-form-mount button.material-icons.rounded-full,
        #cp-form-mount button[class*="rounded-full"] {
          background:${T.surface} !important;
          border:1px solid ${T.border} !important;
          color:${T.t2} !important;
          box-shadow:none !important;
        }

        /* ── Multi-select chips ── */
        #cp-form-mount [class*="badge"],
        #cp-form-mount [class*="chip"],
        #cp-form-mount [class*="tag"] {
          background:${T.primaryBg} !important;
          color:${T.primary} !important;
          border:1px solid ${T.primaryBdr} !important;
        }
        /* ── Scrollbar ── */
        #cp-main::-webkit-scrollbar { width:5px; }
        #cp-main::-webkit-scrollbar-track { background:transparent; }
        #cp-main::-webkit-scrollbar-thumb { background:${T.t4}; border-radius:3px; }
        #cp-main::-webkit-scrollbar-thumb:hover { background:${T.t3}; }
      </style>

      <!-- HEADER -->
      <header style="background:${T.panel};border-bottom:1px solid ${T.border};height:56px;padding:0 24px;display:flex;align-items:center;gap:12px;flex-shrink:0;position:sticky;top:0;z-index:20;box-shadow:${T.shadow};">
        <!-- Branding: logo if provided, otherwise portal name as text -->
        ${cfg.logoUrl
          ? `<img src="${escapeAttr(cfg.logoUrl)}" alt="${escapeAttr(cfg.portalName || 'Portal')}"
               style="height:26px;width:auto;object-fit:contain;flex-shrink:0;display:block;"
               onerror="this.style.display='none'">`
          : `<span style="font-size:15px;font-weight:700;color:${T.t1};flex-shrink:0;">${escapeText(cfg.portalName || 'Service Portal')}</span>`
        }
        ${cfg.logoUrl && cfg.portalName
          ? `<div style="width:1px;height:16px;background:${T.border};flex-shrink:0;"></div>
             <span style="font-size:13px;font-weight:500;color:${T.t2};flex-shrink:0;">${escapeText(cfg.portalName)}</span>`
          : ''
        }

        <!-- Nav tabs -->
        <nav style="display:flex;align-items:center;gap:2px;margin-left:12px;">
          <button id="nav-catalog"
            style="padding:6px 14px;border:none;border-radius:6px;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;transition:all 0.15s;background:${T.primaryBg};color:${T.primary};"
            onmouseenter="if(this.id!==document.querySelector('[data-nav-active]')?.id){this.style.background='${T.primaryBg}'}"
            onmouseleave="">
            Home
          </button>
          <button id="nav-history"
            style="padding:6px 14px;border:none;border-radius:6px;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;transition:all 0.15s;background:transparent;color:${T.t2};"
            onmouseenter="this.style.background='${T.surface}'"
            onmouseleave="if(this.style.color!=='${T.primary}'){this.style.background='transparent'}">
            Request History
          </button>
        </nav>

        <div style="flex:1;"></div>

        <!-- Theme toggle -->
        <button id="cp-theme-toggle" title="${isDark ? 'Switch to light mode' : 'Switch to dark mode'}"
          style="width:32px;height:32px;border:1px solid ${T.border};border-radius:7px;background:transparent;cursor:pointer;display:flex;align-items:center;justify-content:center;color:${T.t2};transition:all 0.15s;flex-shrink:0;"
          onmouseenter="this.style.borderColor='${T.primaryBdr}';this.style.color='${T.primary}'"
          onmouseleave="this.style.borderColor='${T.border}';this.style.color='${T.t2}'">
          <span class="material-icons" style="font-size:16px;">${isDark ? 'light_mode' : 'dark_mode'}</span>
        </button>

        <!-- Org name pill -->
        ${orgName
          ? `<div style="display:flex;align-items:center;gap:6px;padding:4px 12px 4px 8px;background:${T.surface};border:1px solid ${T.border};border-radius:20px;flex-shrink:0;">
               <span class="material-icons" style="font-size:14px;color:${T.t3};">domain</span>
               <span style="font-size:12px;color:${T.t2};font-weight:500;max-width:160px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeText(orgName)}</span>
             </div>`
          : ''
        }
      </header>

      <!-- ANNOUNCEMENT BANNER (optional, dismissible) -->
      ${!bannerDismissed && cfg.announcement
        ? `<div id="cp-banner" style="background:${T.primaryBg};border-bottom:1px solid ${T.primaryBdr};padding:10px 24px;display:flex;align-items:center;gap:10px;animation:cp-slide-in 0.25s ease;flex-shrink:0;">
             <span class="material-icons" style="font-size:16px;color:${T.primary};flex-shrink:0;">campaign</span>
             <span style="font-size:13px;color:${T.t1};flex:1;">${escapeText(cfg.announcement)}</span>
             <button id="cp-dismiss-banner" title="Dismiss"
               style="background:none;border:none;cursor:pointer;padding:2px;color:${T.t3};display:flex;align-items:center;flex-shrink:0;"
               onmouseenter="this.style.color='${T.t1}'"
               onmouseleave="this.style.color='${T.t3}'">
               <span class="material-icons" style="font-size:16px;">close</span>
             </button>
           </div>`
        : ''
      }

      <!-- MAIN CONTENT -->
      <main id="cp-main" style="flex:1;overflow-y:auto;"></main>

      <!-- TOAST -->
      <div id="cp-toast" style="position:fixed;bottom:20px;right:20px;background:${T.panel};border:1px solid ${T.border};border-radius:10px;padding:12px 16px;display:flex;align-items:center;gap:10px;z-index:300;transform:translateY(60px);opacity:0;transition:all 0.28s cubic-bezier(0.2,0.8,0.2,1);box-shadow:0 8px 24px rgba(0,0,0,0.1);min-width:240px;max-width:340px;">
        <div id="cp-toast-icon" style="font-size:18px;flex-shrink:0;"></div>
        <div style="min-width:0;">
          <div id="cp-toast-title" style="font-size:13px;font-weight:600;color:${T.t1};"></div>
          <div id="cp-toast-sub" style="font-size:11px;color:${T.t2};margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>
        </div>
      </div>
    `;

    // Wire nav buttons
    document.getElementById('nav-catalog')?.addEventListener('click', () => showView('catalog'));
    document.getElementById('nav-history')?.addEventListener('click', () => showView('history'));
    document.getElementById('cp-theme-toggle')?.addEventListener('click', toggleTheme);

    // Wire banner dismiss
    document.getElementById('cp-dismiss-banner')?.addEventListener('click', () => {
      bannerDismissed = true;
      document.getElementById('cp-banner')?.remove();
    });
  }

  // ─────────────────────────────────────────────────────────
  //  VIEW SWITCHING
  // ─────────────────────────────────────────────────────────

  function showView(view) {
    currentView    = view;
    selectedFormId = null;
    selectedExecId = null;
    updateNavTabs();
    if (view === 'catalog') {
      renderCatalog();
    } else if (view === 'history') {
      historyCache = { ...historyCache, loading: true };
      renderHistoryContent();
      loadHistory();
    }
  }

  // Sync the active state of the two top nav tabs.
  function updateNavTabs() {
    const catBtn  = document.getElementById('nav-catalog');
    const histBtn = document.getElementById('nav-history');
    if (!catBtn || !histBtn) return;
    const onHistory = currentView === 'history' || currentView === 'exec-detail';
    catBtn.style.background  = !onHistory ? T.primaryBg    : 'transparent';
    catBtn.style.color       = !onHistory ? T.primary      : T.t2;
    histBtn.style.background = onHistory  ? T.primaryBg    : 'transparent';
    histBtn.style.color      = onHistory  ? T.primary      : T.t2;
  }

  function showToast(icon, title, sub) {
    const t = document.getElementById('cp-toast');
    if (!t) return;
    document.getElementById('cp-toast-icon').textContent  = icon;
    document.getElementById('cp-toast-title').textContent = title;
    document.getElementById('cp-toast-sub').textContent   = sub || '';
    t.style.transform = 'translateY(0)';
    t.style.opacity   = '1';
    clearTimeout(window._cpToastTimer);
    window._cpToastTimer = setTimeout(() => {
      t.style.transform = 'translateY(60px)';
      t.style.opacity   = '0';
    }, 4500);
  }

  // Flip dark/light, persist preference, rebuild shell + current view.
  // If toggling while a form is open, return to catalog (re-fetching a form
  // just for a theme change would be jarring). Exec-detail returns to history.
  function toggleTheme() {
    isDark = !isDark;
    localStorage.setItem('customer-portal-theme', isDark ? 'dark' : 'light');
    T = buildTheme(CFG?.primaryColor, isDark);

    // Snap the page background immediately so there's no flash while the
    // shell re-renders.
    document.body.style.background = T.page;

    const prevView = currentView;
    buildShell();
    updateNavTabs();

    if (prevView === 'history' || prevView === 'exec-detail') {
      currentView = 'history';
      renderHistoryContent();
    } else {
      // catalog or form — always land on catalog after toggle
      currentView = 'catalog';
      selectedFormId = null;
      renderCatalog();
    }
  }

  // ─────────────────────────────────────────────────────────
  //  SETUP WIZARD
  //  Shown on first run (no customer_portal_config exists).
  //  Two-step flow: branding → form selection → creates org variable.
  //  Returns a Promise that resolves once setup is complete.
  //  After resolve, CFG and T are populated, buildShell() has been
  //  called with the new branding, and the boot sequence continues.
  // ─────────────────────────────────────────────────────────

  function showSetupWizard() {
    return new Promise((resolve) => {
      let step = 1;

      // Wizard state — carried across both steps
      const ws = {
        portalName:      '',
        logoUrl:         '',
        primaryColor:    '#009490',
        announcement:    '',
        catalogSubtitle: '',
      };
      let allForms        = [];
      let formsLoading    = false;
      let formsError      = null;
      const selectedIds   = new Set();
      const formCustom    = {};   // formId → { label, description, category, icon }
      const expandedIds   = new Set();
      let formSearchQuery = '';

      // ── Tiny preview of what the header will look like with current ws values.
      function buildPreviewHTML(w, pT) {
        const name     = w.portalName || 'Service Portal';
        const bgColor  = isDark ? '#0e1220' : '#ffffff';
        const bdrColor = isDark ? '#1e2a3e' : '#e2e8f0';
        const t1Color  = isDark ? '#dce8f8' : '#0f172a';
        const t2Color  = isDark ? '#8096b4' : '#475569';
        const surfaceColor = isDark ? '#1c2538' : '#f1f5f9';
        return `
          <div style="background:${bgColor};border-bottom:1px solid ${bdrColor};padding:0 14px;height:42px;display:flex;align-items:center;gap:10px;">
            ${w.logoUrl
              ? `<img src="${escapeAttr(w.logoUrl)}" alt="${escapeAttr(name)}" style="height:18px;width:auto;object-fit:contain;flex-shrink:0;" onerror="this.style.display='none'">`
              : `<span style="font-size:12px;font-weight:700;color:${t1Color};">${escapeText(name)}</span>`
            }
            ${w.logoUrl && name ? `
              <div style="width:1px;height:13px;background:${bdrColor};flex-shrink:0;"></div>
              <span style="font-size:11px;font-weight:500;color:${t2Color};">${escapeText(name)}</span>
            ` : ''}
            <div style="display:flex;align-items:center;gap:2px;margin-left:8px;">
              <span style="padding:3px 9px;border-radius:5px;font-size:10px;font-weight:500;background:${pT.primaryBg};color:${pT.primary};">Home</span>
              <span style="padding:3px 9px;border-radius:5px;font-size:10px;font-weight:500;color:${t2Color};">Request History</span>
            </div>
            <div style="flex:1;"></div>
            <div style="width:20px;height:20px;border:1px solid ${bdrColor};border-radius:5px;display:flex;align-items:center;justify-content:center;">
              <span class="material-icons" style="font-size:12px;color:${t2Color};">light_mode</span>
            </div>
          </div>
          <div style="padding:14px;background:${bgColor};">
            <div style="height:10px;background:${pT.primaryBg};border-radius:3px;width:38%;margin-bottom:7px;"></div>
            <div style="height:7px;background:${surfaceColor};border-radius:2px;width:58%;margin-bottom:14px;"></div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:7px;">
              ${[0,1,2].map(() => `
                <div style="background:${isDark ? '#121827' : '#f8fafc'};border:1px solid ${bdrColor};border-radius:7px;padding:10px;">
                  <div style="width:22px;height:22px;border-radius:5px;background:${pT.primaryBg};margin-bottom:7px;"></div>
                  <div style="height:7px;background:${surfaceColor};border-radius:2px;width:65%;margin-bottom:4px;"></div>
                  <div style="height:6px;background:${surfaceColor};border-radius:2px;width:85%;"></div>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }

      // ── Step 1: Branding ────────────────────────────────────
      function renderStep1() {
        const main = document.getElementById('cp-main');
        if (!main) return;
        const pT = buildTheme(ws.primaryColor || '#009490', isDark);

        main.innerHTML = `
          <div style="min-height:calc(100vh - 57px);display:flex;align-items:flex-start;justify-content:center;padding:40px 20px 80px;background:${T.page};">
            <div style="width:100%;max-width:520px;">

              <!-- Progress -->
              <div style="margin-bottom:28px;">
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">
                  <div style="width:24px;height:24px;border-radius:50%;background:${pT.primary};display:flex;align-items:center;justify-content:center;">
                    <span style="font-size:11px;font-weight:700;color:#fff;">1</span>
                  </div>
                  <div style="height:2px;flex:1;background:${T.surface};border-radius:1px;overflow:hidden;">
                    <div style="width:50%;height:100%;background:${pT.primary};border-radius:1px;"></div>
                  </div>
                  <div style="width:24px;height:24px;border-radius:50%;background:${T.surface};border:2px solid ${T.border};display:flex;align-items:center;justify-content:center;">
                    <span style="font-size:11px;font-weight:700;color:${T.t3};">2</span>
                  </div>
                </div>
                <div style="font-size:11px;color:${T.t3};letter-spacing:0.3px;">Step 1 of 2 — Branding</div>
              </div>

              <!-- Title -->
              <div style="margin-bottom:26px;">
                <div style="width:44px;height:44px;border-radius:10px;background:${pT.primaryBg};border:1px solid ${pT.primaryBdr};display:flex;align-items:center;justify-content:center;margin-bottom:14px;">
                  <span class="material-icons" style="font-size:22px;color:${pT.primary};">web</span>
                </div>
                <h1 style="font-size:22px;font-weight:700;color:${T.t1};margin:0 0 6px;letter-spacing:-0.3px;">Set up your service portal</h1>
                <p style="font-size:14px;color:${T.t2};margin:0;line-height:1.5;">Configure your branding. This is what your customers will see.</p>
              </div>

              <!-- Fields -->
              <div style="display:flex;flex-direction:column;gap:16px;">

                <div>
                  <label style="display:block;font-size:11px;font-weight:600;color:${T.t3};margin-bottom:6px;letter-spacing:0.4px;">PORTAL NAME <span style="color:${pT.primary};">*</span></label>
                  <input id="wz-portal-name" type="text" placeholder="e.g. IT Help Desk" value="${escapeAttr(ws.portalName)}" autocomplete="off"
                    style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:8px;padding:10px 12px;font-size:14px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.15s,box-shadow 0.15s;"
                    onfocus="this.style.borderColor='${pT.primary}';this.style.boxShadow='0 0 0 3px ${pT.primaryBg}'"
                    onblur="this.style.borderColor='${T.border}';this.style.boxShadow='none'">
                </div>

                <div>
                  <label style="display:block;font-size:11px;font-weight:600;color:${T.t3};margin-bottom:6px;letter-spacing:0.4px;">LOGO URL <span style="font-weight:400;color:${T.t3};">(optional)</span></label>
                  <input id="wz-logo-url" type="url" placeholder="https://your-domain.com/logo.png" value="${escapeAttr(ws.logoUrl)}" autocomplete="off"
                    style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:8px;padding:10px 12px;font-size:14px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.15s,box-shadow 0.15s;"
                    onfocus="this.style.borderColor='${pT.primary}';this.style.boxShadow='0 0 0 3px ${pT.primaryBg}'"
                    onblur="this.style.borderColor='${T.border}';this.style.boxShadow='none'">
                </div>

                <div>
                  <label style="display:block;font-size:11px;font-weight:600;color:${T.t3};margin-bottom:6px;letter-spacing:0.4px;">BRAND COLOR</label>
                  <div style="display:flex;align-items:center;gap:8px;">
                    <div style="position:relative;width:40px;height:40px;border-radius:8px;overflow:hidden;border:1px solid ${T.border};flex-shrink:0;">
                      <input id="wz-color-picker" type="color" value="${ws.primaryColor}"
                        style="position:absolute;inset:-4px;width:calc(100% + 8px);height:calc(100% + 8px);border:none;cursor:pointer;padding:0;">
                    </div>
                    <input id="wz-color-hex" type="text" value="${ws.primaryColor}" placeholder="#009490" maxlength="7" autocomplete="off"
                      style="width:100px;background:${T.input};border:1px solid ${T.border};border-radius:8px;padding:10px 12px;font-size:13px;color:${T.t1};font-family:'SF Mono',Menlo,monospace;outline:none;transition:border-color 0.15s;"
                      onfocus="this.style.borderColor='${pT.primary}'"
                      onblur="this.style.borderColor='${T.border}'">
                    <span style="font-size:12px;color:${T.t3};line-height:1.5;">Used for buttons, links, and accents.</span>
                  </div>
                </div>

                <!-- Live header preview -->
                <div>
                  <label style="display:block;font-size:11px;font-weight:600;color:${T.t3};margin-bottom:8px;letter-spacing:0.4px;">PREVIEW</label>
                  <div id="wz-preview" style="border:1px solid ${T.border};border-radius:10px;overflow:hidden;">
                    ${buildPreviewHTML(ws, pT)}
                  </div>
                </div>

                <div>
                  <label style="display:block;font-size:11px;font-weight:600;color:${T.t3};margin-bottom:6px;letter-spacing:0.4px;">CATALOG SUBTITLE <span style="font-weight:400;color:${T.t3};">(optional)</span></label>
                  <input id="wz-subtitle" type="text" placeholder="Choose a service from the catalog below." value="${escapeAttr(ws.catalogSubtitle)}" autocomplete="off"
                    style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:8px;padding:10px 12px;font-size:14px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.15s,box-shadow 0.15s;"
                    onfocus="this.style.borderColor='${pT.primary}';this.style.boxShadow='0 0 0 3px ${pT.primaryBg}'"
                    onblur="this.style.borderColor='${T.border}';this.style.boxShadow='none'">
                </div>

                <div>
                  <label style="display:block;font-size:11px;font-weight:600;color:${T.t3};margin-bottom:6px;letter-spacing:0.4px;">ANNOUNCEMENT BANNER <span style="font-weight:400;color:${T.t3};">(optional)</span></label>
                  <textarea id="wz-announcement" placeholder="e.g. Maintenance window June 15, 2–4 AM." rows="2" autocomplete="off"
                    style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:8px;padding:10px 12px;font-size:14px;color:${T.t1};font-family:inherit;outline:none;resize:vertical;box-sizing:border-box;min-height:70px;transition:border-color 0.15s,box-shadow 0.15s;"
                    onfocus="this.style.borderColor='${pT.primary}';this.style.boxShadow='0 0 0 3px ${pT.primaryBg}'"
                    onblur="this.style.borderColor='${T.border}';this.style.boxShadow='none'">${escapeText(ws.announcement)}</textarea>
                </div>

              </div>

              <!-- Next -->
              <div style="margin-top:28px;display:flex;justify-content:flex-end;">
                <button id="wz-next"
                  style="display:flex;align-items:center;gap:6px;padding:10px 22px;border:none;border-radius:8px;background:${pT.primary};color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;transition:opacity 0.15s;"
                  onmouseenter="this.style.opacity='0.88'"
                  onmouseleave="this.style.opacity='1'">
                  Next: Choose Services
                  <span class="material-icons" style="font-size:16px;">arrow_forward</span>
                </button>
              </div>

            </div>
          </div>
        `;

        const nameInput   = document.getElementById('wz-portal-name');
        const logoInput   = document.getElementById('wz-logo-url');
        const colorPicker = document.getElementById('wz-color-picker');
        const hexInput    = document.getElementById('wz-color-hex');
        const subtitleIn  = document.getElementById('wz-subtitle');
        const announIn    = document.getElementById('wz-announcement');

        function syncColor(hex) {
          ws.primaryColor = hex;
          if (colorPicker) colorPicker.value = hex;
          if (hexInput)    hexInput.value    = hex;
          const newPT = buildTheme(hex, isDark);
          const pv = document.getElementById('wz-preview');
          if (pv) pv.innerHTML = buildPreviewHTML(ws, newPT);
          const nextBtn = document.getElementById('wz-next');
          if (nextBtn) nextBtn.style.background = newPT.primary;
        }

        function updatePreview() {
          const pv = document.getElementById('wz-preview');
          if (!pv) return;
          const newPT = buildTheme(ws.primaryColor || '#009490', isDark);
          pv.innerHTML = buildPreviewHTML(ws, newPT);
        }

        nameInput?.addEventListener('input',  function() { ws.portalName = this.value; updatePreview(); });
        logoInput?.addEventListener('input',  function() { ws.logoUrl    = this.value; updatePreview(); });
        colorPicker?.addEventListener('input', function() { syncColor(this.value); });
        hexInput?.addEventListener('input',   function() {
          const v = this.value.trim();
          if (/^#[0-9a-fA-F]{6}$/.test(v)) syncColor(v);
        });
        subtitleIn?.addEventListener('input', function() { ws.catalogSubtitle = this.value; });
        announIn?.addEventListener('input',   function() { ws.announcement   = this.value; });

        document.getElementById('wz-next')?.addEventListener('click', () => {
          ws.portalName      = nameInput?.value?.trim()    || ws.portalName;
          ws.logoUrl         = logoInput?.value?.trim()    || '';
          ws.catalogSubtitle = subtitleIn?.value?.trim()   || '';
          ws.announcement    = announIn?.value?.trim()     || '';
          if (!ws.portalName) {
            if (nameInput) {
              nameInput.style.borderColor = T.red;
              nameInput.style.boxShadow   = `0 0 0 3px ${T.redBg}`;
              nameInput.focus();
            }
            return;
          }
          step = 2;
          renderStep2();
        });
      }

      // ── Step 2: Form selection ──────────────────────────────
      async function renderStep2() {
        const main = document.getElementById('cp-main');
        if (!main) return;
        main.innerHTML = `
          <div style="min-height:calc(100vh - 57px);display:flex;align-items:flex-start;justify-content:center;padding:40px 20px 80px;background:${T.page};">
            <div style="width:100%;max-width:560px;">
              <div style="display:flex;align-items:center;gap:8px;color:${T.t3};font-size:13px;padding:20px 0;">
                <span class="material-icons" style="font-size:15px;animation:cp-spin 0.9s linear infinite;">refresh</span>
                Loading available forms…
              </div>
            </div>
          </div>
        `;

        if (!allForms.length && !formsLoading) {
          formsLoading = true;
          try {
            allForms   = await rewst.getAllForms() || [];
            formsError = null;
          } catch (e) {
            formsError = e.message;
          }
          formsLoading = false;
          // Pre-fill customization defaults from live form data
          allForms.forEach(f => {
            if (!formCustom[f.id]) {
              formCustom[f.id] = {
                label:       f.name        || '',
                description: f.description || '',
                category:    '',
                icon:        'description',
              };
            }
          });
        }

        renderStep2Content();
      }

      function renderStep2Content() {
        const main = document.getElementById('cp-main');
        if (!main) return;
        const pT       = buildTheme(ws.primaryColor || '#009490', isDark);
        const q        = formSearchQuery.toLowerCase();
        const filtered = allForms.filter(f =>
          !q ||
          (f.name        || '').toLowerCase().includes(q) ||
          (f.description || '').toLowerCase().includes(q)
        );
        const selCount = selectedIds.size;
        const canSave  = selCount > 0;

        main.innerHTML = `
          <div style="min-height:calc(100vh - 57px);display:flex;align-items:flex-start;justify-content:center;padding:40px 20px 80px;background:${T.page};">
            <div style="width:100%;max-width:560px;">

              <!-- Progress -->
              <div style="margin-bottom:28px;">
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">
                  <div style="width:24px;height:24px;border-radius:50%;background:${pT.green};display:flex;align-items:center;justify-content:center;">
                    <span class="material-icons" style="font-size:13px;color:#fff;">check</span>
                  </div>
                  <div style="height:2px;flex:1;background:${pT.primary};border-radius:1px;"></div>
                  <div style="width:24px;height:24px;border-radius:50%;background:${pT.primary};display:flex;align-items:center;justify-content:center;">
                    <span style="font-size:11px;font-weight:700;color:#fff;">2</span>
                  </div>
                </div>
                <div style="font-size:11px;color:${T.t3};letter-spacing:0.3px;">Step 2 of 2 — Choose Services</div>
              </div>

              <!-- Title -->
              <div style="margin-bottom:22px;">
                <div style="width:44px;height:44px;border-radius:10px;background:${pT.primaryBg};border:1px solid ${pT.primaryBdr};display:flex;align-items:center;justify-content:center;margin-bottom:14px;">
                  <span class="material-icons" style="font-size:22px;color:${pT.primary};">list_alt</span>
                </div>
                <h1 style="font-size:22px;font-weight:700;color:${T.t1};margin:0 0 6px;letter-spacing:-0.3px;">Choose which services to offer</h1>
                <p style="font-size:14px;color:${T.t2};margin:0;line-height:1.5;">Select the Rewst forms your customers can submit. Expand a selected form to customize its label, description, category, and icon.</p>
              </div>

              ${formsError ? `
                <div style="background:${T.redBg};border:1px solid ${T.redBdr};border-radius:8px;padding:12px 14px;margin-bottom:16px;font-size:13px;color:${T.red};display:flex;align-items:flex-start;gap:8px;">
                  <span class="material-icons" style="font-size:15px;flex-shrink:0;">error_outline</span>
                  Could not load forms: ${escapeText(formsError)}
                </div>
              ` : ''}

              ${allForms.length ? `
                <!-- Search -->
                <div style="position:relative;margin-bottom:14px;">
                  <span class="material-icons" style="position:absolute;left:10px;top:50%;transform:translateY(-50%);font-size:14px;color:${T.t3};pointer-events:none;">search</span>
                  <input id="wz-form-search" type="text" placeholder="Search forms…" value="${escapeAttr(formSearchQuery)}" autocomplete="off"
                    style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:8px;padding:9px 12px 9px 32px;font-size:13px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.15s;"
                    onfocus="this.style.borderColor='${pT.primary}'"
                    onblur="this.style.borderColor='${T.border}'">
                </div>

                <!-- Meta row -->
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
                  <span style="font-size:12px;color:${T.t3};">${allForms.length} form${allForms.length !== 1 ? 's' : ''} available</span>
                  ${selCount > 0
                    ? `<span style="font-size:12px;font-weight:600;padding:3px 10px;border-radius:10px;background:${pT.primaryBg};color:${pT.primary};">${selCount} selected</span>`
                    : `<span style="font-size:12px;color:${T.t3};">Select at least one to continue</span>`
                  }
                </div>

                <!-- Form rows -->
                <div id="wz-form-list" style="display:flex;flex-direction:column;gap:6px;">
                  ${filtered.map(f => renderFormRowHTML(f, pT)).join('')}
                  ${!filtered.length ? `
                    <div style="padding:24px;text-align:center;font-size:13px;color:${T.t3};">
                      No forms match &ldquo;${escapeText(formSearchQuery)}&rdquo;
                    </div>
                  ` : ''}
                </div>
              ` : (!formsError ? `
                <div style="display:flex;align-items:center;gap:8px;color:${T.t3};font-size:13px;padding:16px 0;">
                  <span class="material-icons" style="font-size:15px;animation:cp-spin 0.9s linear infinite;">refresh</span>
                  Loading…
                </div>
              ` : '')}

              <!-- Navigation -->
              <div style="margin-top:28px;display:flex;justify-content:space-between;align-items:center;">
                <button id="wz-back"
                  style="display:flex;align-items:center;gap:5px;padding:10px 18px;border:1px solid ${T.border};border-radius:8px;background:${T.panel};color:${T.t2};font-size:14px;font-weight:500;cursor:pointer;font-family:inherit;transition:all 0.15s;"
                  onmouseenter="this.style.borderColor='${T.t3}';this.style.color='${T.t1}'"
                  onmouseleave="this.style.borderColor='${T.border}';this.style.color='${T.t2}'">
                  <span class="material-icons" style="font-size:16px;">arrow_back</span>
                  Back
                </button>
                <button id="wz-save" ${canSave ? '' : 'disabled'}
                  style="display:flex;align-items:center;gap:6px;padding:10px 22px;border:none;border-radius:8px;background:${canSave ? pT.primary : T.surface};color:${canSave ? '#fff' : T.t3};font-size:14px;font-weight:600;cursor:${canSave ? 'pointer' : 'not-allowed'};font-family:inherit;transition:all 0.15s;"
                  ${canSave ? `onmouseenter="this.style.opacity='0.85'" onmouseleave="this.style.opacity='1'"` : ''}>
                  Save &amp; Launch Portal
                  <span class="material-icons" style="font-size:16px;">rocket_launch</span>
                </button>
              </div>

            </div>
          </div>
        `;

        // Wire search
        document.getElementById('wz-form-search')?.addEventListener('input', function() {
          formSearchQuery = this.value;
          renderStep2Content();
        });

        // Wire back
        document.getElementById('wz-back')?.addEventListener('click', () => {
          step = 1;
          renderStep1();
        });

        // Wire form rows
        document.getElementById('wz-form-list')?.querySelectorAll('[data-wz-form-id]').forEach(row => {
          const fid = row.dataset.wzFormId;

          // Checkbox toggle
          const cb = row.querySelector(`[data-wz-cb="${fid}"]`);
          cb?.addEventListener('change', function() {
            if (this.checked) selectedIds.add(fid);
            else { selectedIds.delete(fid); expandedIds.delete(fid); }
            renderStep2Content();
          });

          // Row header click — expand/collapse customization (selected rows only)
          const header = row.querySelector(`[data-wz-toggle="${fid}"]`);
          header?.addEventListener('click', (e) => {
            if (e.target === cb || e.target.dataset && e.target.dataset.wzCb) return;
            if (!selectedIds.has(fid)) return;
            if (expandedIds.has(fid)) expandedIds.delete(fid);
            else expandedIds.add(fid);
            renderStep2Content();
          });

          // Customization inputs (only present when expanded)
          row.querySelector(`[data-wz-label="${fid}"]`)?.addEventListener('input', function() {
            if (!formCustom[fid]) formCustom[fid] = {};
            formCustom[fid].label = this.value;
          });
          row.querySelector(`[data-wz-desc="${fid}"]`)?.addEventListener('input', function() {
            if (!formCustom[fid]) formCustom[fid] = {};
            formCustom[fid].description = this.value;
          });
          row.querySelector(`[data-wz-cat="${fid}"]`)?.addEventListener('input', function() {
            if (!formCustom[fid]) formCustom[fid] = {};
            formCustom[fid].category = this.value;
          });
          row.querySelector(`[data-wz-icon="${fid}"]`)?.addEventListener('input', function() {
            if (!formCustom[fid]) formCustom[fid] = {};
            formCustom[fid].icon = this.value;
            // Update icon preview live without full re-render
            const iconPreview = row.querySelector(`[data-wz-icon-preview="${fid}"]`);
            if (iconPreview) iconPreview.textContent = this.value || 'description';
          });
        });

        // Save & launch
        document.getElementById('wz-save')?.addEventListener('click', async () => {
          if (!canSave) return;
          await doSave(pT);
        });
      }

      function renderFormRowHTML(f, pT) {
        const isSelected = selectedIds.has(f.id);
        const isExpanded = isSelected && expandedIds.has(f.id);
        const cust       = formCustom[f.id] || {};

        return `
          <div data-wz-form-id="${escapeAttr(f.id)}"
            style="background:${T.panel};border:1px solid ${isSelected ? pT.primaryBdr : T.border};border-radius:10px;overflow:hidden;transition:border-color 0.15s;">

            <!-- Header row -->
            <div data-wz-toggle="${escapeAttr(f.id)}"
              style="display:flex;align-items:flex-start;gap:12px;padding:14px 16px;cursor:${isSelected ? 'pointer' : 'default'};">

              <!-- Custom checkbox -->
              <div style="position:relative;flex-shrink:0;margin-top:1px;">
                <input type="checkbox" data-wz-cb="${escapeAttr(f.id)}" ${isSelected ? 'checked' : ''}
                  style="position:absolute;opacity:0;width:18px;height:18px;cursor:pointer;margin:0;z-index:1;">
                <div style="width:18px;height:18px;border-radius:4px;border:2px solid ${isSelected ? pT.primary : T.border};background:${isSelected ? pT.primary : T.input};display:flex;align-items:center;justify-content:center;pointer-events:none;transition:all 0.15s;">
                  ${isSelected ? `<span class="material-icons" style="font-size:11px;color:#fff;">check</span>` : ''}
                </div>
              </div>

              <div style="flex:1;min-width:0;">
                <div style="font-size:14px;font-weight:600;color:${T.t1};margin-bottom:3px;line-height:1.3;">${escapeText(f.name || f.id)}</div>
                ${f.description ? `<div style="font-size:12px;color:${T.t2};line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeText(f.description)}</div>` : ''}
              </div>

              ${isSelected ? `
                <span class="material-icons"
                  style="font-size:15px;color:${T.t3};flex-shrink:0;margin-top:2px;transition:transform 0.2s;${isExpanded ? 'transform:rotate(180deg);' : ''}">
                  expand_more
                </span>
              ` : ''}
            </div>

            ${isExpanded ? `
              <!-- Customization panel -->
              <div style="padding:14px 16px 16px;border-top:1px solid ${T.border};display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                <div>
                  <label style="display:block;font-size:10px;font-weight:600;color:${T.t3};margin-bottom:5px;letter-spacing:0.5px;">DISPLAY NAME</label>
                  <input type="text" data-wz-label="${escapeAttr(f.id)}" value="${escapeAttr(cust.label || '')}" placeholder="${escapeAttr(f.name || f.id)}" autocomplete="off"
                    style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:6px;padding:7px 10px;font-size:13px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.12s;"
                    onfocus="this.style.borderColor='${pT.primary}'"
                    onblur="this.style.borderColor='${T.border}'">
                </div>
                <div>
                  <label style="display:block;font-size:10px;font-weight:600;color:${T.t3};margin-bottom:5px;letter-spacing:0.5px;">CATEGORY <span style="font-weight:400;">(optional)</span></label>
                  <input type="text" data-wz-cat="${escapeAttr(f.id)}" value="${escapeAttr(cust.category || '')}" placeholder="e.g. Onboarding" autocomplete="off"
                    style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:6px;padding:7px 10px;font-size:13px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.12s;"
                    onfocus="this.style.borderColor='${pT.primary}'"
                    onblur="this.style.borderColor='${T.border}'">
                </div>
                <div style="grid-column:span 2;">
                  <label style="display:block;font-size:10px;font-weight:600;color:${T.t3};margin-bottom:5px;letter-spacing:0.5px;">DESCRIPTION <span style="font-weight:400;">(optional)</span></label>
                  <textarea data-wz-desc="${escapeAttr(f.id)}" rows="2" placeholder="${escapeAttr(f.description || 'Describe what this request does…')}" autocomplete="off"
                    style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:6px;padding:7px 10px;font-size:13px;color:${T.t1};font-family:inherit;outline:none;resize:vertical;box-sizing:border-box;min-height:58px;transition:border-color 0.12s;"
                    onfocus="this.style.borderColor='${pT.primary}'"
                    onblur="this.style.borderColor='${T.border}'">${escapeText(cust.description || '')}</textarea>
                </div>
                <div>
                  <label style="display:block;font-size:10px;font-weight:600;color:${T.t3};margin-bottom:5px;letter-spacing:0.5px;">ICON <span style="font-weight:400;">(material icon name)</span></label>
                  <div style="display:flex;align-items:center;gap:7px;">
                    <span class="material-icons" data-wz-icon-preview="${escapeAttr(f.id)}" style="font-size:18px;color:${pT.primary};flex-shrink:0;">${escapeText(cust.icon || 'description')}</span>
                    <input type="text" data-wz-icon="${escapeAttr(f.id)}" value="${escapeAttr(cust.icon || 'description')}" placeholder="description" autocomplete="off"
                      style="flex:1;background:${T.input};border:1px solid ${T.border};border-radius:6px;padding:7px 10px;font-size:13px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.12s;"
                      onfocus="this.style.borderColor='${pT.primary}'"
                      onblur="this.style.borderColor='${T.border}'">
                  </div>
                </div>
              </div>
            ` : ''}
          </div>
        `;
      }

      // ── Save to org variable and launch ────────────────────
      async function doSave(pT) {
        const saveBtn = document.getElementById('wz-save');
        if (saveBtn) {
          saveBtn.disabled = true;
          saveBtn.innerHTML = `<span class="material-icons" style="font-size:16px;animation:cp-spin 0.8s linear infinite;">refresh</span>&nbsp;Saving…`;
        }

        try {
          const forms = [...selectedIds].map(id => {
            const cust    = formCustom[id] || {};
            const formObj = allForms.find(f => f.id === id);
            return {
              id,
              label:       (cust.label       || formObj?.name        || id).trim(),
              description: (cust.description || formObj?.description || '').trim(),
              category:    (cust.category || '').trim(),
              icon:        (cust.icon || 'description').trim(),
            };
          });

          const newCfg = {
            portalName:   ws.portalName.trim(),
            primaryColor: ws.primaryColor,
            forms,
            ...(ws.logoUrl.trim()         && { logoUrl:         ws.logoUrl.trim() }),
            ...(ws.announcement.trim()    && { announcement:    ws.announcement.trim() }),
            ...(ws.catalogSubtitle.trim() && { catalogSubtitle: ws.catalogSubtitle.trim() }),
          };

          // Raw GraphQL — same pattern as roadmap.js RoadmapData._seed()
          const mutation = `
            mutation createOrgVariable($orgVariable: OrgVariableCreateInput!) {
              createOrgVariable(orgVariable: $orgVariable) {
                id name value category cascade orgId
              }
            }
          `;
          await rewst._graphql('createOrgVariable', mutation, {
            orgVariable: {
              name:     'customer_portal_config',
              value:    JSON.stringify(newCfg),
              category: 'general',
              cascade:  false,
              orgId:    rewst.orgId,
            },
          });

          // Apply globally — these are the module-level vars the rest of the code reads
          CFG = newCfg;
          T   = buildTheme(CFG.primaryColor, isDark);
          document.body.style.background = T.page;

          // Rebuild shell with real branding (replaces the default-theme shell)
          buildShell();

          resolve();   // boot sequence continues: renderCatalog() → loadData()

        } catch (err) {
          console.error('[CustomerPortal] setup wizard save failed:', err);
          if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = `Save &amp; Launch Portal <span class="material-icons" style="font-size:16px;">rocket_launch</span>`;
          }
          const errEl = document.createElement('div');
          errEl.style.cssText = `margin-top:12px;padding:10px 14px;background:${T.redBg};border:1px solid ${T.redBdr};border-radius:8px;font-size:13px;color:${T.red};`;
          errEl.textContent = `Failed to save: ${err.message || 'Unknown error'}`;
          const nav = document.querySelector('#wz-save')?.closest('div[style*="margin-top:28px"]');
          if (nav) nav.insertAdjacentElement('afterend', errEl);
        }
      }

      // Kick off the wizard
      renderStep1();
    });
  }

  // ─────────────────────────────────────────────────────────
  //  ACTIVE REQUESTS BANNER
  //  Rendered at the top of the catalog page.
  //  Reads from historyCache — no extra network call.
  //  History is loaded in the background after loadData()
  //  completes; the section is patched in-place when ready.
  // ─────────────────────────────────────────────────────────

  // Returns the HTML for the active requests section.
  // Returns empty string (no DOM node) when there's nothing to show.
  function renderActiveRequestsBannerHTML() {
    const activeItems = historyCache.items.filter(it => statusInfo(it.status).label === 'In Progress');

    // First-ever load still in flight — show a slim skeleton so the section
    // doesn't pop in abruptly once data arrives.
    if (historyCache.loading && !historyCache.loadedAt) {
      return `
        <div id="cp-active-requests" style="margin-bottom:28px;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
            <div style="height:13px;width:120px;background:${T.surface};border-radius:4px;animation:cp-pulse 1.4s ease infinite;"></div>
          </div>
          <div style="background:${T.panel};border:1px solid ${T.border};border-radius:12px;overflow:hidden;box-shadow:${T.shadow};">
            ${[1,2].map((_, i) => `
              <div style="display:flex;align-items:center;gap:12px;padding:13px 16px;${i > 0 ? `border-top:1px solid ${T.border};` : ''}">
                <div style="width:8px;height:8px;border-radius:50%;background:${T.surface};flex-shrink:0;animation:cp-pulse 1.4s ease infinite;"></div>
                <div style="flex:1;">
                  <div style="height:11px;width:40%;background:${T.surface};border-radius:3px;margin-bottom:5px;animation:cp-pulse 1.4s ease infinite;"></div>
                  <div style="height:9px;width:22%;background:${T.surface};border-radius:3px;animation:cp-pulse 1.4s ease infinite;"></div>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    // No active items — render an empty placeholder so patchActiveRequests()
    // has a stable element to replace when status changes.
    if (!activeItems.length) {
      return `<div id="cp-active-requests"></div>`;
    }

    const SHOW  = 5;
    const shown = activeItems.slice(0, SHOW);

    return `
      <div id="cp-active-requests" style="margin-bottom:32px;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="font-size:14px;font-weight:600;color:${T.t1};">Active Requests</span>
            <span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:8px;background:${T.amberBg};color:${T.amber};">${activeItems.length}</span>
          </div>
          <button id="cp-active-see-all"
            style="background:none;border:none;cursor:pointer;font-size:12px;font-weight:500;color:${T.t3};font-family:inherit;padding:0;transition:color 0.15s;"
            onmouseenter="this.style.color='${T.primary}'"
            onmouseleave="this.style.color='${T.t3}'">
            View all history →
          </button>
        </div>
        <div style="background:${T.panel};border:1px solid ${T.border};border-radius:12px;overflow:hidden;box-shadow:${T.shadow};">
          ${shown.map((it, idx) => {
            const wfId  = it.workflow?.id;
            const cfId  = workflowToFormId.get(wfId) || '';
            const cf    = cfId ? catalogForms.find(f => f.id === cfId) : null;
            const fname = cf?.label || it.workflow?.name || 'Request';
            const cat   = cf?.category ? escapeText(cf.category) : '';
            const when  = timeAgo(it.createdAt);
            const si    = statusInfo(it.status);
            return `
              <div data-active-exec-id="${escapeAttr(it.id)}"
                style="display:flex;align-items:center;gap:12px;padding:13px 16px;${idx > 0 ? `border-top:1px solid ${T.border};` : ''}cursor:pointer;transition:background 0.12s;"
                onmouseenter="this.style.background='${T.hover}'"
                onmouseleave="this.style.background='transparent'">
                <!-- Pulsing status dot -->
                <span style="width:8px;height:8px;border-radius:50%;background:${si.color};flex-shrink:0;box-shadow:0 0 0 0 ${si.color};animation:cp-active-pulse 2s ease-out infinite;"></span>
                <div style="flex:1;min-width:0;">
                  <div style="font-size:13px;font-weight:600;color:${T.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeText(fname)}</div>
                  <div style="font-size:11px;color:${T.t3};margin-top:2px;">
                    ${cat ? `${cat} · ` : ''}Submitted ${when}
                  </div>
                </div>
                <span style="font-size:11px;font-weight:600;padding:3px 10px;border-radius:8px;background:${si.bg};color:${si.color};white-space:nowrap;flex-shrink:0;">${si.label}</span>
                <span class="material-icons" style="font-size:15px;color:${T.t4};flex-shrink:0;">chevron_right</span>
              </div>
            `;
          }).join('')}
        </div>
        ${activeItems.length > SHOW ? `
          <div style="text-align:center;margin-top:8px;">
            <button id="cp-active-see-all-bottom"
              style="background:none;border:none;cursor:pointer;font-size:12px;color:${T.t3};font-family:inherit;padding:4px 8px;transition:color 0.15s;"
              onmouseenter="this.style.color='${T.primary}'"
              onmouseleave="this.style.color='${T.t3}'">
              +${activeItems.length - SHOW} more active request${activeItems.length - SHOW !== 1 ? 's' : ''} — view all history
            </button>
          </div>
        ` : ''}
      </div>
      <style>
        @keyframes cp-active-pulse {
          0%   { box-shadow: 0 0 0 0 ${T.amber}88; }
          70%  { box-shadow: 0 0 0 6px transparent; }
          100% { box-shadow: 0 0 0 0 transparent; }
        }
      </style>
    `;
  }

  // Wire event listeners for the active requests section.
  // Called both after full renderCatalog() and after patchActiveRequests().
  function wireActiveRequests() {
    document.querySelectorAll('[data-active-exec-id]').forEach(el => {
      el.addEventListener('click', () => showExecDetail(el.dataset.activeExecId));
    });
    document.getElementById('cp-active-see-all')?.addEventListener('click', () => showView('history'));
    document.getElementById('cp-active-see-all-bottom')?.addEventListener('click', () => showView('history'));
  }

  // Patch just the active requests section in-place without rebuilding the
  // whole catalog. Called when history finishes loading while catalog is visible.
  function patchActiveRequests() {
    if (currentView !== 'catalog') return;
    const existing = document.getElementById('cp-active-requests');
    if (!existing) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = renderActiveRequestsBannerHTML();
    const newEl = tmp.firstElementChild;
    if (newEl) {
      existing.replaceWith(newEl);
      wireActiveRequests();
    }
  }

  // ─────────────────────────────────────────────────────────
  //  CATALOG VIEW
  // ─────────────────────────────────────────────────────────

  function renderCatalog() {
    const main = document.getElementById('cp-main');
    if (!main || currentView !== 'catalog') return;

    const q        = catalogQuery.toLowerCase();
    const filtered = catalogForms.filter(f =>
      !q || f.label.toLowerCase().includes(q)
         || f.description.toLowerCase().includes(q)
         || f.category.toLowerCase().includes(q)
    );

    // If any form has a category, switch to grouped layout.
    const hasCategories = catalogForms.some(f => f.category);
    let bodyHTML = '';

    if (!dataLoaded) {
      // Skeleton cards while loadData() is in flight
      bodyHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;">
          ${[1,2,3,4].map(() => `
            <div style="background:${T.panel};border:1px solid ${T.border};border-radius:12px;padding:22px;box-shadow:${T.shadow};">
              <div style="width:36px;height:36px;border-radius:8px;background:${T.surface};margin-bottom:14px;animation:cp-pulse 1.4s ease infinite;"></div>
              <div style="height:13px;background:${T.surface};border-radius:4px;width:55%;margin-bottom:10px;animation:cp-pulse 1.4s ease infinite;"></div>
              <div style="height:10px;background:${T.surface};border-radius:4px;width:90%;margin-bottom:5px;animation:cp-pulse 1.4s ease infinite;"></div>
              <div style="height:10px;background:${T.surface};border-radius:4px;width:70%;animation:cp-pulse 1.4s ease infinite;"></div>
            </div>
          `).join('')}
        </div>
        <style>@keyframes cp-pulse { 0%,100%{opacity:1} 50%{opacity:0.5} }</style>
      `;
    } else if (catalogForms.length === 0) {
      bodyHTML = `
        <div style="display:flex;flex-direction:column;align-items:center;padding:80px 20px;text-align:center;">
          <span class="material-icons" style="font-size:44px;color:${T.t4};margin-bottom:14px;">inbox</span>
          <div style="font-size:15px;font-weight:600;color:${T.t2};margin-bottom:6px;">No services available</div>
          <div style="font-size:13px;color:${T.t3};max-width:340px;line-height:1.5;">Your service provider hasn't published any forms yet. Check back soon.</div>
        </div>
      `;
    } else if (filtered.length === 0) {
      bodyHTML = `
        <div style="display:flex;flex-direction:column;align-items:center;padding:60px 20px;text-align:center;">
          <span class="material-icons" style="font-size:40px;color:${T.t4};margin-bottom:12px;">search_off</span>
          <div style="font-size:14px;font-weight:500;color:${T.t2};margin-bottom:4px;">No matches for "${escapeText(catalogQuery)}"</div>
          <div style="font-size:13px;color:${T.t3};">Try a different search term.</div>
        </div>
      `;
    } else if (hasCategories) {
      // Grouped by category — section headers + card grids
      const groups = {};
      const uncategorized = [];
      filtered.forEach(f => {
        if (f.category) {
          if (!groups[f.category]) groups[f.category] = [];
          groups[f.category].push(f);
        } else {
          uncategorized.push(f);
        }
      });

      bodyHTML = Object.entries(groups).map(([cat, forms]) => `
        <div style="margin-bottom:32px;">
          <h2 style="font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1.2px;margin:0 0 14px;">${escapeText(cat)}</h2>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;">
            ${forms.map(f => formCardHTML(f)).join('')}
          </div>
        </div>
      `).join('') + (uncategorized.length ? `
        <div style="margin-bottom:32px;">
          <h2 style="font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1.2px;margin:0 0 14px;">Other</h2>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;">
            ${uncategorized.map(f => formCardHTML(f)).join('')}
          </div>
        </div>
      ` : '');
    } else {
      // Flat grid — no categories
      bodyHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;">
          ${filtered.map(f => formCardHTML(f)).join('')}
        </div>
      `;
    }

    main.innerHTML = `
      <div style="max-width:980px;margin:0 auto;padding:32px 24px 64px;">
        <div style="margin-bottom:24px;">
          <h1 style="font-size:22px;font-weight:700;color:${T.t1};margin:0 0 6px;letter-spacing:-0.3px;">Service Catalog</h1>
          <p style="font-size:14px;color:${T.t2};margin:0;">${escapeText(CFG.catalogSubtitle || 'Choose a service from the catalog below.')}</p>
        </div>

        ${renderActiveRequestsBannerHTML()}

        <div style="position:relative;margin-bottom:28px;max-width:400px;">
          <span class="material-icons" style="position:absolute;left:11px;top:50%;transform:translateY(-50%);font-size:16px;color:${T.t3};pointer-events:none;">search</span>
          <input id="cp-catalog-search" type="text" placeholder="Search services…" value="${escapeAttr(catalogQuery)}" autocomplete="off"
            style="width:100%;background:${T.panel};border:1px solid ${T.border};border-radius:8px;padding:9px 12px 9px 36px;font-size:13px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.15s;"
            onfocus="this.style.borderColor='${T.primary}';this.style.boxShadow='0 0 0 3px ${T.primaryBg}'"
            onblur="this.style.borderColor='${T.border}';this.style.boxShadow='none'">
        </div>

        ${bodyHTML}
      </div>
    `;

    document.getElementById('cp-catalog-search')?.addEventListener('input', function() {
      catalogQuery = this.value;
      renderCatalog();
    });

    wireActiveRequests();

    main.querySelectorAll('[data-form-id]').forEach(el => {
      el.addEventListener('click', () => openForm(el.dataset.formId));
      el.addEventListener('mouseenter', function() {
        this.style.boxShadow   = T.shadowMd;
        this.style.borderColor = T.primaryBdr;
        this.style.transform   = 'translateY(-2px)';
      });
      el.addEventListener('mouseleave', function() {
        this.style.boxShadow   = T.shadow;
        this.style.borderColor = T.border;
        this.style.transform   = 'translateY(0)';
      });
    });

    // Background-load history after data is ready (formWorkflowIds populated).
    // Non-blocking — catalog renders immediately, active requests section
    // patches itself in once the fetch completes.
    if (dataLoaded && formWorkflowIds.size > 0 && !historyCache.loadedAt && !historyCache.loading) {
      loadHistory().then(() => patchActiveRequests()).catch(() => {});
    }
  }

  function formCardHTML(f) {
    return `
      <div data-form-id="${escapeAttr(f.id)}"
        style="background:${T.panel};border:1px solid ${T.border};border-radius:12px;padding:20px;box-shadow:${T.shadow};cursor:pointer;transition:all 0.15s;">
        <div style="width:36px;height:36px;border-radius:8px;background:${T.primaryBg};border:1px solid ${T.primaryBdr};display:flex;align-items:center;justify-content:center;margin-bottom:14px;">
          <span class="material-icons" style="font-size:18px;color:${T.primary};">${escapeText(f.icon || 'description')}</span>
        </div>
        <div style="font-size:15px;font-weight:600;color:${T.t1};margin-bottom:5px;line-height:1.3;">${escapeText(f.label)}</div>
        ${f.description
          ? `<div style="font-size:13px;color:${T.t2};line-height:1.5;margin-bottom:16px;">${escapeText(f.description)}</div>`
          : `<div style="margin-bottom:16px;"></div>`
        }
        <div style="display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;color:${T.primary};">
          Submit request
          <span class="material-icons" style="font-size:14px;">arrow_forward</span>
        </div>
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  FORM SANITIZER
  //  Post-processes a rendered RewstDOM form element to:
  //    1. Strip Rewst markdown/Jinja artifacts from descriptions
  //       (:::warning, :::tip, jinja blocks, \n literals)
  //    2. Disable "No X Found" / error-state options so customers
  //       can't accidentally submit them
  //    3. Watch for option generators loading asynchronously (via
  //       MutationObserver) and re-run the same cleanup
  //
  //  Returns a disconnect function — call it when the form unmounts.
  // ─────────────────────────────────────────────────────────

  function sanitizeFormMarkup(formEl) {

    // ── Jinja / markdown artifact removal ─────────────────────
    // Rewst form descriptions can contain server-side template
    // syntax (:::warning, jinja if blocks, etc.) that isn't evaluated
    // in the App Builder context.  We walk leaf text elements
    // and either hide or clean them.
    function stripTemplateArtifacts(root) {
      root.querySelectorAll('p, li, span, div').forEach(el => {
        // Skip elements that contain interactive children — touching
        // those could break input layouts.
        if (el.querySelector('input, select, textarea, button, a')) return;

        const raw = el.textContent || '';
        const trimmed = raw.trim();

        // Fully hide elements that are ONLY template markers
        // e.g. ":::warning", ":::", ":::tip", "\", "----"
        if (
          /^:::([a-z]*)$/.test(trimmed) ||        // :::warning :::tip :::
          trimmed === '\\' ||                       // stray backslash
          /^-{4,}$/.test(trimmed)                  // ---- separators in descriptions
        ) {
          el.style.display = 'none';
          return;
        }

        // Clean mixed elements: strip Jinja blocks and :::markers from text
        const JINJA_OPEN = '{' + '%';
        if (raw.includes(JINJA_OPEN) || raw.includes(':::')) {
          // Walk text nodes directly — avoids corrupting child element HTML
          const jinjaBlockRe = new RegExp('[{][%][\\s\\S]*?[%][}]', 'g');
          el.childNodes.forEach(node => {
            if (node.nodeType !== Node.TEXT_NODE) return;
            node.textContent = node.textContent
              .replace(jinjaBlockRe, '')            // strip jinja blocks
              .replace(/:::([a-z]*)/g, '')           // strip :::type markers
              .replace(/\\n/g, '\n')                 // unescape literal \n
              .replace(/^\s*\n/, '');                // trim leading blank line
          });

          // If the element is now empty or only whitespace, hide it
          if (!el.textContent.trim()) el.style.display = 'none';
        }

        // Unescape \n literals in plain description text
        if (raw.includes('\\n')) {
          el.childNodes.forEach(node => {
            if (node.nodeType === Node.TEXT_NODE) {
              node.textContent = node.textContent.replace(/\\n/g, '\n');
            }
          });
        }
      });
    }

    // ── Empty / error option disabling ─────────────────────────
    // "No X Found", "Error loading…" options from failed option
    // generators must not be submittable — they'll break the workflow.
    function disableEmptyOptions(root) {
      // Native <select> elements
      root.querySelectorAll('select option').forEach(opt => {
        const text = (opt.textContent || '').trim().toLowerCase();
        const isEmpty =
          (text.startsWith('no ') && (text.includes('found') || text.includes('available'))) ||
          text.startsWith('error') ||
          text.includes('failed to load');

        if (!isEmpty) return;

        opt.disabled = true;

        // If this invalid option is currently selected, clear it back to
        // the placeholder so the form won't silently submit a bad value.
        if (opt.selected && !opt.matches('[value=""]')) {
          opt.selected = false;
          // Trigger change so any bound listeners know the value cleared
          opt.parentElement.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });

      // Custom listbox / combobox items (RewstDOM custom selects)
      root.querySelectorAll('[role="option"], [data-value]').forEach(item => {
        const text = (item.textContent || '').trim().toLowerCase();
        const isEmpty =
          (text.startsWith('no ') && (text.includes('found') || text.includes('available'))) ||
          text.includes('failed to load');

        if (!isEmpty) return;
        item.setAttribute('aria-disabled', 'true');
        item.style.pointerEvents = 'none';
        item.style.opacity = '0.35';
        item.style.cursor  = 'not-allowed';
      });

      // Remove invalid chips that are already pinned in multi-selects
      root.querySelectorAll('[class*="tag"], [class*="chip"], [class*="badge"]').forEach(chip => {
        const text = (chip.textContent || '').trim().toLowerCase();
        if (text.startsWith('no ') && text.includes('found')) {
          // Find and click the chip's remove/close button to deselect it,
          // or hide the chip if there's no remove button.
          const removeBtn = chip.querySelector('button, [class*="close"], [class*="remove"]');
          if (removeBtn) removeBtn.click();
          else chip.style.display = 'none';
        }
      });
    }

    // Run immediately on the already-rendered form
    stripTemplateArtifacts(formEl);
    disableEmptyOptions(formEl);

    // Re-run when option generators load dynamically (they mutate the DOM
    // after the form element resolves).
    const observer = new MutationObserver(() => {
      disableEmptyOptions(formEl);
    });
    observer.observe(formEl, { childList: true, subtree: true });

    // Return a cleanup function
    return () => observer.disconnect();
  }

  // ─────────────────────────────────────────────────────────
  //  FORM VIEW
  // ─────────────────────────────────────────────────────────

  async function openForm(formId) {
    const cf = catalogForms.find(f => f.id === formId);
    if (!cf) return;
    selectedFormId = formId;
    currentView    = 'form';
    updateNavTabs();

    const main = document.getElementById('cp-main');

    main.innerHTML = `
      <!-- Breadcrumb bar -->
      <div style="background:${T.panel};border-bottom:1px solid ${T.border};padding:11px 24px;display:flex;align-items:center;gap:8px;flex-shrink:0;">
        <button id="form-back"
          style="display:flex;align-items:center;gap:4px;background:none;border:none;cursor:pointer;font-size:12px;font-weight:500;color:${T.t2};font-family:inherit;padding:0;transition:color 0.15s;"
          onmouseenter="this.style.color='${T.primary}'"
          onmouseleave="this.style.color='${T.t2}'">
          <span class="material-icons" style="font-size:14px;">arrow_back</span>
          All Services
        </button>
        ${cf.category
          ? `<span style="color:${T.t4};font-size:13px;">›</span>
             <span style="font-size:12px;color:${T.t3};">${escapeText(cf.category)}</span>`
          : ''
        }
        <span style="color:${T.t4};font-size:13px;">›</span>
        <span style="font-size:12px;color:${T.t2};font-weight:500;">${escapeText(cf.label)}</span>
      </div>

      <div style="max-width:720px;margin:0 auto;padding:32px 24px 80px;">
        <!-- Form header -->
        <div style="display:flex;align-items:flex-start;gap:14px;margin-bottom:28px;">
          <div style="width:44px;height:44px;border-radius:10px;background:${T.primaryBg};border:1px solid ${T.primaryBdr};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
            <span class="material-icons" style="font-size:22px;color:${T.primary};">${escapeText(cf.icon || 'description')}</span>
          </div>
          <div style="min-width:0;">
            <h1 style="font-size:20px;font-weight:700;color:${T.t1};margin:0 0 5px;letter-spacing:-0.2px;">${escapeText(cf.label)}</h1>
            ${cf.description
              ? `<p style="font-size:14px;color:${T.t2};margin:0;line-height:1.5;">${escapeText(cf.description)}</p>`
              : ''
            }
          </div>
        </div>

        <!-- Form card -->
        <div style="background:${T.panel};border:1px solid ${T.border};border-radius:12px;box-shadow:${T.shadow};overflow:hidden;">
          <div id="cp-form-mount" style="padding:28px 28px 4px;">
            <div style="display:flex;align-items:center;gap:8px;color:${T.t3};font-size:13px;padding:8px 0 24px;">
              <span class="material-icons" style="font-size:16px;animation:cp-spin 1s linear infinite;">refresh</span>
              Loading form…
            </div>
          </div>
          <div id="cp-form-actions" style="padding:14px 28px;border-top:1px solid ${T.border};display:flex;justify-content:flex-end;align-items:center;gap:8px;background:${T.surface};">
            <button id="btn-clear"
              style="padding:8px 16px;border:1px solid ${T.border};border-radius:7px;background:${T.panel};color:${T.t2};font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;transition:all 0.15s;"
              onmouseenter="this.style.borderColor='${T.t3}';this.style.color='${T.t1}'"
              onmouseleave="this.style.borderColor='${T.border}';this.style.color='${T.t2}'">
              Clear
            </button>
            <button id="btn-submit"
              style="padding:8px 22px;border:none;border-radius:7px;background:${T.primary};color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;box-shadow:0 2px 8px ${T.primaryBg};transition:opacity 0.15s;"
              onmouseenter="this.style.opacity='0.88'"
              onmouseleave="this.style.opacity='1'">
              Submit Request
            </button>
          </div>
        </div>
      </div>
    `;

    // Holds the sanitizer's MutationObserver disconnect fn
    let disconnectSanitizer = null;

    document.getElementById('form-back')?.addEventListener('click', () => {
      disconnectSanitizer?.();
      currentView    = 'catalog';
      selectedFormId = null;
      updateNavTabs();
      renderCatalog();
    });

    // If the form schema is readable (non-stub), render inline via RewstDOM.createForm.
    // MSP-level forms aren't accessible via the customer's GraphQL session, so for those
    // we fall back to an iframe pointing to the Rewst hosted form URL — same submission
    // experience, just hosted by Rewst rather than rendered inline.
    const isStub = cf._formObj?._stub === true;

    if (!isStub) {
      try {
        const formEl = await RewstDOM.createForm(cf.id, {
          triggerId:     cf._triggerId,
          trackWorkflow: false,
          onSubmit: () => {
            showFormSuccess(cf);
            showToast('✅', 'Request submitted', cf.label);
            historyCache = { ...historyCache, loadedAt: 0 };
          },
          onError: (err) => {
            showToast('❌', 'Submission failed', err?.message || 'Please try again.');
          },
        });

        const mount = document.getElementById('cp-form-mount');
        if (mount) {
          mount.innerHTML = '';
          mount.appendChild(formEl);
        }

        disconnectSanitizer = sanitizeFormMarkup(formEl);

        document.getElementById('btn-submit')?.addEventListener('click', () => {
          const innerBtn = formEl.querySelector('button[type="submit"]');
          if (innerBtn) innerBtn.click();
          else formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        });

        document.getElementById('btn-clear')?.addEventListener('click', () => {
          formEl.querySelectorAll('input:not([type=checkbox])').forEach(i => { i.value = ''; });
          formEl.querySelectorAll('textarea').forEach(i => { i.value = ''; });
          formEl.querySelectorAll('select').forEach(s => { s.selectedIndex = 0; });
          formEl.querySelectorAll('input[type=checkbox]').forEach(i => { i.checked = false; });
          document.getElementById('cp-main')?.scrollTo({ top: 0, behavior: 'smooth' });
        });

        return; // inline render succeeded — done
      } catch (err) {
        console.warn('[CustomerPortal] createForm failed, falling back to iframe:', err.message);
        // fall through to iframe
      }
    }

    // Iframe fallback — used for MSP-level forms or when createForm fails.
    // Rewst's own hosted form URL handles authentication and submission.
    const formUrl = rewst._buildFormLink ? rewst._buildFormLink(cf.id) : `https://app.rewst.io/form/${cf.id}`;
    const mount   = document.getElementById('cp-form-mount');
    const actions = document.getElementById('cp-form-actions');
    if (actions) actions.style.display = 'none'; // iframe has its own submit button

    if (mount) {
      mount.style.padding = '0';
      mount.innerHTML = `
        <iframe
          src="${formUrl}"
          style="width:100%;min-height:520px;border:none;border-radius:12px;display:block;"
          allow="clipboard-write"
          title="${escapeText(cf.label)}">
        </iframe>
      `;
    }
  }

  // Replace the form with a clear confirmation card after successful submission.
  // Gives the user unambiguous feedback and two clear next actions.
  function showFormSuccess(cf) {
    const mount   = document.getElementById('cp-form-mount');
    const actions = document.getElementById('cp-form-actions');
    if (!mount) return;
    if (actions) actions.style.display = 'none';

    const nowStr = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

    mount.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;text-align:center;padding:36px 24px 40px;">
        <div style="width:60px;height:60px;border-radius:50%;background:${T.greenBg};border:2px solid ${T.greenBdr};display:flex;align-items:center;justify-content:center;margin-bottom:18px;">
          <span class="material-icons" style="font-size:28px;color:${T.green};">check</span>
        </div>
        <div style="font-size:19px;font-weight:700;color:${T.t1};margin-bottom:6px;letter-spacing:-0.2px;">Request submitted</div>
        <div style="font-size:13px;color:${T.t2};margin-bottom:4px;">${escapeText(cf.label)}</div>
        <div style="font-size:12px;color:${T.t3};margin-bottom:26px;">${nowStr}</div>
        <p style="font-size:13px;color:${T.t2};line-height:1.6;max-width:380px;margin:0 0 24px;">
          Your request has been received and is being processed.
          Check <strong style="color:${T.t1};">Request History</strong> to track its status.
        </p>
        <div style="display:flex;gap:8px;">
          <button id="success-another"
            style="padding:8px 18px;border:1px solid ${T.border};border-radius:7px;background:${T.panel};color:${T.t1};font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;">
            Submit another
          </button>
          <button id="success-history"
            style="padding:8px 20px;border:none;border-radius:7px;background:${T.primary};color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;">
            View Request History
          </button>
        </div>
      </div>
    `;

    document.getElementById('success-another')?.addEventListener('click', () => { disconnectSanitizer?.(); openForm(cf.id); });
    document.getElementById('success-history')?.addEventListener('click', () => { disconnectSanitizer?.(); showView('history'); });
  }

  // ─────────────────────────────────────────────────────────
  //  HISTORY VIEW
  // ─────────────────────────────────────────────────────────

  function renderHistoryContent() {
    const main = document.getElementById('cp-main');
    if (!main || currentView !== 'history') return;

    const items = historyCache.items;
    const counts = items.reduce((acc, it) => {
      const si = statusInfo(it.status);
      if (si.label === 'Completed')  acc.completed++;
      else if (si.label === 'Failed') acc.failed++;
      else acc.inProgress++;
      return acc;
    }, { completed: 0, failed: 0, inProgress: 0 });

    main.innerHTML = `
      <div style="max-width:800px;margin:0 auto;padding:32px 24px 64px;">
        <div style="display:flex;align-items:flex-start;gap:14px;margin-bottom:22px;flex-wrap:wrap;">
          <div style="flex:1;min-width:0;">
            <h1 style="font-size:22px;font-weight:700;color:${T.t1};margin:0 0 5px;letter-spacing:-0.3px;">Request History</h1>
            <p style="font-size:13px;color:${T.t3};margin:0;">Last ${HISTORY_DAYS} days · all requests for your organization</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${items.length ? `
              <div style="display:flex;align-items:center;gap:10px;font-size:12px;">
                <span style="display:flex;align-items:center;gap:4px;color:${T.green};font-weight:600;">
                  <span style="width:7px;height:7px;border-radius:50%;background:${T.green};display:inline-block;"></span>
                  ${counts.completed}
                </span>
                ${counts.inProgress ? `<span style="display:flex;align-items:center;gap:4px;color:${T.amber};font-weight:600;"><span style="width:7px;height:7px;border-radius:50%;background:${T.amber};display:inline-block;"></span>${counts.inProgress}</span>` : ''}
                ${counts.failed ? `<span style="display:flex;align-items:center;gap:4px;color:${T.red};font-weight:600;"><span style="width:7px;height:7px;border-radius:50%;background:${T.red};display:inline-block;"></span>${counts.failed}</span>` : ''}
              </div>
            ` : ''}
            <button id="history-refresh"
              style="display:flex;align-items:center;gap:5px;padding:7px 12px;border:1px solid ${T.border};border-radius:7px;background:${T.panel};color:${T.t2};font-size:12px;font-weight:500;cursor:pointer;font-family:inherit;transition:all 0.15s;"
              onmouseenter="this.style.borderColor='${T.primaryBdr}';this.style.color='${T.primary}'"
              onmouseleave="this.style.borderColor='${T.border}';this.style.color='${T.t2}'">
              <span class="material-icons" style="font-size:14px;">refresh</span>
              Refresh
            </button>
          </div>
        </div>

        <div id="cp-history-body">
          ${renderHistoryBodyHTML()}
        </div>
      </div>
    `;

    document.getElementById('history-refresh')?.addEventListener('click', () => {
      loadHistory({ force: true });
    });

    bindHistoryRowClicks();
  }

  // Renders just the list body — called both from renderHistoryContent()
  // and from loadHistory() to update only the body without rebuilding the
  // header/stats bar (preserving scroll position).
  function renderHistoryBody() {
    const body = document.getElementById('cp-history-body');
    if (!body) {
      // Full re-render if the body element isn't in the DOM yet
      if (currentView === 'history') renderHistoryContent();
      return;
    }
    body.innerHTML = renderHistoryBodyHTML();
    bindHistoryRowClicks();
  }

  function renderHistoryBodyHTML() {
    const cache = historyCache;
    const items = cache.items;

    if (cache.loading && !items.length) {
      return `<div style="display:flex;align-items:center;gap:8px;color:${T.t3};font-size:13px;padding:20px 0;">
        <span class="material-icons" style="font-size:16px;animation:cp-spin 1s linear infinite;">refresh</span>
        Loading request history…
      </div>`;
    }
    if (cache.error && !items.length) {
      return `<div style="padding:20px 0;font-size:13px;color:${T.red};">
        Couldn't load history: ${escapeText(cache.error)}
      </div>`;
    }
    if (!items.length) {
      return `<div style="display:flex;flex-direction:column;align-items:center;padding:70px 20px;text-align:center;">
        <span class="material-icons" style="font-size:44px;color:${T.t4};margin-bottom:14px;">history</span>
        <div style="font-size:15px;font-weight:600;color:${T.t2};margin-bottom:6px;">No requests in the last ${HISTORY_DAYS} days</div>
        <div style="font-size:13px;color:${T.t3};max-width:360px;line-height:1.5;">
          When your team submits service requests, they'll appear here with status and details.
        </div>
      </div>`;
    }

    return items.map(it => {
      const wfId    = it.workflow?.id;
      const cfId    = workflowToFormId.get(wfId) || '';
      const cf      = cfId ? catalogForms.find(f => f.id === cfId) : null;
      const fname   = escapeText(cf?.label || it.workflow?.name || 'Request');
      const cat     = cf?.category ? escapeText(cf.category) : '';
      const created = parseTimestamp(it.createdAt);
      const when    = created ? timeAgo(created) : '';
      const whenAbs = created ? created.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
      const si      = statusInfo(it.status);

      let submitter = '';
      if (it._enrichedUser) {
        const u = it._enrichedUser;
        const n = u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : (u.username || u.email || '');
        if (n) submitter = `· by ${escapeText(n)}`;
      }

      return `
        <div data-exec-id="${escapeAttr(it.id)}"
          style="display:flex;align-items:center;gap:14px;padding:14px 16px;background:${T.panel};border:1px solid ${T.border};border-radius:10px;margin-bottom:8px;cursor:pointer;transition:all 0.15s;box-shadow:${T.shadow};">
          <div style="width:8px;height:8px;border-radius:50%;background:${si.color};flex-shrink:0;" title="${escapeAttr(si.label)}"></div>
          <div style="flex:1;min-width:0;">
            <div style="font-size:14px;font-weight:600;color:${T.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:3px;">${fname}</div>
            <div style="font-size:12px;color:${T.t3};display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              ${cat ? `<span>${cat}</span><span style="color:${T.t4};">·</span>` : ''}
              <span title="${escapeAttr(whenAbs)}">${when}</span>
              <span data-user-eid="${escapeAttr(it.id)}" style="color:${T.t3};">${submitter}</span>
            </div>
          </div>
          <span style="font-size:11px;font-weight:600;padding:3px 10px;border-radius:10px;background:${si.bg};color:${si.color};white-space:nowrap;flex-shrink:0;">${si.label}</span>
          <span class="material-icons" style="font-size:16px;color:${T.t4};flex-shrink:0;">chevron_right</span>
        </div>
      `;
    }).join('');
  }

  function bindHistoryRowClicks() {
    const main = document.getElementById('cp-main');
    if (!main) return;
    main.querySelectorAll('[data-exec-id]').forEach(el => {
      el.addEventListener('click', () => showExecDetail(el.dataset.execId));
      el.addEventListener('mouseenter', function() {
        this.style.borderColor = T.primaryBdr;
        this.style.boxShadow   = T.shadowMd;
      });
      el.addEventListener('mouseleave', function() {
        this.style.borderColor = T.border;
        this.style.boxShadow   = T.shadow;
      });
    });
  }

  // ─────────────────────────────────────────────────────────
  //  EXECUTION DETAIL
  // ─────────────────────────────────────────────────────────

  async function showExecDetail(execId) {
    if (!execId) return;
    selectedExecId = execId;
    currentView    = 'exec-detail';
    updateNavTabs();

    const cachedItem = historyCache.items.find(it => it.id === execId);
    renderExecDetail({ loading: true, cached: cachedItem });

    try {
      const detail = await rewst.getExecutionStatus(execId, true, true, rewst.getOrgId());
      if (selectedExecId !== execId) return;  // user navigated away mid-fetch
      renderExecDetail({ loading: false, detail, cached: cachedItem });
    } catch (err) {
      if (selectedExecId !== execId) return;
      console.error('[CustomerPortal] getExecutionStatus failed:', err);
      renderExecDetail({ loading: false, error: err.message, cached: cachedItem });
    }
  }

  function renderExecDetail({ loading, detail, error, cached }) {
    const main = document.getElementById('cp-main');
    if (!main) return;

    // Resolve display values from full detail (richer) or cached item (instant).
    const wfId      = detail?.execution?.workflow?.id || cached?.workflow?.id;
    const cfId      = workflowToFormId.get(wfId) || '';
    const cf        = cfId ? catalogForms.find(f => f.id === cfId) : null;
    const fname     = escapeText(cf?.label || detail?.execution?.workflow?.name || cached?.workflow?.name || 'Request');
    const rawStatus = detail?.execution?.status || cached?.status || '';
    const si        = statusInfo(rawStatus);

    const createdAt  = parseTimestamp(detail?.execution?.createdAt || cached?.createdAt);
    const updatedAt  = parseTimestamp(detail?.execution?.updatedAt || cached?.updatedAt);
    const when       = createdAt ? timeAgo(createdAt) : '';
    const whenAbs    = createdAt ? createdAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    const durationMs = createdAt && updatedAt ? Math.max(0, updatedAt.getTime() - createdAt.getTime()) : 0;
    const durationLbl = durationMs >= 1000 ? formatDuration(durationMs) : '';

    const u        = detail?.triggerInfo?.user || cached?._enrichedUser;
    const userName = u
      ? (u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : (u.username || u.email || ''))
      : '';

    // Split raw inputs into "form fields" (matching form schema) vs "system context"
    // (everything else passed by Rewst — org_id, org_name, etc.).
    const rawInput   = detail?.input || detail?.triggerInfo?.submittedInputs || null;
    const fieldLabels = new Map();
    const fieldOrder  = new Map();
    if (cf?._formObj?.fields) {
      cf._formObj.fields.forEach((f, idx) => {
        const name = f.schema?.name;
        if (!name) return;
        fieldLabels.set(name, f.schema?.label || name);
        fieldOrder.set(name, idx);
      });
    }

    let formInputs = null, contextInputs = null;
    if (rawInput && typeof rawInput === 'object') {
      const entries        = Object.entries(rawInput);
      let formEntries    = entries.filter(([k]) => fieldLabels.has(k));
      const contextEntries = entries.filter(([k]) => !fieldLabels.has(k));
      formEntries.sort((a, b) => (fieldOrder.get(a[0]) ?? 0) - (fieldOrder.get(b[0]) ?? 0));
      if (formEntries.length)    formInputs    = Object.fromEntries(formEntries);
      if (contextEntries.length) contextInputs = Object.fromEntries(contextEntries);
      // Edge case: no form schema loaded → show everything under "Request Details"
      if (!formInputs && !fieldLabels.size && contextInputs) {
        formInputs    = contextInputs;
        contextInputs = null;
      }
    }

    // Workflow output — what the automation produced (e.g., results, confirmations).
    let workflowOutput = detail?.output;
    if (!workflowOutput || (typeof workflowOutput === 'object' && !Object.keys(workflowOutput).length)) {
      const co = detail?.execution?.conductor?.output;
      workflowOutput = (co && typeof co === 'object' && Object.keys(co).length) ? co : null;
    }

    const errors = Array.isArray(detail?.errors) ? detail.errors : [];

    main.innerHTML = `
      <div style="max-width:720px;margin:0 auto;padding:32px 24px 64px;">
        <!-- Back to history -->
        <button id="detail-back"
          style="display:flex;align-items:center;gap:5px;background:none;border:none;cursor:pointer;font-size:13px;font-weight:500;color:${T.t2};font-family:inherit;padding:0;margin-bottom:20px;transition:color 0.15s;"
          onmouseenter="this.style.color='${T.primary}'"
          onmouseleave="this.style.color='${T.t2}'">
          <span class="material-icons" style="font-size:16px;">arrow_back</span>
          Request History
        </button>

        <!-- Status header card -->
        <div style="background:${T.panel};border:1px solid ${T.border};border-radius:12px;padding:20px 22px;box-shadow:${T.shadow};margin-bottom:20px;">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;">
            <div style="min-width:0;flex:1;">
              <div style="font-size:19px;font-weight:700;color:${T.t1};margin-bottom:5px;letter-spacing:-0.2px;">${fname}</div>
              <div style="display:flex;align-items:center;gap:10px;font-size:12px;color:${T.t3};flex-wrap:wrap;">
                ${createdAt ? `<span title="${escapeAttr(whenAbs)}">Submitted ${when}</span>` : ''}
                ${whenAbs   ? `<span style="color:${T.t4};">·</span><span>${escapeText(whenAbs)}</span>` : ''}
                ${durationLbl ? `<span style="color:${T.t4};">·</span><span>${escapeText(durationLbl)}</span>` : ''}
                ${userName  ? `<span style="color:${T.t4};">·</span><span>by ${escapeText(userName)}</span>` : ''}
              </div>
            </div>
            <span style="font-size:12px;font-weight:600;padding:4px 12px;border-radius:10px;background:${si.bg};color:${si.color};flex-shrink:0;">${si.label}</span>
          </div>
        </div>

        ${loading ? `
          <div style="display:flex;align-items:center;gap:8px;color:${T.t3};font-size:13px;padding:16px 0;">
            <span class="material-icons" style="font-size:16px;animation:cp-spin 1s linear infinite;">refresh</span>
            Loading details…
          </div>
        ` : ''}

        ${error ? `
          <div style="background:${T.redBg};border:1px solid ${T.redBdr};border-radius:8px;padding:12px 14px;margin-bottom:16px;font-size:13px;color:${T.red};">
            Couldn't load full details: ${escapeText(error)}
          </div>
        ` : ''}

        ${errors.length ? `
          <div style="margin-bottom:20px;">
            <div style="font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Errors</div>
            ${errors.map(e => `
              <div style="background:${T.redBg};border:1px solid ${T.redBdr};border-left:3px solid ${T.red};border-radius:6px;padding:10px 12px;margin-bottom:6px;font-size:12px;color:${T.red};font-family:'SF Mono',Menlo,monospace;white-space:pre-wrap;word-break:break-word;">
                ${escapeText(typeof e === 'string' ? e : (e?.message || JSON.stringify(e)))}
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${!loading && formInputs ? renderKVSection('Request Details', formInputs, fieldLabels) : ''}
        ${!loading && workflowOutput ? renderKVSection('Result', workflowOutput) : ''}
        ${!loading && contextInputs ? renderKVSection('System Info', contextInputs, null, { collapsible: true }) : ''}

        ${!loading && !formInputs && !workflowOutput && !errors.length && !error ? `
          <div style="font-size:13px;color:${T.t3};padding:12px 0;">No details available for this request.</div>
        ` : ''}
      </div>
    `;

    document.getElementById('detail-back')?.addEventListener('click', () => {
      selectedExecId = null;
      currentView    = 'history';
      updateNavTabs();
      renderHistoryContent();
    });
  }

  // Render a labeled key/value section in execution detail.
  // labelMap: Map<key, label> for translating machine names to form field labels.
  // opts.collapsible: wrap in a <details> element (used for system context).
  function renderKVSection(heading, obj, labelMap, opts = {}) {
    if (!obj || typeof obj !== 'object') return '';
    const entries = Object.entries(obj);
    if (!entries.length) return '';

    const rowsHTML = entries.map(([k, v], idx) => {
      const label = labelMap?.get(k) || humanizeKey(k);
      return `
        <div style="display:flex;align-items:flex-start;gap:14px;padding:10px 14px;${idx > 0 ? `border-top:1px solid ${T.bsub};` : ''}">
          <div style="font-size:12px;color:${T.t3};min-width:150px;max-width:200px;flex-shrink:0;word-break:break-word;">${escapeText(label)}</div>
          <div style="flex:1;font-size:13px;color:${T.t1};word-break:break-word;">${renderValueHTML(v)}</div>
        </div>
      `;
    }).join('');

    const tableHTML = `<div style="background:${T.panel};border:1px solid ${T.border};border-radius:8px;overflow:hidden;">${rowsHTML}</div>`;

    if (opts.collapsible) {
      return `
        <details style="margin-bottom:20px;">
          <summary style="cursor:pointer;list-style:none;margin-bottom:8px;user-select:none;">
            <div style="display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1px;">
              <span class="material-icons" style="font-size:14px;">expand_more</span>
              ${escapeText(heading)}
              <span style="font-weight:400;text-transform:none;letter-spacing:0;color:${T.t4};">(${entries.length} · click to expand)</span>
            </div>
          </summary>
          ${tableHTML}
        </details>
      `;
    }

    return `
      <div style="margin-bottom:20px;">
        <div style="font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">${escapeText(heading)}</div>
        ${tableHTML}
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  //
  //  Sequence:
  //    1. buildLoadingShell()  — immediate spinner (config fetch is async)
  //    2. loadConfig()         — reads customer_portal_config org variable
  //    3. buildShell()         — shell with default theme (branding applied after)
  //    4. showSetupWizard()    — if no config, run 2-step setup (awaited)
  //                              wizard sets CFG + T and rebuilds shell on save
  //    5. renderCatalog()      — show skeleton cards while data loads
  //    6. loadData()           — getAllForms + trigger resolution → renderCatalog()
  // ─────────────────────────────────────────────────────────
  buildLoadingShell();

  // Read stored theme preference — default dark, only light if explicitly set.
  isDark = localStorage.getItem('customer-portal-theme') !== 'light';

  CFG = await loadConfig();
  T   = buildTheme(CFG?.primaryColor, isDark);

  buildShell();

  if (!CFG || !Array.isArray(CFG.forms) || CFG.forms.length === 0) {
    // No config exists — launch setup wizard.
    // Wizard sets CFG + T and calls buildShell() on completion.
    await showSetupWizard();
  }

  currentView = 'catalog';
  renderCatalog();   // skeleton state (dataLoaded = false)

  try {
    await loadData(); // ends with renderCatalog() with real content
  } catch (err) {
    console.error('[CustomerPortal] loadData failed:', err);
    const main = document.getElementById('cp-main');
    if (main) {
      main.innerHTML = `<div style="padding:40px 24px;font-size:13px;color:${T.red};">
        Failed to load services: ${escapeText(err.message || 'Unknown error')}
      </div>`;
    }
  }

}); // end registerPage('customer-portal')
