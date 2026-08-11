// ============================================
// SETTINGS DRAWER — two sections:
//   1. PSA Workflows — the 5 role→workflowId mappings this whole app reads
//      through the shared PSAAdapter (dispatch-shared.js). This is what
//      makes the app PSA-swappable: point these at Autotask wrappers today,
//      ConnectWise/Halo wrappers for a different MSP tomorrow.
//   2. Technician Roster — manual L2/L3 tier + weekly capacity per tech,
//      since no PSA reliably exposes a skill-tier field (confirmed for
//      Autotask's Resources entity — closest native field is
//      defaultServiceDeskRoleID, an opaque role FK, not a tier label).
// Both save to their own org variables via DispatchConfig / TechRoster.
// ============================================

function _settingsRoleInputsHtml(draftRoles) {
  return WORKFLOW_ROLES.map(role => `
    <div class="mb-3">
      <label class="block text-sm font-medium text-rewst-dark-gray mb-1">${_dEsc(role.label)}</label>
      <input type="text" data-role-key="${role.key}" value="${_dEsc(draftRoles[role.key]?.workflowId || '')}"
        class="w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-3 py-2 text-sm font-mono"
        placeholder="Workflow ID (leave blank to use demo data)" />
      <p class="text-xs text-rewst-gray mt-1">${_dEsc(role.hint)}</p>
    </div>
  `).join('');
}

function _rosterRowHtml(row, idx) {
  return `
    <div class="bg-gray-50 dark:bg-gray-900 rounded-md p-3 mb-2" data-roster-idx="${idx}">
      <div class="grid grid-cols-2 gap-2 mb-2">
        <input type="text" data-roster-field="name" value="${_dEsc(row.name || '')}" placeholder="Name"
          class="rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-2 py-1 text-sm" />
        <input type="text" data-roster-field="id" value="${_dEsc(row.id || '')}" placeholder="PSA Resource ID"
          class="rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-2 py-1 text-sm font-mono" />
      </div>
      <div class="grid grid-cols-3 gap-2 items-center">
        <select data-roster-field="tier" class="rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-2 py-1 text-sm">
          ${['L3', 'L2', 'Other'].map(t => `<option value="${t}" ${row.tier === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
        <input type="number" data-roster-field="capacityHoursPerWeek" value="${row.capacityHoursPerWeek ?? 40}" min="0"
          class="rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-2 py-1 text-sm" placeholder="Hrs/wk" />
        <label class="flex items-center gap-1 text-xs text-rewst-dark-gray">
          <input type="checkbox" data-roster-field="active" ${row.active !== false ? 'checked' : ''} class="accent-rewst-teal" /> Active
        </label>
      </div>
      <button data-roster-remove class="text-xs text-rewst-error mt-2 hover:underline">Remove</button>
    </div>
  `;
}

function _readRosterFromDom(rosterListEl) {
  const cards = [...rosterListEl.querySelectorAll('[data-roster-idx]')];
  return cards.map(card => ({
    name: card.querySelector('[data-roster-field="name"]').value.trim(),
    id: card.querySelector('[data-roster-field="id"]').value.trim(),
    tier: card.querySelector('[data-roster-field="tier"]').value,
    capacityHoursPerWeek: Number(card.querySelector('[data-roster-field="capacityHoursPerWeek"]').value) || 40,
    active: card.querySelector('[data-roster-field="active"]').checked,
  })).filter(r => r.name && r.id); // drop incomplete rows silently rather than blocking save
}

function _renderRosterList(rosterListEl, draftRows) {
  rosterListEl.innerHTML = draftRows.map((r, i) => _rosterRowHtml(r, i)).join('');
}

async function _handleSettingsSave(draftRoles, rosterListEl) {
  const nextRoles = {};
  WORKFLOW_ROLES.forEach(role => {
    const val = document.querySelector(`input[data-role-key="${role.key}"]`)?.value.trim();
    if (val) nextRoles[role.key] = { workflowId: val };
  });

  const nextRoster = _readRosterFromDom(rosterListEl);

  try {
    await DispatchConfig.save({ roles: nextRoles });
    await TechRoster.save(nextRoster);
    RewstDOM.showSuccess('Settings saved');
    closeDrawer();
    PSAAdapter.configWarnings = [];
    await DispatchState.refreshAll({ force: true });
    const activePageName = document.querySelector('.sidebar-item.active')?.dataset.page || 'capacity';
    if (typeof switchPage === 'function') switchPage(activePageName);
  } catch (err) {
    debugError('[Dispatch] settings save failed', err);
    RewstDOM.showError("Couldn't save settings — see console");
  }
}

function _openSettingsDrawer() {
  document.getElementById('drawer-title').textContent = 'Settings';
  const body = document.getElementById('drawer-body');
  body.innerHTML = '';

  const draftRoles = JSON.parse(JSON.stringify(DispatchConfig.data?.roles || {}));
  let draftRoster = JSON.parse(JSON.stringify(TechRoster.rows || []));

  const rolesSection = document.createElement('div');
  rolesSection.className = 'mb-6';
  rolesSection.innerHTML = `<h4 class="text-sm font-semibold text-rewst-dark-gray mb-3">PSA Workflows</h4>${_settingsRoleInputsHtml(draftRoles)}`;
  body.appendChild(rolesSection);

  const rosterSection = document.createElement('div');
  rosterSection.className = 'mb-6';
  rosterSection.innerHTML = `<h4 class="text-sm font-semibold text-rewst-dark-gray mb-3">Technician Roster</h4>`;
  const rosterList = document.createElement('div');
  rosterSection.appendChild(rosterList);
  _renderRosterList(rosterList, draftRoster);

  const addBtn = document.createElement('button');
  addBtn.className = 'text-sm text-rewst-teal hover:underline mt-1';
  addBtn.textContent = '+ Add Technician';
  addBtn.addEventListener('click', () => {
    draftRoster = _readRosterFromDom(rosterList);
    draftRoster.push({ name: '', id: '', tier: 'L2', capacityHoursPerWeek: 40, active: true });
    _renderRosterList(rosterList, draftRoster);
  });
  rosterSection.appendChild(addBtn);
  body.appendChild(rosterSection);

  rosterList.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-roster-remove]');
    if (!removeBtn) return;
    draftRoster = _readRosterFromDom(rosterList);
    const idx = Number(removeBtn.closest('[data-roster-idx]').dataset.rosterIdx);
    draftRoster.splice(idx, 1);
    _renderRosterList(rosterList, draftRoster);
  });

  const actions = document.createElement('div');
  actions.className = 'flex gap-2 mt-4';
  actions.innerHTML = `
    <button id="dispatch-settings-save" class="btn-primary flex-1">Save</button>
    <button id="dispatch-settings-cancel" class="btn-secondary flex-1">Cancel</button>
  `;
  body.appendChild(actions);
  actions.querySelector('#dispatch-settings-save').addEventListener('click', () => _handleSettingsSave(draftRoles, rosterList));
  actions.querySelector('#dispatch-settings-cancel').addEventListener('click', () => closeDrawer());

  openDrawer();
}
