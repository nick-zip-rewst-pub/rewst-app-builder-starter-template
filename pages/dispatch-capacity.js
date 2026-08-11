// ============================================
// CAPACITY BOARD — one kanban column per active technician (+ Unassigned),
// cards = open tickets. Drag a card to a column to reassign; drop on
// Unassigned to clear the assignment. Answers "are we overloaded right now."
// ============================================

function _openTicketsFor(tickets) {
  return tickets.filter(t => t.status !== 'Closed' && t.status !== 'Complete');
}

function _dispatchHeroTiles(container, technicians, tickets) {
  const open = _openTicketsFor(tickets);
  const unassigned = open.filter(t => !t.assignedResourceId);
  const overdue = open.filter(t => {
    const d = daysOverdue(t.dueDateTime);
    return d !== null && d > 0;
  });

  const grid = document.createElement('div');
  grid.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6';

  grid.appendChild(RewstDOM.createMetricCard({
    title: 'Open Tickets', value: String(open.length), icon: 'confirmation_number',
    color: 'teal', solidBackground: false, cardClass: 'card-accent-teal',
  }));
  grid.appendChild(RewstDOM.createMetricCard({
    title: 'Unassigned', value: String(unassigned.length), icon: 'person_off',
    color: 'fandango', solidBackground: false, cardClass: 'card-accent-fandango',
  }));
  grid.appendChild(RewstDOM.createMetricCard({
    title: 'Overdue', value: String(overdue.length), icon: 'schedule',
    color: 'error', solidBackground: false, cardClass: 'card-accent-error',
  }));

  const activeTechs = technicians.filter(t => t.active !== false);
  let busiest = null, busiestLoad = -1;
  activeTechs.forEach(t => {
    const load = currentOpenLoad(t, open);
    if (load > busiestLoad) { busiestLoad = load; busiest = t; }
  });
  grid.appendChild(RewstDOM.createMetricCard({
    title: 'Busiest Tech', value: busiest ? busiest.name : '—',
    subtitle: busiest ? `${busiestLoad} open ticket${busiestLoad === 1 ? '' : 's'}` : 'No data yet',
    icon: 'local_fire_department', color: 'orange', solidBackground: false, cardClass: 'card-accent-orange',
  }));

  container.appendChild(grid);
}

function _capacityCard(ticket) {
  const colorKey = PRIORITY_COLOR[ticket.priority] || 'gray';
  const borderHex = DISPATCH_BADGE_HEX[colorKey] || DISPATCH_BADGE_HEX.gray;
  const overdueDays = daysOverdue(ticket.dueDateTime);
  const isOverdue = overdueDays !== null && overdueDays > 0;

  const card = document.createElement('div');
  card.className = 'group relative bg-white dark:bg-gray-800 rounded-md p-3 shadow-sm cursor-grab active:cursor-grabbing hover:shadow-md transition-shadow';
  card.style.borderLeft = `3px solid ${isOverdue ? DISPATCH_BADGE_HEX.error : borderHex}`;
  card.dataset.ticketId = ticket.id;
  card.draggable = true;

  const overdueTag = isOverdue
    ? `<div class="text-xs mt-1 flex items-center gap-1" style="color:${DISPATCH_BADGE_HEX.error}"><span class="material-icons" style="font-size:14px;">warning</span>${Math.floor(overdueDays)}d overdue</div>`
    : '';

  card.innerHTML = `
    <div class="text-sm font-medium text-rewst-dark-gray mb-1">${_dEsc(ticket.title)}</div>
    <div class="flex items-center gap-1 flex-wrap mb-1">
      ${_dBadge(ticket.priority, colorKey)}
      ${ticket.queue ? `<span class="text-xs text-rewst-gray">${_dEsc(ticket.queue)}</span>` : ''}
    </div>
    ${ticket.companyName ? `<div class="text-xs text-rewst-gray flex items-center gap-1"><span class="material-icons" style="font-size:14px;">business</span>${_dEsc(ticket.companyName)}</div>` : ''}
    ${overdueTag}
    ${ticket._stub ? `<div class="text-xs italic text-rewst-gray mt-1">demo data</div>` : ''}
  `;

  card.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', ticket.id);
    e.dataTransfer.effectAllowed = 'move';
    card.classList.add('opacity-40');
  });
  card.addEventListener('dragend', () => card.classList.remove('opacity-40'));

  return card;
}

async function _handleCapacityDrop(ticketId, newTechId) {
  const ticket = DispatchState.tickets.find(t => t.id === ticketId);
  if (!ticket) return;
  if (String(ticket.assignedResourceId || '') === String(newTechId || '')) return;

  try {
    await PSAAdapter.assignTicket(ticketId, newTechId);
    ticket.assignedResourceId = newTechId;
    const techName = newTechId ? (DispatchState.technicians.find(t => String(t.id) === String(newTechId))?.name || newTechId) : 'Unassigned';
    RewstDOM.showSuccess(`"${ticket.title}" → ${techName}`);
    renderCapacityPage();
  } catch (err) {
    debugError('[Dispatch] assign failed', err);
    RewstDOM.showError("Couldn't reassign — see console");
  }
}

function renderCapacityPage() {
  const container = document.getElementById('page-capacity');
  container.innerHTML = '';

  const technicians = DispatchState.technicians;
  const tickets = DispatchState.tickets;
  const open = _openTicketsFor(tickets);

  _dispatchHeroTiles(container, technicians, tickets);

  const board = document.createElement('div');
  const activeTechs = technicians.filter(t => t.active !== false);
  const columns = [{ id: null, name: 'Unassigned' }, ...activeTechs.map(t => ({ id: t.id, name: t.name, tier: t.tier }))];

  board.className = `grid grid-cols-1 md:grid-cols-2 gap-4`;
  board.style.gridTemplateColumns = `repeat(${Math.min(columns.length, 4)}, minmax(0, 1fr))`;
  board.classList.add('lg:grid');

  columns.forEach(col => {
    const items = open.filter(t => String(t.assignedResourceId || '') === String(col.id || ''));

    const colEl = document.createElement('div');
    colEl.className = 'flex flex-col bg-gray-50 dark:bg-gray-900 rounded-lg p-3 transition-colors';
    colEl.dataset.techId = col.id || '';

    const tierBadge = col.tier ? _dBadge(col.tier, TIER_COLOR[col.tier] || 'gray') : '';
    const header = document.createElement('div');
    header.className = 'flex items-center justify-between mb-3 px-1';
    header.innerHTML = `
      <div class="flex items-center gap-2 min-w-0">
        <h3 class="text-sm font-semibold text-rewst-dark-gray truncate">${_dEsc(col.name)}</h3>
        ${tierBadge}
      </div>
      <span class="text-xs text-rewst-gray bg-white dark:bg-gray-800 px-2 py-0.5 rounded-full border border-gray-200 dark:border-gray-700 flex-shrink-0 ml-2">${items.length}</span>
    `;
    colEl.appendChild(header);

    const stack = document.createElement('div');
    stack.className = 'flex flex-col gap-2 min-h-[60px]';
    if (items.length === 0) {
      stack.innerHTML = `<p class="text-xs text-rewst-gray italic text-center py-4 select-none">No tickets</p>`;
    } else {
      items.forEach(t => stack.appendChild(_capacityCard(t)));
    }
    colEl.appendChild(stack);

    let enterCount = 0;
    const setDragOver = (on) => {
      colEl.style.backgroundColor = on ? 'rgba(0, 148, 144, 0.10)' : '';
      colEl.style.boxShadow = on ? 'inset 0 0 0 2px var(--rewst-teal)' : '';
    };
    colEl.addEventListener('dragenter', (e) => { e.preventDefault(); enterCount++; setDragOver(true); });
    colEl.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
    colEl.addEventListener('dragleave', () => { enterCount--; if (enterCount <= 0) { enterCount = 0; setDragOver(false); } });
    colEl.addEventListener('drop', (e) => {
      e.preventDefault();
      enterCount = 0;
      setDragOver(false);
      const ticketId = e.dataTransfer.getData('text/plain');
      _handleCapacityDrop(ticketId, col.id || null);
    });

    board.appendChild(colEl);
  });

  container.appendChild(board);
}
