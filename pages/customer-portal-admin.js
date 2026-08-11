// ============================================================
// Customer Portal Admin
// MSP-level tool: pick a managed org, configure portal settings
// and service catalog, save to customer_portal_config org variable.
// ============================================================

registerPage('customer-portal-admin', async function(container) {

  // ── State ──────────────────────────────────────────────────
  let orgs           = [];    // managed customer orgs [{id, name, configured}]
  let orgFilter      = '';    // search text for org picker
  let showConfigured = false; // toggle: show only configured orgs
  let selectedOrg    = null;  // {id, name}
  let allForms       = [];    // Rewst forms [{id, name, description}]
  let portalConfig   = null;  // full config object
  let configVar      = null;  // raw org variable record
  let dirty          = false;

  // ── Boot ───────────────────────────────────────────────────
  container.innerHTML = buildBootLoader('Loading organizations…');

  try {
    const raw = await rewst.getManagedOrganizations();
    // Exclude the MSP's own org — admin is for customer orgs only
    orgs = (Array.isArray(raw) ? raw : [])
      .filter(o => o.id !== rewst.orgId && o.isEnabled !== false)
      .map(o => ({ id: o.id, name: o.name, configured: null }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch(e) {
    RewstDOM.showError('Failed to load organizations: ' + e.message);
    orgs = [];
  }

  // Load forms in background
  rewst.getAllForms().then(f => {
    allForms = Array.isArray(f)
      ? f.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
      : [];
    renderPickerList();
  }).catch(() => {});

  render();

  // After render, kick off background badge checks
  checkConfiguredOrgs();

  // ── Background badge check ──────────────────────────────────
  async function checkConfiguredOrgs() {
    // Check each org in batches of 5
    const BATCH = 5;
    for (let i = 0; i < orgs.length; i += BATCH) {
      const batch = orgs.slice(i, i + BATCH);
      await Promise.all(batch.map(async (org) => {
        try {
          const vars = await rewst.getOrgVariablesWithOrgByName('customer_portal_config', org.id);
          org.configured = Array.isArray(vars) && vars.some(v => v.organization?.id === org.id);
        } catch {
          org.configured = false;
        }
      }));
      // Re-render just the org list rows after each batch
      renderOrgRows();
    }
  }

  // ── Top-level render ────────────────────────────────────────
  function render() {
    container.innerHTML = buildShell();
    wireOrgPicker();
    wireConfigPanel();
    wireDrawer();
  }

  // ── Shell ───────────────────────────────────────────────────
  function buildShell() {
    return `
      <div style="min-height:100vh;background:var(--rewst-light);">

        <!-- Header -->
        <div style="background:var(--rewst-white);border-bottom:1px solid var(--rewst-light-gray);padding:14px 28px;display:flex;align-items:center;gap:12px;position:sticky;top:0;z-index:10;">
          <span class="material-icons" style="color:var(--rewst-teal);font-size:22px;">admin_panel_settings</span>
          <div>
            <div style="font-size:15px;font-weight:700;color:var(--rewst-dark-gray);letter-spacing:-0.2px;">Customer Portal Admin</div>
            <div style="font-size:11px;color:var(--rewst-gray);margin-top:1px;">Configure portal settings and service catalog per customer</div>
          </div>
        </div>

        <!-- Two-column layout -->
        <div style="display:flex;min-height:calc(100vh - 54px);">

          <!-- Left: org picker sidebar -->
          <div style="width:280px;flex-shrink:0;border-right:1px solid var(--rewst-light-gray);background:var(--rewst-white);display:flex;flex-direction:column;">
            <!-- Search + filter -->
            <div style="padding:14px 14px 10px;border-bottom:1px solid var(--rewst-light-gray);">
              <div style="position:relative;margin-bottom:10px;">
                <span class="material-icons" style="position:absolute;left:9px;top:50%;transform:translateY(-50%);font-size:15px;color:var(--rewst-gray);pointer-events:none;">search</span>
                <input id="admin-org-search" type="text" placeholder="Search customers…" value="${escA(orgFilter)}" autocomplete="off"
                  style="width:100%;box-sizing:border-box;padding:7px 10px 7px 30px;border:1px solid var(--rewst-light-gray);border-radius:6px;font-size:13px;font-family:inherit;color:var(--rewst-dark-gray);background:var(--rewst-light);outline:none;"
                  onfocus="this.style.borderColor='var(--rewst-teal)'"
                  onblur="this.style.borderColor='var(--rewst-light-gray)'">
              </div>
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;font-size:12px;color:var(--rewst-gray);user-select:none;">
                <input id="admin-configured-toggle" type="checkbox" ${showConfigured ? 'checked' : ''}
                  style="accent-color:var(--rewst-teal);width:13px;height:13px;cursor:pointer;">
                Show configured only
              </label>
            </div>
            <!-- Org list -->
            <div id="admin-org-list" style="flex:1;overflow-y:auto;">
              ${buildOrgRows()}
            </div>
            ${orgs.length === 0 ? `<div style="padding:20px;font-size:12px;color:var(--rewst-gray);text-align:center;">No managed customer organizations found.</div>` : ''}
          </div>

          <!-- Right: config panel -->
          <div id="admin-config-panel" style="flex:1;overflow-y:auto;padding:28px 32px 80px;">
            ${selectedOrg ? (portalConfig ? buildConfigPanel() : buildLoadingPanel()) : buildEmptyState()}
          </div>

        </div>

        <!-- Form picker drawer -->
        <div id="admin-picker-overlay" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:50;"></div>
        <div id="admin-picker-drawer" style="display:none;position:fixed;right:0;top:0;bottom:0;width:400px;background:var(--rewst-white);box-shadow:-4px 0 28px rgba(0,0,0,0.18);z-index:51;flex-direction:column;transform:translateX(100%);transition:transform 0.25s ease;">
          <div style="padding:16px 20px;border-bottom:1px solid var(--rewst-light-gray);display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">
            <div style="font-size:14px;font-weight:600;color:var(--rewst-dark-gray);">Add Form to Catalog</div>
            <button id="admin-close-drawer" style="background:none;border:none;cursor:pointer;padding:4px;color:var(--rewst-gray);display:flex;align-items:center;">
              <span class="material-icons" style="font-size:20px;">close</span>
            </button>
          </div>
          <div style="padding:12px 20px;border-bottom:1px solid var(--rewst-light-gray);flex-shrink:0;">
            <div style="position:relative;">
              <span class="material-icons" style="position:absolute;left:9px;top:50%;transform:translateY(-50%);font-size:15px;color:var(--rewst-gray);pointer-events:none;">search</span>
              <input id="admin-form-search" type="text" placeholder="Search forms by name…" autocomplete="off"
                style="width:100%;box-sizing:border-box;padding:7px 10px 7px 30px;border:1px solid var(--rewst-light-gray);border-radius:6px;font-size:13px;font-family:inherit;color:var(--rewst-dark-gray);background:var(--rewst-light);outline:none;"
                onfocus="this.style.borderColor='var(--rewst-teal)'"
                onblur="this.style.borderColor='var(--rewst-light-gray)'">
            </div>
          </div>
          <div id="admin-picker-list" style="flex:1;overflow-y:auto;"></div>
        </div>

      </div>
    `;
  }

  // ── Org list rows ───────────────────────────────────────────
  function buildOrgRows() {
    const q = orgFilter.toLowerCase();
    let visible = orgs.filter(o => {
      if (showConfigured && !o.configured) return false;
      if (q && !o.name.toLowerCase().includes(q)) return false;
      return true;
    });
    if (visible.length === 0) {
      return `<div style="padding:20px;font-size:12px;color:var(--rewst-gray);text-align:center;">${q || showConfigured ? 'No matches' : 'No customers'}</div>`;
    }
    return visible.map(o => {
      const active = selectedOrg?.id === o.id;
      return `
        <div class="admin-org-row" data-org-id="${escA(o.id)}" data-org-name="${escA(o.name)}"
          style="padding:10px 14px;cursor:pointer;border-bottom:1px solid var(--rewst-light);display:flex;align-items:center;gap:8px;
            background:${active ? 'var(--rewst-teal)' : 'transparent'};
            transition:background 0.1s;"
          onmouseenter="if(!this.dataset.active){this.style.background='var(--rewst-light)'}"
          onmouseleave="if(!this.dataset.active){this.style.background='transparent'}"
          ${active ? 'data-active="1"' : ''}>
          <div style="flex:1;min-width:0;">
            <div style="font-size:13px;font-weight:500;color:${active ? '#fff' : 'var(--rewst-dark-gray)'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escH(o.name)}</div>
          </div>
          ${o.configured === true
            ? `<span style="font-size:10px;font-weight:600;padding:2px 6px;border-radius:4px;background:${active ? 'rgba(255,255,255,0.2)' : 'rgba(0,148,144,0.12)'};color:${active ? '#fff' : 'var(--rewst-teal)'};white-space:nowrap;flex-shrink:0;">LIVE</span>`
            : o.configured === false
              ? ''
              : `<span style="font-size:10px;color:${active ? 'rgba(255,255,255,0.5)' : 'var(--rewst-light-gray)'};flex-shrink:0;">···</span>`
          }
        </div>
      `;
    }).join('');
  }

  function renderOrgRows() {
    const list = document.getElementById('admin-org-list');
    if (list) list.innerHTML = buildOrgRows();
    wireOrgRows();
  }

  // ── States ──────────────────────────────────────────────────
  function buildEmptyState() {
    return `
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;min-height:300px;color:var(--rewst-gray);text-align:center;">
        <span class="material-icons" style="font-size:44px;margin-bottom:12px;opacity:0.35;">business</span>
        <div style="font-size:14px;font-weight:500;color:var(--rewst-dark-gray);">Select a customer</div>
        <div style="font-size:12px;margin-top:5px;">Choose an organization on the left to configure their portal.</div>
      </div>
    `;
  }

  function buildLoadingPanel() {
    return `<div style="color:var(--rewst-gray);font-size:13px;padding:20px 0;">${buildBootLoader('Loading config for ' + escH(selectedOrg?.name || '') + '…')}</div>`;
  }

  function buildBootLoader(msg) {
    return `<div style="display:flex;align-items:center;gap:10px;color:var(--rewst-gray);font-size:13px;padding:16px 0;"><span class="material-icons" style="font-size:18px;animation:pa-spin 1s linear infinite;">refresh</span>${escH(msg)}</div>`;
  }

  // ── Config panel ────────────────────────────────────────────
  function buildConfigPanel() {
    const cfg = portalConfig || {};
    const forms = cfg.forms || [];
    const primaryColor = cfg.primaryColor || '#009490';

    return `
      <div style="max-width:720px;">

        <!-- Panel header -->
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:24px;">
          <div>
            <div style="font-size:18px;font-weight:700;color:var(--rewst-dark-gray);letter-spacing:-0.3px;">${escH(selectedOrg.name)}</div>
            <div style="font-size:12px;color:var(--rewst-gray);margin-top:2px;">Portal configuration</div>
          </div>
          <div style="display:flex;gap:8px;">
            ${dirty ? `<button id="admin-discard-btn" class="btn-secondary btn-sm">Discard</button>` : ''}
            <button id="admin-save-btn" class="btn-primary btn-sm" ${!dirty ? 'disabled style="opacity:0.5;cursor:default;"' : ''}>
              ${dirty ? 'Save Changes' : 'Saved'}
            </button>
          </div>
        </div>

        <!-- ── Branding & Settings ── -->
        <div class="card" style="margin-bottom:20px;">
          <div style="font-size:13px;font-weight:600;color:var(--rewst-dark-gray);margin-bottom:16px;display:flex;align-items:center;gap:8px;">
            <span class="material-icons" style="font-size:18px;color:var(--rewst-teal);">palette</span>
            Branding &amp; Settings
          </div>

          <!-- Logo URL -->
          <div style="margin-bottom:16px;">
            <label style="display:block;font-size:11px;font-weight:600;color:var(--rewst-gray);letter-spacing:0.05em;text-transform:uppercase;margin-bottom:6px;">Logo URL</label>
            <div style="display:flex;align-items:center;gap:10px;">
              <div id="admin-logo-preview" style="width:40px;height:40px;border-radius:6px;border:1px solid var(--rewst-light-gray);display:flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden;background:var(--rewst-light);">
                ${cfg.logoUrl
                  ? `<img src="${escA(cfg.logoUrl)}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.innerHTML='<span class=\\'material-icons\\' style=\\'font-size:18px;color:var(--rewst-light-gray);\\'>broken_image</span>'">`
                  : `<span class="material-icons" style="font-size:18px;color:var(--rewst-light-gray);">image</span>`
                }
              </div>
              <input id="admin-logo-url" type="url" value="${escA(cfg.logoUrl || '')}" placeholder="https://your-domain.com/logo.png" autocomplete="off"
                style="flex:1;padding:8px 10px;border:1px solid var(--rewst-light-gray);border-radius:6px;font-size:13px;font-family:inherit;color:var(--rewst-dark-gray);background:var(--rewst-white);outline:none;"
                onfocus="this.style.borderColor='var(--rewst-teal)'"
                onblur="this.style.borderColor='var(--rewst-light-gray)'">
            </div>
          </div>

          <!-- Portal Name -->
          <div style="margin-bottom:16px;">
            <label style="display:block;font-size:11px;font-weight:600;color:var(--rewst-gray);letter-spacing:0.05em;text-transform:uppercase;margin-bottom:6px;">Portal Name</label>
            <input id="admin-portal-name" type="text" value="${escA(cfg.portalName || '')}" placeholder="e.g. Acme IT Portal" autocomplete="off"
              style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--rewst-light-gray);border-radius:6px;font-size:13px;font-family:inherit;color:var(--rewst-dark-gray);background:var(--rewst-white);outline:none;"
              onfocus="this.style.borderColor='var(--rewst-teal)'"
              onblur="this.style.borderColor='var(--rewst-light-gray)'">
          </div>

          <!-- Primary Color -->
          <div style="margin-bottom:16px;">
            <label style="display:block;font-size:11px;font-weight:600;color:var(--rewst-gray);letter-spacing:0.05em;text-transform:uppercase;margin-bottom:6px;">Primary Color</label>
            <div style="display:flex;align-items:center;gap:10px;">
              <div style="position:relative;width:38px;height:38px;border-radius:6px;overflow:hidden;border:1px solid var(--rewst-light-gray);flex-shrink:0;cursor:pointer;" title="Click to pick color">
                <div style="width:100%;height:100%;background:${escA(primaryColor)};"></div>
                <input id="admin-color-picker" type="color" value="${escA(primaryColor)}"
                  style="position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer;border:none;padding:0;">
              </div>
              <input id="admin-color-hex" type="text" value="${escA(primaryColor)}" maxlength="7" placeholder="#009490" autocomplete="off"
                style="width:100px;padding:8px 10px;border:1px solid var(--rewst-light-gray);border-radius:6px;font-size:13px;font-family:monospace;color:var(--rewst-dark-gray);background:var(--rewst-white);outline:none;"
                onfocus="this.style.borderColor='var(--rewst-teal)'"
                onblur="this.style.borderColor='var(--rewst-light-gray)'">
              <div style="font-size:12px;color:var(--rewst-gray);">Used for buttons, links, and accents in the customer portal.</div>
            </div>
          </div>

          <!-- Catalog Subtitle -->
          <div>
            <label style="display:block;font-size:11px;font-weight:600;color:var(--rewst-gray);letter-spacing:0.05em;text-transform:uppercase;margin-bottom:6px;">Catalog Subtitle</label>
            <input id="admin-catalog-subtitle" type="text" value="${escA(cfg.catalogSubtitle || '')}" placeholder="Choose a service from the catalog below." autocomplete="off"
              style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--rewst-light-gray);border-radius:6px;font-size:13px;font-family:inherit;color:var(--rewst-dark-gray);background:var(--rewst-white);outline:none;"
              onfocus="this.style.borderColor='var(--rewst-teal)'"
              onblur="this.style.borderColor='var(--rewst-light-gray)'">
            <div style="font-size:11px;color:var(--rewst-gray);margin-top:5px;">Shown below the "Service Catalog" heading on the portal home page.</div>
          </div>
        </div>

        <!-- ── Service Catalog ── -->
        <div class="card" style="margin-bottom:20px;">
          <div style="font-size:13px;font-weight:600;color:var(--rewst-dark-gray);margin-bottom:16px;display:flex;align-items:center;gap:8px;">
            <span class="material-icons" style="font-size:18px;color:var(--rewst-teal);">list_alt</span>
            Service Catalog
            <span style="margin-left:auto;font-size:12px;font-weight:400;color:var(--rewst-gray);">${forms.length} form${forms.length !== 1 ? 's' : ''}</span>
          </div>

          <div id="admin-form-list" style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
            ${forms.length === 0 ? buildNoFormsPlaceholder() : forms.map((f, i) => buildFormRow(f, i, forms.length)).join('')}
          </div>

          <button id="admin-add-form-btn" class="btn-secondary btn-sm" style="display:inline-flex;align-items:center;gap:6px;">
            <span class="material-icons" style="font-size:16px;">add</span>
            Add Form
          </button>
        </div>

      </div>
    `;
  }

  function buildNoFormsPlaceholder() {
    return `
      <div style="text-align:center;padding:24px;border:2px dashed var(--rewst-light-gray);border-radius:8px;color:var(--rewst-gray);">
        <span class="material-icons" style="font-size:28px;margin-bottom:8px;display:block;opacity:0.5;">list_alt</span>
        <div style="font-size:13px;">No forms yet. Click "Add Form" to build the catalog.</div>
      </div>
    `;
  }

  function buildFormRow(f, i, total) {
    const isFirst = i === 0, isLast = i === total - 1;
    return `
      <div style="background:var(--rewst-light);border:1px solid var(--rewst-light-gray);border-radius:8px;padding:11px 13px;display:flex;align-items:flex-start;gap:10px;">
        <div style="display:flex;flex-direction:column;gap:1px;padding-top:1px;flex-shrink:0;">
          <button class="admin-move-up" data-idx="${i}" ${isFirst ? 'disabled' : ''}
            style="background:none;border:none;cursor:${isFirst ? 'default' : 'pointer'};padding:2px;color:${isFirst ? 'var(--rewst-light-gray)' : 'var(--rewst-gray)'};display:flex;align-items:center;">
            <span class="material-icons" style="font-size:15px;">arrow_upward</span>
          </button>
          <button class="admin-move-down" data-idx="${i}" ${isLast ? 'disabled' : ''}
            style="background:none;border:none;cursor:${isLast ? 'default' : 'pointer'};padding:2px;color:${isLast ? 'var(--rewst-light-gray)' : 'var(--rewst-gray)'};display:flex;align-items:center;">
            <span class="material-icons" style="font-size:15px;">arrow_downward</span>
          </button>
        </div>
        <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:5px;">
          <input class="admin-form-label" data-idx="${i}" type="text" value="${escA(f.label || f.name || f.id)}" placeholder="Display label"
            style="font-size:13px;font-weight:600;color:var(--rewst-dark-gray);border:1px solid transparent;border-radius:4px;padding:3px 6px;background:transparent;font-family:inherit;width:100%;box-sizing:border-box;outline:none;"
            onfocus="this.style.borderColor='var(--rewst-teal)';this.style.background='var(--rewst-white)'"
            onblur="this.style.borderColor='transparent';this.style.background='transparent'">
          <div style="display:flex;gap:7px;">
            <input class="admin-form-desc" data-idx="${i}" type="text" value="${escA(f.description || '')}" placeholder="Description (optional)"
              style="flex:1;font-size:11px;color:var(--rewst-gray);border:1px solid transparent;border-radius:4px;padding:2px 6px;background:transparent;font-family:inherit;outline:none;min-width:0;"
              onfocus="this.style.borderColor='var(--rewst-teal)';this.style.background='var(--rewst-white)'"
              onblur="this.style.borderColor='transparent';this.style.background='transparent'">
            <input class="admin-form-cat" data-idx="${i}" type="text" value="${escA(f.category || '')}" placeholder="Category"
              style="width:130px;font-size:11px;color:var(--rewst-gray);border:1px solid transparent;border-radius:4px;padding:2px 6px;background:transparent;font-family:inherit;outline:none;flex-shrink:0;"
              onfocus="this.style.borderColor='var(--rewst-teal)';this.style.background='var(--rewst-white)'"
              onblur="this.style.borderColor='transparent';this.style.background='transparent'">
          </div>
          <div style="font-size:10px;color:var(--rewst-gray);font-family:monospace;opacity:0.6;padding-left:6px;">${escH(f.id)}</div>
        </div>
        <button class="admin-remove-form" data-idx="${i}" title="Remove"
          style="background:none;border:none;cursor:pointer;padding:4px;color:var(--rewst-gray);flex-shrink:0;margin-top:1px;display:flex;align-items:center;"
          onmouseenter="this.style.color='var(--rewst-bask)'" onmouseleave="this.style.color='var(--rewst-gray)'">
          <span class="material-icons" style="font-size:17px;">delete_outline</span>
        </button>
      </div>
    `;
  }

  // ── Wire org picker ─────────────────────────────────────────
  function wireOrgPicker() {
    document.getElementById('admin-org-search')?.addEventListener('input', e => {
      orgFilter = e.target.value;
      renderOrgRows();
    });
    document.getElementById('admin-configured-toggle')?.addEventListener('change', e => {
      showConfigured = e.target.checked;
      renderOrgRows();
    });
    wireOrgRows();
  }

  function wireOrgRows() {
    document.querySelectorAll('.admin-org-row').forEach(row => {
      row.addEventListener('click', async () => {
        const id   = row.dataset.orgId;
        const name = row.dataset.orgName;
        if (selectedOrg?.id === id) return;
        selectedOrg  = { id, name };
        portalConfig = null;
        configVar    = null;
        dirty        = false;
        renderOrgRows();
        renderConfigPanel();
        await loadOrgConfig(id);
        renderConfigPanel();
      });
    });
  }

  // ── Config panel render ─────────────────────────────────────
  function renderConfigPanel() {
    const panel = document.getElementById('admin-config-panel');
    if (!panel) return;
    if (!selectedOrg) { panel.innerHTML = buildEmptyState(); return; }
    if (!portalConfig) { panel.innerHTML = buildLoadingPanel(); return; }
    panel.innerHTML = buildConfigPanel();
    wireConfigPanel();
  }

  // ── Wire config panel ───────────────────────────────────────
  function wireConfigPanel() {
    document.getElementById('admin-save-btn')?.addEventListener('click', saveConfig);
    document.getElementById('admin-discard-btn')?.addEventListener('click', async () => {
      dirty = false;
      portalConfig = null;
      renderConfigPanel();
      await loadOrgConfig(selectedOrg.id);
      renderConfigPanel();
    });
    document.getElementById('admin-add-form-btn')?.addEventListener('click', openDrawer);

    // Logo URL — update preview on blur/enter
    const logoInput = document.getElementById('admin-logo-url');
    logoInput?.addEventListener('input', () => { markDirty(); });
    logoInput?.addEventListener('change', () => { updateLogoPreview(logoInput.value); });

    // Portal name, subtitle
    document.getElementById('admin-portal-name')?.addEventListener('input', () => markDirty());
    document.getElementById('admin-catalog-subtitle')?.addEventListener('input', () => markDirty());

    // Color picker sync
    const picker = document.getElementById('admin-color-picker');
    const hexInput = document.getElementById('admin-color-hex');
    picker?.addEventListener('input', () => {
      if (hexInput) hexInput.value = picker.value;
      syncColorSwatch(picker.value);
      markDirty();
    });
    hexInput?.addEventListener('input', () => {
      const v = hexInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) {
        if (picker) picker.value = v;
        syncColorSwatch(v);
        markDirty();
      }
    });

    // Form reorder / remove / inline edit
    document.querySelectorAll('.admin-move-up').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = parseInt(btn.dataset.idx);
        if (i === 0) return;
        const f = portalConfig.forms;
        [f[i-1], f[i]] = [f[i], f[i-1]];
        markDirty(); renderConfigPanel();
      });
    });
    document.querySelectorAll('.admin-move-down').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = parseInt(btn.dataset.idx);
        const f = portalConfig.forms;
        if (i >= f.length-1) return;
        [f[i], f[i+1]] = [f[i+1], f[i]];
        markDirty(); renderConfigPanel();
      });
    });
    document.querySelectorAll('.admin-remove-form').forEach(btn => {
      btn.addEventListener('click', () => {
        portalConfig.forms.splice(parseInt(btn.dataset.idx), 1);
        markDirty(); renderConfigPanel();
      });
    });
    document.querySelectorAll('.admin-form-label,.admin-form-desc,.admin-form-cat').forEach(input => {
      input.addEventListener('input', () => {
        const idx   = parseInt(input.dataset.idx);
        const field = input.classList.contains('admin-form-label') ? 'label'
                    : input.classList.contains('admin-form-desc')  ? 'description'
                    : 'category';
        portalConfig.forms[idx][field] = input.value;
        markDirty();
      });
    });
  }

  function markDirty() {
    if (dirty) return;
    dirty = true;
    const saveBtn = document.getElementById('admin-save-btn');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.style.opacity = '1'; saveBtn.style.cursor = 'pointer'; saveBtn.textContent = 'Save Changes'; }
    // Add discard button if not present
    if (!document.getElementById('admin-discard-btn')) renderConfigPanel();
  }

  function syncColorSwatch(hex) {
    const swatch = document.querySelector('#admin-config-panel [style*="background:"][title="Click to pick color"] div');
    if (swatch) swatch.style.background = hex;
  }

  function updateLogoPreview(url) {
    const preview = document.getElementById('admin-logo-preview');
    if (!preview) return;
    if (url) {
      preview.innerHTML = `<img src="${escA(url)}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.innerHTML='<span class=\\'material-icons\\' style=\\'font-size:18px;color:var(--rewst-light-gray);\\'>broken_image</span>'">`;
    } else {
      preview.innerHTML = `<span class="material-icons" style="font-size:18px;color:var(--rewst-light-gray);">image</span>`;
    }
  }

  // ── Wire drawer ─────────────────────────────────────────────
  function wireDrawer() {
    document.getElementById('admin-close-drawer')?.addEventListener('click', closeDrawer);
    document.getElementById('admin-picker-overlay')?.addEventListener('click', closeDrawer);
    document.getElementById('admin-form-search')?.addEventListener('input', renderPickerList);
  }

  // ── Collect current field values into portalConfig ──────────
  function collectSettings() {
    if (!portalConfig) return;
    const logoUrl        = document.getElementById('admin-logo-url')?.value?.trim() || '';
    const portalName     = document.getElementById('admin-portal-name')?.value?.trim() || '';
    const colorHex       = document.getElementById('admin-color-hex')?.value?.trim() || '#009490';
    const catalogSubtitle= document.getElementById('admin-catalog-subtitle')?.value?.trim() || '';
    portalConfig.logoUrl         = logoUrl;
    portalConfig.portalName      = portalName;
    portalConfig.primaryColor    = /^#[0-9a-fA-F]{6}$/.test(colorHex) ? colorHex : (portalConfig.primaryColor || '#009490');
    portalConfig.catalogSubtitle = catalogSubtitle;
  }

  // ── Load org config ─────────────────────────────────────────
  async function loadOrgConfig(orgId) {
    try {
      const vars = await rewst.getOrgVariablesWithOrgByName('customer_portal_config', orgId);
      const v    = Array.isArray(vars) ? vars.find(x => x.organization?.id === orgId) : null;
      if (v) {
        configVar = v;
        let parsed = v.value;
        if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { parsed = null; } }
        portalConfig = (parsed && typeof parsed === 'object') ? parsed : {};
        if (!Array.isArray(portalConfig.forms)) portalConfig.forms = [];
        // Mark org as configured in badge list
        const org = orgs.find(o => o.id === orgId);
        if (org) { org.configured = true; renderOrgRows(); }
      } else {
        configVar    = null;
        portalConfig = { forms: [], logoUrl: '', portalName: '', primaryColor: '#009490', catalogSubtitle: '' };
        const org = orgs.find(o => o.id === orgId);
        if (org) { org.configured = false; renderOrgRows(); }
      }
    } catch(e) {
      console.error('[PortalAdmin] loadOrgConfig failed', e);
      portalConfig = { forms: [], logoUrl: '', portalName: '', primaryColor: '#009490', catalogSubtitle: '' };
      configVar    = null;
      RewstDOM.showError('Failed to load config: ' + e.message);
    }
  }

  // ── Save ────────────────────────────────────────────────────
  async function saveConfig() {
    if (!selectedOrg || !portalConfig) return;
    collectSettings();

    const saveBtn = document.getElementById('admin-save-btn');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }

    try {
      const value = JSON.stringify(portalConfig);
      if (configVar) {
        const updateMutation = `
          mutation adminUpdateOrgVariable($orgVariables: [OrgVariableUpdateInput!]!) {
            updateOrgVariables(orgVariables: $orgVariables) {
              id name value category cascade orgId
            }
          }
        `;
        const result = await rewst._graphql('adminUpdateOrgVariable', updateMutation, {
          orgVariables: [{
            id:       configVar.id,
            name:     configVar.name,
            value,
            category: configVar.category || 'general',
            cascade:  configVar.cascade  ?? false,
            orgId:    selectedOrg.id,
          }],
        });
        if (result?.updateOrgVariables?.[0]) configVar = result.updateOrgVariables[0];
      } else {
        const createMutation = `
          mutation adminCreateOrgVariable($orgVariable: OrgVariableCreateInput!) {
            createOrgVariable(orgVariable: $orgVariable) {
              id name value category cascade orgId
            }
          }
        `;
        const result = await rewst._graphql('adminCreateOrgVariable', createMutation, {
          orgVariable: {
            name:     'customer_portal_config',
            value,
            category: 'general',
            cascade:  false,
            orgId:    selectedOrg.id,
          },
        });
        if (result?.createOrgVariable) configVar = result.createOrgVariable;
      }
      dirty = false;
      // Mark as configured in sidebar
      const org = orgs.find(o => o.id === selectedOrg.id);
      if (org) { org.configured = true; renderOrgRows(); }
      RewstDOM.showSuccess('Saved portal config for ' + selectedOrg.name);
      renderConfigPanel();
    } catch(e) {
      console.error('[PortalAdmin] save failed', e);
      RewstDOM.showError('Save failed: ' + e.message);
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Changes'; }
    }
  }

  // ── Form picker drawer ──────────────────────────────────────
  function openDrawer() {
    const overlay = document.getElementById('admin-picker-overlay');
    const drawer  = document.getElementById('admin-picker-drawer');
    if (!overlay || !drawer) return;
    overlay.style.display = 'block';
    drawer.style.display  = 'flex';
    requestAnimationFrame(() => { drawer.style.transform = 'translateX(0)'; });
    document.getElementById('admin-form-search')?.focus();
    renderPickerList();
  }

  function closeDrawer() {
    const drawer  = document.getElementById('admin-picker-drawer');
    const overlay = document.getElementById('admin-picker-overlay');
    if (!drawer) return;
    drawer.style.transform = 'translateX(100%)';
    setTimeout(() => {
      if (drawer)  drawer.style.display  = 'none';
      if (overlay) overlay.style.display = 'none';
    }, 260);
  }

  function renderPickerList() {
    const list = document.getElementById('admin-picker-list');
    if (!list) return;
    if (allForms.length === 0) {
      list.innerHTML = `<div style="text-align:center;padding:24px;color:var(--rewst-gray);font-size:13px;">Loading forms…</div>`;
      return;
    }
    const q           = (document.getElementById('admin-form-search')?.value || '').toLowerCase();
    const existingIds = new Set((portalConfig?.forms || []).map(f => f.id));
    const filtered    = allForms.filter(f => {
      if (existingIds.has(f.id)) return false;
      return !q || (f.name || '').toLowerCase().includes(q) || (f.id || '').toLowerCase().includes(q);
    });
    if (filtered.length === 0) {
      list.innerHTML = `<div style="text-align:center;padding:24px;color:var(--rewst-gray);font-size:13px;">${q ? 'No matching forms' : 'All available forms are already added.'}</div>`;
      return;
    }
    list.innerHTML = filtered.map(f => `
      <div class="admin-picker-row" data-form-id="${escA(f.id)}" data-form-name="${escA(f.name || f.id)}" data-form-desc="${escA(f.description || '')}"
        style="padding:11px 20px;cursor:pointer;border-bottom:1px solid var(--rewst-light);display:flex;flex-direction:column;gap:3px;transition:background 0.1s;"
        onmouseenter="this.style.background='var(--rewst-light)'" onmouseleave="this.style.background=''">
        <div style="font-size:13px;font-weight:500;color:var(--rewst-dark-gray);">${escH(f.name || f.id)}</div>
        ${f.description ? `<div style="font-size:11px;color:var(--rewst-gray);">${escH(f.description)}</div>` : ''}
        <div style="font-size:10px;color:var(--rewst-gray);font-family:monospace;opacity:0.6;">${escH(f.id)}</div>
      </div>
    `).join('');
    list.querySelectorAll('.admin-picker-row').forEach(row => {
      row.addEventListener('click', () => {
        if (!portalConfig) portalConfig = { forms: [] };
        portalConfig.forms.push({ id: row.dataset.formId, label: row.dataset.formName, description: row.dataset.formDesc, category: '' });
        markDirty(); closeDrawer(); renderConfigPanel();
      });
    });
  }

  // ── Escape helpers ──────────────────────────────────────────
  function escH(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
  function escA(s) { return String(s||'').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

});
