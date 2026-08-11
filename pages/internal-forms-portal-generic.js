// ============================================================
// INTERNAL FORMS PORTAL — GENERIC / WHITE-LABEL TEMPLATE
//
// This is a de-branded copy of pages/internal-form-portal.js (the original,
// client-specific build) meant to be the reusable starting point for the
// NEXT client's internal form portal. No client name is hardcoded anywhere
// in this file. To stand this app up for a new client, you only need to
// touch the "BRANDING / TAG PREFIX" block a bit further down — everything
// else works unchanged. See CLAUDE.md's "Internal Forms Portal — Generic/
// White-Label Template" section for the full setup checklist and every
// gotcha discovered while building the original (Jinja quirks, option-
// generator timing, MULTISELECT parity, etc. — all of it still applies
// here since this is the same createForm() engine).
//
// Cloned from the MSP Client Portal (pages/msp-portal.js), which itself was
// cloned from the Client Portal (pages/portal.js). Multi-tenant:
// pick a client org, then submit any form scoped to that org.
//
// Changes vs. the MSP Client Portal, per customer request:
//   1. Grouping removed — no more Onboard/Offboard/Groups sidebar sections
//      or dashboard tiles. Every org just gets one flat list of its forms.
//   2. Search box added, scoped to the selected org (formsForOrg()), so you
//      can find a form by name/description without hunting through a list.
//   3. Fixed a bug carried over from msp-portal.js: the old dashboard wired
//      its `[data-form-id]` click listeners inside a DIFFERENT render
//      function than the one that created those elements, so clicking a
//      form card did nothing. Listeners are now wired in the same function
//      that builds the rows (see renderFormListRows below), matching the
//      proven working pattern in pages/portal.js's renderFormList().
//   4. Tile/card grid replaced with a single-column list layout.
//
// Hidden/conditional fields and Rewst form customization (field order,
// conditions, defaults) are handled entirely inside RewstDOM.createForm()
// in src/rewst-dom-builder.js via evaluateFieldConditions/updateFieldVisibility
// — this page doesn't reimplement any of that, it just needs to actually
// call createForm(), which is what the click-handler fix above restores.
//
// Data flow (unchanged from msp-portal.js):
//   getManagedOrganizations()        → list of client sub-orgs
//   getAllForms()                    → all forms on the parent org
//   _getTriggerInfo(triggerId)       → resolves workflowId per trigger
//   getWorkflowTriggers(workflowId)  → full trigger w/ orgInstances
//   RewstDOM.createForm(formId, ...) → rendered form (option workflows
//                                       use the current rewst.orgId)
//
// rewst.orgId is mutated to the selected sub-org so all API calls, form
// loads, and workflow executions run in that org's context.
// ============================================================

registerPage('internal-forms-portal-generic', async function (container) {

  // ─────────────────────────────────────────────────────────
  //  THEME TOKENS
  // ─────────────────────────────────────────────────────────
  const C = {
    page:    '#0a0d14',
    panel:   '#0e1220',
    card:    '#121827',
    hover:   '#171f30',
    surface: '#1c2538',
    input:   '#0c1220',
    border:  '#1e2b3e',
    bsub:    '#121d2e',

    t1: '#dce8f8',
    t2: '#8096b4',
    t3: '#3e526a',
    t4: '#243044',

    // Accent — same indigo/violet used by the MSP portal.
    accent:     '#6366f1',
    accentBg:   'rgba(99,102,241,0.12)',
    accentBdr:  'rgba(99,102,241,0.30)',
    accentHover:'rgba(99,102,241,0.20)',

    // Status
    green:  '#34d399',
    greenBg:'rgba(52,211,153,0.10)',
    red:    '#f87171',
    redBg:  'rgba(248,113,113,0.10)',
    amber:  '#fbbf24',
    amberBg:'rgba(251,191,36,0.10)',
  };

  // ─────────────────────────────────────────────────────────
  //  STATE
  // ─────────────────────────────────────────────────────────
  const parentOrg      = { id: rewst.getOrgId(), name: rewst._currentOrgName || 'Internal Form Portal' };
  let managedOrgs      = [];
  let allForms         = [];
  const formOrgTrigger = new Map();   // formId → Map<orgId, triggerId>
  const formWorkflowIds = new Set();
  const workflowToForm  = new Map();

  let selectedOrgId    = null;
  let currentFormId    = null;
  let orgSearchQuery   = '';

  // Real-time execution tracker: array of { id, formName, orgName, status, startedAt, pollTimer }
  const liveExecs = [];

  // ─────────────────────────────────────────────────────────
  //  UTILITIES
  // ─────────────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  function initials(name) {
    if (!name) return '?';
    const p = name.trim().split(/\s+/);
    return (p[0][0] + (p[1]?.[0] || '')).toUpperCase();
  }

  function orgGradient(name) {
    const palette = [
      ['#6366f1','#8b5cf6'],['#06b6d4','#6366f1'],['#10b981','#06b6d4'],
      ['#f59e0b','#ef4444'],['#ec4899','#8b5cf6'],['#14b8a6','#6366f1'],
      ['#f97316','#ef4444'],['#84cc16','#10b981'],['#a78bfa','#6366f1'],
    ];
    let h = 0;
    for (const c of (name || '')) h = ((h * 31) + c.charCodeAt(0)) | 0;
    const [c1, c2] = palette[Math.abs(h) % palette.length];
    return `linear-gradient(135deg,${c1},${c2})`;
  }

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

  function timeAgo(v) {
    const d = parseTimestamp(v);
    if (!d) return '';
    const s = (Date.now() - d.getTime()) / 1000;
    if (s < 45)  return 'just now';
    if (s < 90)  return '1m ago';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function statusInfo(status) {
    const s = (status || '').toLowerCase();
    if (s === 'succeeded' || s === 'success' || s === 'completed')
      return { label: 'Succeeded', color: C.green, bg: C.greenBg, icon: 'check_circle' };
    if (s === 'failed' || s === 'error')
      return { label: 'Failed', color: C.red, bg: C.redBg, icon: 'error' };
    if (s === 'running' || s === 'in_progress')
      return { label: 'Running', color: C.accent, bg: C.accentBg, icon: 'pending' };
    if (s === 'cancelled' || s === 'canceled')
      return { label: 'Cancelled', color: C.t3, bg: C.surface, icon: 'cancel' };
    return { label: s ? s[0].toUpperCase() + s.slice(1) : 'Pending', color: C.amber, bg: C.amberBg, icon: 'hourglass_empty' };
  }

  function isTerminal(status) {
    const s = (status || '').toLowerCase();
    return s === 'succeeded' || s === 'success' || s === 'completed'
        || s === 'failed' || s === 'error'
        || s === 'cancelled' || s === 'canceled';
  }

  // ─────────────────────────────────────────────────────────
  //  BRANDING / TAG PREFIX — the ONE thing to change per deployment
  //
  // This is the de-branded, reusable version of Internal Form Portal — no
  // client name is hardcoded anywhere in this file. The stage tags below
  // (Prod/UAT/Dev) are real Rewst tag names matched against each form's
  // `tags` array, so whatever prefix you pick here MUST exactly match the
  // tags you actually apply to forms in Rewst — this is a live data
  // dependency, not just display text. To stand this app up for a new
  // client: change TAG_PREFIX to that client's naming convention (or drop
  // the prefix entirely and just use 'In Prod'/'In UAT'/'In Dev' if the
  // client only ever has one internal form portal), then apply matching
  // tags to forms in Rewst. Everything else in this file works unchanged.
  // ─────────────────────────────────────────────────────────
  const TAG_PREFIX = 'Internal Forms Portal';

  // ─────────────────────────────────────────────────────────
  //  TAG-BASED GROUPING / HIDING
  //
  // Rewst tags on the Form object itself (not the workflow) drive two
  // things per customer request:
  //   1. The catalog groups forms into Production / UAT / Dev sections
  //      based on which of the three "<TAG_PREFIX> - In X" tags a form
  //      carries. A form with NONE of the three stays hidden entirely —
  //      this is the "hide specific forms" mechanism the customer asked
  //      for, achieved for free by just not applying one of the stage tags
  //      rather than needing a separate hide flag/setting.
  //   2. Anything tagged "Customer Facing" is hidden from this portal
  //      outright, regardless of stage tag — this portal is for internal
  //      staff only. "Internal Only" is the implicit counterpart tag and
  //      needs no separate handling: excluding Customer Facing forms
  //      already scopes the portal correctly.
  //
  // formTagsSupported (set in loadData) tracks whether the Forms query
  // could actually fetch tags — see fetchAllFormsWithTags below for why
  // that's not guaranteed and what happens if it fails.
  // ─────────────────────────────────────────────────────────
  const TAG_STAGE_PROD = `${TAG_PREFIX} - In Prod`;
  const TAG_STAGE_UAT  = `${TAG_PREFIX} - In UAT`;
  const TAG_STAGE_DEV  = `${TAG_PREFIX} - In Dev`;
  const TAG_CUSTOMER_FACING = 'Customer Facing';
  const STAGE_GROUPS = [
    { key: 'prod', label: 'Production', tag: TAG_STAGE_PROD },
    { key: 'uat',  label: 'UAT',        tag: TAG_STAGE_UAT },
    { key: 'dev',  label: 'Dev',        tag: TAG_STAGE_DEV },
  ];
  let formTagsSupported = true;

  function formTagNames(form) {
    return (form.tags || []).map(t => t?.name).filter(Boolean);
  }
  function isCustomerFacing(form) {
    return formTagNames(form).includes(TAG_CUSTOMER_FACING);
  }

  // ─────────────────────────────────────────────────────────
  //  ORG PICKER TAG FILTER (opt-in, off by default)
  //
  // Reported live: the org picker at the top of this portal lists every
  // managed org, when it should only list orgs carrying a specific tag.
  // The exact tag name wasn't available yet at the time of this fix (still
  // being sourced from the customer) — rather than guess, this is wired up
  // as a single named constant that defaults to "no filtering" (current,
  // unchanged behavior) so turning the filter on later is a one-line edit
  // instead of new code. Mirrors the Form-tags pattern above: a *WithTags
  // fetch that doesn't swallow its own errors, a caller-side try/fallback,
  // and an orgTagsSupported flag so an unsupported/misnamed GraphQL field
  // degrades to "show everything" instead of breaking the picker.
  //
  // TO ACTIVATE: set ORG_PICKER_REQUIRED_TAG to the real tag name for this
  // client, e.g. `${TAG_PREFIX} - Portal Access`.
  // ─────────────────────────────────────────────────────────
  const ORG_PICKER_REQUIRED_TAG = ''; // '' = disabled, show every managed org (current behavior)
  let orgTagsSupported = true;

  function orgTagNames(org) {
    return (org.tags || []).map(t => t?.name).filter(Boolean);
  }

  // Applies ORG_PICKER_REQUIRED_TAG to a managed-org list. No-op (returns
  // the list unchanged) whenever the filter is disabled OR the tags query
  // wasn't supported — both cases preserve today's "show everything"
  // behavior rather than risking an empty picker from a misconfigured tag
  // name or an unsupported schema field.
  function filterOrgsByRequiredTag(orgs) {
    if (!ORG_PICKER_REQUIRED_TAG || !orgTagsSupported) return orgs;
    return orgs.filter(org => orgTagNames(org).includes(ORG_PICKER_REQUIRED_TAG));
  }

  // Forms scoped to a given org — the single source of truth for "what can
  // this client submit." Excludes Customer Facing forms regardless of tag
  // support state (if tags failed to load, every form.tags is [] so this
  // is a no-op, matching the old flat-list behavior). Search (in
  // renderFormListRows) filters this same list by name/description; when
  // formTagsSupported is true, groupedFormsForOrg further buckets it by
  // stage tag for display.
  function formsForOrg(orgId) {
    if (!orgId) return [];
    let list = allForms;
    if (formOrgTrigger.size > 0) {
      list = list.filter(f => {
        const m = formOrgTrigger.get(f.id);
        return m && m.has(orgId);
      });
    }
    return list.filter(f => !isCustomerFacing(f));
  }

  // Buckets formsForOrg() into the three stage groups. A form with more
  // than one stage tag (shouldn't normally happen, but not enforced by
  // Rewst) appears in each group it's tagged for rather than erroring.
  // A form with none of the three stage tags appears in zero groups —
  // this is the intended "hide until tagged" behavior.
  function groupedFormsForOrg(orgId) {
    const forms = formsForOrg(orgId);
    return STAGE_GROUPS.map(g => ({
      ...g,
      forms: forms.filter(f => formTagNames(f).includes(g.tag)),
    }));
  }

  // Rewst forms can use raw Jinja for field defaults, help text, and
  // conditions (e.g. a default of literal "ORG.ATTRIBUTES.id" wrapped in
  // Jinja braces, or a condition like "ORG.VARIABLES.x == 'y'" wrapped in
  // Jinja braces — see docs.rewst.help's form-best-practices page). Rewst's
  // OWN hosted form page resolves that server-side before the browser ever
  // sees it; the GraphQL `form` query this app reads from returns it raw.
  // RewstDOM.createForm() has no Jinja interpreter and never will (org
  // attribute/variable resolution + boolean-expression evaluation is a
  // deep rabbit hole to reimplement safely) — so any form that actually
  // uses this feature needs to render via the direct-link iframe instead,
  // which is byte-for-byte the real thing. Built via string concatenation,
  // not a literal two-brace token, so the sequence never appears in this
  // file's own compiled output — see CLAUDE.md's Jinja2/HTML-component gotcha.
  const JINJA_OPEN = '{' + '{';
  function formUsesJinjaTemplating(form) {
    const hasJinja = (v) => typeof v === 'string' && v.includes(JINJA_OPEN);
    if (hasJinja(form?.description)) return true;
    for (const field of form?.fields || []) {
      const schema = field.schema || {};
      if (hasJinja(schema.default) || hasJinja(schema.description) || hasJinja(schema.text)) return true;
      for (const cond of field.conditions || []) {
        if (hasJinja(cond.requiredValue) || hasJinja(cond.actionValue)) return true;
      }
    }
    return false;
  }

  function allOrgs() {
    return managedOrgs
      .map(o => ({ ...o, isParent: o.id === parentOrg.id }))
      .sort((a, b) => {
        if (a.isParent !== b.isParent) return a.isParent ? -1 : 1;
        return (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
      });
  }

  function orgById(id) {
    return allOrgs().find(o => o.id === id) || null;
  }

  // ─────────────────────────────────────────────────────────
  //  REAL-TIME EXECUTION TRACKER
  // ─────────────────────────────────────────────────────────
  // After a form submits, we add the execution to liveExecs and poll
  // getExecutionStatus every 3s until terminal. The status panel
  // (#exec-tracker) updates in place without re-rendering the whole page.

  function trackExecution(executionId, formName, orgName, orgId) {
    stopTracking(executionId);

    // orgId is captured HERE, at submit time, rather than read from
    // selectedOrgId at poll time — a tech can switch customers (moving
    // selectedOrgId to a different org) while a previous submission is
    // still polling, which would otherwise make every in-flight poll for
    // the old org's execution silently query under the new org and fail
    // with "Execution not found". This also requires getExecutionStatus to
    // actually honor its 4th orgId argument, which the v3 lib didn't do
    // until this fix — see the orgId-override addition in
    // zip-graphql-js-lib-v3.js.
    const entry = {
      id: executionId,
      formName,
      orgName,
      orgId: orgId || selectedOrgId,
      status: 'running',
      startedAt: new Date(),
      pollTimer: null,
    };
    liveExecs.unshift(entry);  // newest first
    renderTrackerPanel();

    entry.pollTimer = setInterval(async () => {
      try {
        const detail = await rewst.getExecutionStatus(executionId, false, false, entry.orgId);
        const newStatus = detail?.execution?.status || detail?.status || entry.status;
        entry.status = newStatus;
        updateTrackerRow(executionId);
        if (isTerminal(newStatus)) stopTracking(executionId);
      } catch (err) {
        console.warn('[Internal Forms Portal] poll failed for', executionId, err.message);
      }
    }, 3000);
  }

  function stopTracking(executionId) {
    const idx = liveExecs.findIndex(e => e.id === executionId);
    if (idx === -1) return;
    if (liveExecs[idx].pollTimer) clearInterval(liveExecs[idx].pollTimer);
    liveExecs[idx].pollTimer = null;
  }

  function updateTrackerRow(executionId) {
    const entry = liveExecs.find(e => e.id === executionId);
    if (!entry) return;
    const row = document.querySelector(`[data-tracker-exec="${CSS.escape(executionId)}"]`);
    if (!row) {
      renderTrackerPanel();
      return;
    }
    const si = statusInfo(entry.status);
    const iconEl = row.querySelector('.tracker-icon');
    const lblEl  = row.querySelector('.tracker-status');
    if (iconEl) {
      iconEl.textContent = si.icon;
      iconEl.style.color = si.color;
      iconEl.style.animation = isTerminal(entry.status) ? 'none' : 'ifp-pulse 1.5s ease-in-out infinite';
    }
    if (lblEl) {
      lblEl.textContent = si.label;
      lblEl.style.color = si.color;
    }
    renderTrackerBadge();
  }

  function renderTrackerBadge() {
    const badge = document.getElementById('tracker-badge');
    if (!badge) return;
    const running = liveExecs.filter(e => !isTerminal(e.status)).length;
    if (running > 0) {
      badge.textContent = running;
      badge.style.display = 'inline-flex';
      badge.style.animation = 'ifp-badge-pop 0.3s ease';
    } else {
      badge.style.display = 'none';
    }
  }

  function renderTrackerPanel() {
    const panel = document.getElementById('exec-tracker-panel');
    if (!panel) return;

    if (liveExecs.length === 0) {
      panel.innerHTML = `<div style="padding:20px;text-align:center;font-size:12px;color:${C.t3};">
        No executions yet — submit a form to track it here.
      </div>`;
      return;
    }

    panel.innerHTML = liveExecs.map(e => {
      const si = statusInfo(e.status);
      const running = !isTerminal(e.status);
      return `<div data-tracker-exec="${esc(e.id)}" style="display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid ${C.bsub};animation:ifp-slide-in 0.2s ease;">
        <span class="material-icons tracker-icon" style="font-size:16px;color:${si.color};flex-shrink:0;${running ? 'animation:ifp-pulse 1.5s ease-in-out infinite;' : ''}">${si.icon}</span>
        <div style="flex:1;min-width:0;">
          <div style="font-size:12px;font-weight:600;color:${C.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(e.formName)}</div>
          <div style="font-size:11px;color:${C.t3};margin-top:1px;">${esc(e.orgName)} · ${timeAgo(e.startedAt)}</div>
        </div>
        <span class="tracker-status" style="font-size:11px;font-weight:600;color:${si.color};flex-shrink:0;">${si.label}</span>
      </div>`;
    }).join('');

    renderTrackerBadge();
  }

  // ─────────────────────────────────────────────────────────
  //  SHELL  (outer layout — header + sidebar + content)
  // ─────────────────────────────────────────────────────────
  function buildShell() {
    container.style.cssText = `height:100vh;overflow:hidden;display:flex;flex-direction:column;background:${C.page};font-family:'Inter',-apple-system,sans-serif;`;

    container.innerHTML = `
      <!-- ── TOP NAV ── -->
      <header id="ifp-nav" style="display:flex;align-items:center;height:50px;padding:0 16px;background:${C.panel};border-bottom:1px solid ${C.border};flex-shrink:0;gap:10px;z-index:20;position:relative;">
        <!-- Logo / Brand -->
        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
          <div style="width:28px;height:28px;border-radius:8px;background:${C.accent};display:flex;align-items:center;justify-content:center;">
            <span class="material-icons" style="font-size:16px;color:#fff;">description</span>
          </div>
          <span style="font-size:13px;font-weight:700;color:${C.t1};letter-spacing:-0.2px;">Internal Form Portal</span>
        </div>

        <div style="width:1px;height:16px;background:${C.border};flex-shrink:0;margin:0 4px;"></div>

        <!-- Breadcrumb context -->
        <div id="nav-breadcrumb" style="display:flex;align-items:center;gap:6px;font-size:12px;color:${C.t2};"></div>

        <div style="flex:1;"></div>

        <!-- Execution tracker toggle -->
        <button id="tracker-toggle" title="Execution Status"
          style="display:flex;align-items:center;gap:6px;background:none;border:1px solid ${C.border};border-radius:7px;cursor:pointer;color:${C.t2};padding:5px 10px;font-size:11px;font-family:inherit;position:relative;transition:border-color 0.15s,color 0.15s;"
          onmouseenter="this.style.borderColor='${C.accentBdr}';this.style.color='${C.accent}'"
          onmouseleave="this.style.borderColor='${C.border}';this.style.color='${C.t2}'">
          <span class="material-icons" style="font-size:14px;">bolt</span>
          <span>Live Status</span>
          <span id="tracker-badge" style="display:none;align-items:center;justify-content:center;min-width:16px;height:16px;border-radius:8px;background:${C.accent};color:#fff;font-size:9px;font-weight:700;padding:0 4px;margin-left:2px;"></span>
        </button>

        <!-- Current user identity -->
        <div id="nav-identity" style="display:flex;align-items:center;gap:7px;padding:4px 10px 4px 6px;background:${C.surface};border:1px solid ${C.border};border-radius:20px;">
          <div style="width:22px;height:22px;border-radius:50%;background:${C.accent};display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;color:#fff;">${initials(parentOrg.name)}</div>
          <span style="font-size:11px;color:${C.t2};font-weight:500;max-width:140px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(parentOrg.name)}</span>
        </div>
      </header>

      <!-- ── BODY ROW (sidebar + main) ── -->
      <div id="ifp-body" style="flex:1;display:flex;overflow:hidden;position:relative;">

        <!-- LEFT SIDEBAR -->
        <aside id="ifp-sidebar" style="width:220px;min-width:220px;background:${C.panel};border-right:1px solid ${C.border};display:flex;flex-direction:column;overflow:hidden;">

          <!-- Org picker -->
          <div style="padding:10px 10px 0;" id="org-picker-wrap">
            <div id="org-btn" style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:${C.surface};border:1px solid ${C.border};border-radius:8px;cursor:pointer;transition:border-color 0.15s;" title="Switch organization">
              <div id="org-btn-avatar" style="width:26px;height:26px;border-radius:6px;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:#fff;background:${C.accent};">—</div>
              <div style="flex:1;min-width:0;">
                <div id="org-btn-name" style="font-size:12px;font-weight:600;color:${C.t2};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Select a client…</div>
                <div style="font-size:10px;color:${C.t3};">Click to switch</div>
              </div>
              <span class="material-icons" style="font-size:14px;color:${C.t3};">unfold_more</span>
            </div>

            <!-- Org dropdown -->
            <div id="org-dropdown" style="display:none;position:absolute;left:10px;width:200px;background:${C.card};border:1px solid ${C.border};border-radius:8px;box-shadow:0 16px 40px rgba(0,0,0,0.6);z-index:100;overflow:hidden;margin-top:4px;">
              <div style="display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid ${C.bsub};">
                <span class="material-icons" style="font-size:12px;color:${C.t3};">search</span>
                <input id="org-search" type="text" placeholder="Search clients…" autocomplete="off"
                  style="flex:1;border:none;outline:none;font-size:12px;font-family:'Inter',sans-serif;color:${C.t1};background:transparent;">
              </div>
              <div id="org-list" style="max-height:240px;overflow-y:auto;padding:4px;"></div>
            </div>
          </div>

          <div style="flex:1;"></div>

          <!-- Footer / version -->
          <div style="padding:10px 14px;border-top:1px solid ${C.border};font-size:10px;color:${C.t4};">
            Internal Form Portal · Powered by Rewst
          </div>
        </aside>

        <!-- MAIN CONTENT -->
        <div id="ifp-main" style="flex:1;display:flex;flex-direction:column;overflow:hidden;background:${C.page};position:relative;">
          <div id="ifp-content" style="flex:1;overflow-y:auto;"></div>
        </div>

        <!-- EXECUTION TRACKER DRAWER (slide-in from right) -->
        <div id="exec-tracker-drawer" style="position:absolute;top:0;right:0;bottom:0;width:320px;background:${C.panel};border-left:1px solid ${C.border};display:flex;flex-direction:column;transform:translateX(100%);transition:transform 0.25s cubic-bezier(0.4,0,0.2,1);z-index:50;box-shadow:-8px 0 32px rgba(0,0,0,0.4);">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid ${C.border};flex-shrink:0;">
            <div style="font-size:13px;font-weight:700;color:${C.t1};display:flex;align-items:center;gap:7px;">
              <span class="material-icons" style="font-size:15px;color:${C.accent};">bolt</span>
              Live Execution Status
            </div>
            <button id="tracker-close" style="background:none;border:none;cursor:pointer;color:${C.t3};display:flex;align-items:center;padding:3px;"
              onmouseenter="this.style.color='${C.t1}'" onmouseleave="this.style.color='${C.t3}'">
              <span class="material-icons" style="font-size:16px;">close</span>
            </button>
          </div>
          <div id="exec-tracker-panel" style="flex:1;overflow-y:auto;"></div>
          <div style="padding:10px 14px;border-top:1px solid ${C.border};flex-shrink:0;">
            <button id="tracker-clear" style="background:none;border:1px solid ${C.border};border-radius:6px;width:100%;padding:6px;font-size:11px;font-weight:500;color:${C.t2};cursor:pointer;font-family:'Inter',sans-serif;transition:border-color 0.15s;"
              onmouseenter="this.style.borderColor='${C.accentBdr}'" onmouseleave="this.style.borderColor='${C.border}'">
              Clear completed
            </button>
          </div>
        </div>
      </div>

      <!-- Toast -->
      <div id="ifp-toast" style="position:fixed;bottom:20px;right:20px;background:${C.card};border:1px solid ${C.border};border-radius:10px;padding:11px 15px;display:flex;align-items:center;gap:10px;z-index:300;transform:translateY(60px);opacity:0;transition:all 0.25s cubic-bezier(0.2,0.8,0.2,1);box-shadow:0 16px 40px rgba(0,0,0,0.5);min-width:240px;">
        <div id="toast-icon" style="width:26px;height:26px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:13px;flex-shrink:0;background:${C.accentBg};"></div>
        <div>
          <div id="toast-title" style="font-size:13px;font-weight:600;color:${C.t1};"></div>
          <div id="toast-sub"   style="font-size:11px;color:${C.t3};margin-top:1px;"></div>
        </div>
      </div>
    `;

    document.getElementById('tracker-toggle').addEventListener('click', toggleTracker);
    document.getElementById('tracker-close').addEventListener('click', () => setTracker(false));
    document.getElementById('tracker-clear').addEventListener('click', () => {
      for (let i = liveExecs.length - 1; i >= 0; i--) {
        if (isTerminal(liveExecs[i].status)) {
          stopTracking(liveExecs[i].id);
          liveExecs.splice(i, 1);
        }
      }
      renderTrackerPanel();
    });

    wireOrgPicker();
  }

  let trackerOpen = false;
  function setTracker(open) {
    trackerOpen = open;
    const drawer = document.getElementById('exec-tracker-drawer');
    if (!drawer) return;
    drawer.style.transform = open ? 'translateX(0)' : 'translateX(100%)';
    if (open) renderTrackerPanel();
  }
  function toggleTracker() { setTracker(!trackerOpen); }

  // ─────────────────────────────────────────────────────────
  //  BREADCRUMB
  // ─────────────────────────────────────────────────────────
  function updateBreadcrumb() {
    const el = document.getElementById('nav-breadcrumb');
    if (!el) return;
    const org = selectedOrgId ? orgById(selectedOrgId) : null;
    if (!org) { el.innerHTML = ''; return; }

    el.innerHTML = `
      <span class="material-icons" style="font-size:11px;color:${C.t3};">business</span>
      <span style="color:${C.t2};font-weight:500;">${esc(org.name)}</span>
      ${currentFormId ? `
        <span class="material-icons" style="font-size:11px;color:${C.t4};">chevron_right</span>
        <span style="color:${C.t2};">Form</span>
      ` : ''}
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  ORG PICKER
  // ─────────────────────────────────────────────────────────
  function wireOrgPicker() {
    const btn      = document.getElementById('org-btn');
    const dd       = document.getElementById('org-dropdown');
    const searchEl = document.getElementById('org-search');

    btn.addEventListener('click', e => {
      e.stopPropagation();
      const isOpen = dd.style.display !== 'none';
      if (isOpen) {
        dd.style.display = 'none';
      } else {
        dd.style.display = 'block';
        btn.style.borderColor = C.accent;
        renderOrgList('');
        setTimeout(() => {
          searchEl.focus();
          document.addEventListener('click', closeOrgPickerOutside, { once: true });
        }, 10);
      }
    });

    searchEl.addEventListener('input', () => renderOrgList(searchEl.value));
  }

  function closeOrgPickerOutside(e) {
    const wrap = document.getElementById('org-picker-wrap');
    if (wrap && wrap.contains(e.target)) {
      document.addEventListener('click', closeOrgPickerOutside, { once: true });
    } else {
      const dd = document.getElementById('org-dropdown');
      const btn = document.getElementById('org-btn');
      if (dd) dd.style.display = 'none';
      if (btn) btn.style.borderColor = C.border;
    }
  }

  function renderOrgList(query) {
    const q    = (query || '').toLowerCase();
    const list = document.getElementById('org-list');
    if (!list) return;
    const orgs = allOrgs().filter(o => !q || o.name.toLowerCase().includes(q));

    if (!orgs.length) {
      list.innerHTML = `<div style="padding:14px;text-align:center;font-size:12px;color:${C.t3};">No results</div>`;
      return;
    }

    list.innerHTML = orgs.map(o => {
      const isSel = o.id === selectedOrgId;
      // Must match what the catalog will actually render for this org, or
      // the count looks broken ("14 forms" in the picker, 3 in the
      // catalog). When tags are supported, only stage-tagged forms ever
      // show (untagged forms are intentionally hidden — see
      // groupedFormsForOrg), so count only those; fall back to the flat
      // formsForOrg count when tags aren't supported, matching the flat
      // list the catalog falls back to in that case.
      const count = formTagsSupported
        ? groupedFormsForOrg(o.id).reduce((sum, g) => sum + g.forms.length, 0)
        : formsForOrg(o.id).length;
      return `<div data-pick-org="${o.id}" style="display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:6px;cursor:pointer;background:${isSel ? C.accentBg : 'transparent'};">
        <div style="width:22px;height:22px;border-radius:5px;background:${orgGradient(o.name)};display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;color:#fff;flex-shrink:0;">${initials(o.name)}</div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:12px;font-weight:500;color:${isSel ? C.accent : C.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(o.name)}</div>
          <div style="font-size:10px;color:${C.t3};">${count} form${count !== 1 ? 's' : ''}</div>
        </div>
        ${isSel ? `<span class="material-icons" style="font-size:13px;color:${C.accent};">check</span>` : ''}
      </div>`;
    }).join('');

    list.querySelectorAll('[data-pick-org]').forEach(el => {
      el.addEventListener('click', () => {
        document.getElementById('org-dropdown').style.display = 'none';
        document.getElementById('org-btn').style.borderColor = C.border;
        selectOrg(el.dataset.pickOrg);
      });
      el.addEventListener('mouseenter', function () {
        if (this.dataset.pickOrg !== selectedOrgId) this.style.background = C.hover;
      });
      el.addEventListener('mouseleave', function () {
        if (this.dataset.pickOrg !== selectedOrgId) this.style.background = 'transparent';
      });
    });
  }

  function updateOrgButton() {
    const btn  = document.getElementById('org-btn');
    if (!btn) return;
    const org  = selectedOrgId ? orgById(selectedOrgId) : null;
    const avatar = document.getElementById('org-btn-avatar');
    const name   = document.getElementById('org-btn-name');
    if (org) {
      if (avatar) {
        avatar.textContent = initials(org.name);
        avatar.style.background = orgGradient(org.name);
      }
      if (name) {
        name.textContent = org.name;
        name.style.color = C.t1;
      }
    } else {
      if (avatar) { avatar.textContent = '—'; avatar.style.background = C.accent; }
      if (name)   { name.textContent = 'Select a client…'; name.style.color = C.t2; }
    }
  }

  // TEMP DIAGNOSTIC — reported live: picker/console shows more forms total
  // (e.g. 9) than appear for a given customer (e.g. 3, all "Dev"). Could be
  // any of: (a) the other forms genuinely have no trigger org-instance
  // activated for this customer yet — a pre-existing, tag-unrelated
  // requirement, (b) they ARE activated but have no recognized stage tag
  // and are correctly hidden by the "untagged forms don't show" design, or
  // (c) a tag-name mismatch (casing/whitespace/typo) is silently dropping
  // forms that should have matched a stage. Don't guess which — dump the
  // real data for every form against this org and read it off the console.
  // Remove this once the discrepancy is understood.
  function logFormDiagnostics(orgId) {
    const org = orgById(orgId);
    const rows = allForms.map(f => {
      const hasTrigger = formOrgTrigger.has(f.id) && formOrgTrigger.get(f.id).has(orgId);
      const tags = formTagNames(f);
      return {
        form: f.name,
        tags: tags.length ? tags.join(', ') : '(none)',
        activatedForThisOrg: hasTrigger,
        customerFacing: isCustomerFacing(f),
        matchesAStage: STAGE_GROUPS.some(g => tags.includes(g.tag)),
      };
    });
    console.log(`[Internal Forms Portal] Diagnostic — formTagsSupported=${formTagsSupported}, org="${org?.name}" (${orgId}), total forms=${allForms.length}`);
    console.table(rows);
  }

  function selectOrg(orgId) {
    selectedOrgId = orgId;
    currentFormId = null;
    rewst.orgId = orgId;
    updateOrgButton();
    updateBreadcrumb();
    renderMain();
    logFormDiagnostics(orgId);
  }

  // ─────────────────────────────────────────────────────────
  //  MAIN RENDER DISPATCH
  // ─────────────────────────────────────────────────────────
  function renderMain() {
    const main = document.getElementById('ifp-content');
    if (!main) return;

    if (!selectedOrgId) {
      renderOrgSelectPrompt(main);
      return;
    }

    if (currentFormId) {
      const form = formsForOrg(selectedOrgId).find(f => f.id === currentFormId)
                || allForms.find(f => f.id === currentFormId);
      if (form) {
        renderOpenForm(main, form);
        return;
      }
      // Form no longer available for this org — fall back to the catalog.
      currentFormId = null;
    }

    renderCatalog(main);
  }

  // ─────────────────────────────────────────────────────────
  //  ORG SELECT PROMPT  (shown before any org is picked)
  // ─────────────────────────────────────────────────────────
  function renderOrgSelectPrompt(el) {
    const total = allOrgs().filter(o => !o.isParent).length;
    el.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;padding:40px 20px;text-align:center;">
        <div style="width:60px;height:60px;border-radius:16px;background:${C.accentBg};border:1px solid ${C.accentBdr};display:flex;align-items:center;justify-content:center;margin-bottom:20px;">
          <span class="material-icons" style="font-size:28px;color:${C.accent};">business</span>
        </div>
        <div style="font-size:18px;font-weight:700;color:${C.t1};margin-bottom:6px;">Select a Client</div>
        <div style="font-size:13px;color:${C.t2};max-width:360px;line-height:1.6;margin-bottom:24px;">
          Choose a client organization from the sidebar to view and submit its available forms.
          ${total > 0 ? `<br><span style="color:${C.t3};">${total} client${total !== 1 ? 's' : ''} available.</span>` : ''}
        </div>
        <button id="prompt-pick-btn"
          style="background:${C.accent};color:#fff;border:none;border-radius:8px;padding:9px 24px;font-size:13px;font-weight:600;cursor:pointer;font-family:'Inter',sans-serif;box-shadow:0 4px 14px rgba(99,102,241,0.4);">
          Pick a Client
        </button>
      </div>
    `;
    document.getElementById('prompt-pick-btn')?.addEventListener('click', () => {
      const btn = document.getElementById('org-btn');
      if (btn) btn.click();
    });
  }

  // ─────────────────────────────────────────────────────────
  //  CATALOG  (forms for the selected org, grouped by stage tag + search)
  // ─────────────────────────────────────────────────────────
  function renderCatalog(el) {
    const org = orgById(selectedOrgId);
    if (!org) return;

    el.innerHTML = `
      <div style="padding:24px 28px;height:100%;display:flex;flex-direction:column;box-sizing:border-box;">
        <div style="margin-bottom:16px;flex-shrink:0;">
          <div style="font-size:18px;font-weight:700;color:${C.t1};letter-spacing:-0.3px;margin-bottom:4px;">Forms</div>
          <div style="font-size:13px;color:${C.t2};">${esc(org.name)} · <span id="form-count">0</span> form(s) available</div>
        </div>

        <div style="position:relative;margin-bottom:14px;flex-shrink:0;max-width:420px;">
          <span class="material-icons" style="position:absolute;left:11px;top:50%;transform:translateY(-50%);font-size:16px;color:${C.t3};pointer-events:none;">search</span>
          <input id="form-search" type="text" placeholder="Search forms…" autocomplete="off"
            style="width:100%;box-sizing:border-box;padding:8px 12px 8px 34px;background:${C.input};border:1px solid ${C.border};border-radius:8px;color:${C.t1};font-size:13px;font-family:inherit;outline:none;transition:border-color 0.15s;">
        </div>

        <div id="form-list" style="flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:6px;"></div>
      </div>
    `;

    // Build the rows once now, then re-render just the list (not the whole
    // page, so the search input never loses focus while typing) on every
    // keystroke.
    renderFormListRows();

    const searchEl = document.getElementById('form-search');
    searchEl.addEventListener('focus', () => { searchEl.style.borderColor = C.accent; });
    searchEl.addEventListener('blur',  () => { searchEl.style.borderColor = C.border; });
    searchEl.addEventListener('input', () => renderFormListRows());
  }

  function formRowHtml(f) {
    return `
      <div data-form-id="${esc(f.id)}" class="ifp-form-row" style="display:flex;align-items:center;gap:12px;padding:12px 14px;background:${C.card};border:1px solid ${C.border};border-radius:8px;cursor:pointer;transition:border-color 0.15s,background 0.15s;">
        <div style="width:34px;height:34px;border-radius:8px;background:${C.accentBg};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <span class="material-icons" style="font-size:17px;color:${C.accent};">description</span>
        </div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:13px;font-weight:600;color:${C.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(f.name)}</div>
          ${f.description ? `<div style="font-size:11px;color:${C.t3};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px;">${esc(f.description)}</div>` : ''}
        </div>
        <span class="material-icons" style="font-size:15px;color:${C.t4};flex-shrink:0;">chevron_right</span>
      </div>
    `;
  }

  function emptyStateHtml(q, emptyMessage) {
    return `<div style="display:flex;flex-direction:column;align-items:center;padding:36px 20px;text-align:center;">
      <span class="material-icons" style="font-size:32px;color:${C.t4};margin-bottom:10px;">${q ? 'search_off' : 'description'}</span>
      <div style="font-size:13px;font-weight:600;color:${C.t2};margin-bottom:4px;">No forms found</div>
      <div style="font-size:12px;color:${C.t3};line-height:1.6;">${q ? 'No forms match your search.' : emptyMessage}</div>
    </div>`;
  }

  // Wire click handlers in the SAME function that's called right after
  // building the rows. (The bug this fixes, carried over from the old MSP
  // dashboard: cards built in one function but only ever wired for clicks
  // in a different function that never ran against this DOM, so the cards
  // were permanently unclickable. Keeping build + wire together avoids
  // that class of bug entirely.)
  function wireFormRowClicks(list) {
    list.querySelectorAll('[data-form-id]').forEach(row => {
      row.addEventListener('click', () => {
        currentFormId = row.dataset.formId;
        updateBreadcrumb();
        renderMain();
      });
      row.addEventListener('mouseenter', () => {
        row.style.borderColor = C.accentBdr;
        row.style.background = C.hover;
      });
      row.addEventListener('mouseleave', () => {
        row.style.borderColor = C.border;
        row.style.background = C.card;
      });
    });
  }

  function renderFormListRows() {
    const q = (document.getElementById('form-search')?.value || '').toLowerCase();
    const matchesQuery = (f) => !q || f.name.toLowerCase().includes(q) || (f.description || '').toLowerCase().includes(q);

    const countEl = document.getElementById('form-count');
    const list = document.getElementById('form-list');
    if (!list) return;

    // Fallback path: the tags-enhanced forms query wasn't supported by this
    // Rewst instance (see fetchAllFormsWithTags), so every form.tags is []
    // and stage-based grouping/hiding can't work — fall back to the
    // original flat, ungrouped list rather than showing an empty catalog.
    if (!formTagsSupported) {
      const forms = formsForOrg(selectedOrgId).filter(matchesQuery);
      if (countEl) countEl.textContent = String(forms.length);
      if (!forms.length) {
        list.innerHTML = emptyStateHtml(q, 'No forms are scoped to this organization yet.');
        return;
      }
      list.innerHTML = forms.map(formRowHtml).join('');
      wireFormRowClicks(list);
      return;
    }

    // Normal path: group into Production / UAT / Dev sections by tag.
    // Forms with none of the three stage tags never appear here at all —
    // that's the intended "untagged forms stay hidden" behavior.
    const groups = groupedFormsForOrg(selectedOrgId).map(g => ({
      ...g,
      forms: g.forms.filter(matchesQuery),
    }));
    const totalShown = groups.reduce((sum, g) => sum + g.forms.length, 0);
    if (countEl) countEl.textContent = String(totalShown);

    if (totalShown === 0) {
      list.innerHTML = emptyStateHtml(q, 'No forms are tagged for a visible stage (Production / UAT / Dev) for this organization yet.');
      return;
    }

    list.innerHTML = groups.filter(g => g.forms.length > 0).map(g => `
      <div style="margin-top:6px;margin-bottom:2px;display:flex;align-items:center;gap:8px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${C.t3};">${esc(g.label)}</div>
        <div style="flex:1;height:1px;background:${C.border};"></div>
        <div style="font-size:11px;color:${C.t4};">${g.forms.length}</div>
      </div>
      ${g.forms.map(formRowHtml).join('')}
    `).join('');

    wireFormRowClicks(list);
  }

  // ─────────────────────────────────────────────────────────
  //  OPEN FORM  (renders the Rewst form in context)
  // ─────────────────────────────────────────────────────────
  async function renderOpenForm(el, form) {
    const org = orgById(selectedOrgId);
    const orgMap = formOrgTrigger.get(form.id);
    const tid  = (orgMap && orgMap.get(selectedOrgId)) || form.triggers?.[0]?.id || null;

    el.innerHTML = `
      <!-- Form header with back button -->
      <div style="display:flex;align-items:center;gap:10px;padding:0 18px;height:50px;border-bottom:1px solid ${C.border};flex-shrink:0;background:${C.panel};">
        <button id="form-back" style="display:flex;align-items:center;gap:4px;background:none;border:none;cursor:pointer;color:${C.t2};font-size:12px;font-family:'Inter',sans-serif;padding:0;transition:color 0.15s;"
          onmouseenter="this.style.color='${C.t1}'" onmouseleave="this.style.color='${C.t2}'">
          <span class="material-icons" style="font-size:14px;">arrow_back</span>
          Back
        </button>
        <div style="width:1px;height:14px;background:${C.border};"></div>
        <div style="width:22px;height:22px;border-radius:6px;background:${C.accentBg};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <span class="material-icons" style="font-size:12px;color:${C.accent};">description</span>
        </div>
        <div style="font-size:14px;font-weight:600;color:${C.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(form.name)}</div>
        <div style="font-size:12px;color:${C.t3};flex-shrink:0;">for ${esc(org?.name || '')}</div>
      </div>

      <!-- Dark-mode CSS overrides for Rewst form renderer -->
      <style id="ifp-form-css">
        #ifp-form-mount {
          --rewst-white:      ${C.surface};
          --rewst-light:      ${C.hover};
          --rewst-light-gray: ${C.border};
          --rewst-gray:       ${C.t2};
          --rewst-dark-gray:  ${C.t1};
          --rewst-black:      ${C.t1};
          --rewst-teal:       ${C.accent};
          background: transparent;
          color: ${C.t1};
        }
        #ifp-form-mount form[class] { background: transparent !important; border: none !important; box-shadow: none !important; padding: 0 !important; }
        #ifp-form-mount h2 { display: none !important; }
        #ifp-form-mount .btn-primary { display: none !important; }
        #ifp-form-mount .mb-8 { margin-bottom: 16px !important; }
        #ifp-form-mount .bg-white, #ifp-form-mount .bg-gray-50 { background-color: var(--rewst-white) !important; }
        #ifp-form-mount .border-2 { border-width: 1px !important; }
        #ifp-form-mount input, #ifp-form-mount select, #ifp-form-mount textarea {
          background: ${C.input} !important;
          border: 1px solid ${C.border} !important;
          color: var(--rewst-dark-gray) !important;
          min-height: unset !important; padding: 8px 11px !important;
          font-size: 13px !important; border-radius: 7px !important; font-family: 'Inter',sans-serif !important;
        }
        #ifp-form-mount select { background-image: none !important; appearance: none !important; -webkit-appearance: none !important; }
        /* RewstDOM.createForm()'s DATE fields draw their own calendar icon
           (gray-400, tuned for light-surface portals by default) via inline
           background-image — reported live as "barely visible" on this
           page's much darker input surface (${C.input}). Re-declare it here
           with C.t2, the same muted-blue-gray already used for this page's
           other secondary text/icons, so it reads clearly against the dark
           background instead of tweaking the shared library's default for
           every other (lighter) portal. */
        #ifp-form-mount input[type="date"], #ifp-form-mount input[type="datetime-local"] {
          background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238096b4' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='18' height='18' rx='2' ry='2'%3E%3C/rect%3E%3Cline x1='16' y1='2' x2='16' y2='6'%3E%3C/line%3E%3Cline x1='8' y1='2' x2='8' y2='6'%3E%3C/line%3E%3Cline x1='3' y1='10' x2='21' y2='10'%3E%3C/line%3E%3C/svg%3E") !important;
          background-repeat: no-repeat !important;
          background-position: right 0.65rem center !important;
          background-size: 18px 18px !important;
          padding-right: 34px !important;
        }
        #ifp-form-mount select option { background: ${C.card}; }
        #ifp-form-mount input:focus, #ifp-form-mount select:focus, #ifp-form-mount textarea:focus {
          border-color: ${C.accent} !important; box-shadow: 0 0 0 3px ${C.accentBg} !important; outline: none !important;
        }
        #ifp-form-mount input::placeholder, #ifp-form-mount textarea::placeholder { color: ${C.t3} !important; }
        #ifp-form-mount .text-gray-900, #ifp-form-mount .text-gray-800, #ifp-form-mount .text-gray-700 { color: var(--rewst-dark-gray) !important; }
        #ifp-form-mount .text-gray-600, #ifp-form-mount .text-gray-500 { color: var(--rewst-gray) !important; }
        #ifp-form-mount .text-red-500 { color: ${C.red} !important; }
        #ifp-form-mount label { color: var(--rewst-gray) !important; font-size: 11px !important; font-weight: 600 !important; text-transform: uppercase !important; letter-spacing: 0.5px !important; }
        #ifp-form-mount .flex.items-start label, #ifp-form-mount .flex.items-center label {
          text-transform: none !important; letter-spacing: normal !important; font-size: 13px !important; font-weight: 400 !important; color: var(--rewst-dark-gray) !important;
        }
        #ifp-form-mount .shadow-rewst, #ifp-form-mount .shadow-lg { background: ${C.card} !important; border: 1px solid ${C.border} !important; box-shadow: 0 8px 24px rgba(0,0,0,0.5) !important; }
      </style>

      <!-- Scrollable form area -->
      <div id="form-scroll-area" style="flex:1;overflow-y:auto;padding:28px 36px 48px;">
        <div id="ifp-form-mount" style="max-width:760px;margin:0 auto;background:${C.card};border:1px solid ${C.border};border-radius:12px;padding:28px 32px;">
          <div id="form-loading" style="display:flex;align-items:center;gap:8px;color:${C.t3};font-size:12px;">
            <span class="material-icons" style="font-size:15px;animation:ifp-spin 1s linear infinite;">refresh</span>
            Loading form…
          </div>
        </div>
      </div>

      <!-- Bottom action bar -->
      <div style="padding:10px 28px;border-top:1px solid ${C.border};display:flex;align-items:center;justify-content:space-between;flex-shrink:0;background:${C.panel};">
        <button id="btn-clear" style="background:none;color:${C.t2};border:1px solid ${C.border};border-radius:6px;padding:7px 14px;font-size:12px;font-weight:500;cursor:pointer;font-family:'Inter',sans-serif;transition:border-color 0.15s;"
          onmouseenter="this.style.borderColor='${C.accentBdr}'" onmouseleave="this.style.borderColor='${C.border}'">Clear</button>
        <button id="btn-submit" style="background:${C.accent};color:#fff;border:none;border-radius:7px;padding:8px 24px;font-size:13px;font-weight:600;cursor:pointer;font-family:'Inter',sans-serif;box-shadow:0 2px 12px rgba(99,102,241,0.4);transition:opacity 0.15s;"
          onmouseenter="this.style.opacity='0.9'" onmouseleave="this.style.opacity='1'">Submit</button>
      </div>
    `;

    document.getElementById('form-back')?.addEventListener('click', () => {
      currentFormId = null;
      updateBreadcrumb();
      renderMain();
    });

    // REVERTED: this page previously routed to an <iframe src="/form/{instanceId}">
    // for Jinja-bearing forms (or on any createForm failure), on the theory
    // that the instance id would pin the iframe to the selected org. That's
    // wrong — confirmed live: Rewst's dynamic form link ("/form/{guid}")
    // resolves the org from the LOGGED-IN USER's own org, not from the guid
    // passed in. An internal engineer is always logged in as their own org
    // (e.g. "Rewst Staff"), so the iframe loaded (or 404'd on) THAT org's
    // instance regardless of which org was selected in the picker — the
    // opposite of what this app needs. There is no known Rewst URL that lets
    // a viewer submit "as" an org other than their own logged-in org, so
    // inline rendering via RewstDOM.createForm() is the only mechanism that
    // actually respects rewst.orgId (mutated to the selected org by
    // selectOrg()) — keep it as the one and only renderer here.
    //
    // If this form has fields/conditions/defaults written in raw Jinja (org
    // attribute/variable lookups, boolean expressions), those specific
    // fields may show unresolved placeholder text or an unfiltered option
    // list, since Rewst's Jinja resolution only happens server-side on its
    // own hosted form page — RewstDOM.createForm has no Jinja interpreter.
    // That's a known, narrower cosmetic gap; surface it as a small heads-up
    // instead of abandoning the (otherwise working, org-correct) renderer.
    const formEl_jinjaNote = document.createElement('div');
    if (formUsesJinjaTemplating(form)) {
      formEl_jinjaNote.style.cssText = `display:flex;align-items:center;gap:6px;font-size:11px;color:${C.t3};margin-bottom:12px;`;
      formEl_jinjaNote.innerHTML = `<span class="material-icons" style="font-size:13px;">info</span> This form has dynamic Rewst content — some defaults/options may not fully resolve here.`;
    }

    // Load the form. RewstDOM.createForm() is what actually respects hidden/
    // conditional fields (evaluateFieldConditions/updateFieldVisibility,
    // implemented in src/rewst-dom-builder.js) and any per-field
    // customization from the Rewst form builder — this page doesn't need to
    // (and shouldn't) reimplement any of that itself.
    try {
      const formEl = await RewstDOM.createForm(form.id, {
        triggerId: tid,
        trackWorkflow: false,
        // Option-generator (enumSourceWorkflow) dropdowns call
        // runWorkflowSmart() internally, which looks up the workflow's
        // triggers scoped to rewst.orgId. Since selectOrg() mutates
        // rewst.orgId to the SELECTED CUSTOMER org, that lookup was
        // searching for triggers "owned" by the customer org instead of
        // the parent org that actually owns the workflow/trigger record —
        // confirmed live via "workflow has no triggers configured" even
        // though the trigger is enabled and the direct form link works.
        // parentOrg.id (captured once at boot, before any org selection)
        // is the correct org to search under; instance-matching/execution
        // still correctly targets the selected customer org unchanged.
        triggerLookupOrgId: parentOrg.id,
        onSubmit: async (result) => {
          const executionId = result?.executionId || result?.id || null;
          showFormSuccess(form, org, executionId);
          showToast('✅', 'Submitted successfully', `"${form.name}" for ${org?.name}`);

          if (executionId) {
            trackExecution(executionId, form.name, org?.name || '', org?.id || null);
            setTracker(true);
          }
        },
        onError: (err) => {
          showToast('❌', 'Submission failed', err.message);
        },
      });

      const mount = document.getElementById('ifp-form-mount');
      if (mount) {
        mount.innerHTML = '';
        if (formEl_jinjaNote.innerHTML) mount.appendChild(formEl_jinjaNote);
        mount.appendChild(formEl);
      }

      document.getElementById('btn-submit')?.addEventListener('click', () => {
        const innerBtn = formEl.querySelector('button[type="submit"]');
        if (innerBtn) innerBtn.click();
        else formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });

      document.getElementById('btn-clear')?.addEventListener('click', () => {
        formEl.querySelectorAll('input:not([type=checkbox])').forEach(i => i.value = '');
        formEl.querySelectorAll('textarea').forEach(i => i.value = '');
        formEl.querySelectorAll('select').forEach(i => i.selectedIndex = 0);
        formEl.querySelectorAll('input[type=checkbox]').forEach(i => i.checked = false);
        document.getElementById('form-scroll-area')?.scrollTo({ top: 0, behavior: 'smooth' });
      });

    } catch (err) {
      console.error('[Internal Forms Portal] form load failed:', err);
      const mount = document.getElementById('ifp-form-mount');
      if (mount) mount.innerHTML = `<p style="color:${C.red};font-size:13px;padding:12px 0;">Failed to load form: ${esc(err.message)}</p>`;
    }
  }

  // ─────────────────────────────────────────────────────────
  //  FORM SUCCESS STATE
  // ─────────────────────────────────────────────────────────
  function showFormSuccess(form, org, executionId) {
    const mount = document.getElementById('ifp-form-mount');
    if (!mount) return;
    const nowStr = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

    mount.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;text-align:center;padding:28px 16px;">
        <div style="width:60px;height:60px;border-radius:50%;background:${C.greenBg};border:1px solid rgba(52,211,153,0.3);display:flex;align-items:center;justify-content:center;margin-bottom:16px;">
          <span class="material-icons" style="font-size:30px;color:${C.green};">check_circle</span>
        </div>
        <div style="font-size:18px;font-weight:700;color:${C.t1};margin-bottom:4px;letter-spacing:-0.2px;">Submitted!</div>
        <div style="font-size:13px;color:${C.t2};margin-bottom:2px;">${esc(form.name)}</div>
        <div style="font-size:12px;color:${C.t3};margin-bottom:${executionId ? 14 : 24}px;">${esc(org?.name || '')} · ${nowStr}</div>
        ${executionId ? `
          <div style="background:${C.accentBg};border:1px solid ${C.accentBdr};border-radius:8px;padding:10px 16px;margin-bottom:20px;display:flex;align-items:center;gap:8px;font-size:12px;color:${C.t2};">
            <span class="material-icons" style="font-size:14px;color:${C.accent};animation:ifp-pulse 1.5s ease-in-out infinite;">bolt</span>
            Tracking execution in Live Status panel
          </div>
        ` : ''}
        <div style="display:flex;gap:8px;">
          <button id="success-again" style="background:${C.accent};color:#fff;border:none;border-radius:7px;padding:8px 20px;font-size:12px;font-weight:600;cursor:pointer;font-family:'Inter',sans-serif;box-shadow:0 2px 10px rgba(99,102,241,0.35);">Submit another</button>
          <button id="success-back"  style="background:none;color:${C.t2};border:1px solid ${C.border};border-radius:7px;padding:8px 16px;font-size:12px;font-weight:500;cursor:pointer;font-family:'Inter',sans-serif;">Done</button>
        </div>
      </div>
    `;

    const submitBtn = document.getElementById('btn-submit');
    const clearBtn  = document.getElementById('btn-clear');
    if (submitBtn) submitBtn.style.display = 'none';
    if (clearBtn)  clearBtn.style.display  = 'none';

    document.getElementById('success-again')?.addEventListener('click', () => {
      renderMain();
    });
    document.getElementById('success-back')?.addEventListener('click', () => {
      currentFormId = null;
      updateBreadcrumb();
      if (submitBtn) submitBtn.style.display = '';
      if (clearBtn)  clearBtn.style.display  = '';
      renderMain();
    });
  }

  // ─────────────────────────────────────────────────────────
  //  TOAST
  // ─────────────────────────────────────────────────────────
  function showToast(icon, title, sub) {
    const iconEl  = document.getElementById('toast-icon');
    const titleEl = document.getElementById('toast-title');
    const subEl   = document.getElementById('toast-sub');
    const toast   = document.getElementById('ifp-toast');
    if (!toast) return;
    if (iconEl)  iconEl.textContent  = icon;
    if (titleEl) titleEl.textContent = title;
    if (subEl)   subEl.textContent   = sub || '';
    toast.style.transform = 'translateY(0)';
    toast.style.opacity   = '1';
    clearTimeout(window.__ifpToastTimer);
    window.__ifpToastTimer = setTimeout(() => {
      toast.style.transform = 'translateY(60px)';
      toast.style.opacity   = '0';
    }, 4500);
  }

  // ─────────────────────────────────────────────────────────
  //  DATA LOADING
  // ─────────────────────────────────────────────────────────
  // Tries the tags-enhanced forms query first (needed for stage-based
  // grouping + Customer-Facing hiding); falls back to the plain forms
  // query — and flips formTagsSupported off — if the live Rewst schema
  // doesn't support a `tags` field on Form. See getAllFormsWithTags's
  // doc comment in the graphql lib for why this isn't pre-verified.
  async function fetchAllFormsWithTags() {
    try {
      const forms = await rewst.getAllFormsWithTags();
      formTagsSupported = true;
      return forms;
    } catch (err) {
      console.error('[Internal Forms Portal] Forms-with-tags query failed, falling back to ungrouped forms', err);
      formTagsSupported = false;
      return rewst.getAllForms();
    }
  }

  // Same try/fallback shape as fetchAllFormsWithTags above — see the ORG
  // PICKER TAG FILTER comment for why this exists and why it's off by
  // default (ORG_PICKER_REQUIRED_TAG === '').
  async function fetchManagedOrgsWithTags() {
    try {
      const orgs = await rewst.getManagedOrganizationsWithTags();
      orgTagsSupported = true;
      return orgs;
    } catch (err) {
      console.error('[Internal Forms Portal] Managed-orgs-with-tags query failed, falling back to untagged org list', err);
      orgTagsSupported = false;
      return rewst.getManagedOrganizations();
    }
  }

  async function loadData() {
    try {
      const [managed, forms] = await Promise.all([
        fetchManagedOrgsWithTags(),
        fetchAllFormsWithTags(),
      ]);
      managedOrgs = filterOrgsByRequiredTag(managed || []);
      allForms    = forms   || [];

      // Resolve triggers → org instances (same pattern as the Acme/MSP portals)
      const triggerIds = [];
      allForms.forEach(f => (f.triggers || []).forEach(t => triggerIds.push(t.id)));

      if (triggerIds.length > 0) {
        const triggerInfoList = await Promise.all(
          triggerIds.map(id => rewst._getTriggerInfo(id).catch(() => null))
        );
        const tidToWfId = {};
        triggerIds.forEach((id, i) => {
          if (triggerInfoList[i]?.workflowId) tidToWfId[id] = triggerInfoList[i].workflowId;
        });
        const uniqueWfIds = [...new Set(Object.values(tidToWfId))];
        const wfTriggerLists = await Promise.all(
          uniqueWfIds.map(wfId => rewst.getWorkflowTriggers(wfId).catch(() => []))
        );
        const wfToTriggers = {};
        uniqueWfIds.forEach((wfId, i) => { wfToTriggers[wfId] = wfTriggerLists[i]; });

        allForms.forEach(form => {
          const orgMap = new Map();
          (form.triggers || []).forEach(t => {
            const wfId = tidToWfId[t.id];
            if (!wfId) return;
            formWorkflowIds.add(wfId);
            workflowToForm.set(wfId, form.id);
            const wfTriggers  = wfToTriggers[wfId] || [];
            const fullTrigger = wfTriggers.find(wt => wt.id === t.id) || wfTriggers[0];
            if (!fullTrigger) return;
            (fullTrigger.orgInstances || []).forEach(inst => {
              if (!orgMap.has(inst.orgId)) orgMap.set(inst.orgId, fullTrigger.id);
            });
          });
          formOrgTrigger.set(form.id, orgMap);
        });
      }

      // Re-render with real data
      renderMain();
    } catch (err) {
      console.error('[Internal Forms Portal] loadData failed', err);
      showToast('⚠️', 'Load warning', 'Some data may be unavailable: ' + err.message);
    }
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  // ─────────────────────────────────────────────────────────
  buildShell();
  renderMain();  // Render the "select a client" prompt immediately

  // Load data in background
  loadData();

}); // end registerPage('internal-forms-portal-generic')
