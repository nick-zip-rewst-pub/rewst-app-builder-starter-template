// ============================================================
// CLIENT PORTAL
//
// Single-page portal for Acme: pick a customer org,
// then submit forms in that org's context. Built on top of the
// shared RewstApp + RewstDOM libraries (substituted in by build.js).
//
// Data flow:
//   getManagedOrganizations()        → list of client sub-orgs
//   getAllForms()                    → all forms on the parent org
//   _getTriggerInfo(triggerId)       → resolves workflowId per trigger
//   getWorkflowTriggers(workflowId)  → full trigger w/ orgInstances
//   RewstDOM.createForm(formId, ...) → rendered form (option workflows
//                                       use the current rewst.orgId)
//
// rewst.orgId is mutated to the selected sub-org when a customer is
// picked, so every library call (getEvaluatedForm, runWorkflowSmart for
// option generators, submitForm) runs in that org's context.
// ============================================================

registerPage('portal', async function (container) {

  // ─────────────────────────────────────────────────────────
  //  CONSTANTS  (Acme brand — dark theme, easy to retune)
  //  Note: brand teal nudged slightly more "professional" than #1ABC9C
  //  (which leans bright/playful). #14B8A6 reads more aligned with
  //  their IT-services-with-a-personal-touch positioning. Drop in
  //  real Acme hex codes here when you have them.
  // ─────────────────────────────────────────────────────────
  const TEAL     = '#14B8A6';
  const TEAL_BG  = 'rgba(20,184,166,0.10)';
  const TEAL_BDR = 'rgba(20,184,166,0.30)';
  const AMBER    = '#F59E0B';                    // secondary accent for highlights
  const AMBER_BG = 'rgba(245,158,11,0.10)';
  const NAV_BG   = '#08090e';                    // match page bg — no visible shelf between nav and content
  const CTA_BLUE = '#445094';
  const LOGO_URL       = 'https://acme.example/assets/logo-full-white.png';
  const LOGO_MARK_URL  = 'https://acme.example/assets/logo-mark.png';     // footer mark

  // Acme contact details — sourced from their public contact page
  // and rendered in the footer so the portal always sits beneath the
  // company's identity, not floating chrome.
  const ACME_CONTACT = {
    address: '123 Example Street, Suite 100, Springfield, ST 00000',
    phone:   '555-0100',
    phoneHref: 'tel:5550100',
    email:   'support@acme.example',
    emailHref: 'mailto:support@acme.example',
  };

  const D = {
    page:    '#08090e',
    panel:   '#0d1120',
    card:    '#111827',
    hover:   '#161e30',
    surface: '#1a2236',
    input:   '#0c1422',
    border:  '#1e2a3e',
    bsub:    '#111c2e',
    t1:      '#dce6f8',
    t2:      '#7e93b2',
    t3:      '#3d5070',
    t4:      '#233048',
  };

  // ─────────────────────────────────────────────────────────
  //  STATE
  // ─────────────────────────────────────────────────────────
  const parentOrg          = { id: rewst.getOrgId(), name: rewst._currentOrgName || 'Your Organization' };
  let   managedOrgs        = [];
  let   allForms           = [];
  const formOrgTrigger     = new Map();    // formId -> Map<orgId, triggerId>
  const formWorkflowIds    = new Set();    // workflow IDs that have a form trigger — feeds the fast-path execution query
  const workflowToForm     = new Map();    // workflowId -> formId, so we can map an execution back to the form it submitted
  let   selectedOrgId      = null;
  let   selectedFormId     = null;
  let   selectedExecutionId = null;        // when set, the main content shows an execution-detail view instead of recent/form
  let   currentTid         = null;
  let   homeQuery          = '';

  // ─────────────────────────────────────────────────────────
  //  UTILITIES
  // ─────────────────────────────────────────────────────────
  function initials(name) {
    if (!name) return '?';
    const p = name.trim().split(/\s+/);
    return (p[0][0] + (p[1]?.[0] || '')).toUpperCase();
  }

  function orgGradient(name) {
    const palette = [
      ['#009490', '#2BB5B6'], ['#4f79f5', '#9b77f5'], ['#20d5c4', '#4f79f5'],
      ['#f59e0b', '#ef4444'], ['#22d3a4', '#20d5c4'], ['#60a5fa', '#a78bfa'],
      ['#fb7185', '#f43f5e'], ['#34d399', '#059669'], ['#a78bfa', '#7c3aed'],
    ];
    let h = 0;
    for (const c of (name || '')) h = ((h * 31) + c.charCodeAt(0)) | 0;
    const [c1, c2] = palette[Math.abs(h) % palette.length];
    return `linear-gradient(135deg,${c1},${c2})`;
  }

  function emptyState(icon, title, desc) {
    return `<div style="display:flex;flex-direction:column;align-items:center;padding:36px 20px;text-align:center;">
      <div style="font-size:28px;margin-bottom:10px;opacity:0.2;">${icon}</div>
      <div style="font-size:13px;font-weight:500;color:${D.t2};margin-bottom:4px;">${title}</div>
      <div style="font-size:11px;color:${D.t3};line-height:1.5;">${desc}</div>
    </div>`;
  }

  function setStatus(msg, isError) {
    const el = document.getElementById('p-status');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = isError ? '#fca5a5' : 'rgba(255,255,255,0.35)';
  }

  function showToast(icon, title, sub) {
    document.getElementById('toast-icon').textContent  = icon;
    document.getElementById('toast-title').textContent = title;
    document.getElementById('toast-sub').textContent   = sub || '';
    const t = document.getElementById('p-toast');
    t.style.transform = 'translateY(0)';
    t.style.opacity   = '1';
    clearTimeout(window.__ptTimeout);
    window.__ptTimeout = setTimeout(() => {
      t.style.transform = 'translateY(60px)';
      t.style.opacity   = '0';
    }, 4500);
  }

  // Footer — Acme presence at the bottom of every view.
  // Two clusters: brand+address on the left, contact links on the right.
  // The grouping (instead of one long bullet-separated line) reads less as
  // boilerplate and more as a real footer. "Client Portal" label is dropped
  // because the nav already shows it.
  function footerHTML() {
    const c = ACME_CONTACT;
    return `<footer id="p-footer" style="display:flex;align-items:center;gap:18px;padding:10px 22px;border-top:1px solid ${D.border};background:${D.panel};flex-shrink:0;font-size:11px;color:${D.t3};flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:10px;min-width:0;">
        <img src="${LOGO_MARK_URL}" alt="Acme" style="height:18px;width:auto;object-fit:contain;opacity:0.7;display:block;flex-shrink:0;" onerror="this.style.display='none'">
        <span style="color:${D.t2};white-space:nowrap;">Acme Solutions Ltd</span>
        <span style="color:${D.t4};">·</span>
        <span style="color:${D.t3};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${c.address}</span>
      </div>
      <div style="margin-left:auto;display:flex;align-items:center;gap:12px;flex-shrink:0;">
        <a href="${c.phoneHref}" style="color:${D.t3};text-decoration:none;white-space:nowrap;" onmouseenter="this.style.color='${TEAL}'" onmouseleave="this.style.color='${D.t3}'">${c.phone}</a>
        <span style="color:${D.t4};">·</span>
        <a href="${c.emailHref}" style="color:${D.t3};text-decoration:none;white-space:nowrap;" onmouseenter="this.style.color='${TEAL}'" onmouseleave="this.style.color='${D.t3}'">${c.email}</a>
      </div>
    </footer>`;
  }

  function allOrgs() {
    // Parent org first, then clients sorted alphabetically (case-insensitive,
    // locale-aware). Avoids the API's arbitrary ordering and matches how
    // someone would scan a long client list.
    const tagged = managedOrgs.map(o => ({
      ...o,
      type: o.id === parentOrg.id ? 'parent' : 'client',
    }));
    return tagged.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'parent' ? -1 : 1;
      return (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
    });
  }

  function orgById(id) {
    return allOrgs().find(o => o.id === id) || null;
  }

  function formsForOrg(orgId) {
    if (!orgId) return [];
    if (formOrgTrigger.size === 0) return allForms;
    return allForms.filter(f => {
      const m = formOrgTrigger.get(f.id);
      return m && m.has(orgId);
    });
  }

  // ─────────────────────────────────────────────────────────
  //  RECENT SUBMISSIONS (per-org cache, 30-day window)
  // ─────────────────────────────────────────────────────────
  // Lives in the MAIN content area when no form is open — front-and-center
  // for the "what has been done for this client?" question. Cached so flip-
  // ping between clients doesn't re-fetch on every switch. Refreshed (a)
  // when first loaded for a sub-org, (b) after any successful submission
  // for that sub-org, (c) on manual refresh button.
  const recentSubmissions = new Map();   // orgId -> { items: [], loadedAt, loading }
  const RECENT_DAYS       = 30;
  const RECENT_LIMIT      = 100;         // hard cap — keep UI snappy on chatty clients

  async function loadRecentSubmissions(orgId, { force = false } = {}) {
    if (!orgId) return [];
    const cached = recentSubmissions.get(orgId);
    const FRESH_FOR_MS = 60_000;
    if (!force && cached && !cached.loading && Date.now() - cached.loadedAt < FRESH_FOR_MS) {
      return cached.items;
    }
    recentSubmissions.set(orgId, {
      items: cached?.items || [],
      loadedAt: cached?.loadedAt || 0,
      loading: true,
    });
    renderRecentActivity(orgId);  // surface loading state immediately

    try {
      // FAST PATH. Two key choices here, both ~10× faster than the naive call:
      //
      //   1) includeTriggerInfo: false
      //      Trigger-info enrichment runs an extra getContexts() per execution,
      //      which on Form Submissions can't be inferred from conductor.input
      //      and forces a real round-trip. That was the 20-second spike.
      //      We don't need it for the main render — workflow.id + our cached
      //      `workflowToForm` map give us everything (form name, click-through
      //      target). Submitter name is the only thing we lose; if needed we
      //      can background-enrich.
      //
      //   2) priorityWorkflowIds
      //      Tells the lib's chunked fetcher to scope the database query to
      //      just our form workflows. The backend filters server-side instead
      //      of us pulling every execution for the org and discarding 90%
      //      of them client-side. Massive win on chatty MSP orgs.
      const formWfIds = Array.from(formWorkflowIds);
      const fetchOpts = formWfIds.length > 0 ? { priorityWorkflowIds: formWfIds } : {};

      const execs = await rewst.getRecentExecutions(
        false,          // includeTriggerInfo — SKIP, we have what we need elsewhere
        RECENT_DAYS,
        null,           // any workflow (the priorityWorkflowIds option does the actual scoping)
        false,          // no raw context
        [orgId],
        fetchOpts
      );

      // Without trigger info, we filter by the workflow itself: it's a form
      // submission iff this org's workflow has a trigger of type Form Submission.
      // Our formWorkflowIds Set already encodes that check (built in loadData),
      // and priorityWorkflowIds usually filters to those upstream — but we
      // belt-and-brace here in case the backend returns adjacent rows.
      const items = (execs || [])
        .filter(e => formWorkflowIds.has(e.workflow?.id))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, RECENT_LIMIT);
      recentSubmissions.set(orgId, { items, loadedAt: Date.now(), loading: false });
      // Background-enrich with submitter names. Doesn't block the render.
      // Names trickle into rows in-place as they arrive, so scroll position
      // and the rest of the row stay put.
      enrichRecentWithUsers(orgId);
    } catch (err) {
      console.error('[Portal] loadRecentSubmissions failed', err);
      recentSubmissions.set(orgId, {
        items: cached?.items || [],
        loadedAt: Date.now(),
        loading: false,
        error: err.message,
      });
    }
    renderRecentActivity(orgId);
    return recentSubmissions.get(orgId).items;
  }

  // Background-enrich recent items with the submitter's name. We do this
  // separately from the main fetch (which uses includeTriggerInfo: false
  // for speed) because the name only comes from a per-execution context
  // fetch. Each result is patched into the item in-place AND the
  // corresponding row in the DOM gets its placeholder span updated — no
  // full re-render, scroll position preserved, no flicker.
  //
  // Aborts cleanly if the user switches clients mid-flight.
  async function enrichRecentWithUsers(orgId) {
    const cache = recentSubmissions.get(orgId);
    if (!cache?.items?.length) return;

    // Skip items already enriched (cache survives within a session)
    const needsEnrichment = cache.items.filter(it => !it._userResolved);
    if (!needsEnrichment.length) return;

    const BATCH = 6;
    for (let i = 0; i < needsEnrichment.length; i += BATCH) {
      // Bail out if the user navigated to a different client while we were
      // in flight. The enrichment for the abandoned org keeps any results
      // it already wrote to cache — no harm done.
      if (selectedOrgId !== orgId) return;

      const batch = needsEnrichment.slice(i, i + BATCH);
      await Promise.all(batch.map(async (item) => {
        try {
          const info = await rewst.getExecutionTriggerInfo(item.id, false, { timeout: 8000 });
          item._userResolved = true;     // mark even if no user found, so we don't retry on cache hit
          item._enrichedUser = info?.user || null;
          updateRowUserInDOM(item.id, item._enrichedUser);
        } catch (err) {
          // Mark as resolved-but-failed so we don't endlessly retry one
          // bad row. The DOM stays without a user line, which is fine.
          item._userResolved = true;
          item._enrichedUser = null;
        }
      }));
    }
  }

  // Patch a single row's submitter span in place. Looks up the row by the
  // execution id attribute we set in the row HTML. Safe to call when the
  // span isn't in the DOM (e.g. user navigated away) — just no-ops.
  function updateRowUserInDOM(executionId, user) {
    if (!user) return;
    const span = document.querySelector(`[data-recent-user-eid="${cssEscape(executionId)}"]`);
    if (!span) return;
    const name = user.firstName && user.lastName
      ? `${user.firstName} ${user.lastName}`
      : (user.username || user.email || '');
    if (!name) return;
    span.innerHTML = `<span style="color:${D.t4};">·</span><span>by ${escapeText(name)}</span>`;
  }

  // Minimal CSS.escape polyfill — we only need the attribute-selector case
  // for UUID-shaped execution ids. CSS.escape is widely available in modern
  // browsers, but fall back so we don't break in older runtimes.
  function cssEscape(s) {
    return (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  // Defensive timestamp parser — Rewst returns createdAt in several shapes
  // depending on the endpoint. ISO strings ("2026-05-21T10:30:00Z"), epoch
  // milliseconds (1716286200000), epoch seconds (1716286200), and any of
  // the above as a stringified number. Returns null when nothing parses,
  // so callers can hide the row instead of showing "Invalid Date".
  function parseTimestamp(v) {
    if (v == null) return null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === 'number') {
      // Heuristic: < 1e12 = seconds, otherwise milliseconds.
      const d = new Date(v < 1e12 ? v * 1000 : v);
      return isNaN(d.getTime()) ? null : d;
    }
    if (typeof v === 'string') {
      // Try ISO/RFC string parse first
      let d = new Date(v);
      if (!isNaN(d.getTime())) return d;
      // Stringified epoch
      const n = parseFloat(v);
      if (!isNaN(n)) {
        d = new Date(n < 1e12 ? n * 1000 : n);
        if (!isNaN(d.getTime())) return d;
      }
    }
    return null;
  }

  // Relative time formatter — "just now", "3m ago", "2h ago", "Mon", "Jun 4"
  function timeAgo(iso) {
    const d = parseTimestamp(iso);
    if (!d) return '';
    const diffSec = (Date.now() - d.getTime()) / 1000;
    if (diffSec < 45)        return 'just now';
    if (diffSec < 90)        return '1m ago';
    if (diffSec < 60 * 60)   return Math.round(diffSec / 60) + 'm ago';
    if (diffSec < 60 * 60 * 24) return Math.round(diffSec / 3600) + 'h ago';
    if (diffSec < 60 * 60 * 24 * 6) {
      return d.toLocaleDateString(undefined, { weekday: 'short' });
    }
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // Status dot color from execution status
  function statusDot(status) {
    const s = (status || '').toLowerCase();
    if (s === 'succeeded' || s === 'success' || s === 'completed') return TEAL;
    if (s === 'failed' || s === 'error') return '#f87171';
    return AMBER;  // running / pending / unknown
  }

  // Renders the recent-activity view into #p-content. Called as the default
  // view in showOrgView() (instead of the old "select a form" welcome state)
  // and as the destination after the "Done" button in the success card.
  //
  // The renderer is idempotent — it can be called multiple times safely
  // (initial paint shows loading, follow-up paint replaces with data).
  function renderRecentActivity(orgId) {
    const c = document.getElementById('p-content');
    if (!c || !orgId) return;
    // Don't clobber the form view or execution-detail view if either is open
    if (selectedFormId || selectedExecutionId) return;

    const cache = recentSubmissions.get(orgId);
    const items = cache?.items || [];
    const org   = orgById(orgId);
    if (!org) return;

    const statusCounts = items.reduce((acc, it) => {
      const s = (it.status || '').toLowerCase();
      if (s === 'succeeded' || s === 'success' || s === 'completed') acc.ok++;
      else if (s === 'failed' || s === 'error') acc.failed++;
      else acc.other++;
      return acc;
    }, { ok: 0, failed: 0, other: 0 });

    c.innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;padding:18px 24px;border-bottom:1px solid ${D.border};flex-shrink:0;background:${D.panel};">
        <div style="flex:1;min-width:0;">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:2px;">
            <div style="font-size:16px;font-weight:700;color:${D.t1};letter-spacing:-0.2px;">Recent activity</div>
            <span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:10px;background:${D.surface};color:${D.t2};border:1px solid ${D.border};">${cache?.loading ? '…' : items.length}</span>
          </div>
          <div style="font-size:12px;color:${D.t3};">${escapeText(org.name)} · last ${RECENT_DAYS} days</div>
        </div>
        ${items.length ? `
          <div style="display:flex;align-items:center;gap:8px;font-size:11px;color:${D.t3};">
            <span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:6px;height:6px;border-radius:50%;background:${TEAL};"></span>${statusCounts.ok}</span>
            ${statusCounts.failed ? `<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:6px;height:6px;border-radius:50%;background:#f87171;"></span>${statusCounts.failed}</span>` : ''}
            ${statusCounts.other ? `<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:6px;height:6px;border-radius:50%;background:${AMBER};"></span>${statusCounts.other}</span>` : ''}
          </div>
        ` : ''}
        <button id="recent-refresh" title="Refresh"
          style="background:none;border:1px solid ${D.border};border-radius:6px;cursor:pointer;color:${D.t3};padding:6px 10px;display:flex;align-items:center;gap:5px;font-size:11px;font-family:inherit;"
          onmouseenter="this.style.color='${TEAL}';this.style.borderColor='${TEAL_BDR}'"
          onmouseleave="this.style.color='${D.t3}';this.style.borderColor='${D.border}'">
          <span class="material-icons" style="font-size:14px;">refresh</span>
          Refresh
        </button>
      </div>

      <div id="recent-body" style="flex:1;overflow-y:auto;padding:16px 24px 32px;">
        ${recentActivityBodyHTML(cache, items)}
      </div>
    `;

    document.getElementById('recent-refresh')?.addEventListener('click', () => {
      loadRecentSubmissions(orgId, { force: true });
    });

    // Wire clickable rows → show the execution detail INSIDE the portal.
    // No more `window.top.location` navigation — that yanked the user out of
    // the iframe and the back button forced a re-login.
    c.querySelectorAll('[data-recent-exec-id]').forEach(el => {
      el.addEventListener('click', () => {
        const execId = el.dataset.recentExecId;
        if (execId) showExecutionDetail(execId);
      });
      el.addEventListener('mouseenter', function () {
        this.style.background = D.hover;
        this.style.borderColor = TEAL_BDR;
      });
      el.addEventListener('mouseleave', function () {
        this.style.background = D.card;
        this.style.borderColor = D.border;
      });
    });
  }

  function recentActivityBodyHTML(cache, items) {
    if (cache?.loading && items.length === 0) {
      return `<div style="display:flex;align-items:center;gap:8px;padding:24px 4px;font-size:13px;color:${D.t3};">
        <span class="material-icons" style="font-size:16px;animation:portal-spin 1s linear infinite;">refresh</span>
        Loading recent activity…
      </div>`;
    }
    if (cache?.error && items.length === 0) {
      return `<div style="padding:24px 4px;font-size:13px;color:#f87171;">Couldn't load recent activity: ${escapeText(cache.error)}</div>`;
    }
    if (!items.length) {
      return `<div style="display:flex;flex-direction:column;align-items:center;text-align:center;padding:60px 20px;opacity:0.85;">
        <span class="material-icons" style="font-size:42px;color:${D.t4};margin-bottom:14px;">history</span>
        <div style="font-size:14px;font-weight:600;color:${D.t2};margin-bottom:4px;">No submissions in the last ${RECENT_DAYS} days</div>
        <div style="font-size:12px;color:${D.t3};line-height:1.5;max-width:380px;">When forms are submitted for this client, they'll appear here with status, who submitted, and when.</div>
      </div>`;
    }
    return items.map(it => {
      // Map this execution back to a form via the workflowToForm lookup we
      // populated at load time. No dependency on triggerInfo (which we skipped
      // for the fast path) — workflow.id is on every execution.
      const wfId      = it.workflow?.id;
      const fid       = workflowToForm.get(wfId) || '';
      const form      = fid ? allForms.find(f => f.id === fid) : null;
      const fname     = escapeText(form?.name || it.workflow?.name || 'Form submission');
      const createdAt = parseTimestamp(it.createdAt);
      const when      = createdAt ? timeAgo(createdAt) : '';
      const whenAbs   = createdAt ? createdAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
      const dot       = statusDot(it.status);
      const status    = (it.status || '').toLowerCase();
      const statusLbl = status === 'succeeded' || status === 'success' || status === 'completed' ? 'Succeeded'
                       : status === 'failed' || status === 'error' ? 'Failed'
                       : (it.status ? it.status[0].toUpperCase() + it.status.slice(1).toLowerCase() : 'Pending');

      // Row is clickable → opens the in-portal execution detail view.
      const clickable = !!it.id;

      // Submitter span — empty placeholder by default, filled in either by
      // already-cached enrichment (item._enrichedUser) or by the background
      // enricher as it completes per-execution context fetches.
      let userHTML = '';
      if (it._enrichedUser) {
        const u = it._enrichedUser;
        const n = u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : (u.username || u.email || '');
        if (n) userHTML = `<span style="color:${D.t4};">·</span><span>by ${escapeText(n)}</span>`;
      }

      return `<div ${clickable ? `data-recent-exec-id="${escapeAttr(it.id)}"` : ''} style="display:flex;align-items:center;gap:14px;padding:14px 16px;background:${D.card};border:1px solid ${D.border};border-radius:8px;margin-bottom:8px;${clickable ? 'cursor:pointer;' : ''}transition:background 0.15s, border-color 0.15s;">
        <div style="width:8px;height:8px;border-radius:50%;background:${dot};flex-shrink:0;" title="${escapeAttr(statusLbl)}"></div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:13px;font-weight:600;color:${D.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:3px;">${fname}</div>
          <div style="font-size:11px;color:${D.t3};display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span title="${escapeAttr(whenAbs)}">${when}</span>
            <span data-recent-user-eid="${escapeAttr(it.id)}">${userHTML}</span>
            <span style="color:${D.t4};">·</span>
            <span style="color:${dot};font-weight:600;">${statusLbl}</span>
          </div>
        </div>
        ${clickable ? `<span class="material-icons" style="font-size:16px;color:${D.t4};flex-shrink:0;" title="View submission details">chevron_right</span>` : ''}
      </div>`;
    }).join('');
  }

  // ─────────────────────────────────────────────────────────
  //  SHELL
  // ─────────────────────────────────────────────────────────
  function buildShell() {
    container.style.cssText = `height:100vh;overflow:hidden;display:flex;flex-direction:column;background:${D.page};`;

    container.innerHTML = `
      <header id="p-nav" style="display:flex;align-items:center;height:52px;padding:0 18px;background:${NAV_BG};flex-shrink:0;gap:10px;position:relative;z-index:20;">
        <a href="#" onclick="return false" style="display:flex;align-items:center;flex-shrink:0;">
          <img src="${LOGO_URL}" alt="Acme" style="height:26px;width:auto;object-fit:contain;display:block;">
        </a>
        <div style="width:1px;height:16px;background:rgba(255,255,255,0.12);flex-shrink:0;"></div>
        <span style="font-size:11px;font-weight:500;color:rgba(255,255,255,0.4);letter-spacing:0.6px;text-transform:uppercase;">Client Portal</span>
        <div id="nav-ctx" style="display:flex;align-items:center;gap:8px;"></div>
        <div id="p-status" style="font-size:11px;color:rgba(255,255,255,0.3);margin-left:4px;"></div>
        <div style="flex:1;"></div>
        <div style="display:flex;align-items:center;gap:6px;padding:3px 10px 3px 5px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:20px;">
          <div style="width:20px;height:20px;border-radius:50%;background:${TEAL};display:flex;align-items:center;justify-content:center;font-size:8px;font-weight:700;color:#fff;">${initials(parentOrg.name)}</div>
          <span style="font-size:11px;color:rgba(255,255,255,0.55);font-weight:500;max-width:130px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${parentOrg.name}</span>
        </div>
      </header>

      <div id="p-body" style="flex:1;display:flex;overflow:hidden;"></div>

      <div id="p-toast" style="position:fixed;bottom:20px;right:20px;background:${D.card};border:1px solid ${D.border};border-radius:10px;padding:12px 16px;display:flex;align-items:center;gap:10px;z-index:300;transform:translateY(60px);opacity:0;transition:all 0.28s cubic-bezier(0.2,0.8,0.2,1);box-shadow:0 16px 40px rgba(0,0,0,0.5);min-width:240px;">
        <div id="toast-icon" style="width:28px;height:28px;border-radius:7px;background:${TEAL_BG};border:1px solid ${TEAL_BDR};display:flex;align-items:center;justify-content:center;font-size:14px;flex-shrink:0;">✅</div>
        <div>
          <div id="toast-title" style="font-size:13px;font-weight:600;color:${D.t1};">Form submitted</div>
          <div id="toast-sub" style="font-size:11px;color:${D.t3};margin-top:1px;"></div>
        </div>
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  NAV CONTEXT  (back button in org view)
  // ─────────────────────────────────────────────────────────
  function updateNavContext() {
    const ctx = document.getElementById('nav-ctx');
    if (!ctx) return;

    if (!selectedOrgId) {
      ctx.innerHTML = '';
      return;
    }

    ctx.innerHTML = `
      <div style="width:1px;height:16px;background:rgba(255,255,255,0.12);flex-shrink:0;"></div>
      <button id="nav-back" style="display:flex;align-items:center;gap:5px;background:none;border:none;cursor:pointer;font-size:11px;color:rgba(255,255,255,0.45);font-family:inherit;padding:0;transition:color 0.15s;letter-spacing:0.3px;">
        <span class="material-icons" style="font-size:13px;">arrow_back</span>
        Clients
      </button>
    `;

    const back = document.getElementById('nav-back');
    back.addEventListener('click', goHome);
    back.addEventListener('mouseenter', function () { this.style.color = 'rgba(255,255,255,0.75)'; });
    back.addEventListener('mouseleave', function () { this.style.color = 'rgba(255,255,255,0.45)'; });
  }

  // ─────────────────────────────────────────────────────────
  //  HOME VIEW
  // ─────────────────────────────────────────────────────────
  function showHome() {
    selectedOrgId  = null;
    selectedFormId = null;
    currentTid     = null;
    homeQuery      = '';
    updateNavContext();

    // Body container is a column: scrollable content above, footer below.
    // overflow:hidden on the wrapper so the rocket decoration can be
    // absolutely positioned without overflowing the viewport.
    const body = document.getElementById('p-body');
    body.style.flexDirection = 'column';
    body.style.overflow      = 'hidden';

    const clientCount = allOrgs().filter(o => o.type === 'client').length;

    body.innerHTML = `
      <div style="flex:1;overflow-y:auto;padding:28px 44px 40px;">
        <!-- Header row: title + count chip on the left, search inline on the
             right. Single row gives the page a tighter, more grounded feel
             than stacking everything vertically. -->
        <div style="display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:6px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:10px;">
            <div style="font-size:20px;font-weight:700;color:${D.t1};letter-spacing:-0.3px;">Client Organizations</div>
            <span id="home-client-count" style="font-size:11px;font-weight:600;padding:2px 9px;border-radius:10px;background:${AMBER_BG};color:${AMBER};border:1px solid rgba(245,158,11,0.25);">${clientCount}</span>
          </div>

          <div style="position:relative;width:320px;max-width:100%;flex-shrink:0;">
            <span class="material-icons" style="position:absolute;left:12px;top:50%;transform:translateY(-50%);font-size:16px;color:${D.t3};pointer-events:none;">search</span>
            <input id="home-search" type="text" placeholder="Search clients…" autocomplete="off"
              style="width:100%;background:${D.card};border:1px solid ${D.border};border-radius:8px;padding:9px 12px 9px 38px;font-size:13px;color:${D.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.15s;"
              onfocus="this.style.borderColor='${TEAL}';this.style.boxShadow='0 0 0 3px ${TEAL_BG}'"
              onblur="this.style.borderColor='${D.border}';this.style.boxShadow='none'">
          </div>
        </div>

        <div style="font-size:13px;color:${D.t2};margin-bottom:20px;">Select a client to view and submit their available forms.</div>

        <div id="org-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;">
          ${renderOrgCards('')}
        </div>
      </div>
      ${footerHTML()}
    `;

    document.getElementById('home-search').addEventListener('input', function () {
      homeQuery = this.value;
      document.getElementById('org-grid').innerHTML = renderOrgCards(homeQuery);
      bindOrgCardClicks();
    });

    bindOrgCardClicks();
  }

  function renderOrgCards(query) {
    const q = (query || '').toLowerCase();
    const orgs = allOrgs().filter(o => !q || o.name.toLowerCase().includes(q));

    // No matches at all → distinguish "no clients exist" from "search excluded them"
    if (!orgs.length) {
      if (q) {
        return `<div style="grid-column:1/-1;padding:48px 0;text-align:center;color:${D.t3};font-size:13px;">No organizations match "${escapeAttr(query)}"</div>`;
      }
      return `<div style="grid-column:1/-1;display:flex;flex-direction:column;align-items:center;padding:64px 20px;text-align:center;border:1px dashed ${D.border};border-radius:10px;background:${D.card};">
        <span class="material-icons" style="font-size:36px;color:${D.t4};margin-bottom:12px;">groups</span>
        <div style="font-size:14px;font-weight:600;color:${D.t2};margin-bottom:4px;">No client organizations yet</div>
        <div style="font-size:12px;color:${D.t3};line-height:1.5;max-width:380px;">Once Acme is set up to manage customer orgs in Rewst, they'll appear here automatically.</div>
      </div>`;
    }

    return orgs.map(org => {
      const count    = formsForOrg(org.id).length;
      const grad     = orgGradient(org.name);
      const isEmpty  = count === 0;
      const isParent = org.type === 'parent';

      const badge = isParent
        ? `<span style="font-size:9px;font-weight:700;letter-spacing:0.8px;padding:2px 7px;border-radius:4px;background:${AMBER_BG};color:${AMBER};border:1px solid rgba(245,158,11,0.25);text-transform:uppercase;">Parent</span>`
        : '';

      // Pill-style form count — quick visual scan. Teal when forms exist,
      // muted when zero so empty clients fade into the background.
      const countPill = `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;padding:2px 8px;border-radius:10px;background:${isEmpty ? D.surface : TEAL_BG};color:${isEmpty ? D.t3 : TEAL};border:1px solid ${isEmpty ? D.border : TEAL_BDR};">
        <span class="material-icons" style="font-size:11px;">${isEmpty ? 'remove' : 'description'}</span>
        ${count}
      </span>`;

      return `<div data-orgid="${org.id}" class="org-card" style="display:flex;align-items:center;gap:14px;padding:16px 18px;background:${D.card};border:1px solid ${D.border};border-radius:10px;cursor:pointer;transition:all 0.18s;opacity:${isEmpty ? '0.7' : '1'};">
        <div style="width:42px;height:42px;border-radius:10px;background:${grad};display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:700;color:#fff;flex-shrink:0;">${initials(org.name)}</div>
        <div style="flex:1;min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
            <div style="font-size:14px;font-weight:600;color:${D.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeText(org.name)}</div>
            ${badge}
          </div>
          ${countPill}
        </div>
        <span class="material-icons" style="font-size:16px;color:${D.t4};flex-shrink:0;">chevron_right</span>
      </div>`;
    }).join('');
  }

  // Tiny HTML-escape helpers for any user-provided strings rendered via
  // innerHTML. Org names come from the Rewst API and should be safe, but
  // we treat them defensively so the org grid is never a XSS surface.
  function escapeText(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
  function escapeAttr(s) {
    return escapeText(s);
  }

  function bindOrgCardClicks() {
    document.querySelectorAll('.org-card').forEach(el => {
      el.addEventListener('click', () => pickOrg(el.dataset.orgid));
      el.addEventListener('mouseenter', function () {
        this.style.background  = D.hover;
        this.style.borderColor = TEAL_BDR;
        this.style.transform   = 'translateY(-1px)';
        this.style.boxShadow   = `0 6px 20px rgba(0,0,0,0.35)`;
      });
      el.addEventListener('mouseleave', function () {
        this.style.background  = D.card;
        this.style.borderColor = D.border;
        this.style.transform   = 'translateY(0)';
        this.style.boxShadow   = 'none';
      });
    });
  }

  function goHome() {
    // Restore parent org context before leaving org view, so any subsequent
    // calls (e.g. re-loading forms) run against the right tenant.
    rewst.orgId = parentOrg.id;
    showHome();
  }

  // ─────────────────────────────────────────────────────────
  //  ORG VIEW
  // ─────────────────────────────────────────────────────────
  function showOrgView() {
    // Switch rewst's org context to the selected sub-org so ALL library calls
    // (getEvaluatedForm, runWorkflowSmart from enumSourceWorkflow loaders,
    // submitForm) run in that org's context. This is the core of the portal.
    rewst.orgId = selectedOrgId;

    const org  = orgById(selectedOrgId);
    const grad = orgGradient(org.name);

    const body = document.getElementById('p-body');
    // Switch p-body to column so we can stack [workspace row] + [footer]
    body.style.flexDirection = 'column';
    body.style.overflow      = 'hidden';
    body.innerHTML = `
    <div style="flex:1;display:flex;min-height:0;">
      <aside id="p-left" style="width:272px;min-width:272px;background:${D.panel};border-right:1px solid ${D.border};display:flex;flex-direction:column;overflow:hidden;position:relative;">

        <div style="padding:10px 10px 0;">
          <div id="sidebar-org-btn" style="display:flex;align-items:center;gap:9px;padding:9px 10px;background:${D.surface};border:1px solid ${D.border};border-radius:8px;cursor:pointer;transition:border-color 0.15s;" title="Switch organization">
            <div style="width:28px;height:28px;border-radius:7px;background:${grad};display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:#fff;flex-shrink:0;">${initials(org.name)}</div>
            <div style="flex:1;min-width:0;">
              <div style="font-size:12px;font-weight:600;color:${D.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${org.name}</div>
              <div style="font-size:12px;color:${D.t3};">Click to switch client</div>
            </div>
            <span class="material-icons" style="font-size:15px;color:${D.t3};">unfold_more</span>
          </div>
          <div id="sidebar-org-dd" style="display:none;position:absolute;left:10px;right:10px;background:${D.card};border:1px solid ${D.border};border-radius:8px;box-shadow:0 12px 32px rgba(0,0,0,0.5);z-index:100;overflow:hidden;margin-top:4px;">
            <div style="display:flex;align-items:center;gap:7px;padding:9px 11px;border-bottom:1px solid ${D.bsub};">
              <span class="material-icons" style="font-size:13px;color:${D.t3};">search</span>
              <input id="sidebar-org-search" type="text" placeholder="Search clients…" autocomplete="off"
                style="flex:1;border:none;outline:none;font-size:12px;font-family:inherit;color:${D.t1};background:transparent;">
            </div>
            <div id="sidebar-org-list" style="max-height:220px;overflow-y:auto;padding:5px;"></div>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px 6px;">
          <span style="font-size:10px;font-weight:700;color:${D.t3};text-transform:uppercase;letter-spacing:1px;">Forms</span>
          <span id="form-count" style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:8px;background:${D.surface};color:${D.t2};border:1px solid ${D.border};">—</span>
        </div>
        <div style="padding:0 10px 8px;">
          <div style="display:flex;align-items:center;gap:6px;background:${D.input};border:1px solid ${D.border};border-radius:7px;padding:7px 10px;">
            <span class="material-icons" style="font-size:13px;color:${D.t3};">search</span>
            <input id="form-search" type="text" placeholder="Search forms…"
              style="flex:1;border:none;outline:none;font-size:12px;font-family:inherit;background:transparent;color:${D.t1};">
          </div>
        </div>
        <div id="form-list" style="flex:1;overflow-y:auto;padding:0 6px 12px;"></div>
      </aside>

      <div id="p-content" style="flex:1;display:flex;flex-direction:column;overflow:hidden;background:${D.page};"></div>
    </div>
    ${footerHTML()}
    `;

    // ── Org switcher behavior ──
    const orgBtn    = document.getElementById('sidebar-org-btn');
    const orgDd     = document.getElementById('sidebar-org-dd');
    const orgSearch = document.getElementById('sidebar-org-search');

    orgBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = orgDd.style.display !== 'none';
      if (isOpen) {
        orgDd.style.display = 'none';
      } else {
        orgDd.style.display = 'block';
        orgBtn.style.borderColor = TEAL;
        renderSidebarOrgList('');
        setTimeout(() => {
          orgSearch.focus();
          document.addEventListener('click', closeSidebarOrgDd, { once: true });
        }, 10);
      }
    });

    orgSearch.addEventListener('input', () => renderSidebarOrgList(orgSearch.value));

    function closeSidebarOrgDd(e) {
      const left = document.getElementById('p-left');
      if (left && left.contains(e.target)) {
        document.addEventListener('click', closeSidebarOrgDd, { once: true });
      } else {
        orgDd.style.display = 'none';
        orgBtn.style.borderColor = D.border;
      }
    }

    function renderSidebarOrgList(q) {
      const query = (q || '').toLowerCase();
      const list  = document.getElementById('sidebar-org-list');
      if (!list) return;
      const orgs = allOrgs().filter(o => !query || o.name.toLowerCase().includes(query));
      list.innerHTML = orgs.map(o => {
        const isSel = o.id === selectedOrgId;
        const cnt   = formsForOrg(o.id).length;
        return `<div data-switch-org="${o.id}" style="display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:6px;cursor:pointer;background:${isSel ? TEAL_BG : 'transparent'};">
          <div style="width:24px;height:24px;border-radius:6px;background:${orgGradient(o.name)};display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;color:#fff;flex-shrink:0;">${initials(o.name)}</div>
          <div style="flex:1;min-width:0;">
            <div style="font-size:12px;font-weight:500;color:${isSel ? TEAL : D.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${o.name}</div>
            <div style="font-size:10px;color:${D.t3};">${cnt} form${cnt !== 1 ? 's' : ''}</div>
          </div>
          ${isSel ? `<span class="material-icons" style="font-size:13px;color:${TEAL};">check</span>` : ''}
        </div>`;
      }).join('') || `<div style="padding:16px;text-align:center;font-size:12px;color:${D.t3};">No results</div>`;

      list.querySelectorAll('[data-switch-org]').forEach(el => {
        el.addEventListener('click', () => {
          orgDd.style.display = 'none';
          const newOrgId = el.dataset.switchOrg;
          if (newOrgId !== selectedOrgId) pickOrg(newOrgId);
        });
        el.addEventListener('mouseenter', function () {
          if (this.dataset.switchOrg !== selectedOrgId) this.style.background = D.hover;
        });
        el.addEventListener('mouseleave', function () {
          if (this.dataset.switchOrg !== selectedOrgId) this.style.background = 'transparent';
        });
      });
    }

    document.getElementById('form-search').addEventListener('input', renderFormList);

    renderFormList();
    // Default view when no form is open: recent activity for this client.
    // Renders an immediate (cached or loading) state, then loadRecentSubmissions
    // will re-render once the fetch settles.
    renderRecentActivity(selectedOrgId);
    loadRecentSubmissions(selectedOrgId);
  }

  // ─────────────────────────────────────────────────────────
  //  EXECUTION DETAIL  (in-portal, no leaving the iframe)
  // ─────────────────────────────────────────────────────────
  // Clicking a recent row routes here instead of out to the Rewst
  // platform. Keeps the user inside the portal — no auth flicker on
  // back, no lost client/scroll state. Pulls full execution data
  // (status, who, when, submitted inputs, output, errors) via
  // getExecutionStatus(includeOutput=true, includeTriggerInfo=true).
  async function showExecutionDetail(executionId) {
    if (!selectedOrgId || !executionId) return;
    selectedExecutionId = executionId;

    // Pre-fill from the recent cache so the user sees something useful
    // immediately (form name, status, when) while the full detail fetch
    // is in flight. Avoids the "blank screen for 1-2 seconds" feeling.
    const cache = recentSubmissions.get(selectedOrgId);
    const cachedItem = cache?.items?.find(it => it.id === executionId);

    renderExecutionDetail({ loading: true, cached: cachedItem });

    try {
      const detail = await rewst.getExecutionStatus(executionId, true, true, selectedOrgId);
      // Guard: user might have navigated away during the fetch
      if (selectedExecutionId !== executionId) return;
      renderExecutionDetail({ loading: false, detail, cached: cachedItem });
    } catch (err) {
      if (selectedExecutionId !== executionId) return;
      console.error('[Portal] getExecutionStatus failed', err);
      renderExecutionDetail({ loading: false, error: err.message, cached: cachedItem });
    }
  }

  function renderExecutionDetail({ loading, detail, error, cached }) {
    const c = document.getElementById('p-content');
    if (!c) return;

    // Resolve the bits we want to surface from either the cached recent-item
    // (instant) or the full fetched detail (richer). The header reads the
    // cached version on first paint so it doesn't flicker once the fetch
    // settles — they're consistent.
    const wfId      = detail?.execution?.workflow?.id || cached?.workflow?.id;
    const fid       = workflowToForm.get(wfId) || '';
    const form      = fid ? allForms.find(f => f.id === fid) : null;
    const fname     = escapeText(form?.name || detail?.execution?.workflow?.name || cached?.workflow?.name || 'Form submission');
    const createdRaw = detail?.execution?.createdAt || cached?.createdAt;
    const updatedRaw = detail?.execution?.updatedAt || cached?.updatedAt;
    const createdAt  = parseTimestamp(createdRaw);
    const updatedAt  = parseTimestamp(updatedRaw);
    const when       = createdAt ? timeAgo(createdAt) : '';
    const whenAbs    = createdAt ? createdAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    // Duration: time between execution start (createdAt) and finish (updatedAt).
    // Only meaningful when both timestamps are valid AND there's a real gap
    // (queued-but-not-run executions can share both timestamps).
    const durationMs = createdAt && updatedAt ? Math.max(0, updatedAt.getTime() - createdAt.getTime()) : 0;
    const durationLbl = durationMs >= 1000 ? formatDuration(durationMs) : '';
    const status    = (detail?.execution?.status || cached?.status || '').toLowerCase();
    const dot       = statusDot(status);
    const statusLbl = status === 'succeeded' || status === 'success' || status === 'completed' ? 'Succeeded'
                     : status === 'failed' || status === 'error' ? 'Failed'
                     : (status ? status[0].toUpperCase() + status.slice(1) : 'Pending');

    // Split the raw input into two buckets:
    //
    //   1) Form inputs — keys that match a field defined on the form schema.
    //      These are what the technician actually filled in. We render them
    //      first, with the form's human-readable labels instead of raw
    //      machine names (e.g. "Mailbox Owner" not "mailbox_owner").
    //
    //   2) Context — everything else (org_id, org_name, etc.). These are
    //      passed to the workflow by Rewst but weren't typed by the user.
    //      We show them in a secondary section, dimmer, so they don't drown
    //      out the actually-submitted values.
    //
    // Source of truth is detail.input (= conductor.input). triggerInfo's
    // submittedInputs is a cleaned-up version but the lib's heuristics can
    // miss form fields, so we use the raw input and split ourselves.
    const rawInput = detail?.input || detail?.triggerInfo?.submittedInputs || null;

    // Build name → label and name → field-order map from the form schema
    const fieldLabels = new Map();   // schema.name -> schema.label (or schema.name as fallback)
    const fieldOrder  = new Map();   // schema.name -> form-field index (for stable ordering)
    if (form?.fields) {
      form.fields.forEach((f, idx) => {
        const name = f.schema?.name;
        if (!name) return;
        fieldLabels.set(name, f.schema?.label || name);
        fieldOrder.set(name, idx);
      });
    }

    let formInputs    = null;
    let contextInputs = null;
    if (rawInput && typeof rawInput === 'object') {
      const entries = Object.entries(rawInput);
      const formEntries    = entries.filter(([k]) => fieldLabels.has(k));
      const contextEntries = entries.filter(([k]) => !fieldLabels.has(k));

      // Sort form entries by their order on the form so the detail view
      // matches the order the technician saw when submitting.
      formEntries.sort((a, b) => (fieldOrder.get(a[0]) ?? 0) - (fieldOrder.get(b[0]) ?? 0));

      if (formEntries.length)    formInputs    = Object.fromEntries(formEntries);
      if (contextEntries.length) contextInputs = Object.fromEntries(contextEntries);

      // Edge case: no form schema loaded (form not in allForms cache). Just
      // show everything under "Form inputs" rather than burying it all in
      // context.
      if (!formInputs && !fieldLabels.size && contextInputs) {
        formInputs    = contextInputs;
        contextInputs = null;
      }
    }

    // User: from triggerInfo (full detail) or the recent enrichment cache
    const u = detail?.triggerInfo?.user || cached?._enrichedUser;
    const userName = u
      ? (u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : (u.username || u.email || ''))
      : '';

    // Errors: conductor.errors array (or detail.errors). May be objects or strings.
    const errors = Array.isArray(detail?.errors) ? detail.errors : [];

    // Workflow output: what the execution actually produced. Lives at
    // detail.output (top-level, from includeOutput=true) or as conductor.output
    // on the execution. Often the most interesting data for the technician —
    // for a mailbox-quota check, this is where the actual numbers come back.
    let workflowOutput = detail?.output;
    if (!workflowOutput || (typeof workflowOutput === 'object' && Object.keys(workflowOutput).length === 0)) {
      // Fall back to conductor.output if top-level output was filtered/empty
      const conductorOutput = detail?.execution?.conductor?.output;
      if (conductorOutput && typeof conductorOutput === 'object' && Object.keys(conductorOutput).length > 0) {
        workflowOutput = conductorOutput;
      } else {
        workflowOutput = null;
      }
    }

    c.innerHTML = `
      <!-- Header with back button + form name + status badge -->
      <div style="display:flex;align-items:center;gap:14px;padding:14px 22px;border-bottom:1px solid ${D.border};flex-shrink:0;background:${D.panel};">
        <button id="exec-back" title="Back to recent"
          style="background:none;border:1px solid ${D.border};border-radius:6px;cursor:pointer;color:${D.t2};padding:6px 10px;display:flex;align-items:center;gap:5px;font-size:12px;font-family:inherit;"
          onmouseenter="this.style.color='${TEAL}';this.style.borderColor='${TEAL_BDR}'"
          onmouseleave="this.style.color='${D.t2}';this.style.borderColor='${D.border}'">
          <span class="material-icons" style="font-size:14px;">arrow_back</span>
          Back
        </button>
        <div style="width:8px;height:8px;border-radius:50%;background:${dot};flex-shrink:0;" title="${escapeAttr(statusLbl)}"></div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:15px;font-weight:700;color:${D.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-0.2px;">${fname}</div>
          <div style="font-size:11px;color:${D.t3};margin-top:2px;">Submission details</div>
        </div>
        <span style="font-size:11px;font-weight:600;padding:3px 10px;border-radius:10px;color:${dot};background:${status === 'succeeded' || status === 'success' || status === 'completed' ? TEAL_BG : status === 'failed' || status === 'error' ? 'rgba(248,113,113,0.10)' : AMBER_BG};border:1px solid ${status === 'succeeded' || status === 'success' || status === 'completed' ? TEAL_BDR : status === 'failed' || status === 'error' ? 'rgba(248,113,113,0.30)' : 'rgba(245,158,11,0.25)'};">${statusLbl}</span>
      </div>

      <!-- Detail body -->
      <div style="flex:1;overflow-y:auto;padding:22px 24px 32px;">
        <!-- Metadata: when + who + duration -->
        <div style="display:flex;align-items:center;gap:16px;font-size:12px;color:${D.t2};margin-bottom:22px;flex-wrap:wrap;">
          ${createdAt ? `<div style="display:flex;align-items:center;gap:6px;">
            <span class="material-icons" style="font-size:14px;color:${D.t3};">schedule</span>
            <span>${escapeText(whenAbs)} (${when})</span>
          </div>` : ''}
          ${userName ? `<div style="display:flex;align-items:center;gap:6px;">
            <span class="material-icons" style="font-size:14px;color:${D.t3};">person</span>
            <span>${escapeText(userName)}</span>
          </div>` : ''}
          ${durationLbl ? `<div style="display:flex;align-items:center;gap:6px;" title="Time from execution start to finish">
            <span class="material-icons" style="font-size:14px;color:${D.t3};">timer</span>
            <span>${escapeText(durationLbl)}</span>
          </div>` : ''}
        </div>

        ${loading ? `
          <div style="display:flex;align-items:center;gap:8px;padding:16px 0;font-size:13px;color:${D.t3};">
            <span class="material-icons" style="font-size:16px;animation:portal-spin 1s linear infinite;">refresh</span>
            Loading submission details…
          </div>
        ` : ''}

        ${error ? `
          <div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.25);border-left:3px solid #f87171;border-radius:6px;padding:12px 14px;margin-bottom:18px;font-size:13px;color:#fca5a5;">
            Couldn't load full detail: ${escapeText(error)}
          </div>
        ` : ''}

        ${errors.length ? `
          <div style="margin-bottom:24px;">
            <div style="font-size:11px;font-weight:700;color:${D.t3};text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Errors</div>
            ${errors.map(e => `
              <div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.25);border-left:3px solid #f87171;border-radius:6px;padding:12px 14px;margin-bottom:8px;font-size:13px;color:#fca5a5;font-family:'SF Mono', Menlo, monospace;white-space:pre-wrap;word-break:break-word;">${escapeText(typeof e === 'string' ? e : (e?.message || JSON.stringify(e)))}</div>
            `).join('')}
          </div>
        ` : ''}

        ${!loading && formInputs ? renderKeyValueTable('Submitted inputs', formInputs, fieldLabels) : ''}

        ${!loading && workflowOutput ? renderKeyValueTable('Workflow output', workflowOutput) : ''}

        ${!loading && contextInputs ? renderKeyValueTable('Context', contextInputs, null, { muted: true, collapsible: true }) : ''}

        ${!loading && !formInputs && !workflowOutput && !contextInputs && !error && !errors.length ? `
          <div style="font-size:13px;color:${D.t3};padding:12px 0;">No submitted input or output data is available for this execution.</div>
        ` : ''}
      </div>
    `;

    document.getElementById('exec-back')?.addEventListener('click', () => {
      selectedExecutionId = null;
      renderRecentActivity(selectedOrgId);
    });
  }

  // Renders a key/value section: section heading + a 2-column table styled
  // for the dark theme.
  //
  //   labelMap    optional Map<key, label> — translates machine names like
  //               "mailbox_name" to human labels like "Mailbox Name". Falls
  //               back to the raw key when not provided.
  //   opts.muted  applies a lower-contrast style to the whole section
  //               (used for the Context block so it doesn't compete with
  //               the actual form inputs above)
  //   opts.collapsible  renders with a <details> wrapper, collapsed by
  //                     default — keeps secondary noise out of the way
  function renderKeyValueTable(heading, obj, labelMap, opts) {
    if (!obj || typeof obj !== 'object') return '';
    const entries = Object.entries(obj);
    if (!entries.length) return '';

    const muted       = !!opts?.muted;
    const collapsible = !!opts?.collapsible;
    const valColor    = muted ? D.t2 : D.t1;
    const keyColor    = D.t3;

    const rowsHTML = entries.map(([k, v], idx) => {
      // Prefer the form's label; fall back to a humanized version of the raw key
      const labelText = labelMap?.get(k) || humanizeKey(k);
      return `
        <div style="display:flex;align-items:flex-start;gap:14px;padding:10px 14px;${idx > 0 ? `border-top:1px solid ${D.bsub};` : ''}">
          <div style="font-size:12px;color:${keyColor};min-width:160px;max-width:200px;flex-shrink:0;word-break:break-word;">${escapeText(labelText)}</div>
          <div style="flex:1;font-size:13px;color:${valColor};word-break:break-word;">${renderValueHTML(v)}</div>
        </div>
      `;
    }).join('');

    const sectionHeading = `<div style="font-size:11px;font-weight:700;color:${D.t3};text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">${escapeText(heading)}${muted ? ` <span style="font-weight:500;color:${D.t4};text-transform:none;letter-spacing:0;">(passed by Rewst)</span>` : ''}</div>`;
    const tableHTML = `<div style="background:${D.card};border:1px solid ${D.border};border-radius:8px;overflow:hidden;${muted ? `opacity:0.85;` : ''}">${rowsHTML}</div>`;

    if (collapsible) {
      return `
        <details style="margin-bottom:18px;">
          <summary style="cursor:pointer;list-style:none;margin-bottom:8px;">
            <div style="display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:700;color:${D.t3};text-transform:uppercase;letter-spacing:1px;">
              <span class="material-icons" style="font-size:14px;">expand_more</span>
              ${escapeText(heading)} <span style="font-weight:500;color:${D.t4};text-transform:none;letter-spacing:0;">(${entries.length} · click to expand)</span>
            </div>
          </summary>
          ${tableHTML}
        </details>
      `;
    }
    return `<div style="margin-bottom:18px;">${sectionHeading}${tableHTML}</div>`;
  }

  // Turn snake_case_keys into "Snake Case Keys" — only used when we don't
  // have a form-defined label and the raw key would be ugly.
  function humanizeKey(k) {
    return String(k)
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase())
      .trim();
  }

  // Format a millisecond duration as a compact human string:
  //   "1.2s"    < 1m
  //   "3m 12s"  < 1h
  //   "1h 14m"  >= 1h
  function formatDuration(ms) {
    const totalSec = Math.round(ms / 1000);
    if (totalSec < 60) return (ms / 1000).toFixed(1) + 's';
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec % 60;
    if (minutes < 60) return `${minutes}m ${seconds}s`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m`;
  }

  // Smart value renderer used by renderKeyValueTable. Replaces the naive
  // JSON.stringify dump with type-aware rendering:
  //   - null/undefined/'' → "—"
  //   - scalar             → plain text
  //   - array of scalars   → comma-separated chips
  //   - array of objects   → indented nested rows
  //   - object             → indented nested key/value mini-table
  //   - deeply nested      → falls back to pre-formatted JSON
  //
  // depth caps the recursion so a pathologically nested workflow output
  // doesn't blow up the layout.
  function renderValueHTML(value, depth = 0) {
    if (value === null || value === undefined || value === '') {
      return `<span style="color:${D.t4};">—</span>`;
    }
    if (typeof value !== 'object') {
      return escapeText(String(value));
    }
    if (depth >= 3) {
      // Bail out — render as JSON for very deep structures
      return `<pre style="margin:0;font-family:'SF Mono', Menlo, monospace;font-size:12px;color:${D.t1};white-space:pre-wrap;word-break:break-word;">${escapeText(JSON.stringify(value, null, 2))}</pre>`;
    }

    if (Array.isArray(value)) {
      if (value.length === 0) return `<span style="color:${D.t4};">empty list</span>`;
      const allScalar = value.every(v => v === null || typeof v !== 'object');
      if (allScalar) {
        // Comma-list of small chips for readability
        return value.map(v => `<span style="display:inline-block;background:${D.surface};border:1px solid ${D.border};border-radius:4px;padding:1px 7px;margin:0 4px 4px 0;font-size:12px;">${v === null || v === undefined || v === '' ? '<span style="color:'+D.t4+';">—</span>' : escapeText(String(v))}</span>`).join('');
      }
      // Array of objects — number each row and recurse
      return `<div style="display:flex;flex-direction:column;gap:6px;">${value.map((item, i) =>
        `<div style="background:${D.surface};border:1px solid ${D.border};border-radius:6px;padding:8px 10px;">
          <div style="font-size:10px;font-weight:700;color:${D.t3};text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">Item ${i + 1}</div>
          ${renderValueHTML(item, depth + 1)}
        </div>`
      ).join('')}</div>`;
    }

    // Plain object — render as indented mini key/value list
    const entries = Object.entries(value);
    if (entries.length === 0) return `<span style="color:${D.t4};">empty</span>`;
    return `<div style="display:flex;flex-direction:column;gap:4px;">${entries.map(([k, v]) => `
      <div style="display:flex;align-items:flex-start;gap:10px;">
        <div style="font-size:11px;color:${D.t3};min-width:120px;max-width:160px;flex-shrink:0;word-break:break-word;">${escapeText(humanizeKey(k))}</div>
        <div style="flex:1;font-size:12px;color:${D.t1};word-break:break-word;">${renderValueHTML(v, depth + 1)}</div>
      </div>
    `).join('')}</div>`;
  }

  function pickOrg(orgId) {
    selectedOrgId       = orgId;
    selectedFormId      = null;
    selectedExecutionId = null;
    currentTid     = null;

    updateNavContext();
    showOrgView();
  }

  // ─────────────────────────────────────────────────────────
  //  DATA LOADING
  // ─────────────────────────────────────────────────────────
  async function loadData() {
    setStatus('Loading…');

    const [managed, forms] = await Promise.all([
      rewst.getManagedOrganizations(),
      rewst.getAllForms(),
    ]);
    managedOrgs = managed || [];
    allForms    = forms   || [];

    setStatus(`${allForms.length} forms · ${managedOrgs.length} clients`);

    // Resolve workflowId for every trigger so we can find which orgs each
    // form is enabled for. Required for the formsForOrg() filter.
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
          // Populate the workflow → form maps for the fast-path recent-activity
          // query. Done here because we already know which workflows back which
          // forms; no extra round-trip needed.
          formWorkflowIds.add(wfId);
          workflowToForm.set(wfId, form.id);

          const wfTriggers = wfToTriggers[wfId] || [];
          const fullTrigger = wfTriggers.find(wt => wt.id === t.id) || wfTriggers[0];
          if (!fullTrigger) return;
          (fullTrigger.orgInstances || []).forEach(inst => {
            if (!orgMap.has(inst.orgId)) orgMap.set(inst.orgId, fullTrigger.id);
          });
        });
        formOrgTrigger.set(form.id, orgMap);
      });
    }

    setStatus(null);

    // Refresh whichever view is showing now that we have accurate counts
    if (!selectedOrgId) {
      const grid = document.getElementById('org-grid');
      if (grid) {
        grid.innerHTML = renderOrgCards(homeQuery);
        bindOrgCardClicks();
      }
      const countChip = document.getElementById('home-client-count');
      if (countChip) {
        countChip.textContent = allOrgs().filter(o => o.type === 'client').length;
      }
    } else {
      renderFormList();
    }
  }

  // ─────────────────────────────────────────────────────────
  //  FORM LIST  (left sidebar)
  // ─────────────────────────────────────────────────────────
  function renderFormList() {
    const q     = (document.getElementById('form-search')?.value || '').toLowerCase();
    const forms = formsForOrg(selectedOrgId).filter(f =>
      !q || f.name.toLowerCase().includes(q) || (f.description || '').toLowerCase().includes(q)
    );

    const badge = document.getElementById('form-count');
    if (badge) badge.textContent = selectedOrgId ? forms.length : '—';

    const list = document.getElementById('form-list');
    if (!list) return;

    if (!selectedOrgId) {
      list.innerHTML = emptyState('🏢', 'No organization selected', 'Use the org switcher to choose a client.');
      return;
    }
    if (!forms.length) {
      list.innerHTML = emptyState('📋', 'No forms found',
        'No forms are scoped to this organization' + (q ? ' matching your search.' : '.'));
      return;
    }

    list.innerHTML = forms.map(f => {
      const active = f.id === selectedFormId;
      return `<div data-fid="${f.id}" style="display:flex;align-items:center;gap:9px;padding:8px 8px;border-radius:7px;cursor:pointer;border:1px solid ${active ? TEAL_BDR : 'transparent'};background:${active ? TEAL_BG : 'transparent'};margin-bottom:1px;position:relative;">
        ${active ? `<div style="position:absolute;left:-1px;top:6px;bottom:6px;width:2px;background:${TEAL};border-radius:0 2px 2px 0;"></div>` : ''}
        <div style="width:30px;height:30px;border-radius:7px;background:${D.surface};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <span class="material-icons" style="font-size:15px;color:${active ? TEAL : D.t3};">description</span>
        </div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:14px;font-weight:${active ? '600' : '500'};color:${active ? TEAL : D.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.35;">${f.name}</div>
          <div style="font-size:12px;color:${D.t2};margin-top:2px;">Form submission</div>
        </div>
        <span class="material-icons" style="font-size:13px;color:${active ? TEAL : D.t4};flex-shrink:0;">chevron_right</span>
      </div>`;
    }).join('');

    list.querySelectorAll('[data-fid]').forEach(el => {
      el.addEventListener('click', () => openForm(el.dataset.fid));
      el.addEventListener('mouseenter', function () {
        if (this.dataset.fid !== selectedFormId) this.style.background = D.hover;
      });
      el.addEventListener('mouseleave', function () {
        if (this.dataset.fid !== selectedFormId) this.style.background = 'transparent';
      });
    });
  }

  // ─────────────────────────────────────────────────────────
  //  FORM CONTENT
  //  (Default view when no form is open lives in renderRecentActivity)
  // ─────────────────────────────────────────────────────────

  async function openForm(formId) {
    selectedFormId      = formId;
    selectedExecutionId = null;   // exit detail view if we came from there
    renderFormList();

    const form = allForms.find(f => f.id === formId);
    const org  = orgById(selectedOrgId);
    if (!form || !org) return;

    const orgMap = formOrgTrigger.get(formId);
    currentTid   = (orgMap && orgMap.get(selectedOrgId)) || form.triggers?.[0]?.id || null;

    const content = document.getElementById('p-content');
    const grad    = orgGradient(org.name);

    // Header + scroll wrapper. RewstDOM.createForm() result mounts inside #fv-form-mount.
    content.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;padding:0 20px;height:52px;border-bottom:1px solid ${D.border};flex-shrink:0;background:${D.panel};">
        <div style="width:24px;height:24px;border-radius:6px;background:${grad};display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;color:#fff;flex-shrink:0;">${initials(org.name)}</div>
        <div style="font-size:15px;font-weight:700;color:${D.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-0.2px;">${form.name}</div>
      </div>

      <!-- Dark-mode override layer.
           Layer 1: Remap Rewst CSS tokens to dark values (covers any code path
                    that uses var(--rewst-*)). Layer 2: target Tailwind's
                    hardcoded utility classes that don't go through tokens. -->
      <style id="portal-form-overrides">
        #fv-form-mount {
          --rewst-white:      ${D.surface};
          --rewst-light:      ${D.hover};
          --rewst-light-gray: ${D.border};
          --rewst-gray:       ${D.t2};
          --rewst-dark-gray:  ${D.t1};
          --rewst-black:      ${D.t1};
          --rewst-teal:       ${TEAL};
          background: transparent;
          color: ${D.t1};
        }
        #fv-form-mount form[class] { background: transparent !important; border: none !important; box-shadow: none !important; padding: 0 !important; }
        #fv-form-mount h2 { display: none !important; }
        #fv-form-mount .btn-primary { display: none !important; }
        #fv-form-mount .mb-8 { margin-bottom: 20px !important; }
        #fv-form-mount .bg-white, #fv-form-mount .bg-gray-50 { background-color: var(--rewst-white) !important; }
        #fv-form-mount .border-2 { border-width: 1px !important; }

        #fv-form-mount input, #fv-form-mount select, #fv-form-mount textarea {
          background: var(--rewst-white) !important;
          border: 1px solid var(--rewst-light-gray) !important;
          color: var(--rewst-dark-gray) !important;
          min-height: unset !important; padding: 9px 12px !important;
          font-size: 13px !important; border-radius: 7px !important; font-family: inherit !important;
        }
        #fv-form-mount select { background-image: none !important; appearance: none !important; -webkit-appearance: none !important; }
        #fv-form-mount select option { background: ${D.card}; }
        #fv-form-mount input:focus, #fv-form-mount select:focus, #fv-form-mount textarea:focus {
          border-color: ${TEAL} !important; box-shadow: 0 0 0 3px ${TEAL_BG} !important; outline: none !important;
        }
        #fv-form-mount input::placeholder, #fv-form-mount textarea::placeholder { color: var(--rewst-gray) !important; }

        #fv-form-mount .text-gray-900, #fv-form-mount .text-gray-800, #fv-form-mount .text-gray-700 { color: var(--rewst-dark-gray) !important; }
        #fv-form-mount .text-gray-600, #fv-form-mount .text-gray-500, #fv-form-mount .text-xs { color: var(--rewst-gray) !important; }
        #fv-form-mount .text-red-500 { color: #f87171 !important; }
        #fv-form-mount p { color: var(--rewst-gray) !important; font-size: 14px; line-height: 1.6; }

        #fv-form-mount label { color: var(--rewst-gray) !important; font-size: 12px !important; font-weight: 600 !important; text-transform: uppercase !important; letter-spacing: 0.5px !important; }
        #fv-form-mount .flex.items-start label, #fv-form-mount .flex.items-center label {
          text-transform: none !important; letter-spacing: normal !important; font-size: 14px !important; font-weight: 400 !important; color: var(--rewst-dark-gray) !important;
        }

        #fv-form-mount button.material-icons.rounded-full { background: transparent !important; border: none !important; box-shadow: none !important; opacity: 0.6; }
        #fv-form-mount button.material-icons.rounded-full:hover { background: var(--rewst-light) !important; opacity: 1; }

        #fv-form-mount .shadow-rewst, #fv-form-mount .shadow-lg { background: ${D.card} !important; border: 1px solid var(--rewst-light-gray) !important; box-shadow: 0 8px 24px rgba(0,0,0,0.5) !important; }

        #fv-form-mount [style*="background:#e0f2f1"] { background: ${TEAL_BG} !important; border-left-color: ${TEAL} !important; color: var(--rewst-gray) !important; }
        #fv-form-mount [style*="background:#fff3e0"] { background: rgba(249,161,0,0.10) !important; border-left-color: #f9a100 !important; color: var(--rewst-gray) !important; }
        #fv-form-mount [style*="background:#ffebee"] { background: rgba(247,91,88,0.10) !important; border-left-color: #f75b58 !important; color: var(--rewst-gray) !important; }
        #fv-form-mount [style*="background:#f3e5f5"] { background: rgba(80,67,132,0.10) !important; border-left-color: #9b77f5 !important; color: var(--rewst-gray) !important; }
        #fv-form-mount [style*="background:#e0f2f1"] *, #fv-form-mount [style*="background:#fff3e0"] *,
        #fv-form-mount [style*="background:#ffebee"] *, #fv-form-mount [style*="background:#f3e5f5"] * { color: inherit !important; }
      </style>

      <div id="fv-scroll" style="flex:1;overflow-y:auto;padding:32px 40px 52px;">
        <div id="fv-form-mount" style="max-width:820px;margin:0 auto;background:${D.card};border:1px solid ${D.border};border-radius:12px;padding:32px 36px;">
          <div id="fv-loading" style="display:flex;align-items:center;gap:8px;color:${D.t3};font-size:12px;padding:4px 0;">
            <span class="material-icons" style="font-size:16px;animation:portal-spin 1s linear infinite;">refresh</span>
            Loading form…
          </div>
        </div>
      </div>

      <div style="padding:10px 32px;border-top:1px solid ${D.border};display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-shrink:0;background:${D.panel};">
        <button id="btn-clear" style="background:none;color:${D.t2};border:1px solid ${D.border};border-radius:6px;padding:7px 14px;font-size:12px;font-weight:500;cursor:pointer;font-family:inherit;">Clear</button>
        <button id="btn-submit" style="background:${CTA_BLUE};color:#fff;border:none;border-radius:6px;padding:7px 22px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;box-shadow:0 2px 10px rgba(68,80,148,0.4);">Submit</button>
      </div>
    `;

    // RewstDOM.createForm() handles everything — rewst.orgId is already set to
    // the selected sub-org (in showOrgView), so option workflows run with that
    // context and the cascade-aware loader (added in the lib fix) re-runs them
    // when parent fields change.
    try {
      const formEl = await RewstDOM.createForm(formId, {
        triggerId: currentTid,
        trackWorkflow: false,
        onSubmit: () => {
          // Replace the form area with a clear success state, keep the toast as
          // a transient secondary signal, and refresh the recent panel so the
          // submission shows up there.
          showFormSuccess(form, org);
          showToast('✅', 'Submitted', `"${form.name}" sent for ${org.name}`);
          loadRecentSubmissions(selectedOrgId, { force: true });
        },
        onError: (err) => {
          showToast('❌', 'Submission failed', err.message);
        }
      });

      const mount = document.getElementById('fv-form-mount');
      if (mount) {
        mount.innerHTML = '';
        mount.appendChild(formEl);
      }

      // Portal's Submit button proxies to RewstDOM's internal form submit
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
        document.getElementById('fv-scroll')?.scrollTo({ top: 0, behavior: 'smooth' });
      });

    } catch (err) {
      console.error('[Portal] RewstDOM.createForm failed:', err);
      const mount = document.getElementById('fv-form-mount');
      if (mount) mount.innerHTML = `<p style="color:#f87171;font-size:13px;padding:20px 0;">Failed to load form: ${err.message}</p>`;
    }
  }

  // After a successful submission, replace the form mount with a clear
  // confirmation card. Without this, the form stays populated and submit-
  // ready, which is ambiguous: "did it submit, or did I miss the click?"
  // The card also gives clear next actions instead of leaving the user
  // stranded with a stale form on screen.
  function showFormSuccess(form, org) {
    const mount = document.getElementById('fv-form-mount');
    if (!mount) return;

    const nowStr = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

    mount.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;text-align:center;padding:24px 20px;">
        <div style="width:64px;height:64px;border-radius:50%;background:${TEAL_BG};border:1px solid ${TEAL_BDR};display:flex;align-items:center;justify-content:center;margin-bottom:18px;">
          <span class="material-icons" style="font-size:32px;color:${TEAL};">check</span>
        </div>
        <div style="font-size:18px;font-weight:700;color:${D.t1};margin-bottom:4px;letter-spacing:-0.2px;">Form submitted</div>
        <div style="font-size:13px;color:${D.t2};margin-bottom:2px;">"${escapeText(form.name)}"</div>
        <div style="font-size:12px;color:${D.t3};margin-bottom:24px;">for ${escapeText(org.name)} · ${nowStr}</div>
        <div style="display:flex;gap:8px;">
          <button id="success-again" style="background:${CTA_BLUE};color:#fff;border:none;border-radius:6px;padding:8px 18px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;box-shadow:0 2px 10px rgba(68,80,148,0.4);">
            Submit another
          </button>
          <button id="success-done" style="background:none;color:${D.t2};border:1px solid ${D.border};border-radius:6px;padding:8px 16px;font-size:12px;font-weight:500;cursor:pointer;font-family:inherit;">
            Done
          </button>
        </div>
      </div>
    `;

    // Lock the bottom action bar — the form's already gone, so Clear/Submit
    // would point at a non-existent form element. Hiding them avoids the
    // visual disconnect.
    const submitBtn = document.getElementById('btn-submit');
    const clearBtn  = document.getElementById('btn-clear');
    if (submitBtn) submitBtn.style.display = 'none';
    if (clearBtn)  clearBtn.style.display = 'none';

    document.getElementById('success-again')?.addEventListener('click', () => {
      // Reload the same form fresh
      openForm(form.id);
    });
    document.getElementById('success-done')?.addEventListener('click', () => {
      // Clear selection and return to the recent-activity view, where the
      // submission they just made should now appear (loadRecentSubmissions
      // was already kicked off in onSubmit).
      selectedFormId = null;
      renderFormList();
      // Restore the action bar in case another form is opened next
      if (submitBtn) submitBtn.style.display = '';
      if (clearBtn)  clearBtn.style.display  = '';
      renderRecentActivity(selectedOrgId);
    });
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  // ─────────────────────────────────────────────────────────
  buildShell();
  showHome();

  try {
    await loadData();
  } catch (err) {
    setStatus('Load error: ' + err.message, true);
    console.error('[Portal]', err);
  }

}); // end registerPage('portal')
