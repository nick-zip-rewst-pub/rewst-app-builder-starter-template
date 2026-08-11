// ============================================================
// MSP CLIENT PORTAL
//
// Multi-tenant MSP portal inspired by the Open Mic demo (Apr 2026).
// Features:
//   - Client org picker with inline search
//   - Sidebar navigation: Dashboard / Onboard / Offboard / Groups
//   - Real-time workflow execution status panel (live polling)
//   - Form pages for user onboarding, offboarding, group management
//   - SSO identity display in header (logged-in user from Rewst context)
//
// Architecture:
//   rewst.orgId is mutated to the selected sub-org so all API calls,
//   form loads, and workflow executions run in that org's context.
//
// Rewst forms are discovered via getAllForms() + trigger resolution,
// then filtered to sections by name prefix or tag convention:
//   "Onboard"  → User Onboarding section
//   "Offboard" → User Offboarding section
//   "Group"    → Group Management section
//   (anything else shows in Dashboard's "All Forms" fallback list)
//
// Real-time status: after any form submission the execution is tracked
// with setInterval polling every 3 seconds until it reaches a terminal
// state (succeeded / failed / cancelled).
// ============================================================

registerPage('msp-portal', async function (container) {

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

    // Accent — indigo/violet instead of teal to differentiate from Acme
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
  const parentOrg      = { id: rewst.getOrgId(), name: rewst._currentOrgName || 'MSP Portal' };
  let managedOrgs      = [];
  let allForms         = [];
  const formOrgTrigger = new Map();   // formId → Map<orgId, triggerId>
  const formWorkflowIds = new Set();
  const workflowToForm  = new Map();

  let selectedOrgId    = null;
  let currentSection   = 'dashboard';  // dashboard | onboard | offboard | groups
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

  function sectionForms(section) {
    const target = section.toLowerCase();
    return allForms.filter(f => {
      const n = (f.name || '').toLowerCase();
      if (target === 'onboard')  return n.includes('onboard');
      if (target === 'offboard') return n.includes('offboard');
      if (target === 'groups')   return n.includes('group');
      return true; // dashboard shows all
    }).filter(f => {
      // Also filter to forms available for the current org
      if (!selectedOrgId) return true;
      if (formOrgTrigger.size === 0) return true;
      const m = formOrgTrigger.get(f.id);
      return m && m.has(selectedOrgId);
    });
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

  const NAV_SECTIONS = [
    { id: 'dashboard', icon: 'dashboard',    label: 'Dashboard'        },
    { id: 'onboard',   icon: 'person_add',   label: 'User Onboarding'  },
    { id: 'offboard',  icon: 'person_remove',label: 'User Offboarding' },
    { id: 'groups',    icon: 'group',        label: 'Group Management' },
  ];

  // ─────────────────────────────────────────────────────────
  //  REAL-TIME EXECUTION TRACKER
  // ─────────────────────────────────────────────────────────
  // After a form submits, we add the execution to liveExecs and poll
  // getExecutionStatus every 3s until terminal. The status panel
  // (#exec-tracker) updates in place without re-rendering the whole page.

  function trackExecution(executionId, formName, orgName) {
    // Stop any existing tracker for the same execution (shouldn't happen, but safety)
    stopTracking(executionId);

    const entry = {
      id: executionId,
      formName,
      orgName,
      status: 'running',
      startedAt: new Date(),
      pollTimer: null,
    };
    liveExecs.unshift(entry);  // newest first
    renderTrackerPanel();

    // Kick off polling
    entry.pollTimer = setInterval(async () => {
      try {
        const detail = await rewst.getExecutionStatus(executionId, false, false, entry.orgId || selectedOrgId);
        const newStatus = detail?.execution?.status || detail?.status || entry.status;
        entry.status = newStatus;
        updateTrackerRow(executionId);
        if (isTerminal(newStatus)) stopTracking(executionId);
      } catch (err) {
        console.warn('[MSP Portal] poll failed for', executionId, err.message);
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
      renderTrackerPanel();  // panel may have been rebuilt; re-render
      return;
    }
    const si = statusInfo(entry.status);
    const iconEl = row.querySelector('.tracker-icon');
    const lblEl  = row.querySelector('.tracker-status');
    if (iconEl) {
      iconEl.textContent = si.icon;
      iconEl.style.color = si.color;
      iconEl.style.animation = isTerminal(entry.status) ? 'none' : 'msp-pulse 1.5s ease-in-out infinite';
    }
    if (lblEl) {
      lblEl.textContent = si.label;
      lblEl.style.color = si.color;
    }
    // Update badge count
    renderTrackerBadge();
  }

  function renderTrackerBadge() {
    const badge = document.getElementById('tracker-badge');
    if (!badge) return;
    const running = liveExecs.filter(e => !isTerminal(e.status)).length;
    if (running > 0) {
      badge.textContent = running;
      badge.style.display = 'inline-flex';
      badge.style.animation = 'msp-badge-pop 0.3s ease';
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
      return `<div data-tracker-exec="${esc(e.id)}" style="display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid ${C.bsub};animation:msp-slide-in 0.2s ease;">
        <span class="material-icons tracker-icon" style="font-size:16px;color:${si.color};flex-shrink:0;${running ? 'animation:msp-pulse 1.5s ease-in-out infinite;' : ''}">${si.icon}</span>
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
      <header id="msp-nav" style="display:flex;align-items:center;height:50px;padding:0 16px;background:${C.panel};border-bottom:1px solid ${C.border};flex-shrink:0;gap:10px;z-index:20;position:relative;">
        <!-- Logo / Brand -->
        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
          <div style="width:28px;height:28px;border-radius:8px;background:${C.accent};display:flex;align-items:center;justify-content:center;">
            <span class="material-icons" style="font-size:16px;color:#fff;">dns</span>
          </div>
          <span style="font-size:13px;font-weight:700;color:${C.t1};letter-spacing:-0.2px;">MSP Portal</span>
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
      <div id="msp-body" style="flex:1;display:flex;overflow:hidden;position:relative;">

        <!-- LEFT SIDEBAR -->
        <aside id="msp-sidebar" style="width:220px;min-width:220px;background:${C.panel};border-right:1px solid ${C.border};display:flex;flex-direction:column;overflow:hidden;">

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

          <!-- Section nav -->
          <div style="padding:12px 6px 4px;">
            <div style="font-size:9px;font-weight:700;color:${C.t3};text-transform:uppercase;letter-spacing:1.2px;padding:0 6px 6px;">Navigation</div>
            <nav id="section-nav">
              ${NAV_SECTIONS.map(s => navItemHTML(s, s.id === currentSection)).join('')}
            </nav>
          </div>

          <div style="flex:1;"></div>

          <!-- Footer / version -->
          <div style="padding:10px 14px;border-top:1px solid ${C.border};font-size:10px;color:${C.t4};">
            MSP Portal · Powered by Rewst
          </div>
        </aside>

        <!-- MAIN CONTENT -->
        <div id="msp-main" style="flex:1;display:flex;flex-direction:column;overflow:hidden;background:${C.page};position:relative;">
          <div id="msp-content" style="flex:1;overflow-y:auto;"></div>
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
      <div id="msp-toast" style="position:fixed;bottom:20px;right:20px;background:${C.card};border:1px solid ${C.border};border-radius:10px;padding:11px 15px;display:flex;align-items:center;gap:10px;z-index:300;transform:translateY(60px);opacity:0;transition:all 0.25s cubic-bezier(0.2,0.8,0.2,1);box-shadow:0 16px 40px rgba(0,0,0,0.5);min-width:240px;">
        <div id="toast-icon" style="width:26px;height:26px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:13px;flex-shrink:0;background:${C.accentBg};"></div>
        <div>
          <div id="toast-title" style="font-size:13px;font-weight:600;color:${C.t1};"></div>
          <div id="toast-sub"   style="font-size:11px;color:${C.t3};margin-top:1px;"></div>
        </div>
      </div>
    `;

    // Wire up tracker toggle
    document.getElementById('tracker-toggle').addEventListener('click', toggleTracker);
    document.getElementById('tracker-close').addEventListener('click', () => setTracker(false));
    document.getElementById('tracker-clear').addEventListener('click', () => {
      // Remove terminal executions and stop their timers
      for (let i = liveExecs.length - 1; i >= 0; i--) {
        if (isTerminal(liveExecs[i].status)) {
          stopTracking(liveExecs[i].id);
          liveExecs.splice(i, 1);
        }
      }
      renderTrackerPanel();
    });

    // Wire up org picker
    wireOrgPicker();

    // Wire up section nav
    document.getElementById('section-nav').addEventListener('click', e => {
      const item = e.target.closest('[data-section]');
      if (item) switchSection(item.dataset.section);
    });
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
  //  NAV HELPERS
  // ─────────────────────────────────────────────────────────
  function navItemHTML(s, active) {
    return `<div data-section="${s.id}" style="display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:7px;cursor:pointer;background:${active ? C.accentBg : 'transparent'};color:${active ? C.accent : C.t2};font-size:12px;font-weight:${active ? '600' : '400'};margin-bottom:1px;transition:background 0.15s,color 0.15s;position:relative;"
      onmouseenter="if(this.dataset.section!=='${currentSection}'){this.style.background='${C.hover}';this.style.color='${C.t1}';}"
      onmouseleave="if(this.dataset.section!=='${currentSection}'){this.style.background='transparent';this.style.color='${C.t2}';}">
      ${active ? `<div style="position:absolute;left:0;top:4px;bottom:4px;width:2.5px;background:${C.accent};border-radius:0 2px 2px 0;"></div>` : ''}
      <span class="material-icons" style="font-size:15px;flex-shrink:0;">${s.icon}</span>
      <span>${s.label}</span>
    </div>`;
  }

  function refreshSectionNav() {
    const nav = document.getElementById('section-nav');
    if (!nav) return;
    nav.innerHTML = NAV_SECTIONS.map(s => navItemHTML(s, s.id === currentSection)).join('');
    nav.removeEventListener('click', sectionNavHandler);
    nav.addEventListener('click', sectionNavHandler);
  }

  function sectionNavHandler(e) {
    const item = e.target.closest('[data-section]');
    if (item) switchSection(item.dataset.section);
  }

  function updateBreadcrumb() {
    const el = document.getElementById('nav-breadcrumb');
    if (!el) return;
    const org = selectedOrgId ? orgById(selectedOrgId) : null;
    const section = NAV_SECTIONS.find(s => s.id === currentSection);
    if (!org) { el.innerHTML = ''; return; }

    el.innerHTML = `
      <span class="material-icons" style="font-size:11px;color:${C.t3};">business</span>
      <span style="color:${C.t2};font-weight:500;">${esc(org.name)}</span>
      <span class="material-icons" style="font-size:11px;color:${C.t4};">chevron_right</span>
      <span style="color:${C.t2};">${section?.label || ''}</span>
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
      const count = sectionForms('dashboard').filter(f => {
        if (formOrgTrigger.size === 0) return true;
        const m = formOrgTrigger.get(f.id);
        return m && m.has(o.id);
      }).length;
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

  function selectOrg(orgId) {
    selectedOrgId = orgId;
    currentFormId = null;
    rewst.orgId = orgId;
    updateOrgButton();
    updateBreadcrumb();
    renderSection();
  }

  // ─────────────────────────────────────────────────────────
  //  SECTION SWITCHING
  // ─────────────────────────────────────────────────────────
  function switchSection(sectionId) {
    currentSection = sectionId;
    currentFormId  = null;
    refreshSectionNav();
    updateBreadcrumb();
    renderSection();
  }

  function renderSection() {
    const main = document.getElementById('msp-content');
    if (!main) return;

    if (!selectedOrgId) {
      renderOrgSelectPrompt(main);
      return;
    }

    if (currentSection === 'dashboard') {
      renderDashboard(main);
    } else {
      renderFormSection(main, currentSection);
    }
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
          Choose a client organization from the sidebar to view their available forms and manage users.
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
  //  DASHBOARD
  // ─────────────────────────────────────────────────────────
  function renderDashboard(el) {
    const org = orgById(selectedOrgId);
    if (!org) return;

    // Count forms per section for the quick-action tiles
    const counts = {
      onboard:  sectionForms('onboard').length,
      offboard: sectionForms('offboard').length,
      groups:   sectionForms('groups').length,
    };
    const totalForms = sectionForms('dashboard').length;

    const tiles = [
      { section: 'onboard',  icon: 'person_add',    label: 'Onboard User',     count: counts.onboard,  color: C.green  },
      { section: 'offboard', icon: 'person_remove', label: 'Offboard User',    count: counts.offboard, color: C.red    },
      { section: 'groups',   icon: 'group',         label: 'Group Management', count: counts.groups,   color: C.accent },
    ];

    el.innerHTML = `
      <div style="padding:24px 28px;">
        <!-- Page header -->
        <div style="margin-bottom:22px;">
          <div style="font-size:18px;font-weight:700;color:${C.t1};letter-spacing:-0.3px;margin-bottom:4px;">Dashboard</div>
          <div style="font-size:13px;color:${C.t2};">${esc(org.name)} · ${totalForms} form${totalForms !== 1 ? 's' : ''} available</div>
        </div>

        <!-- Quick-action tiles -->
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;margin-bottom:28px;">
          ${tiles.map(t => `
            <div data-tile="${t.section}" style="background:${C.card};border:1px solid ${C.border};border-radius:10px;padding:18px;cursor:pointer;transition:all 0.18s;"
              onmouseenter="this.style.borderColor='${C.accentBdr}';this.style.transform='translateY(-2px)';this.style.boxShadow='0 8px 24px rgba(0,0,0,0.3)';"
              onmouseleave="this.style.borderColor='${C.border}';this.style.transform='translateY(0)';this.style.boxShadow='none';">
              <div style="width:36px;height:36px;border-radius:9px;background:rgba(99,102,241,0.12);display:flex;align-items:center;justify-content:center;margin-bottom:12px;">
                <span class="material-icons" style="font-size:18px;color:${t.color};">${t.icon}</span>
              </div>
              <div style="font-size:14px;font-weight:600;color:${C.t1};margin-bottom:3px;">${t.label}</div>
              <div style="font-size:12px;color:${C.t3};">${t.count} form${t.count !== 1 ? 's' : ''}</div>
            </div>
          `).join('')}
        </div>

        <!-- All available forms for this client -->
        ${renderAllFormsList()}
      </div>
    `;

    el.querySelectorAll('[data-tile]').forEach(tile => {
      tile.addEventListener('click', () => switchSection(tile.dataset.tile));
    });
  }

  function renderAllFormsList() {
    const forms = sectionForms('dashboard');
    if (!forms.length) {
      return `<div style="background:${C.card};border:1px dashed ${C.border};border-radius:10px;padding:32px;text-align:center;">
        <span class="material-icons" style="font-size:32px;color:${C.t4};display:block;margin-bottom:10px;">description</span>
        <div style="font-size:14px;font-weight:600;color:${C.t2};margin-bottom:4px;">No forms available</div>
        <div style="font-size:12px;color:${C.t3};">No Rewst forms are scoped to this organization yet.</div>
      </div>`;
    }

    return `
      <div style="font-size:11px;font-weight:700;color:${C.t3};text-transform:uppercase;letter-spacing:1px;margin-bottom:10px;">All Available Forms</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px;">
        ${forms.map(f => {
          const section = formSection(f);
          const si = sectionStyle(section);
          return `<div data-form-id="${esc(f.id)}" class="form-card" style="display:flex;align-items:center;gap:10px;padding:12px 14px;background:${C.card};border:1px solid ${C.border};border-radius:8px;cursor:pointer;transition:all 0.15s;"
            onmouseenter="this.style.borderColor='${C.accentBdr}';this.style.background='${C.hover}';"
            onmouseleave="this.style.borderColor='${C.border}';this.style.background='${C.card}';">
            <div style="width:30px;height:30px;border-radius:7px;background:${si.bg};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
              <span class="material-icons" style="font-size:15px;color:${si.color};">${si.icon}</span>
            </div>
            <div style="flex:1;min-width:0;">
              <div style="font-size:13px;font-weight:500;color:${C.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(f.name)}</div>
              <div style="font-size:11px;color:${C.t3};">${si.label}</div>
            </div>
            <span class="material-icons" style="font-size:13px;color:${C.t4};">chevron_right</span>
          </div>`;
        }).join('')}
      </div>
    `;
  }

  function formSection(form) {
    const n = (form.name || '').toLowerCase();
    if (n.includes('onboard'))  return 'onboard';
    if (n.includes('offboard')) return 'offboard';
    if (n.includes('group'))    return 'groups';
    return 'other';
  }

  function sectionStyle(section) {
    if (section === 'onboard')  return { color: C.green,  bg: C.greenBg,   icon: 'person_add',    label: 'User Onboarding'  };
    if (section === 'offboard') return { color: C.red,    bg: C.redBg,     icon: 'person_remove', label: 'User Offboarding' };
    if (section === 'groups')   return { color: C.accent, bg: C.accentBg,  icon: 'group',         label: 'Group Management' };
    return                             { color: C.t2,    bg: C.surface,   icon: 'description',   label: 'Form'             };
  }

  // ─────────────────────────────────────────────────────────
  //  FORM SECTION  (onboard / offboard / groups)
  // ─────────────────────────────────────────────────────────
  function renderFormSection(el, section) {
    const forms = sectionForms(section);
    const si    = sectionStyle(section);

    // Section header info
    const sectionDef = NAV_SECTIONS.find(s => s.id === section);
    const org = orgById(selectedOrgId);

    if (!forms.length) {
      el.innerHTML = `
        <div style="padding:28px;">
          <div style="font-size:18px;font-weight:700;color:${C.t1};margin-bottom:4px;">${sectionDef?.label || section}</div>
          <div style="font-size:13px;color:${C.t2};margin-bottom:20px;">${esc(org?.name || '')}</div>
          <div style="background:${C.card};border:1px dashed ${C.border};border-radius:10px;padding:36px;text-align:center;">
            <span class="material-icons" style="font-size:36px;color:${C.t4};display:block;margin-bottom:10px;">${si.icon}</span>
            <div style="font-size:14px;font-weight:600;color:${C.t2};margin-bottom:4px;">No ${sectionDef?.label} forms found</div>
            <div style="font-size:12px;color:${C.t3};line-height:1.6;max-width:340px;margin:0 auto;">
              Forms with "${section === 'groups' ? 'Group' : sectionDef?.label.split(' ')[1]}" in their name will appear here once they're scoped to this organization in Rewst.
            </div>
          </div>
        </div>
      `;
      return;
    }

    // If a form is currently open, show it
    if (currentFormId) {
      const form = forms.find(f => f.id === currentFormId);
      if (form) {
        renderOpenForm(el, form, section);
        return;
      }
    }

    // Show form picker
    el.innerHTML = `
      <div style="padding:24px 28px;">
        <div style="margin-bottom:20px;">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px;">
            <div style="width:32px;height:32px;border-radius:8px;background:${si.bg};display:flex;align-items:center;justify-content:center;">
              <span class="material-icons" style="font-size:16px;color:${si.color};">${si.icon}</span>
            </div>
            <div style="font-size:18px;font-weight:700;color:${C.t1};letter-spacing:-0.3px;">${sectionDef?.label}</div>
          </div>
          <div style="font-size:13px;color:${C.t2};padding-left:42px;">${esc(org?.name || '')} · ${forms.length} form${forms.length !== 1 ? 's' : ''}</div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px;">
          ${forms.map(f => `
            <div data-open-form="${esc(f.id)}" style="background:${C.card};border:1px solid ${C.border};border-radius:10px;padding:18px 20px;cursor:pointer;transition:all 0.18s;"
              onmouseenter="this.style.borderColor='${C.accentBdr}';this.style.transform='translateY(-1px)';this.style.boxShadow='0 6px 20px rgba(0,0,0,0.3)';"
              onmouseleave="this.style.borderColor='${C.border}';this.style.transform='translateY(0)';this.style.boxShadow='none';">
              <div style="display:flex;align-items:flex-start;gap:12px;">
                <div style="width:36px;height:36px;border-radius:9px;background:${si.bg};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                  <span class="material-icons" style="font-size:18px;color:${si.color};">${si.icon}</span>
                </div>
                <div style="flex:1;min-width:0;">
                  <div style="font-size:14px;font-weight:600;color:${C.t1};margin-bottom:4px;">${esc(f.name)}</div>
                  <div style="font-size:12px;color:${C.t2};line-height:1.5;">${esc(f.description || 'Submit this form to proceed.')}</div>
                </div>
              </div>
              <div style="display:flex;align-items:center;justify-content:flex-end;margin-top:14px;">
                <div style="display:flex;align-items:center;gap:5px;font-size:11px;font-weight:600;color:${C.accent};">
                  Open form
                  <span class="material-icons" style="font-size:13px;">arrow_forward</span>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    el.querySelectorAll('[data-open-form]').forEach(btn => {
      btn.addEventListener('click', () => {
        currentFormId = btn.dataset.openForm;
        renderSection();
      });
    });

    // Wire dashboard form cards too
    el.querySelectorAll('[data-form-id]').forEach(card => {
      card.addEventListener('click', () => {
        currentFormId = card.dataset.formId;
        const sec = formSection(allForms.find(f => f.id === currentFormId) || {});
        if (sec !== 'other' && sec !== currentSection) switchSection(sec);
        else renderSection();
      });
    });
  }

  // ─────────────────────────────────────────────────────────
  //  OPEN FORM  (renders the Rewst form in context)
  // ─────────────────────────────────────────────────────────
  async function renderOpenForm(el, form, section) {
    const org  = orgById(selectedOrgId);
    const si   = sectionStyle(section);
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
        <div style="width:22px;height:22px;border-radius:6px;background:${si.bg};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <span class="material-icons" style="font-size:12px;color:${si.color};">${si.icon}</span>
        </div>
        <div style="font-size:14px;font-weight:600;color:${C.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(form.name)}</div>
        <div style="font-size:12px;color:${C.t3};flex-shrink:0;">for ${esc(org?.name || '')}</div>
      </div>

      <!-- Dark-mode CSS overrides for Rewst form renderer -->
      <style id="msp-form-css">
        #msp-form-mount {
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
        #msp-form-mount form[class] { background: transparent !important; border: none !important; box-shadow: none !important; padding: 0 !important; }
        #msp-form-mount h2 { display: none !important; }
        #msp-form-mount .btn-primary { display: none !important; }
        #msp-form-mount .mb-8 { margin-bottom: 16px !important; }
        #msp-form-mount .bg-white, #msp-form-mount .bg-gray-50 { background-color: var(--rewst-white) !important; }
        #msp-form-mount .border-2 { border-width: 1px !important; }
        #msp-form-mount input, #msp-form-mount select, #msp-form-mount textarea {
          background: ${C.input} !important;
          border: 1px solid ${C.border} !important;
          color: var(--rewst-dark-gray) !important;
          min-height: unset !important; padding: 8px 11px !important;
          font-size: 13px !important; border-radius: 7px !important; font-family: 'Inter',sans-serif !important;
        }
        #msp-form-mount select { background-image: none !important; appearance: none !important; -webkit-appearance: none !important; }
        #msp-form-mount select option { background: ${C.card}; }
        #msp-form-mount input:focus, #msp-form-mount select:focus, #msp-form-mount textarea:focus {
          border-color: ${C.accent} !important; box-shadow: 0 0 0 3px ${C.accentBg} !important; outline: none !important;
        }
        #msp-form-mount input::placeholder, #msp-form-mount textarea::placeholder { color: ${C.t3} !important; }
        #msp-form-mount .text-gray-900, #msp-form-mount .text-gray-800, #msp-form-mount .text-gray-700 { color: var(--rewst-dark-gray) !important; }
        #msp-form-mount .text-gray-600, #msp-form-mount .text-gray-500 { color: var(--rewst-gray) !important; }
        #msp-form-mount .text-red-500 { color: ${C.red} !important; }
        #msp-form-mount label { color: var(--rewst-gray) !important; font-size: 11px !important; font-weight: 600 !important; text-transform: uppercase !important; letter-spacing: 0.5px !important; }
        #msp-form-mount .flex.items-start label, #msp-form-mount .flex.items-center label {
          text-transform: none !important; letter-spacing: normal !important; font-size: 13px !important; font-weight: 400 !important; color: var(--rewst-dark-gray) !important;
        }
        #msp-form-mount .shadow-rewst, #msp-form-mount .shadow-lg { background: ${C.card} !important; border: 1px solid ${C.border} !important; box-shadow: 0 8px 24px rgba(0,0,0,0.5) !important; }
      </style>

      <!-- Scrollable form area -->
      <div id="form-scroll-area" style="flex:1;overflow-y:auto;padding:28px 36px 48px;">
        <div id="msp-form-mount" style="max-width:760px;margin:0 auto;background:${C.card};border:1px solid ${C.border};border-radius:12px;padding:28px 32px;">
          <div id="form-loading" style="display:flex;align-items:center;gap:8px;color:${C.t3};font-size:12px;">
            <span class="material-icons" style="font-size:15px;animation:msp-spin 1s linear infinite;">refresh</span>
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

    // Back button
    document.getElementById('form-back')?.addEventListener('click', () => {
      currentFormId = null;
      renderSection();
    });

    // Load the form
    try {
      const formEl = await RewstDOM.createForm(form.id, {
        triggerId: tid,
        trackWorkflow: false,
        onSubmit: async (result) => {
          const executionId = result?.executionId || result?.id || null;
          showFormSuccess(form, org, executionId);
          showToast('✅', 'Submitted successfully', `"${form.name}" for ${org?.name}`);

          // Start real-time tracking if we got an execution ID back
          if (executionId) {
            trackExecution(executionId, form.name, org?.name || '');
            // Auto-open the tracker so the user sees it immediately
            setTracker(true);
          }
        },
        onError: (err) => {
          showToast('❌', 'Submission failed', err.message);
        },
      });

      const mount = document.getElementById('msp-form-mount');
      if (mount) {
        mount.innerHTML = '';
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
      console.error('[MSP Portal] form load failed:', err);
      const mount = document.getElementById('msp-form-mount');
      if (mount) mount.innerHTML = `<p style="color:${C.red};font-size:13px;padding:12px 0;">Failed to load form: ${esc(err.message)}</p>`;
    }
  }

  // ─────────────────────────────────────────────────────────
  //  FORM SUCCESS STATE
  // ─────────────────────────────────────────────────────────
  function showFormSuccess(form, org, executionId) {
    const mount = document.getElementById('msp-form-mount');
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
            <span class="material-icons" style="font-size:14px;color:${C.accent};animation:msp-pulse 1.5s ease-in-out infinite;">bolt</span>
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
      renderSection();
    });
    document.getElementById('success-back')?.addEventListener('click', () => {
      currentFormId = null;
      if (submitBtn) submitBtn.style.display = '';
      if (clearBtn)  clearBtn.style.display  = '';
      renderSection();
    });
  }

  // ─────────────────────────────────────────────────────────
  //  TOAST
  // ─────────────────────────────────────────────────────────
  function showToast(icon, title, sub) {
    const iconEl  = document.getElementById('toast-icon');
    const titleEl = document.getElementById('toast-title');
    const subEl   = document.getElementById('toast-sub');
    const toast   = document.getElementById('msp-toast');
    if (!toast) return;
    if (iconEl)  iconEl.textContent  = icon;
    if (titleEl) titleEl.textContent = title;
    if (subEl)   subEl.textContent   = sub || '';
    toast.style.transform = 'translateY(0)';
    toast.style.opacity   = '1';
    clearTimeout(window.__mspToastTimer);
    window.__mspToastTimer = setTimeout(() => {
      toast.style.transform = 'translateY(60px)';
      toast.style.opacity   = '0';
    }, 4500);
  }

  // ─────────────────────────────────────────────────────────
  //  DATA LOADING
  // ─────────────────────────────────────────────────────────
  async function loadData() {
    try {
      const [managed, forms] = await Promise.all([
        rewst.getManagedOrganizations(),
        rewst.getAllForms(),
      ]);
      managedOrgs = managed || [];
      allForms    = forms   || [];

      // Resolve triggers → org instances (same pattern as Acme portal)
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
      renderSection();
    } catch (err) {
      console.error('[MSP Portal] loadData failed', err);
      showToast('⚠️', 'Load warning', 'Some data may be unavailable: ' + err.message);
    }
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  // ─────────────────────────────────────────────────────────
  buildShell();
  renderSection();  // Render the "select a client" prompt immediately

  // Load data in background
  loadData();

}); // end registerPage('msp-portal')
