// ============================================
// SCHEDULE — per-technician list of upcoming dispatch appointments (next 7
// days) pulled from GET_SCHEDULE. "+ Schedule" opens a drawer to book a new
// appointment, optionally tied to a ticket (see formatApptDescription's
// "Ticket #<id>:" convention in dispatch-shared.js). Answers the on-site /
// scheduled-work coordination piece dispatch also needs beyond reactive
// ticket assignment.
// ============================================

const SCHEDULE_WINDOW_DAYS = 7;

function _scheduleWindow() {
  const start = new Date();
  const end = new Date(start.getTime() + SCHEDULE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

function _appointmentCard(appt, technicians) {
  const tech = technicians.find(t => String(t.id) === String(appt.resourceId));
  const card = document.createElement('div');
  card.className = 'bg-white dark:bg-gray-800 rounded-md p-3 shadow-sm mb-2';
  card.innerHTML = `
    <div class="text-sm font-medium text-rewst-dark-gray">${_dEsc(appt.title)}</div>
    <div class="text-xs text-rewst-gray mt-1">${fmtDateShort(appt.startDateTime)} · ${fmtTime(appt.startDateTime)}–${fmtTime(appt.endDateTime)}</div>
    ${appt.ticketId ? `<div class="text-xs text-rewst-teal mt-1 flex items-center gap-1"><span class="material-icons" style="font-size:14px;">confirmation_number</span>Ticket #${_dEsc(appt.ticketId)}</div>` : ''}
    ${appt._stub ? `<div class="text-xs italic text-rewst-gray mt-1">demo data</div>` : ''}
  `;
  return card;
}

async function _handleScheduleSave(formState) {
  const { techId, title, ticketId, start, end } = formState;
  if (!techId || !title || !start || !end) {
    RewstDOM.showWarning('Technician, title, start, and end are all required');
    return;
  }
  if (new Date(end) <= new Date(start)) {
    RewstDOM.showWarning('End time must be after start time');
    return;
  }

  try {
    await PSAAdapter.scheduleAppointment({
      title, resourceId: techId,
      startDateTime: new Date(start).toISOString(),
      endDateTime: new Date(end).toISOString(),
      ticketId: ticketId || null,
    });
    RewstDOM.showSuccess('Appointment scheduled');
    closeDrawer();
    await DispatchState.refreshSchedule(_scheduleWindow());
    renderSchedulePage();
  } catch (err) {
    debugError('[Dispatch] schedule save failed', err);
    RewstDOM.showError("Couldn't schedule — see console");
  }
}

function _openScheduleDrawer() {
  document.getElementById('drawer-title').textContent = 'Schedule Appointment';
  const body = document.getElementById('drawer-body');
  body.innerHTML = '';

  const formState = { techId: '', title: '', ticketId: '', start: '', end: '' };

  const techWrap = document.createElement('div');
  techWrap.className = 'mb-4';
  techWrap.innerHTML = `<label class="block text-sm font-medium text-rewst-dark-gray mb-1">Technician</label>`;
  const techOptions = DispatchState.technicians
    .filter(t => t.active !== false)
    .map(t => ({ value: t.id, label: `${t.name} (${t.tier || 'Other'})` }));
  const techDropdown = RewstDOM.createStyledDropdown(techOptions, {
    placeholder: 'Select technician…',
    onChange: (option, value) => { formState.techId = value; },
  });
  techWrap.appendChild(techDropdown);
  body.appendChild(techWrap);

  const titleWrap = document.createElement('div');
  titleWrap.className = 'mb-4';
  titleWrap.innerHTML = `
    <label class="block text-sm font-medium text-rewst-dark-gray mb-1">Title</label>
    <input type="text" id="dispatch-appt-title" class="w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-3 py-2 text-sm" placeholder="e.g. On-site visit" />
  `;
  body.appendChild(titleWrap);
  titleWrap.querySelector('#dispatch-appt-title').addEventListener('input', (e) => { formState.title = e.target.value; });

  const ticketWrap = document.createElement('div');
  ticketWrap.className = 'mb-4';
  ticketWrap.innerHTML = `<label class="block text-sm font-medium text-rewst-dark-gray mb-1">Linked Ticket (optional)</label>`;
  const ticketItems = _openTicketsFor(DispatchState.tickets).map(t => ({ id: t.id, label: `#${t.id} — ${t.title}` }));
  const ticketAutocomplete = RewstDOM.createAutocomplete(ticketItems, {
    labelKey: 'label', valueKey: 'id', placeholder: 'Search open tickets…',
    showClearButton: true,
    onSelect: (item) => { formState.ticketId = item ? item.id : ''; },
  });
  ticketWrap.appendChild(ticketAutocomplete);
  body.appendChild(ticketWrap);

  const timeWrap = document.createElement('div');
  timeWrap.className = 'mb-4 grid grid-cols-1 gap-3';
  timeWrap.innerHTML = `
    <div>
      <label class="block text-sm font-medium text-rewst-dark-gray mb-1">Start</label>
      <input type="datetime-local" id="dispatch-appt-start" class="w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-3 py-2 text-sm" />
    </div>
    <div>
      <label class="block text-sm font-medium text-rewst-dark-gray mb-1">End</label>
      <input type="datetime-local" id="dispatch-appt-end" class="w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-3 py-2 text-sm" />
    </div>
  `;
  body.appendChild(timeWrap);
  timeWrap.querySelector('#dispatch-appt-start').addEventListener('input', (e) => { formState.start = e.target.value; });
  timeWrap.querySelector('#dispatch-appt-end').addEventListener('input', (e) => { formState.end = e.target.value; });

  const actions = document.createElement('div');
  actions.className = 'flex gap-2 mt-6';
  actions.innerHTML = `
    <button id="dispatch-appt-save" class="btn-primary flex-1">Save</button>
    <button id="dispatch-appt-cancel" class="btn-secondary flex-1">Cancel</button>
  `;
  body.appendChild(actions);
  actions.querySelector('#dispatch-appt-save').addEventListener('click', () => _handleScheduleSave(formState));
  actions.querySelector('#dispatch-appt-cancel').addEventListener('click', () => closeDrawer());

  openDrawer();
}

async function renderSchedulePage() {
  const container = document.getElementById('page-schedule');
  container.innerHTML = '';

  // Appointments are lazy-loaded (only this page needs them) — show a
  // skeleton in the full container, load, then re-render once ready.
  // Do this BEFORE building the header so the skeleton call doesn't wipe
  // header content out from under itself.
  if (!DispatchState.appointmentsLoaded) {
    RewstDOM.showChartSkeleton('#page-schedule', '240px');
    await DispatchState.refreshSchedule(_scheduleWindow());
    return renderSchedulePage();
  }

  const header = document.createElement('div');
  header.className = 'flex items-center justify-between mb-4';
  header.innerHTML = `<p class="text-sm text-rewst-gray">Next ${SCHEDULE_WINDOW_DAYS} days</p>`;
  const addBtn = document.createElement('button');
  addBtn.className = 'btn-primary flex items-center gap-2';
  addBtn.innerHTML = `<span class="material-icons text-lg">add</span>Schedule`;
  addBtn.addEventListener('click', _openScheduleDrawer);
  header.appendChild(addBtn);
  container.appendChild(header);

  const technicians = DispatchState.technicians.filter(t => t.active !== false);
  const grid = document.createElement('div');
  grid.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4';

  technicians.forEach(tech => {
    const items = DispatchState.appointments
      .filter(a => String(a.resourceId) === String(tech.id))
      .sort((a, b) => new Date(a.startDateTime) - new Date(b.startDateTime));

    const col = document.createElement('div');
    col.className = 'bg-gray-50 dark:bg-gray-900 rounded-lg p-3';
    const tierBadge = _dBadge(tech.tier, TIER_COLOR[tech.tier] || 'gray');
    col.innerHTML = `<div class="flex items-center gap-2 mb-3 px-1"><h3 class="text-sm font-semibold text-rewst-dark-gray">${_dEsc(tech.name)}</h3>${tierBadge}</div>`;

    if (items.length === 0) {
      col.innerHTML += `<p class="text-xs text-rewst-gray italic text-center py-4 select-none">Nothing scheduled</p>`;
    } else {
      items.forEach(a => col.appendChild(_appointmentCard(a, technicians)));
    }
    grid.appendChild(col);
  });

  container.appendChild(grid);
}
