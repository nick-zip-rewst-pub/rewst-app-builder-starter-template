// ============================================================
// END-USER PORTAL
//
// End-customer facing portal with live workflow status tracking.
// Customers pick a form from the catalog, submit it, and watch
// a live status indicator as the automation runs.
//
// Config: reads `customer_portal_config` org variable (same
// format as the standard customer portal — reuses existing MSP setup).
//
// customer_portal_config shape:
//   {
//     "portalName":      "IT Help Desk",
//     "logoUrl":         "https://...",
//     "primaryColor":    "#6366f1",
//     "announcement":    "Maintenance window Jun 15, 2-4 AM.",
//     "catalogSubtitle": "How can we help you today?",
//     "forms": [
//       { "id": "form-id", "label": "New User Request",
//         "description": "...", "category": "Onboarding", "icon": "person_add" }
//     ]
//   }
//
// Data flow:
//   loadConfig()           → reads customer_portal_config
//   loadData()             → getAllForms() + trigger resolution
//   showView('catalog')    → card grid of available forms
//   openForm(cf)           → RewstDOM.createForm inline
//   showLiveTracking()     → find execution + poll status live
//   showView('history')    → recent submissions for this org
//   showExecDetail(execId) → in-portal execution detail
// ============================================================

registerPage('end-user-portal', async function(container) {

  // ─────────────────────────────────────────────────────────
  //  CONFIG & THEME
  // ─────────────────────────────────────────────────────────
  let CFG = null;
  let T   = null;

  // ─────────────────────────────────────────────────────────
  //  DATA STATE
  // ─────────────────────────────────────────────────────────
  let catalogForms       = [];       // enriched entries: config + live form metadata
  let dataLoaded         = false;
  const formWorkflowIds  = new Set(); // workflow IDs backing portal forms (history filter)
  const workflowToFormId = new Map(); // wfId → catalogForm entry

  // ─────────────────────────────────────────────────────────
  //  UI STATE
  // ─────────────────────────────────────────────────────────
  let currentView    = 'catalog';  // 'catalog' | 'form' | 'tracking' | 'history' | 'exec-detail'
  let selectedFormId = null;
  let selectedExecId = null;
  let catalogQuery   = '';
  let bannerDismissed = false;
  let isDark = (localStorage.getItem('end-user-portal-theme') !== 'light');

  // Live-tracking abort signal: set to true to cancel a polling loop
  // when the user navigates away mid-flight.
  let _trackingActive = false;

  // History cache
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
    const sec = (Date.now() - d.getTime()) / 1000;
    if (sec < 45)        return 'just now';
    if (sec < 90)        return '1m ago';
    if (sec < 3600)      return Math.round(sec / 60) + 'm ago';
    if (sec < 86400)     return Math.round(sec / 3600) + 'h ago';
    if (sec < 86400 * 6) return d.toLocaleDateString(undefined, { weekday: 'short' });
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function statusInfo(rawStatus) {
    const s = (rawStatus || '').toLowerCase();
    if (s === 'succeeded' || s === 'success' || s === 'completed') {
      return { label: 'Completed', color: T.green, bg: T.greenBg, bdr: T.greenBdr };
    }
    if (s === 'failed' || s === 'error') {
      return { label: 'Failed', color: T.red, bg: T.redBg, bdr: T.redBdr };
    }
    return { label: 'In Progress', color: T.amber, bg: T.amberBg, bdr: T.amberBdr };
  }

  function isTerminalStatus(rawStatus) {
    const s = (rawStatus || '').toLowerCase();
    return s === 'succeeded' || s === 'success' || s === 'completed'
        || s === 'failed' || s === 'error';
  }

  function humanizeKey(k) {
    return String(k).replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();
  }

  function formatDuration(ms) {
    const totalSec = Math.round(ms / 1000);
    if (totalSec < 60) return (ms / 1000).toFixed(1) + 's';
    const minutes = Math.floor(totalSec / 60);
    if (minutes < 60)  return `${minutes}m ${totalSec % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }

  function cssEscape(s) {
    return (typeof CSS !== 'undefined' && CSS.escape)
      ? CSS.escape(s)
      : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  // Smart value renderer for key/value detail tables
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
      // getOrgVariable uses cascade-safe getOrgVariablesWithOrgByName internally
      const raw = await rewst.getOrgVariable('customer_portal_config');
      if (!raw) return null;
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      console.error('[EndUserPortal] loadConfig failed:', e);
      return null;
    }
  }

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
    if (!CFG || !Array.isArray(CFG.forms) || !CFG.forms.length) return;

    const configIds = new Set(CFG.forms.map(f => f.id));

    let liveForms = [];
    try {
      liveForms = await rewst.getAllForms() || [];
    } catch (e) {
      console.warn('[EndUserPortal] getAllForms failed:', e);
    }

    // Merge config labels/descriptions onto live form metadata
    const liveById = new Map(liveForms.map(f => [f.id, f]));
    const merged = CFG.forms
      .filter(cf => configIds.has(cf.id))
      .map(cf => {
        const live = liveById.get(cf.id) || {};
        return {
          id:          cf.id,
          label:       cf.label       || live.name        || cf.id,
          description: cf.description || live.description || '',
          category:    cf.category    || '',
          icon:        cf.icon        || 'description',
          _triggers:   live.triggers  || [],
          _triggerId:  null,   // resolved below
        };
      });

    // Resolve trigger IDs for each form (needed for form submission context
    // and for scoping the recent-executions query to just portal workflows)
    const allTriggerIds = merged.flatMap(cf => cf._triggers.map(t => t.id));
    if (allTriggerIds.length > 0) {
      const infos = await Promise.all(
        allTriggerIds.map(id => rewst._getTriggerInfo(id).catch(() => null))
      );
      const tidToWfId = {};
      allTriggerIds.forEach((id, i) => {
        if (infos[i]?.workflowId) tidToWfId[id] = infos[i].workflowId;
      });

      // For each form, pick the first trigger that has a resolved workflow
      merged.forEach(cf => {
        const found = cf._triggers.find(t => tidToWfId[t.id]);
        if (found) {
          cf._triggerId = found.id;
          const wfId = tidToWfId[found.id];
          formWorkflowIds.add(wfId);
          workflowToFormId.set(wfId, cf);
        }
      });
    }

    catalogForms = merged;
    dataLoaded = true;
  }

  // ─────────────────────────────────────────────────────────
  //  SHELL
  // ─────────────────────────────────────────────────────────

  function buildShell() {
    const name    = CFG?.portalName || 'Service Portal';
    const logoUrl = CFG?.logoUrl    || '';

    container.style.cssText = `height:100vh;overflow:hidden;display:flex;flex-direction:column;background:${T.page};color:${T.t1};font-family:'Inter',-apple-system,sans-serif;`;

    container.innerHTML = `
      <header id="eup-nav" style="display:flex;align-items:center;gap:12px;height:54px;padding:0 24px;background:${T.panel};border-bottom:1px solid ${T.border};flex-shrink:0;z-index:20;">
        ${logoUrl ? `<img src="${escapeAttr(logoUrl)}" alt="${escapeAttr(name)}" style="height:28px;width:auto;object-fit:contain;display:block;flex-shrink:0;" onerror="this.style.display='none'">` : ''}
        <span style="font-size:15px;font-weight:700;color:${T.t1};letter-spacing:-0.2px;">${escapeText(name)}</span>
        <div style="flex:1;"></div>
        <nav style="display:flex;gap:2px;">
          <button data-nav="catalog" class="eup-nav-btn" style="padding:6px 14px;border-radius:6px;border:none;cursor:pointer;font-size:13px;font-weight:500;font-family:inherit;">Catalog</button>
          <button data-nav="history" class="eup-nav-btn" style="padding:6px 14px;border-radius:6px;border:none;cursor:pointer;font-size:13px;font-weight:500;font-family:inherit;">History</button>
        </nav>
        <button id="eup-theme-btn" title="Toggle theme" style="background:none;border:1px solid ${T.border};border-radius:6px;padding:5px 8px;cursor:pointer;display:flex;align-items:center;color:${T.t3};" onmouseenter="this.style.borderColor='${T.primaryBdr}'" onmouseleave="this.style.borderColor='${T.border}'">
          <span class="material-icons" style="font-size:16px;">${isDark ? 'light_mode' : 'dark_mode'}</span>
        </button>
      </header>

      <div id="eup-body" style="flex:1;overflow:hidden;display:flex;flex-direction:column;"></div>

      <!-- Toast -->
      <div id="eup-toast" style="position:fixed;bottom:20px;right:20px;background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:12px 16px;display:flex;align-items:center;gap:10px;z-index:300;transform:translateY(60px);opacity:0;transition:all 0.25s cubic-bezier(0.2,0.8,0.2,1);box-shadow:${T.shadowMd};min-width:240px;pointer-events:none;">
        <div id="eup-toast-icon" style="font-size:18px;flex-shrink:0;"></div>
        <div>
          <div id="eup-toast-title" style="font-size:13px;font-weight:600;color:${T.t1};"></div>
          <div id="eup-toast-sub" style="font-size:11px;color:${T.t3};margin-top:1px;"></div>
        </div>
      </div>
    `;

    // Nav button active state styling
    updateNavButtons();

    container.querySelectorAll('.eup-nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.nav;
        if (target === 'history') showHistory();
        else showView('catalog');
      });
      btn.addEventListener('mouseenter', function () {
        if (this.dataset.nav !== currentView) this.style.background = T.hover;
      });
      btn.addEventListener('mouseleave', function () {
        if (this.dataset.nav !== currentView) this.style.background = 'transparent';
      });
    });

    document.getElementById('eup-theme-btn').addEventListener('click', () => {
      isDark = !isDark;
      localStorage.setItem('end-user-portal-theme', isDark ? 'dark' : 'light');
      T = buildTheme(CFG?.primaryColor, isDark);
      document.documentElement.style.background = T.page;
      document.body.style.background = T.page;
      buildShell();
      rerenderCurrentView();
    });
  }

  function updateNavButtons() {
    container.querySelectorAll('.eup-nav-btn').forEach(btn => {
      const isActive = btn.dataset.nav === currentView
                    || (btn.dataset.nav === 'catalog' && (currentView === 'form' || currentView === 'tracking'));
      btn.style.background = isActive ? T.primaryBg : 'transparent';
      btn.style.color      = isActive ? T.primary : T.t2;
    });
  }

  function showToast(icon, title, sub) {
    const t = document.getElementById('eup-toast');
    if (!t) return;
    document.getElementById('eup-toast-icon').textContent  = icon;
    document.getElementById('eup-toast-title').textContent = title;
    document.getElementById('eup-toast-sub').textContent   = sub || '';
    t.style.transform   = 'translateY(0)';
    t.style.opacity     = '1';
    clearTimeout(window.__eupToastTid);
    window.__eupToastTid = setTimeout(() => {
      t.style.transform = 'translateY(60px)';
      t.style.opacity   = '0';
    }, 4500);
  }

  function rerenderCurrentView() {
    if (currentView === 'catalog')     renderCatalog();
    else if (currentView === 'form')   openForm(catalogForms.find(f => f.id === selectedFormId));
    else if (currentView === 'history') showHistory();
  }

  // ─────────────────────────────────────────────────────────
  //  VIEW DISPATCHER
  // ─────────────────────────────────────────────────────────

  function showView(view) {
    // Cancel any in-flight tracking loop
    _trackingActive = false;

    currentView    = view;
    selectedFormId = null;
    selectedExecId = null;
    updateNavButtons();
  }

  // ─────────────────────────────────────────────────────────
  //  CATALOG VIEW
  // ─────────────────────────────────────────────────────────

  function renderCatalog() {
    const body = document.getElementById('eup-body');
    if (!body) return;

    const subtitle   = CFG?.catalogSubtitle || 'Submit a request from the catalog below.';
    const announcement = CFG?.announcement;

    // Determine if we should group by category
    const hasCategories = catalogForms.some(f => f.category);
    const q = catalogQuery.toLowerCase();
    const filtered = catalogForms.filter(f =>
      !q || f.label.toLowerCase().includes(q) || (f.description || '').toLowerCase().includes(q) || (f.category || '').toLowerCase().includes(q)
    );

    const cardsHTML = hasCategories
      ? renderCategorizedCards(filtered)
      : renderFlatCards(filtered);

    body.innerHTML = `
      <div style="flex:1;overflow-y:auto;padding:32px 44px 48px;">
        ${announcement && !bannerDismissed ? `
          <div id="eup-banner" style="display:flex;align-items:flex-start;gap:10px;padding:12px 16px;background:${T.amberBg};border:1px solid ${T.amberBdr};border-radius:8px;margin-bottom:24px;font-size:13px;color:${T.t1};">
            <span class="material-icons" style="font-size:16px;color:${T.amber};flex-shrink:0;margin-top:1px;">info</span>
            <span style="flex:1;">${escapeText(announcement)}</span>
            <button id="eup-banner-close" style="background:none;border:none;cursor:pointer;color:${T.t3};padding:0 4px;font-size:16px;line-height:1;" title="Dismiss">&times;</button>
          </div>
        ` : ''}

        <div style="margin-bottom:28px;">
          <div style="font-size:22px;font-weight:700;color:${T.t1};letter-spacing:-0.3px;margin-bottom:6px;">
            ${escapeText(CFG?.portalName || 'Service Catalog')}
          </div>
          <div style="font-size:14px;color:${T.t2};">${escapeText(subtitle)}</div>
        </div>

        <div style="display:flex;align-items:center;gap:10px;margin-bottom:24px;">
          <div style="position:relative;flex:1;max-width:380px;">
            <span class="material-icons" style="position:absolute;left:12px;top:50%;transform:translateY(-50%);font-size:16px;color:${T.t3};pointer-events:none;">search</span>
            <input id="eup-search" type="text" placeholder="Search services…" value="${escapeAttr(catalogQuery)}" autocomplete="off"
              style="width:100%;background:${T.input};border:1px solid ${T.border};border-radius:8px;padding:9px 12px 9px 38px;font-size:13px;color:${T.t1};font-family:inherit;outline:none;box-sizing:border-box;transition:border-color 0.15s;"
              onfocus="this.style.borderColor='${T.primary}';this.style.boxShadow='0 0 0 3px ${T.primaryBg}'"
              onblur="this.style.borderColor='${T.border}';this.style.boxShadow='none'">
          </div>
          ${catalogForms.length ? `<span style="font-size:12px;color:${T.t3};">${filtered.length} of ${catalogForms.length}</span>` : ''}
        </div>

        <div id="eup-card-area">
          ${cardsHTML}
        </div>
      </div>
    `;

    document.getElementById('eup-search')?.addEventListener('input', function() {
      catalogQuery = this.value;
      document.getElementById('eup-card-area').innerHTML = hasCategories
        ? renderCategorizedCards(catalogForms.filter(f => {
            const q2 = this.value.toLowerCase();
            return !q2 || f.label.toLowerCase().includes(q2) || (f.description || '').toLowerCase().includes(q2) || (f.category || '').toLowerCase().includes(q2);
          }))
        : renderFlatCards(catalogForms.filter(f => {
            const q2 = this.value.toLowerCase();
            return !q2 || f.label.toLowerCase().includes(q2) || (f.description || '').toLowerCase().includes(q2);
          }));
      bindCardClicks();
    });

    document.getElementById('eup-banner-close')?.addEventListener('click', () => {
      bannerDismissed = true;
      document.getElementById('eup-banner')?.remove();
    });

    bindCardClicks();
  }

  function renderFlatCards(forms) {
    if (!forms.length) return emptyState('search_off', 'No services match your search', 'Try a different keyword.');
    if (!catalogForms.length && !dataLoaded) return emptyState('hourglass_empty', 'Loading services…', '');
    if (!catalogForms.length) return renderLockedState();
    return `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;">${forms.map(serviceCardHTML).join('')}</div>`;
  }

  function renderCategorizedCards(forms) {
    if (!forms.length) return emptyState('search_off', 'No services match your search', 'Try a different keyword.');
    if (!catalogForms.length) return renderLockedState();

    const groups = new Map();
    forms.forEach(f => {
      const cat = f.category || 'Other';
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(f);
    });

    return Array.from(groups.entries()).map(([cat, catForms]) => `
      <div style="margin-bottom:32px;">
        <div style="font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1.2px;margin-bottom:12px;">${escapeText(cat)}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px;">
          ${catForms.map(serviceCardHTML).join('')}
        </div>
      </div>
    `).join('');
  }

  function serviceCardHTML(cf) {
    return `<div data-formid="${escapeAttr(cf.id)}" class="eup-form-card"
      style="display:flex;align-items:flex-start;gap:14px;padding:18px 20px;background:${T.card};border:1px solid ${T.border};border-radius:10px;cursor:pointer;transition:all 0.18s;box-shadow:${T.shadow};">
      <div style="width:40px;height:40px;border-radius:10px;background:${T.primaryBg};border:1px solid ${T.primaryBdr};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
        <span class="material-icons" style="font-size:20px;color:${T.primary};">${escapeText(cf.icon)}</span>
      </div>
      <div style="flex:1;min-width:0;">
        <div style="font-size:14px;font-weight:600;color:${T.t1};margin-bottom:5px;line-height:1.35;">${escapeText(cf.label)}</div>
        ${cf.description ? `<div style="font-size:12px;color:${T.t2};line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escapeText(cf.description)}</div>` : ''}
      </div>
      <span class="material-icons" style="font-size:16px;color:${T.t4};flex-shrink:0;margin-top:2px;">chevron_right</span>
    </div>`;
  }

  function bindCardClicks() {
    container.querySelectorAll('.eup-form-card').forEach(el => {
      el.addEventListener('click', () => {
        const cf = catalogForms.find(f => f.id === el.dataset.formid);
        if (cf) openForm(cf);
      });
      el.addEventListener('mouseenter', function () {
        this.style.background   = T.hover;
        this.style.borderColor  = T.primaryBdr;
        this.style.transform    = 'translateY(-1px)';
        this.style.boxShadow    = T.shadowMd;
      });
      el.addEventListener('mouseleave', function () {
        this.style.background  = T.card;
        this.style.borderColor = T.border;
        this.style.transform   = 'translateY(0)';
        this.style.boxShadow   = T.shadow;
      });
    });
  }

  function renderLockedState() {
    return `<div style="display:flex;flex-direction:column;align-items:center;text-align:center;padding:60px 24px;max-width:420px;margin:0 auto;">
      <div style="width:52px;height:52px;border-radius:12px;background:${T.surface};display:flex;align-items:center;justify-content:center;margin-bottom:16px;">
        <span class="material-icons" style="font-size:28px;color:${T.t3};">lock</span>
      </div>
      <div style="font-size:16px;font-weight:600;color:${T.t1};margin-bottom:8px;">Portal not configured</div>
      <div style="font-size:13px;color:${T.t2};line-height:1.6;">Your IT team hasn't set up this portal yet. Contact your administrator to get it configured.</div>
    </div>`;
  }

  function emptyState(icon, title, desc) {
    return `<div style="display:flex;flex-direction:column;align-items:center;text-align:center;padding:60px 24px;opacity:0.9;">
      <span class="material-icons" style="font-size:36px;color:${T.t4};margin-bottom:12px;">${icon}</span>
      <div style="font-size:14px;font-weight:600;color:${T.t2};margin-bottom:4px;">${escapeText(title)}</div>
      ${desc ? `<div style="font-size:12px;color:${T.t3};line-height:1.5;max-width:320px;">${escapeText(desc)}</div>` : ''}
    </div>`;
  }

  // ─────────────────────────────────────────────────────────
  //  FORM VIEW
  // ─────────────────────────────────────────────────────────

  async function openForm(cf) {
    if (!cf) return;

    _trackingActive = false;
    currentView    = 'form';
    selectedFormId = cf.id;
    selectedExecId = null;
    updateNavButtons();

    const body = document.getElementById('eup-body');
    if (!body) return;

    body.innerHTML = `
      <!-- Header -->
      <div style="display:flex;align-items:center;gap:12px;height:52px;padding:0 24px;background:${T.panel};border-bottom:1px solid ${T.border};flex-shrink:0;">
        <button id="eup-form-back"
          style="display:flex;align-items:center;gap:5px;background:none;border:1px solid ${T.border};border-radius:6px;padding:6px 10px;cursor:pointer;font-size:12px;font-family:inherit;color:${T.t2};transition:all 0.15s;"
          onmouseenter="this.style.color='${T.primary}';this.style.borderColor='${T.primaryBdr}'"
          onmouseleave="this.style.color='${T.t2}';this.style.borderColor='${T.border}'">
          <span class="material-icons" style="font-size:14px;">arrow_back</span>
          Back
        </button>
        <div style="width:1px;height:18px;background:${T.border};"></div>
        <div style="width:28px;height:28px;border-radius:7px;background:${T.primaryBg};border:1px solid ${T.primaryBdr};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <span class="material-icons" style="font-size:14px;color:${T.primary};">${escapeText(cf.icon)}</span>
        </div>
        <div style="font-size:15px;font-weight:600;color:${T.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeText(cf.label)}</div>
      </div>

      <!-- Dark-mode form override styles -->
      <style id="eup-form-overrides">
        #eup-form-mount {
          --rewst-white:      ${T.surface};
          --rewst-light:      ${T.hover};
          --rewst-light-gray: ${T.border};
          --rewst-gray:       ${T.t2};
          --rewst-dark-gray:  ${T.t1};
          --rewst-black:      ${T.t1};
          --rewst-teal:       ${T.primary};
          background: transparent;
          color: ${T.t1};
        }
        #eup-form-mount form[class] { background: transparent !important; border: none !important; box-shadow: none !important; padding: 0 !important; }
        #eup-form-mount h2 { display: none !important; }
        #eup-form-mount .btn-primary { display: none !important; }
        #eup-form-mount .mb-8 { margin-bottom: 20px !important; }
        #eup-form-mount .bg-white, #eup-form-mount .bg-gray-50 { background-color: var(--rewst-white) !important; }
        #eup-form-mount .border-2 { border-width: 1px !important; }
        #eup-form-mount input, #eup-form-mount select, #eup-form-mount textarea {
          background: var(--rewst-white) !important;
          border: 1px solid var(--rewst-light-gray) !important;
          color: var(--rewst-dark-gray) !important;
          min-height: unset !important; padding: 9px 12px !important;
          font-size: 13px !important; border-radius: 7px !important; font-family: inherit !important;
        }
        #eup-form-mount select { background-image: none !important; appearance: none !important; -webkit-appearance: none !important; }
        #eup-form-mount select option { background: ${T.card}; }
        #eup-form-mount input:focus, #eup-form-mount select:focus, #eup-form-mount textarea:focus {
          border-color: ${T.primary} !important;
          box-shadow: 0 0 0 3px ${T.primaryBg} !important;
          outline: none !important;
        }
        #eup-form-mount input::placeholder, #eup-form-mount textarea::placeholder { color: var(--rewst-gray) !important; }
        #eup-form-mount .text-gray-900, #eup-form-mount .text-gray-800, #eup-form-mount .text-gray-700 { color: var(--rewst-dark-gray) !important; }
        #eup-form-mount .text-gray-600, #eup-form-mount .text-gray-500, #eup-form-mount .text-xs { color: var(--rewst-gray) !important; }
        #eup-form-mount .text-red-500 { color: #f87171 !important; }
        #eup-form-mount p { color: var(--rewst-gray) !important; font-size: 14px; line-height: 1.6; }
        #eup-form-mount label { color: var(--rewst-gray) !important; font-size: 12px !important; font-weight: 600 !important; text-transform: uppercase !important; letter-spacing: 0.5px !important; }
        #eup-form-mount .flex.items-start label, #eup-form-mount .flex.items-center label {
          text-transform: none !important; letter-spacing: normal !important; font-size: 14px !important; font-weight: 400 !important; color: var(--rewst-dark-gray) !important;
        }
        #eup-form-mount .shadow-rewst, #eup-form-mount .shadow-lg { background: ${T.card} !important; border: 1px solid var(--rewst-light-gray) !important; box-shadow: 0 8px 24px rgba(0,0,0,0.5) !important; }
      </style>

      <!-- Scroll area -->
      <div id="eup-form-scroll" style="flex:1;overflow-y:auto;padding:32px 40px 52px;">
        <div id="eup-form-mount" style="max-width:820px;margin:0 auto;background:${T.card};border:1px solid ${T.border};border-radius:12px;padding:32px 36px;">
          <div style="display:flex;align-items:center;gap:8px;color:${T.t3};font-size:12px;">
            <span class="material-icons" style="font-size:16px;animation:eup-spin 1s linear infinite;">refresh</span>
            Loading form…
          </div>
        </div>
      </div>

      <!-- Action bar -->
      <div id="eup-form-actions" style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:10px 32px;border-top:1px solid ${T.border};flex-shrink:0;background:${T.panel};">
        <button id="eup-btn-clear" style="background:none;color:${T.t2};border:1px solid ${T.border};border-radius:6px;padding:7px 16px;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;transition:all 0.15s;"
          onmouseenter="this.style.borderColor='${T.primaryBdr}';this.style.color='${T.t1}'"
          onmouseleave="this.style.borderColor='${T.border}';this.style.color='${T.t2}'">Clear</button>
        <button id="eup-btn-submit" style="background:${T.primary};color:#fff;border:none;border-radius:6px;padding:7px 22px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;box-shadow:0 2px 8px ${T.primaryBg};transition:opacity 0.15s;"
          onmouseenter="this.style.opacity='0.88'" onmouseleave="this.style.opacity='1'">Submit</button>
      </div>
    `;

    document.getElementById('eup-form-back')?.addEventListener('click', () => {
      showView('catalog');
      renderCatalog();
    });

    try {
      const formEl = await RewstDOM.createForm(cf.id, {
        triggerId:     cf._triggerId,
        trackWorkflow: false,
        onSubmit: (result) => {
          // Kick off live tracking — pass workflowId from the submission result
          const wfId = result?.workflowId || null;
          showLiveTracking(wfId, cf._triggerId, cf);
        },
        onError: (err) => {
          showToast('❌', 'Submission failed', err?.message || 'An error occurred');
        }
      });

      const mount = document.getElementById('eup-form-mount');
      if (mount) {
        mount.innerHTML = '';
        mount.appendChild(formEl);
      }

      // Portal Submit button proxies to RewstDOM's internal submit
      document.getElementById('eup-btn-submit')?.addEventListener('click', () => {
        const innerBtn = formEl.querySelector('button[type="submit"]');
        if (innerBtn) innerBtn.click();
        else formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });

      document.getElementById('eup-btn-clear')?.addEventListener('click', () => {
        formEl.querySelectorAll('input:not([type=checkbox])').forEach(i => i.value = '');
        formEl.querySelectorAll('textarea').forEach(i => i.value = '');
        formEl.querySelectorAll('select').forEach(i => i.selectedIndex = 0);
        formEl.querySelectorAll('input[type=checkbox]').forEach(i => i.checked = false);
        document.getElementById('eup-form-scroll')?.scrollTo({ top: 0, behavior: 'smooth' });
      });

    } catch (err) {
      console.error('[EndUserPortal] createForm failed:', err);
      const mount = document.getElementById('eup-form-mount');
      if (mount) mount.innerHTML = `<p style="color:${T.red};font-size:13px;padding:20px 0;">Failed to load form: ${escapeText(err.message)}</p>`;
    }
  }

  // ─────────────────────────────────────────────────────────
  //  LIVE TRACKING VIEW
  //
  //  Called immediately after onSubmit fires. Shows a status
  //  indicator that polls the Rewst execution in real-time.
  //
  //  Phases:
  //    finding   — locating the execution in Rewst's queue
  //    running   — execution found, polling status
  //    success   — terminal success, show result
  //    failed    — terminal failure, show errors
  //    no-exec   — couldn't find execution (shows fallback card)
  //    timeout   — max poll time exceeded
  // ─────────────────────────────────────────────────────────

  async function showLiveTracking(workflowId, triggerId, cf) {
    currentView = 'tracking';
    updateNavButtons();
    _trackingActive = true;
    const sessionToken = {}; // object identity used as abort check

    const submitTime = new Date();

    // Hide action bar and replace form mount with tracking UI
    const mount   = document.getElementById('eup-form-mount');
    const actions = document.getElementById('eup-form-actions');
    if (!mount) return;
    if (actions) actions.style.display = 'none';

    // ── Phase 1: Finding execution ──
    renderTrackingMount(mount, {
      phase: 'finding',
      cf,
      submitTime,
    });

    // Guard: if the user navigated away before we even start, bail
    if (!_trackingActive) return;

    let execId = null;
    if (workflowId) {
      try {
        execId = await rewst._findRecentExecution(workflowId, triggerId);
      } catch (e) {
        console.warn('[EndUserPortal] _findRecentExecution failed:', e);
      }
    }

    if (!_trackingActive) return;

    if (!execId) {
      // Couldn't locate execution — show a static success fallback
      renderTrackingMount(mount, { phase: 'no-exec', cf, submitTime });
      showMountActions(cf);
      return;
    }

    // ── Phase 2: Running — poll every 3 seconds ──
    renderTrackingMount(mount, { phase: 'running', cf, execId, submitTime, elapsed: 0 });

    const POLL_MS   = 3000;
    const MAX_POLLS = 80;   // ~4 minutes max
    const startMs   = Date.now();

    for (let i = 0; i < MAX_POLLS; i++) {
      await new Promise(r => setTimeout(r, POLL_MS));
      if (!_trackingActive) return;

      const elapsed = Math.round((Date.now() - startMs) / 1000);

      try {
        const status = await rewst.getExecutionStatus(execId, false);
        if (!_trackingActive) return;

        const rawStatus = status?.execution?.status || '';

        if (isTerminalStatus(rawStatus)) {
          // Fetch full detail (with output) for the final card
          const full = await rewst.getExecutionStatus(execId, true, false);
          if (!_trackingActive) return;

          const succeeded = rawStatus.toLowerCase() === 'succeeded'
                         || rawStatus.toLowerCase() === 'success'
                         || rawStatus.toLowerCase() === 'completed';

          renderTrackingMount(mount, {
            phase: succeeded ? 'success' : 'failed',
            cf, execId, submitTime, elapsed,
            detail: full,
          });

          showToast(succeeded ? '✅' : '❌', succeeded ? 'Request completed' : 'Request failed', cf.label);
          // Bust history cache so the submission appears on next visit
          historyCache = { ...historyCache, loadedAt: 0 };
          showMountActions(cf);
          return;
        }

        // Still running — update elapsed counter
        renderTrackingMount(mount, { phase: 'running', cf, execId, submitTime, elapsed });

      } catch (e) {
        // Single poll failure is not fatal — keep trying
        console.warn('[EndUserPortal] status poll error:', e);
      }
    }

    if (!_trackingActive) return;

    // Timeout — workflow is taking longer than expected
    renderTrackingMount(mount, { phase: 'timeout', cf, execId, submitTime });
    showMountActions(cf);
  }

  // Re-renders the content inside #eup-form-mount for each tracking phase
  function renderTrackingMount(mount, { phase, cf, execId, submitTime, elapsed, detail }) {
    const nowStr = submitTime
      ? submitTime.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
      : '';

    // Build status indicator row
    const steps = [
      { id: 'submitted', label: 'Submitted',        done: true,    active: false },
      { id: 'finding',   label: 'Finding request',  done: phase !== 'finding', active: phase === 'finding' },
      { id: 'running',   label: 'Processing',       done: phase === 'success' || phase === 'failed' || phase === 'timeout', active: phase === 'running' },
      { id: 'done',      label: phase === 'failed' ? 'Failed' : (phase === 'timeout' ? 'Timed out' : 'Complete'), done: phase === 'success', active: phase === 'failed' || phase === 'timeout' },
    ];

    const stepsHTML = steps.map((step, idx) => {
      let dotStyle, labelColor;
      if (step.done) {
        dotStyle  = `width:20px;height:20px;border-radius:50%;background:${T.green};display:flex;align-items:center;justify-content:center;flex-shrink:0;`;
        labelColor = T.t1;
      } else if (step.active) {
        const isError = (step.id === 'done' && (phase === 'failed' || phase === 'timeout'));
        const dotColor = isError ? T.red : T.amber;
        dotStyle = `width:20px;height:20px;border-radius:50%;background:${isError ? T.redBg : T.amberBg};border:2px solid ${isError ? T.red : T.amber};display:flex;align-items:center;justify-content:center;flex-shrink:0;${isError ? '' : 'animation:eup-pulse 1.5s ease-in-out infinite;'}`;
        labelColor = dotColor;
      } else {
        dotStyle  = `width:20px;height:20px;border-radius:50%;background:${T.surface};border:2px solid ${T.border};flex-shrink:0;`;
        labelColor = T.t3;
      }

      const iconHTML = step.done
        ? `<span class="material-icons" style="font-size:12px;color:#fff;">check</span>`
        : (step.active && (phase === 'failed' || phase === 'timeout') && step.id === 'done')
          ? `<span class="material-icons" style="font-size:12px;color:${T.red};">close</span>`
          : '';

      const connectorHTML = idx < steps.length - 1
        ? `<div style="width:1px;height:18px;background:${step.done ? T.green : T.border};margin:3px 0 3px 9px;"></div>`
        : '';

      return `
        <div style="display:flex;align-items:flex-start;gap:12px;">
          <div style="display:flex;flex-direction:column;align-items:center;">
            <div style="${dotStyle}">${iconHTML}</div>
            ${connectorHTML}
          </div>
          <div style="padding-top:1px;">
            <div style="font-size:13px;font-weight:${step.done || step.active ? '600' : '400'};color:${labelColor};">${escapeText(step.label)}</div>
            ${step.active && phase === 'running' && elapsed !== undefined ? `<div style="font-size:11px;color:${T.t3};margin-top:2px;">${elapsed}s elapsed</div>` : ''}
            ${step.active && (phase === 'finding') ? `<div style="font-size:11px;color:${T.t3};margin-top:2px;">Connecting to your request…</div>` : ''}
          </div>
        </div>
      `;
    }).join('');

    // Build result detail section (success / failed)
    let resultHTML = '';
    if (phase === 'success' || phase === 'failed') {
      const output = detail?.output
        || detail?.execution?.conductor?.output
        || null;

      const errors = Array.isArray(detail?.errors) ? detail.errors
                   : Array.isArray(detail?.execution?.errors) ? detail.execution.errors
                   : [];

      if (phase === 'failed' && errors.length) {
        resultHTML = `
          <div style="margin-top:24px;">
            <div style="font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Error details</div>
            ${errors.map(e => `
              <div style="background:${T.redBg};border:1px solid ${T.redBdr};border-left:3px solid ${T.red};border-radius:6px;padding:10px 14px;margin-bottom:6px;font-size:12px;color:${T.red};font-family:'SF Mono',Menlo,monospace;white-space:pre-wrap;word-break:break-word;">
                ${escapeText(typeof e === 'string' ? e : (e?.message || JSON.stringify(e)))}
              </div>
            `).join('')}
          </div>
        `;
      }

      if (phase === 'success' && output && typeof output === 'object' && Object.keys(output).length > 0) {
        const entries = Object.entries(output);
        resultHTML = `
          <div style="margin-top:24px;">
            <div style="font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Result</div>
            <div style="background:${T.card};border:1px solid ${T.border};border-radius:8px;overflow:hidden;">
              ${entries.map(([k, v], idx) => `
                <div style="display:flex;align-items:flex-start;gap:12px;padding:10px 14px;${idx > 0 ? `border-top:1px solid ${T.bsub};` : ''}">
                  <div style="font-size:12px;color:${T.t3};min-width:140px;max-width:180px;flex-shrink:0;word-break:break-word;">${escapeText(humanizeKey(k))}</div>
                  <div style="flex:1;font-size:13px;color:${T.t1};word-break:break-word;">${renderValueHTML(v)}</div>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }
    }

    // Build header icon / title based on phase
    let headerIcon, headerTitle, headerSub, headerColor;
    if (phase === 'finding' || phase === 'running') {
      headerIcon  = `<span class="material-icons" style="font-size:28px;color:${T.primary};animation:eup-spin 1.5s linear infinite;">refresh</span>`;
      headerTitle = phase === 'finding' ? 'Submitting your request…' : 'Your request is being processed';
      headerSub   = `${escapeText(cf.label)} · submitted at ${nowStr}`;
      headerColor = T.primary;
    } else if (phase === 'success') {
      headerIcon  = `<span class="material-icons" style="font-size:28px;color:${T.green};">check_circle</span>`;
      headerTitle = 'Request completed';
      headerSub   = `${escapeText(cf.label)} · submitted at ${nowStr}`;
      headerColor = T.green;
    } else if (phase === 'failed') {
      headerIcon  = `<span class="material-icons" style="font-size:28px;color:${T.red};">error</span>`;
      headerTitle = 'Request encountered an error';
      headerSub   = `${escapeText(cf.label)} · submitted at ${nowStr}`;
      headerColor = T.red;
    } else if (phase === 'timeout') {
      headerIcon  = `<span class="material-icons" style="font-size:28px;color:${T.amber};">hourglass_bottom</span>`;
      headerTitle = 'Still processing…';
      headerSub   = 'This is taking longer than expected. Your request is still running in the background.';
      headerColor = T.amber;
    } else {
      // no-exec fallback
      headerIcon  = `<span class="material-icons" style="font-size:28px;color:${T.green};">check_circle</span>`;
      headerTitle = 'Request submitted';
      headerSub   = `${escapeText(cf.label)} · submitted at ${nowStr}`;
      headerColor = T.green;
    }

    mount.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:0;">
        <!-- Header -->
        <div style="display:flex;align-items:center;gap:14px;padding-bottom:22px;border-bottom:1px solid ${T.border};margin-bottom:22px;">
          <div style="width:52px;height:52px;border-radius:12px;background:${hexToRgba(headerColor, 0.10)};border:1px solid ${hexToRgba(headerColor, 0.25)};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
            ${headerIcon}
          </div>
          <div>
            <div style="font-size:17px;font-weight:700;color:${T.t1};letter-spacing:-0.2px;margin-bottom:3px;">${headerTitle}</div>
            <div style="font-size:12px;color:${T.t3};">${headerSub}</div>
          </div>
        </div>

        <!-- Status steps -->
        <div style="padding:0 4px;">
          ${stepsHTML}
        </div>

        <!-- Result details (success/failed only) -->
        ${resultHTML}

        ${phase === 'no-exec' ? `
          <div style="margin-top:20px;padding:12px 16px;background:${T.amberBg};border:1px solid ${T.amberBdr};border-radius:8px;font-size:12px;color:${T.t2};line-height:1.6;">
            <strong>Note:</strong> We couldn't connect to live status for this request — but your submission was received. Check History for updates.
          </div>
        ` : ''}
      </div>
    `;
  }

  // Show "Submit another" + "Done" buttons in the action bar after tracking is done
  function showMountActions(cf) {
    const actions = document.getElementById('eup-form-actions');
    if (!actions) return;
    actions.style.display = '';
    actions.innerHTML = `
      <button id="eup-track-again" style="background:${T.primary};color:#fff;border:none;border-radius:6px;padding:7px 20px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;transition:opacity 0.15s;"
        onmouseenter="this.style.opacity='0.88'" onmouseleave="this.style.opacity='1'">Submit another</button>
      <button id="eup-track-done" style="background:none;color:${T.t2};border:1px solid ${T.border};border-radius:6px;padding:7px 16px;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;transition:all 0.15s;"
        onmouseenter="this.style.borderColor='${T.primaryBdr}';this.style.color='${T.t1}'"
        onmouseleave="this.style.borderColor='${T.border}';this.style.color='${T.t2}'">Done</button>
    `;
    document.getElementById('eup-track-again')?.addEventListener('click', () => openForm(cf));
    document.getElementById('eup-track-done')?.addEventListener('click', () => {
      showView('catalog');
      renderCatalog();
    });
  }

  // ─────────────────────────────────────────────────────────
  //  HISTORY VIEW
  // ─────────────────────────────────────────────────────────

  async function showHistory(force = false) {
    _trackingActive = false;
    currentView    = 'history';
    selectedFormId = null;
    selectedExecId = null;
    updateNavButtons();

    const body = document.getElementById('eup-body');
    if (!body) return;

    const FRESH_MS = 60_000;
    const needsLoad = force
      || historyCache.loading
      || !historyCache.loadedAt
      || Date.now() - historyCache.loadedAt >= FRESH_MS;

    // Render immediately with whatever we have (may be loading state)
    renderHistoryBody(body);

    if (needsLoad) {
      historyCache = { ...historyCache, loading: true };
      renderHistoryBody(body); // show loading indicator

      try {
        const wfIds = Array.from(formWorkflowIds);
        const fetchOpts = wfIds.length ? { priorityWorkflowIds: wfIds } : {};
        const execs = await rewst.getRecentExecutions(
          false, HISTORY_DAYS, null, false, [rewst.getOrgId()], fetchOpts
        );
        const items = (execs || [])
          .filter(e => !wfIds.length || formWorkflowIds.has(e.workflow?.id))
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
          .slice(0, HISTORY_LIMIT);
        historyCache = { items, loadedAt: Date.now(), loading: false, error: null };
      } catch (err) {
        console.error('[EndUserPortal] loadHistory failed:', err);
        historyCache = { ...historyCache, loading: false, error: err.message };
      }

      if (currentView === 'history') renderHistoryBody(body);
    }
  }

  function renderHistoryBody(body) {
    const cache = historyCache;
    const items = cache.items || [];

    const statusCounts = items.reduce((acc, it) => {
      const s = (it.status || '').toLowerCase();
      if (s === 'succeeded' || s === 'success' || s === 'completed') acc.ok++;
      else if (s === 'failed' || s === 'error') acc.failed++;
      else acc.other++;
      return acc;
    }, { ok: 0, failed: 0, other: 0 });

    body.innerHTML = `
      <div style="flex:1;overflow-y:auto;padding:32px 44px 48px;">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:24px;">
          <div>
            <div style="font-size:20px;font-weight:700;color:${T.t1};letter-spacing:-0.3px;margin-bottom:3px;">Submission History</div>
            <div style="font-size:13px;color:${T.t2};">Last ${HISTORY_DAYS} days · ${cache.loading ? '…' : items.length + ' submissions'}</div>
          </div>
          <div style="flex:1;"></div>
          ${items.length ? `
            <div style="display:flex;gap:10px;font-size:12px;color:${T.t3};align-items:center;">
              ${statusCounts.ok ? `<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:7px;height:7px;border-radius:50%;background:${T.green};display:inline-block;"></span>${statusCounts.ok} completed</span>` : ''}
              ${statusCounts.failed ? `<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:7px;height:7px;border-radius:50%;background:${T.red};display:inline-block;"></span>${statusCounts.failed} failed</span>` : ''}
              ${statusCounts.other ? `<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:7px;height:7px;border-radius:50%;background:${T.amber};display:inline-block;"></span>${statusCounts.other} in progress</span>` : ''}
            </div>
          ` : ''}
          <button id="eup-history-refresh" style="display:flex;align-items:center;gap:5px;background:none;border:1px solid ${T.border};border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px;font-family:inherit;color:${T.t3};transition:all 0.15s;"
            onmouseenter="this.style.color='${T.primary}';this.style.borderColor='${T.primaryBdr}'"
            onmouseleave="this.style.color='${T.t3}';this.style.borderColor='${T.border}'">
            <span class="material-icons" style="font-size:14px;">refresh</span>
            Refresh
          </button>
        </div>

        <div id="eup-history-list">
          ${historyListHTML(cache, items)}
        </div>
      </div>
    `;

    document.getElementById('eup-history-refresh')?.addEventListener('click', () => showHistory(true));

    // Bind click on history rows
    body.querySelectorAll('[data-exec-id]').forEach(el => {
      el.addEventListener('click', () => showExecDetail(el.dataset.execId));
      el.addEventListener('mouseenter', function() {
        this.style.background  = T.hover;
        this.style.borderColor = T.primaryBdr;
      });
      el.addEventListener('mouseleave', function() {
        this.style.background  = T.card;
        this.style.borderColor = T.border;
      });
    });
  }

  function historyListHTML(cache, items) {
    if (cache.loading && !items.length) {
      return `<div style="display:flex;align-items:center;gap:8px;padding:24px 0;font-size:13px;color:${T.t3};">
        <span class="material-icons" style="font-size:16px;animation:eup-spin 1s linear infinite;">refresh</span>
        Loading submissions…
      </div>`;
    }
    if (cache.error && !items.length) {
      return `<div style="padding:24px 0;font-size:13px;color:${T.red};">Couldn't load history: ${escapeText(cache.error)}</div>`;
    }
    if (!items.length) {
      return `<div style="display:flex;flex-direction:column;align-items:center;text-align:center;padding:60px 20px;opacity:0.85;">
        <span class="material-icons" style="font-size:42px;color:${T.t4};margin-bottom:14px;">history</span>
        <div style="font-size:14px;font-weight:600;color:${T.t2};margin-bottom:4px;">No submissions in the last ${HISTORY_DAYS} days</div>
        <div style="font-size:12px;color:${T.t3};line-height:1.5;max-width:380px;">When you submit a request, it will appear here with its status.</div>
      </div>`;
    }
    return `<div style="display:flex;flex-direction:column;gap:8px;">
      ${items.map(it => {
        const wfId    = it.workflow?.id;
        const cf      = workflowToFormId.get(wfId) || null;
        const label   = escapeText(cf?.label || it.workflow?.name || 'Request');
        const si      = statusInfo(it.status);
        const when    = timeAgo(it.createdAt);
        const whenAbs = (() => { const d = parseTimestamp(it.createdAt); return d ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''; })();

        return `<div data-exec-id="${escapeAttr(it.id)}" style="display:flex;align-items:center;gap:14px;padding:14px 16px;background:${T.card};border:1px solid ${T.border};border-radius:8px;cursor:pointer;transition:all 0.15s;">
          <div style="width:8px;height:8px;border-radius:50%;background:${si.color};flex-shrink:0;" title="${escapeAttr(si.label)}"></div>
          <div style="flex:1;min-width:0;">
            <div style="font-size:13px;font-weight:600;color:${T.t1};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:3px;">${label}</div>
            <div style="font-size:11px;color:${T.t3};display:flex;align-items:center;gap:8px;">
              <span title="${escapeAttr(whenAbs)}">${when}</span>
              <span style="color:${T.t4};">·</span>
              <span style="color:${si.color};font-weight:600;">${escapeText(si.label)}</span>
            </div>
          </div>
          <span class="material-icons" style="font-size:16px;color:${T.t4};flex-shrink:0;">chevron_right</span>
        </div>`;
      }).join('')}
    </div>`;
  }

  // ─────────────────────────────────────────────────────────
  //  EXECUTION DETAIL VIEW
  // ─────────────────────────────────────────────────────────

  async function showExecDetail(execId) {
    if (!execId) return;
    selectedExecId = execId;
    _trackingActive = false;

    const prevView = currentView;
    currentView = 'exec-detail';

    const body = document.getElementById('eup-body');
    if (!body) return;

    // Pre-fill from history cache while full fetch is in flight
    const cached = historyCache.items?.find(it => it.id === execId);
    renderExecDetail(body, { loading: true, cached, prevView });

    try {
      const detail = await rewst.getExecutionStatus(execId, true, false);
      if (selectedExecId !== execId) return;
      renderExecDetail(body, { loading: false, detail, cached, prevView });
    } catch (err) {
      if (selectedExecId !== execId) return;
      renderExecDetail(body, { loading: false, error: err.message, cached, prevView });
    }
  }

  function renderExecDetail(body, { loading, detail, error, cached, prevView }) {
    const wfId   = detail?.execution?.workflow?.id || cached?.workflow?.id;
    const cf     = workflowToFormId.get(wfId) || null;
    const label  = escapeText(cf?.label || detail?.execution?.workflow?.name || cached?.workflow?.name || 'Request');
    const rawStatus = detail?.execution?.status || cached?.status || '';
    const si     = statusInfo(rawStatus);

    const createdAt = parseTimestamp(detail?.execution?.createdAt || cached?.createdAt);
    const updatedAt = parseTimestamp(detail?.execution?.updatedAt || cached?.updatedAt);
    const when    = createdAt ? timeAgo(createdAt) : '';
    const whenAbs = createdAt ? createdAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    const durationMs = createdAt && updatedAt ? Math.max(0, updatedAt - createdAt) : 0;
    const durationLbl = durationMs >= 1000 ? formatDuration(durationMs) : '';

    const rawInput = detail?.input || null;
    const output   = detail?.output || null;
    const errors   = Array.isArray(detail?.errors) ? detail.errors : [];

    body.innerHTML = `
      <div style="flex:1;overflow-y:auto;padding:24px 44px 48px;">
        <!-- Back + header -->
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:24px;">
          <button id="eup-exec-back" style="display:flex;align-items:center;gap:5px;background:none;border:1px solid ${T.border};border-radius:6px;padding:6px 10px;cursor:pointer;font-size:12px;font-family:inherit;color:${T.t2};transition:all 0.15s;"
            onmouseenter="this.style.color='${T.primary}';this.style.borderColor='${T.primaryBdr}'"
            onmouseleave="this.style.color='${T.t2}';this.style.borderColor='${T.border}'">
            <span class="material-icons" style="font-size:14px;">arrow_back</span>
            Back to History
          </button>
          <div style="flex:1;min-width:0;">
            <div style="font-size:18px;font-weight:700;color:${T.t1};letter-spacing:-0.2px;">${label}</div>
            <div style="font-size:12px;color:${T.t3};margin-top:2px;">Submission detail</div>
          </div>
          <span style="font-size:12px;font-weight:600;padding:4px 12px;border-radius:10px;color:${si.color};background:${si.bg};border:1px solid ${si.bdr};">${escapeText(si.label)}</span>
        </div>

        <!-- Metadata strip -->
        <div style="display:flex;align-items:center;gap:18px;font-size:12px;color:${T.t2};margin-bottom:24px;flex-wrap:wrap;">
          ${createdAt ? `<div style="display:flex;align-items:center;gap:6px;"><span class="material-icons" style="font-size:14px;color:${T.t3};">schedule</span>${escapeText(whenAbs)} (${when})</div>` : ''}
          ${durationLbl ? `<div style="display:flex;align-items:center;gap:6px;"><span class="material-icons" style="font-size:14px;color:${T.t3};">timer</span>${escapeText(durationLbl)}</div>` : ''}
        </div>

        ${loading ? `<div style="display:flex;align-items:center;gap:8px;font-size:13px;color:${T.t3};padding:8px 0;"><span class="material-icons" style="font-size:16px;animation:eup-spin 1s linear infinite;">refresh</span>Loading detail…</div>` : ''}
        ${error ? `<div style="background:${T.redBg};border:1px solid ${T.redBdr};border-left:3px solid ${T.red};border-radius:6px;padding:12px 14px;margin-bottom:16px;font-size:13px;color:${T.red};">Couldn't load full detail: ${escapeText(error)}</div>` : ''}

        ${!loading && errors.length ? renderKVSection('Errors', Object.fromEntries(errors.map((e, i) => [i, typeof e === 'string' ? e : (e?.message || JSON.stringify(e))])), { errorStyle: true }) : ''}
        ${!loading && rawInput ? renderKVSection('What you submitted', rawInput) : ''}
        ${!loading && output && typeof output === 'object' && Object.keys(output).length ? renderKVSection('Result', output) : ''}
        ${!loading && !rawInput && !output && !errors.length && !error ? `<div style="font-size:13px;color:${T.t3};padding:8px 0;">No detail data available for this submission.</div>` : ''}
      </div>
    `;

    document.getElementById('eup-exec-back')?.addEventListener('click', () => {
      selectedExecId = null;
      showHistory();
    });
  }

  function renderKVSection(heading, obj, opts = {}) {
    if (!obj || typeof obj !== 'object') return '';
    const entries = Object.entries(obj);
    if (!entries.length) return '';

    const rowsHTML = entries.map(([k, v], idx) => {
      const valHTML = opts.errorStyle
        ? `<div style="font-size:12px;color:${T.red};font-family:'SF Mono',Menlo,monospace;white-space:pre-wrap;word-break:break-word;">${escapeText(String(v))}</div>`
        : `<div style="flex:1;font-size:13px;color:${T.t1};word-break:break-word;">${renderValueHTML(v)}</div>`;

      return `<div style="display:flex;align-items:flex-start;gap:14px;padding:10px 14px;${idx > 0 ? `border-top:1px solid ${T.bsub};` : ''}">
        <div style="font-size:12px;color:${T.t3};min-width:150px;max-width:190px;flex-shrink:0;word-break:break-word;">${escapeText(humanizeKey(k))}</div>
        ${valHTML}
      </div>`;
    }).join('');

    const containerStyle = opts.errorStyle
      ? `background:${T.redBg};border:1px solid ${T.redBdr};`
      : `background:${T.card};border:1px solid ${T.border};`;

    return `<div style="margin-bottom:20px;">
      <div style="font-size:11px;font-weight:700;color:${T.t3};text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">${escapeText(heading)}</div>
      <div style="${containerStyle}border-radius:8px;overflow:hidden;">${rowsHTML}</div>
    </div>`;
  }

  // ─────────────────────────────────────────────────────────
  //  BOOT
  // ─────────────────────────────────────────────────────────

  // 1. Load config (must come first — drives everything else)
  CFG = await loadConfig();
  T   = buildTheme(CFG?.primaryColor, isDark);

  // 2. Build the chrome (nav, toast, body container)
  buildShell();

  // 3. Render the catalog immediately so the user sees something
  //    while data loads in the background
  renderCatalog();

  // 4. Load form/trigger data in the background
  try {
    await loadData();
    // Re-render catalog now that we have live form metadata
    if (currentView === 'catalog') renderCatalog();
  } catch (err) {
    console.error('[EndUserPortal] loadData failed:', err);
  }

}); // end registerPage('end-user-portal')
