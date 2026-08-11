// ============================================
// ASSIGNMENT QUEUE — table of unassigned tickets with a suggested tech per
// row (rule-based scoring in dispatch-shared.js: skill tier + headroom).
// Manager can accept the suggestion or override via the dropdown, then
// click Assign. Answers "who should take this."
// ============================================

function _queueTechOptionsHtml(technicians, selectedId) {
  return technicians
    .filter(t => t.active !== false)
    .map(t => `<option value="${_dEsc(t.id)}" ${String(t.id) === String(selectedId) ? 'selected' : ''}>${_dEsc(t.name)} (${_dEsc(t.tier || 'Other')})</option>`)
    .join('');
}

async function _handleQueueAssign(container, ticketId) {
  const row = container.querySelector(`[data-queue-row="${CSS.escape(ticketId)}"]`);
  const select = row?.querySelector('select[data-queue-select]');
  const resourceId = select?.value;
  if (!resourceId) {
    RewstDOM.showWarning('Pick a technician first');
    return;
  }
  const ticket = DispatchState.tickets.find(t => t.id === ticketId);
  if (!ticket) return;

  const btn = row.querySelector('button[data-queue-assign]');
  if (btn) btn.disabled = true;

  try {
    await PSAAdapter.assignTicket(ticketId, resourceId);
    ticket.assignedResourceId = resourceId;
    const tech = DispatchState.technicians.find(t => String(t.id) === String(resourceId));
    RewstDOM.showSuccess(`"${ticket.title}" → ${tech ? tech.name : resourceId}`);
    renderQueuePage();
  } catch (err) {
    debugError('[Dispatch] queue assign failed', err);
    RewstDOM.showError("Couldn't assign — see console");
    if (btn) btn.disabled = false;
  }
}

function renderQueuePage() {
  const container = document.getElementById('page-queue');
  container.innerHTML = '';

  const technicians = DispatchState.technicians;
  const tickets = DispatchState.tickets;
  const open = _openTicketsFor(tickets);
  const unassigned = open.filter(t => !t.assignedResourceId);

  const summary = document.createElement('div');
  summary.className = 'mb-4 text-sm text-rewst-gray';
  summary.textContent = unassigned.length === 0
    ? 'Nothing waiting — every open ticket has a tech assigned.'
    : `${unassigned.length} ticket${unassigned.length === 1 ? '' : 's'} waiting for assignment.`;
  container.appendChild(summary);

  if (unassigned.length === 0) return;

  const rows = unassigned.map(t => {
    const suggested = suggestTechFor(t, technicians, tickets);
    return { ...t, _suggestedId: suggested?.id || '' };
  });

  const table = RewstDOM.createTable(rows, {
    title: null,
    columns: ['title', 'priority', 'queue', 'companyName', 'dueDateTime', 'suggested'],
    headers: {
      title: 'Ticket', priority: 'Priority', queue: 'Queue', companyName: 'Company',
      dueDateTime: 'Due', suggested: 'Suggested Tech',
    },
    transforms: {
      priority: (val) => _dBadge(val, PRIORITY_COLOR[val] || 'gray'),
      dueDateTime: (val) => val ? fmtDateShort(val) : '—',
      companyName: (val) => val || '—',
      queue: (val) => val || '—',
      suggested: (val, row) => `
        <div class="flex items-center gap-2" data-queue-row="${_dEsc(row.id)}">
          <select data-queue-select class="text-sm rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white px-2 py-1">
            ${_queueTechOptionsHtml(technicians, row._suggestedId)}
          </select>
          <button data-queue-assign data-ticket-id="${_dEsc(row.id)}" class="btn-primary btn-sm">Assign</button>
        </div>
      `,
    },
    sortKeys: { priority: PRIORITY_SORT },
    defaultSort: { column: 'priority', direction: 'asc' },
    pagination: 25,
    searchable: true,
    sortable: true,
  });

  container.appendChild(table);

  container.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-queue-assign]');
    if (!btn) return;
    _handleQueueAssign(container, btn.dataset.ticketId);
  });
}
