// ===== Data =====
let todoList = [];
let trash = [];                // deleted in the last 7 days
let allTasks = [];             // every task you can see, in all lists
let currentList = null;        // null = your own tasks, otherwise a shared list id
let lists = [];
let peopleRows = [];
let people = {};
let invites = [];
let prefs = {};                // task defaults, saved with the account            // loaded per user after login
let currentFilter = 'all';
let currentUser = null;
let editingId = null;         // id of the task being edited
let deletedTask = null;       // kept so Delete can be undone
let toastTimer;
let calMonth = new Date();
let selectedDate = dateKey(new Date());

const $ = (selector) => document.querySelector(selector);
const nameInput = $('.js-input');
const dateInput = $('.js-due-date-input');
const timeInput = $('.js-due-time-input');
const priorityInput = $('.js-priority');
const categoryInput = $('.js-category');
const categoryFilter = $('.js-category-filter');
const repeatInput = $('.js-repeat');
const assignMode = $('.js-assign-mode');
const assignPeople = $('.js-assign-people');
const notesInput = $('.js-notes');
const searchInput = $('.js-search');
const PRIORITY_NAMES = ['', 'Low', 'Medium', 'High']; // 0 = none

// Reads saved JSON without crashing if it is missing or damaged
function readJSON(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) || fallback;
  } catch {
    return fallback;
  }
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ===== Database =====
const toRow = (t) => ({ id: t.id, user_id: t.ownerId || currentUser, list_id: t.listId || null, name: t.name, due_date: t.dueDate, due_time: t.dueTime || '', done: !!t.done, priority: Number(t.priority) || 0, category: t.category || '', repeat_every: t.repeatEvery || '', notes: t.notes || '', pinned: !!t.pinned, deleted_at: t.deletedAt || null, completed_at: t.completedAt || null, assignees: t.assignees || [], done_by: t.doneBy || [] });
const fromRow = (r) => ({ id: r.id, ownerId: r.user_id, listId: r.list_id, name: r.name, dueDate: r.due_date, dueTime: r.due_time, done: r.done, priority: r.priority || 0, category: r.category || '', repeatEvery: r.repeat_every || '', notes: r.notes || '', pinned: !!r.pinned, deletedAt: r.deleted_at, completedAt: r.completed_at, assignees: r.assignees || [], doneBy: r.done_by || [] });

let writeQueue = Promise.resolve(); // saves run one at a time, in order

function write(request) {
  writeQueue = writeQueue.then(async () => {
    const { error } = await request();
    if (error) showToast('Not saved: ' + error.message);
  });
}

// Changes go into an outbox on this device first, then sync when there is a connection
const outboxKey = () => 'outbox:' + currentUser;

function queueOp(op) {
  let queue = readJSON(outboxKey(), []);
  if (op.type === 'upsert') queue = queue.filter((o) => !(o.type === 'upsert' && o.row.id === op.row.id));
  queue.push(op);
  try { localStorage.setItem(outboxKey(), JSON.stringify(queue)); } catch {}
}

async function flushOutbox() {
  const key = outboxKey();
  const queue = readJSON(key, []);
  while (queue.length) {
    const op = queue[0];
    let result;
    if (op.type === 'upsert') {
      result = await db.from('tasks').upsert(op.row);
    } else if (op.type === 'toggle') {
      result = await db.rpc('toggle_assigned', { task_id: op.id });
    } else {
      const query = db.from('tasks').update({ deleted_at: op.stamp }).eq('done', true).is('deleted_at', null);
      result = await (op.listId ? query.eq('list_id', op.listId) : query.is('list_id', null));
    }
    if (result.error && !result.error.code) return false;   // no connection: keep it for later
    if (result.error) showToast('Not saved: ' + result.error.message);
    queue.shift();
    localStorage.setItem(key, JSON.stringify(queue));
  }
  return true;
}

function syncSoon() { writeQueue = writeQueue.then(flushOutbox); }

// Keeps a copy of your tasks on this device so the app opens offline
function rememberTasks() {
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  todoList.concat(trash).forEach((t) => byId.set(t.id, t));
  allTasks = [...byId.values()];
  try { localStorage.setItem('cache:' + currentUser, JSON.stringify(allTasks)); } catch {}
}

function saveTask(task) {
  queueOp({ type: 'upsert', row: toRow(task) });
  rememberTasks();
  syncSoon();
}

function removeTask(id) {
  write(() => db.from('tasks').delete().eq('id', id));
}

async function loadTodos() {
  const user = currentUser;
  await writeQueue;
  await flushOutbox();
  const day = 86400000;   // tidy up: trash after 7 days, or 90 days if it was completed
  await db.from('tasks').delete().lt('deleted_at', new Date(Date.now() - 7 * day).toISOString()).is('completed_at', null);
  await db.from('tasks').delete().lt('deleted_at', new Date(Date.now() - 90 * day).toISOString());
  const { data, error } = await db.from('tasks').select('*');
  if (user !== currentUser) return;
  if (error) {
    const saved = readJSON('cache:' + user, null);
    if (!error.code && saved) {            // offline: show the copy kept on this device
      allTasks = saved;
      applyList();
      renderTodoList();
    } else {
      showToast('Could not load your tasks: ' + error.message);
    }
    return;
  }
  allTasks = data.map(fromRow);
  try { localStorage.setItem('cache:' + user, JSON.stringify(allTasks)); } catch {}
  applyList();
  renderTodoList();
  checkReminders();
}

function escapeHTML(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ===== Dates and time left =====
function dateKey(date) {
  return date.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
}

// A task without a time is due at the end of its day
function dueMoment(task) {
  return new Date(`${task.dueDate}T${task.dueTime || '23:59'}`);
}

function formatDay(key) {
  return new Date(key + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function timeLeft(task) {
  const diff = dueMoment(task) - new Date();
  const minutes = Math.floor(Math.abs(diff) / 60000);
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  const amount = d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  return diff < 0 ? `Overdue by ${amount}` : `${amount} left`;
}

// ===== Drawing the screen =====
function renderTodoList() {
  const today = dateKey(new Date());
  const isCalendar = currentFilter === 'calendar';
  const query = searchInput.value.trim().toLowerCase();

  let shown = todoList.filter((t) => {
    if (isCalendar) return t.dueDate === selectedDate;
    if (currentFilter === 'completed') return t.done;
    if (t.done) return false;
    if (currentFilter === 'today') return t.dueDate === today;
    if (currentFilter === 'upcoming') return t.dueDate > today;
    return true;
  });
  if (!isCalendar && query) shown = shown.filter((t) => [t.name, t.notes, t.category].join(' ').toLowerCase().includes(query));
  if (!isCalendar && categoryFilter.value) shown = shown.filter((t) => t.category === categoryFilter.value);
  const byDate = (a, b) => dueMoment(a) - dueMoment(b);
  const byPriority = (a, b) => (b.priority || 0) - (a.priority || 0);
  shown.sort((a, b) => a.done - b.done || (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
    (prefs.sort === 'priority' ? byPriority(a, b) || byDate(a, b) : byDate(a, b)));

  $('.js-todo-list').innerHTML = shown.map((t) => {
    const overdue = !t.done && dueMoment(t) < new Date();
    return `<article class="task-card panel ${overdue ? 'is-overdue' : ''} ${t.assignees?.length && !t.assignees.includes(currentUser) ? 'not-mine' : ''}" data-id="${escapeHTML(t.id)}">
      <label class="task-label ${t.done ? 'done' : ''}">
        <input type="checkbox" class="task-checkbox" data-action="toggle" ${myTick(t) ? 'checked' : ''}>
        <span class="custom-check"></span>
        <span class="task-name">${escapeHTML(t.name)}</span>
      </label>
      ${t.notes ? `<div class="task-note">${escapeHTML(t.notes)}</div>` : ''}
      <div class="task-meta">
        <span>${formatDay(t.dueDate)}${t.dueTime ? ', ' + escapeHTML(t.dueTime) : ''}</span>
        ${assignTag(t)}
        ${currentList && people[t.ownerId] ? `<span class="tag">by ${escapeHTML(people[t.ownerId])}</span>` : ''}
        ${t.repeatEvery ? `<span class="tag">↻ ${escapeHTML(t.repeatEvery)}</span>` : ''}
        ${t.category ? `<span class="tag">${escapeHTML(t.category)}</span>` : ''}
        ${t.priority ? `<span class="priority p${t.priority}">${PRIORITY_NAMES[t.priority]} priority</span>` : ''}
        <span class="badge">${t.done ? 'Done' : timeLeft(t)}</span>
      </div>
      <div class="task-actions">
        ${t.done ? '' : '<button class="plain-button focus-btn" data-action="focus" aria-label="Start focus timer">⏱</button>'}
        <button class="plain-button pin" data-action="pin" aria-label="${t.pinned ? 'Unpin task' : 'Pin task'}">${t.pinned ? '★' : '☆'}</button>
        <button class="plain-button" data-action="edit">Edit</button>
        <button class="plain-button" data-action="delete">Delete</button>
      </div>
    </article>`;
  }).join('') || `<p class="empty-message">${isCalendar ? 'No tasks on this day.' : query ? 'Nothing matches your search.' : 'No tasks here. Add one above.'}</p>`;

  const isStats = currentFilter === 'stats';
  $('.js-calendar').hidden = !isCalendar;
  $('.js-stats').hidden = !isStats;
  $('.list-head').hidden = $('.js-todo-list').hidden = isStats;
  categoryFilter.hidden = searchInput.hidden = isCalendar;
  const isNotes = currentFilter === 'notes';
  $('.js-notes-page').hidden = !isNotes;
  $('.summary').hidden = $('.task-form').hidden = isCalendar || isStats || isNotes;
  $('.list-head').hidden = $('.js-todo-list').hidden = isStats || isNotes;
  if (isStats) renderStats();
  if (isNotes && !notesShown) enterNotes();
  if (!isNotes && notesShown) leaveNotes();
  $('.js-list-title').textContent = isCalendar ? formatDay(selectedDate) : $('.js-filter-button.active').textContent;
  if (isCalendar) renderCalendar();
  renderSummary();
  renderTrash();
  renderNavCounts();
}

function renderSummary() {
  const open = todoList.filter((t) => !t.done).sort((a, b) => dueMoment(a) - dueMoment(b));
  const done = todoList.length - open.length;
  const overdue = open.filter((t) => dueMoment(t) < new Date()).length;
  const next = open.find((t) => dueMoment(t) >= new Date());

  $('.js-summary-main').textContent = `${open.length} ${open.length === 1 ? 'task' : 'tasks'} left`;
  $('.js-summary-sub').textContent = [
    `${done} of ${todoList.length} done.`,
    overdue ? `${overdue} overdue.` : '',
    next ? `Next: ${next.name} (${timeLeft(next)}).` : ''
  ].join(' ');
  $('.js-progress').value = todoList.length ? done / todoList.length : 0;
}

let calView = localStorage.getItem('calView') === 'week' ? 'week' : 'month';
let pickedTask = null;   // a task chosen to be moved to another day

// One calendar day: its number, a colour for urgent tasks and the tasks themselves
function dayCell(date, label, chipLimit) {
  const key = dateKey(date);
  const tasks = todoList.filter((t) => t.dueDate === key)
    .sort((a, b) => a.done - b.done || (b.priority || 0) - (a.priority || 0) || dueMoment(a) - dueMoment(b));
  const top = Math.max(0, ...tasks.filter((t) => !t.done).map((t) => t.priority || 0));
  const classes = ['cal-day', top && `top-${top}`, key === dateKey(new Date()) && 'is-today', key === selectedDate && 'is-selected'].filter(Boolean).join(' ');
  const chips = tasks.slice(0, chipLimit).map((t) =>
    `<span class="chip p${t.priority || 0} ${t.done ? 'chip-done' : ''} ${t.id === pickedTask ? 'picked' : ''}" draggable="true" role="button" tabindex="0" data-task="${escapeHTML(t.id)}">${escapeHTML((t.dueTime ? t.dueTime + ' ' : '') + t.name)}</span>`).join('');
  const more = tasks.length > chipLimit ? `<small>+${tasks.length - chipLimit} more</small>` : '';
  const count = tasks.length ? `<i>${tasks.length}</i>` : '';
  return `<div class="${classes}" role="button" tabindex="0" data-date="${key}" aria-label="${formatDay(key)}, ${tasks.length} tasks${top ? ', highest priority ' + PRIORITY_NAMES[top] : ''}">${label}${count}${chips}${more}</div>`;
}

function weekStartDate(from) {
  const start = Number(prefs.weekStart ?? 1);
  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate(), 12);
  date.setDate(date.getDate() - ((date.getDay() - start + 7) % 7));
  return date;
}

function renderCalendar() {
  const weekStart = Number(prefs.weekStart ?? 1);
  const grid = $('.js-cal-grid');
  grid.classList.toggle('week', calView === 'week');
  $('.js-cal-view').textContent = calView === 'week' ? 'Month' : 'Week';
  const short = { day: 'numeric', month: 'short' };
  let html = '';

  if (calView === 'week') {
    const first = weekStartDate(new Date(selectedDate + 'T12:00'));
    const last = new Date(first);
    last.setDate(first.getDate() + 6);
    $('.js-cal-title').textContent = `${first.toLocaleDateString('en-GB', short)} – ${last.toLocaleDateString('en-GB', { ...short, year: 'numeric' })}`;
    for (let i = 0; i < 7; i++) {
      const date = new Date(first);
      date.setDate(first.getDate() + i);
      html += dayCell(date, `<span class="dn">${date.toLocaleDateString('en-GB', { weekday: 'short' })} ${date.getDate()}</span>`, 50);
    }
  } else {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const offset = (new Date(year, month, 1).getDay() - weekStart + 7) % 7;
    $('.js-cal-title').textContent = calMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    html = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((_, i, all) => `<b>${all[(i + weekStart) % 7]}</b>`).join('');
    html += '<span></span>'.repeat(offset);
    for (let day = 1; day <= new Date(year, month + 1, 0).getDate(); day++) {
      html += dayCell(new Date(year, month, day), `<span class="dn">${day}</span>`, 2);
    }
  }
  html += `<div class="legend">${[1, 2, 3].map((p) => `<span class="priority p${p}">${PRIORITY_NAMES[p]}</span>`).join('')}</div>`;
  html += '<small class="cal-hint">Move a task: drag it to another day, or tap it and then tap a day. On a phone, use Week view.</small>';
  grid.innerHTML = html;
}

// ===== Actions =====
function showToast(text, canUndo = false) {
  clearTimeout(toastTimer);
  $('.js-toast-text').textContent = text;
  $('.js-undo').hidden = !canUndo;
  $('.js-toast').hidden = false;
  toastTimer = setTimeout(() => { $('.js-toast').hidden = true; }, 6000);
}

function resetForm() {
  editingId = null;
  nameInput.value = '';
  timeInput.value = '';
  priorityInput.value = prefs.priority || '0';
  categoryInput.value = prefs.category || '';
  repeatInput.value = '';
  notesInput.value = '';
  updateAssignUI(true);
  setOptionsOpen(false);
  dateInput.value = currentFilter === 'calendar' ? selectedDate : dateKey(new Date());
  $('.js-add-button').textContent = 'Add task';
  $('.js-cancel-edit').hidden = true;
  $('.js-form-error').textContent = '';
  markChanges();
}

function addTodo() {
  const name = nameInput.value.trim();
  if (!name || !dateInput.value) {
    $('.js-form-error').textContent = !name ? 'Type a task name.' : 'Choose a due date.';
    return;
  }

  if (assignMode.value === 'some' && !readAssignees().length) {
    $('.js-form-error').textContent = 'Pick at least one person to assign.';
    return;
  }
  const details = { name, dueDate: dateInput.value, dueTime: timeInput.value, priority: Number(priorityInput.value), category: categoryInput.value, repeatEvery: repeatInput.value, notes: notesInput.value.trim(), assignees: readAssignees() };
  const existing = todoList.find((t) => t.id === editingId);
  const task = existing || { id: newId(), done: false, listId: currentList };
  Object.assign(task, details);
  if (!existing) todoList.push(task);

  if (currentFilter === 'calendar') {
    selectedDate = details.dueDate;
    calMonth = new Date(selectedDate + 'T12:00');
  }
  saveTask(task);
  if (categoryFilter.value && categoryFilter.value !== task.category) categoryFilter.value = '';
  resetForm();
  renderTodoList();
  showToast(existing ? 'Task saved' : 'Task added');
  nameInput.focus();
}

$('.js-add-button').addEventListener('click', addTodo);
$('.js-cancel-edit').addEventListener('click', resetForm);
[nameInput, dateInput, timeInput].forEach((input) => {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') addTodo();
  });
});

// One listener handles every task's checkbox, Edit and Delete
$('.js-todo-list').addEventListener('click', (event) => {
  const action = event.target.dataset.action;
  if (!action) return;
  const id = event.target.closest('.task-card').dataset.id;
  const index = todoList.findIndex((t) => t.id === id);
  if (index < 0) return;
  const task = todoList[index];

  if (action === 'edit') {
    if (currentFilter === 'calendar') $('[data-filter="all"]').click();
    editingId = id;
    nameInput.value = task.name;
    dateInput.value = task.dueDate;
    timeInput.value = task.dueTime;
    priorityInput.value = task.priority || 0;
    categoryInput.value = task.category || '';
    repeatInput.value = task.repeatEvery || '';
    notesInput.value = task.notes || '';
    fillAssign(task);
    markChanges();
    setOptionsOpen(true);
    $('.js-add-button').textContent = 'Save task';
    $('.js-cancel-edit').hidden = false;
    nameInput.focus();
    return;
  }

  if (action === 'toggle' && task.assignees?.length) {
    toggleAssigned(task);
    renderTodoList();
    return;
  }
  if (action === 'toggle') {
    task.done = !task.done;
    task.completedAt = task.done ? new Date().toISOString() : null;
    saveTask(task);
    if (task.done && task.repeatEvery) addNextRepeat(task);
  }
  if (action === 'focus') { startFocus(task); return; }
  if (action === 'pin') {
    task.pinned = !task.pinned;
    saveTask(task);
  }
  if (action === 'delete') {
    deletedTask = task;
    todoList.splice(index, 1);
    softDelete(task);
    if (editingId === id) resetForm();
    showToast('Task deleted', true);
  }
  renderTodoList();
});

$('.js-undo').addEventListener('click', () => {
  if (!deletedTask) return;
  deletedTask.deletedAt = null;
  trash = trash.filter((t) => t.id !== deletedTask.id);
  todoList.push(deletedTask);
  saveTask(deletedTask);
  deletedTask = null;
  renderTodoList();
  showToast('Task restored');
});

// ===== Repeating tasks =====
// The first date after this one that is not already in the past
function nextRepeatDate(key, every) {
  const [y, m, d] = key.split('-').map(Number);
  const today = dateKey(new Date());
  let step = 0;
  let next;
  do {
    step++;
    if (every === 'Monthly') {
      const lastDay = new Date(y, m - 1 + step + 1, 0).getDate();
      next = dateKey(new Date(y, m - 1 + step, Math.min(d, lastDay)));
    } else {
      next = dateKey(new Date(y, m - 1, d + step * (every === 'Weekly' ? 7 : 1)));
    }
  } while (next < today);
  return next;
}

// Ticking a repeating task creates the next one (only once)
function addNextRepeat(task) {
  const [series, count = 0] = task.id.split('_');
  const id = `${series}_${Number(count) + 1}`;
  if (todoList.some((t) => t.id === id)) return;
  const next = { ...task, id, done: false, doneBy: [], dueDate: nextRepeatDate(task.dueDate, task.repeatEvery) };
  todoList.push(next);
  saveTask(next);
  showToast('Next one added for ' + formatDay(next.dueDate));
}

// ===== Calendar buttons =====
function moveTask(id, key) {
  const task = todoList.find((t) => t.id === id);
  pickedTask = null;
  if (!task || task.dueDate === key) { renderCalendar(); return; }
  task.dueDate = key;
  saveTask(task);
  selectedDate = key;
  renderTodoList();
  showToast(`Moved ${task.name} to ${formatDay(key)}`);
}

$('.js-cal-grid').addEventListener('click', (event) => {
  const chip = event.target.closest('[data-task]');
  if (chip) {
    pickedTask = pickedTask === chip.dataset.task ? null : chip.dataset.task;
    if (pickedTask) showToast('Now tap the day to move it to');
    renderCalendar();
    return;
  }
  const day = event.target.closest('[data-date]');
  if (!day) return;
  if (pickedTask) { moveTask(pickedTask, day.dataset.date); return; }
  selectedDate = day.dataset.date;
  if (!editingId) dateInput.value = selectedDate;
  renderTodoList();
});

// Keyboard: Enter or Space works like a tap
$('.js-cal-grid').addEventListener('keydown', (event) => {
  if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-task], [data-date]')) {
    event.preventDefault();
    event.target.click();
  }
});

// Mouse: drag a task onto another day
let dragging = null;
const clearDrops = () => $('.js-cal-grid').querySelectorAll('.drop').forEach((d) => d.classList.remove('drop'));
$('.js-cal-grid').addEventListener('dragstart', (event) => {
  const chip = event.target.closest('[data-task]');
  if (!chip) return;
  dragging = chip.dataset.task;
  event.dataTransfer.setData('text/plain', dragging);
  event.dataTransfer.effectAllowed = 'move';
});
$('.js-cal-grid').addEventListener('dragover', (event) => {
  const day = event.target.closest('[data-date]');
  if (!day || !dragging) return;
  event.preventDefault();
  clearDrops();
  day.classList.add('drop');
});
$('.js-cal-grid').addEventListener('drop', (event) => {
  const day = event.target.closest('[data-date]');
  if (!day || !dragging) return;
  event.preventDefault();
  const id = dragging;
  dragging = null;
  moveTask(id, day.dataset.date);
});
$('.js-cal-grid').addEventListener('dragend', () => { dragging = null; clearDrops(); });

$('.js-cal-view').addEventListener('click', () => {
  calView = calView === 'week' ? 'month' : 'week';
  localStorage.setItem('calView', calView);
  calMonth = new Date(selectedDate + 'T12:00');
  renderCalendar();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && pickedTask) { pickedTask = null; renderCalendar(); }
});

function moveMonth(step) {
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + step, 1);
  renderCalendar();
}
function stepCalendar(direction) {
  if (calView === 'month') { moveMonth(direction); return; }
  const date = new Date(selectedDate + 'T12:00');
  date.setDate(date.getDate() + 7 * direction);
  selectedDate = dateKey(date);
  calMonth = date;
  renderTodoList();
}
$('.js-cal-prev').addEventListener('click', () => stepCalendar(-1));
$('.js-cal-next').addEventListener('click', () => stepCalendar(1));
$('.js-cal-today').addEventListener('click', () => {
  calMonth = new Date();
  selectedDate = dateKey(new Date());
  if (!editingId) dateInput.value = selectedDate;
  renderTodoList();
});

// Keep "time left" current, without stealing keyboard focus from the list
setInterval(() => {
  if (currentUser && !$('.main-content').contains(document.activeElement)) renderTodoList();
}, 30000);

// Pick up changes made on another device when you come back to the app
document.addEventListener('visibilitychange', () => {
  if (currentUser && !document.hidden) loadTodos();
});

resetForm();

// ===== Theme: a color plus dark or light =====
const themeButton = document.querySelector('.js-theme-button');
const themeIcon = document.querySelector('.js-theme-icon');
const oldDay = localStorage.getItem('theme') === 'day-theme'; // keeps your earlier choice

function applyTheme(color, mode) {
  Object.assign(document.body.dataset, { color, mode });
  themeIcon.textContent = mode === 'light' ? '☾' : '☼';
  themeButton.setAttribute('aria-label', mode === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
  $('.js-color').value = color;
  $('.js-mode').value = mode;
  localStorage.setItem('color', color);
  localStorage.setItem('mode', mode);
}

applyTheme(localStorage.getItem('color') || (oldDay ? 'coral' : 'purple'),
  localStorage.getItem('mode') || (oldDay ? 'light' : 'dark'));
themeButton.addEventListener('click', () =>
  applyTheme(document.body.dataset.color, document.body.dataset.mode === 'dark' ? 'light' : 'dark'));
$('.js-color').addEventListener('change', (e) => applyTheme(e.target.value, document.body.dataset.mode));
$('.js-mode').addEventListener('change', (e) => applyTheme(document.body.dataset.color, e.target.value));


/* Live Clock and Date */

function updateDateTime() {
  const clockElement = document.querySelector('.js-clock');
  const dateElement = document.querySelector('.js-date');

  if (!clockElement || !dateElement) {
    console.error('Clock elements not found. Check js-clock and js-date in the HTML.');
    return;
  }

  const now = new Date();

  const time = now.toLocaleTimeString('en-GB');
  clockElement.innerHTML = `${time.slice(0, 5)}<span class="sec">${time.slice(5)}</span>`;
  const long = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const short = now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  dateElement.innerHTML = `<span class="long">${long}</span><span class="short">${short}</span>`;
}

updateDateTime();
setInterval(updateDateTime, 1000);

// ===== Sidebar filters =====
document.querySelectorAll('.js-filter-button')
.forEach((button) => {
  button.addEventListener('click', (event) => {
    event.preventDefault();          // [5] new first line

    currentFilter = button.dataset.filter;

    document.querySelectorAll('.js-filter-button')
      .forEach((btn) => btn.classList.remove('active'));

    button.classList.add('active');
    renderTodoList();
  });
});

/* ===== Accounts (Supabase) ===== */
const authUsername = $('.js-auth-username');
const authEmail = $('.js-auth-email');
const authPassword = $('.js-auth-password');
const authConfirm = $('.js-auth-confirm');
const authError = $('.js-auth-error');
const authSubmit = $('.js-auth-submit');
const rememberBox = $('.js-remember');
let authMode = 'login';

// "Remember me" off: the session ends when the tab closes
const sessionStore = {
  getItem: (key) => sessionStorage.getItem(key) ?? localStorage.getItem(key),
  setItem: (key, value) => (localStorage.getItem('remember') === 'no' ? sessionStorage : localStorage).setItem(key, value),
  removeItem: (key) => { sessionStorage.removeItem(key); localStorage.removeItem(key); }
};

// A mistake in config.js must not stop the buttons from working
let db = null;
let setupError = '';
try {
  if (!window.supabase) throw new Error('The Supabase library did not load. Check your internet or ad blocker.');
  if (typeof SUPABASE_URL === 'undefined' || typeof SUPABASE_KEY === 'undefined') {
    throw new Error('scrips/config.js is missing or has a typo. Check the quotes.');
  }
  if (SUPABASE_URL.includes('YOUR-') || SUPABASE_KEY.includes('YOUR-')) {
    throw new Error('Put your Project URL and publishable key in scrips/config.js');
  }
  if (!SUPABASE_URL.trim().startsWith('https://')) {
    throw new Error('In config.js the URL must start with https://');
  }
  db = window.supabase.createClient(new URL(SUPABASE_URL.trim()).origin, SUPABASE_KEY.trim(), { auth: { storage: sessionStore } });
} catch (error) {
  setupError = error.message;
}

function setAuthMode(mode, message = '') {
  authMode = mode;
  const titles = { login: 'Log in', signup: 'Create account', forgot: 'Reset password', reset: 'Choose a new password' };
  const buttons = { login: 'Log in', signup: 'Create account', forgot: 'Send reset link', reset: 'Save password' };
  $('.js-auth-title').textContent = titles[mode];
  authSubmit.textContent = buttons[mode];
  $('.js-auth-switch').textContent = mode === 'login' ? 'No account? Create one' : 'Back to log in';
  $('.js-auth-forgot').hidden = mode !== 'login';
  $('.js-auth-switch').hidden = mode === 'reset';
  authUsername.hidden = !(mode === 'login' || mode === 'signup');
  authEmail.hidden = !(mode === 'signup' || mode === 'forgot');
  authPassword.hidden = mode === 'forgot';
  authConfirm.hidden = !(mode === 'signup' || mode === 'reset');
  $('.remember-label').hidden = mode !== 'login';
  authPassword.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  authError.textContent = message;
}

// Returns a message to show, or nothing on success
async function submitAuth() {
  const email = authEmail.value.trim();
  const password = authPassword.value;
  const username = authUsername.value.trim().toLowerCase();
  const redirect = location.origin + location.pathname;

  if (authMode === 'login' && !username) return 'Enter your username.';
  if ((authMode === 'signup' || authMode === 'forgot') && !email.includes('@')) return 'Enter your email.';
  if (authMode !== 'forgot' && password.length < 6) return 'Password must be at least 6 characters.';
  if ((authMode === 'signup' || authMode === 'reset') && password !== authConfirm.value) return 'Passwords do not match.';

  if (authMode === 'login') {
    localStorage.setItem('remember', rememberBox.checked ? 'yes' : 'no');
    // the database returns the email only if username and password match
    const found = await db.rpc('login_email', { wanted: username, pass: password });
    if (found.error) return found.error.message;
    if (!found.data) return 'Wrong username or password.';
    const { error } = await db.auth.signInWithPassword({ email: found.data, password });
    return error?.message;
  }

  if (authMode === 'signup') {
    if (!/^[a-z0-9_]{3,20}$/.test(username)) return 'Username: 3 to 20 letters, numbers or _';
    const check = await db.rpc('username_available', { wanted: username });
    if (check.error) return check.error.message;
    if (!check.data) return 'That username is already taken.';
    const { data, error } = await db.auth.signUp({ email, password, options: { data: { username }, emailRedirectTo: redirect } });
    if (error) return error.message;
    if (data.session) return;
    setAuthMode('login');
    return 'Account created. Check your email and click the link, then log in.';
  }

  if (authMode === 'forgot') {
    const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: redirect });
    return error ? error.message : 'If that email has an account, a reset link is on its way.';
  }

  const { error } = await db.auth.updateUser({ password });
  if (error) return error.message;
  setAuthMode('login');
  const { data } = await db.auth.getSession();
  if (data.session) await startUser(data.session.user);
}

async function handleAuthSubmit() {
  if (!db) {
    authError.textContent = setupError;
    return;
  }
  authSubmit.disabled = true;
  try {
    authError.textContent = (await submitAuth()) || '';
  } catch {
    authError.textContent = 'Could not connect. Try again.';
  }
  authSubmit.disabled = false;
}

/* ===== Session ===== */
async function startUser(user) {
  if (currentUser === user.id || authMode === 'reset') return;
  currentUser = user.id;
  todoList = [];
  trash = [];
  prefs = { ...user.user_metadata.prefs };
  showPrefs();
  const username = user.user_metadata.username || user.email;
  $('.js-user-name').textContent = username;
  $('.js-auth-overlay').hidden = true;
  authPassword.value = authConfirm.value = '';
  resetForm();
  renderTodoList();
  currentList = localStorage.getItem('list:' + user.id) || null;
  await loadLists();
  await loadTodos();
  importOldTasks(username);
  await loadInbox();
  startRealtime();
  restoreFocus();
}

// Moves tasks saved by the old browser-only account with the same username
function importOldTasks(username) {
  const key = 'todoList:' + username;
  const old = readJSON(key, []);
  if (!old.length || todoList.length) return;
  todoList = old.map((t) => ({ ...t, id: t.id || newId() }));
  const rows = todoList.map(toRow);
  write(async () => {
    const result = await db.from('tasks').upsert(rows);
    if (!result.error) localStorage.removeItem(key);
    return result;
  });
  renderTodoList();
}

function showLogin() {
  closeSettings();
  currentUser = null;
  todoList = [];
  trash = [];
  allTasks = [];
  lists = [];
  currentList = null;
  invites = [];
  setFocus(null);
  if (channel) { db.removeChannel(channel); channel = null; }
  $('.js-inbox').hidden = $('.js-list-menu').hidden = true;
  deletedTask = null;
  $('.js-toast').hidden = true;
  resetForm();
  setAuthMode('login');
  $('.js-auth-overlay').hidden = false;
}

authSubmit.addEventListener('click', handleAuthSubmit);
$('.js-auth-switch').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'signup' : 'login'));
$('.js-auth-forgot').addEventListener('click', () => setAuthMode('forgot'));
$('.js-logout-button').addEventListener('click', () => db.auth.signOut({ scope: 'local' }));
[authUsername, authEmail, authPassword, authConfirm].forEach((input) => {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !authSubmit.disabled) handleAuthSubmit();
  });
});

setAuthMode('login', setupError);
db?.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') {
    setAuthMode('reset');
    $('.js-auth-overlay').hidden = false;
  } else if (event === 'SIGNED_OUT') {
    showLogin();
  } else if (session) {
    // run after this callback finishes, as Supabase recommends
    // re-check the session first, so a late event cannot log you back in after logout
    setTimeout(async () => {
      const { data } = await db.auth.getSession();
      if (data.session) startUser(data.session.user);
    }, 0);
  }
});


/* ===== Settings panel ===== */

const settingsButton = document.querySelector('.js-settings-button');
const settingsPanel = document.querySelector('.js-settings-panel');

function openSettings() {
  settingsPanel.hidden = false;
  settingsButton.setAttribute('aria-expanded', 'true');
}

function closeSettings() {
  resetSettingsForms();
  settingsPanel.hidden = true;
  settingsButton.setAttribute('aria-expanded', 'false');
}

settingsButton.addEventListener('click', () => {
  if (settingsPanel.hidden) {
    openSettings();
  } else {
    closeSettings();
  }
});

document.querySelector('.js-settings-close')
  .addEventListener('click', closeSettings);

// Click anywhere outside the panel closes it
document.addEventListener('click', (event) => {
  if (settingsPanel.hidden) {
    return;
  }

  const path = event.composedPath(); // still lists the clicked element even if it was swapped out
  const clickedInsidePanel = path.includes(settingsPanel);
  const clickedGear = path.includes(settingsButton);

  if (!clickedInsidePanel && !clickedGear) {
    closeSettings();
  }
});

// Escape key closes it
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeSettings();
  }
});

window.appReady = true; // the HTML checks this

/* ===== Show / hide password ===== */
const eyeIcon = (paths) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${paths}</svg>`;
const eyeOpen = eyeIcon('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>');
const eyeClosed = eyeIcon('<path d="M3 9c2 4 5 6 9 6s7-2 9-6M12 15v3M7 14l-2 3M17 14l2 3"/>');

const passwordToggles = [authPassword, authConfirm, $('.js-email-pw'), $('.js-pw-current'), $('.js-pw-new'), $('.js-delete-password')].map((input) => {
  const wrap = document.createElement('div');
  wrap.className = 'password-wrap';
  input.before(wrap);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'eye-button';
  wrap.append(input, button);

  const show = (visible) => {
    input.type = visible ? 'text' : 'password';
    button.innerHTML = visible ? eyeOpen : eyeClosed;
    button.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  };
  button.addEventListener('click', () => show(input.type === 'password'));
  show(false);
  return show;
});

// Hide passwords again after submitting or switching screens
[authSubmit, $('.js-auth-switch'), $('.js-auth-forgot'), $('.js-logout-button')]
  .forEach((button) => button.addEventListener('click', () => passwordToggles.forEach((show) => show(false))));
[authPassword, authConfirm].forEach((input) => input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') passwordToggles.forEach((show) => show(false));
}));

/* ===== Phone options panel ===== */
function setOptionsOpen(open) {
  $('.js-options').classList.toggle('open', open);
  $('.js-options-button').setAttribute('aria-expanded', String(open));
}

// Puts a dot on the options button when something differs from the default
function markChanges() {
  const changed = dateInput.value !== dateKey(new Date()) || timeInput.value ||
    priorityInput.value !== (prefs.priority || '0') || categoryInput.value !== (prefs.category || '') || repeatInput.value || notesInput.value;
  $('.js-options-button').classList.toggle('has-changes', !!changed);
}

$('.js-options-button').addEventListener('click', () => setOptionsOpen(!$('.js-options').classList.contains('open')));
// Done on the phone panel adds or saves the task straight away
$('.js-options-done').addEventListener('click', () => {
  addTodo();
  if ($('.js-form-error').textContent) { setOptionsOpen(false); nameInput.focus(); }   // show what is missing
});
$('.js-backdrop').addEventListener('click', () => setOptionsOpen(false));
$('.js-options').addEventListener('input', markChanges);
$('.js-options').addEventListener('change', markChanges);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') setOptionsOpen(false); });
document.querySelectorAll('.js-filter-button')
  .forEach((button) => button.addEventListener('click', () => setOptionsOpen(false)));
categoryFilter.addEventListener('change', renderTodoList);

/* ===== Install on phone ===== */
let installPrompt = null;
const installButton = $('.js-install-button');
installButton.hidden = window.matchMedia?.('(display-mode: standalone)').matches ?? false;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
});
installButton.addEventListener('click', async () => {
  if (!installPrompt) {
    $('.js-settings-message').textContent = 'Use your browser menu (on iPhone: Share) and choose Add to Home Screen.';
    return;
  }
  await installPrompt.prompt();
  installPrompt = null;
});

/* ===== Settings options ===== */
function resetSettingsForms() {
  document.querySelectorAll('.set-form').forEach((form) => { form.hidden = true; });
  document.querySelectorAll('.settings-panel input').forEach((input) => { input.value = ''; });
  passwordToggles.forEach((show) => show(false));
  renderLists();
  $('.js-settings-message').textContent = '';
  $('.js-clear-done').textContent = 'Clear completed tasks';
}

function applyDensity() {
  document.body.dataset.density = prefs.density === 'compact' ? 'compact' : 'comfortable';
  $('.js-density').value = document.body.dataset.density;
}

function showPrefs() {
  applyDensity();
  $('.js-def-priority').value = prefs.priority || '0';
  $('.js-def-category').value = prefs.category || '';
  $('.js-week-start').value = prefs.weekStart ?? '1';
  $('.js-sort').value = prefs.sort || 'date';
  $('.js-focus-length').value = prefs.focus || '25';
  $('.js-reminder').value = prefs.reminder || '';
}

[['.js-focus-length', 'focus'], ['.js-sort', 'sort'], ['.js-reminder', 'reminder'], ['.js-density', 'density'], ['.js-def-priority', 'priority'], ['.js-def-category', 'category'], ['.js-week-start', 'weekStart']].forEach(([selector, key]) => {
  $(selector).addEventListener('change', async (event) => {
    prefs[key] = event.target.value;
    applyDensity();
    if (!editingId && !nameInput.value) resetFormKeepPanel();
    renderTodoList();
    const { error } = await db.auth.updateUser({ data: { prefs } });
    if (error) $('.js-settings-message').textContent = 'Not saved: ' + error.message;
  });
});

function resetFormKeepPanel() {
  priorityInput.value = prefs.priority || '0';
  categoryInput.value = prefs.category || '';
  markChanges();
}

$('.js-password-toggle').addEventListener('click', () => { $('.js-password-form').hidden = !$('.js-password-form').hidden; });
$('.js-delete-toggle').addEventListener('click', () => { $('.js-delete-form').hidden = !$('.js-delete-form').hidden; });

// Checks the current password before doing anything sensitive
async function confirmPassword(password) {
  const { data } = await db.auth.getUser();
  const { error } = await db.auth.signInWithPassword({ email: data.user.email, password });
  return !error;
}

$('.js-pw-save').addEventListener('click', async () => {
  const message = $('.js-settings-message');
  const next = $('.js-pw-new').value;
  if (next.length < 6) { message.textContent = 'New password must be at least 6 characters.'; return; }
  if (!(await confirmPassword($('.js-pw-current').value))) { message.textContent = 'Current password is wrong.'; return; }
  const { error } = await db.auth.updateUser({ password: next });
  if (error) { message.textContent = error.message; return; }
  resetSettingsForms();
  showToast('Password changed');
});

$('.js-clear-done').addEventListener('click', (event) => {
  const count = todoList.filter((t) => t.done).length;
  if (!count) { showToast('No completed tasks to clear'); return; }
  if (!event.target.textContent.startsWith('Confirm')) {
    event.target.textContent = `Confirm: delete ${count} completed`;
    return;
  }
  const stamp = new Date().toISOString();
  const gone = todoList.filter((t) => t.done);
  gone.forEach((t) => { t.deletedAt = stamp; });
  trash.push(...gone);
  todoList = todoList.filter((t) => !t.done);
  queueOp({ type: 'clear', stamp, listId: currentList });
  rememberTasks();
  syncSoon();
  resetSettingsForms();
  renderTodoList();
  showToast('Completed tasks cleared');
});

$('.js-delete-forever').addEventListener('click', async () => {
  const message = $('.js-settings-message');
  if (!(await confirmPassword($('.js-delete-password').value))) { message.textContent = 'Password is wrong.'; return; }
  const { error } = await db.rpc('delete_my_account');
  if (error) { message.textContent = error.message; return; }
  await db.auth.signOut({ scope: 'local' });
  showToast('Account deleted');
});

/* ===== Username, email and export ===== */
$('.js-username-toggle').addEventListener('click', () => { $('.js-username-form').hidden = !$('.js-username-form').hidden; });
$('.js-email-toggle').addEventListener('click', () => { $('.js-email-form').hidden = !$('.js-email-form').hidden; });

$('.js-username-save').addEventListener('click', async () => {
  const message = $('.js-settings-message');
  const name = $('.js-username-new').value.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(name)) { message.textContent = 'Username: 3 to 20 letters, numbers or _'; return; }
  const { error } = await db.rpc('change_username', { new_name: name });
  if (error) { message.textContent = error.code === '23505' ? 'That username is already taken.' : error.message; return; }
  $('.js-user-name').textContent = name;
  db.auth.refreshSession();
  resetSettingsForms();
  showToast('Username changed to ' + name);
});

$('.js-email-save').addEventListener('click', async () => {
  const message = $('.js-settings-message');
  const email = $('.js-email-new').value.trim();
  if (!email.includes('@')) { message.textContent = 'Enter the new email.'; return; }
  if (!(await confirmPassword($('.js-email-pw').value))) { message.textContent = 'Current password is wrong.'; return; }
  const { error } = await db.auth.updateUser({ email }, { emailRedirectTo: location.origin + location.pathname });
  if (error) { message.textContent = error.message; return; }
  resetSettingsForms();
  showToast('Check your inbox and click the link to confirm');
});

// A spreadsheet file (CSV) that opens in Excel or Google Sheets
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) text = "'" + text; // stops spreadsheet formulas from running
  return '"' + text.replace(/"/g, '""') + '"';
}

$('.js-export-button').addEventListener('click', () => {
  if (!todoList.length) { showToast('No tasks to export yet'); return; }
  const rows = [['Task', 'Due date', 'Due time', 'Priority', 'Category', 'Repeats', 'Done']]
    .concat([...todoList].sort((a, b) => dueMoment(a) - dueMoment(b)).map((t) =>
      [t.name, t.dueDate, t.dueTime, PRIORITY_NAMES[t.priority] || '', t.category, t.repeatEvery, t.done ? 'Yes' : 'No']));
  const csv = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = `my-tasks-${dateKey(new Date())}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  showToast(`Exported ${todoList.length} tasks`);
});

/* ===== Search, recently deleted, stats and reminders ===== */
searchInput.addEventListener('input', renderTodoList);

// Deleting only moves a task to "Recently deleted"
function softDelete(task) {
  task.deletedAt = new Date().toISOString();
  trash.push(task);
  saveTask(task);
}

function renderTrash() {
  const items = trash.filter((t) => Date.now() - new Date(t.deletedAt) < 7 * 86400000);
  $('.js-trash-count').textContent = items.length || '';
  $('.js-trash-list').innerHTML = items.map((t) =>
    `<div class="trash-item" data-id="${escapeHTML(t.id)}"><span>${escapeHTML(t.name)}</span><button class="plain-button">Restore</button></div>`
  ).join('') || '<p>Nothing deleted lately.</p>';
}

$('.js-trash-toggle').addEventListener('click', () => { $('.js-trash-form').hidden = !$('.js-trash-form').hidden; });
$('.js-trash-list').addEventListener('click', (event) => {
  const row = event.target.closest('.trash-item');
  const task = row && trash.find((t) => t.id === row.dataset.id);
  if (!task) return;
  task.deletedAt = null;
  trash = trash.filter((t) => t !== task);
  todoList.push(task);
  saveTask(task);
  renderTodoList();
  showToast('Task restored');
});

function renderStats() {
  const all = todoList.concat(trash);
  const doneDays = all.filter((t) => t.completedAt).map((t) => dateKey(new Date(t.completedAt)));
  const dayKey = (back) => dateKey(new Date(Date.now() - back * 86400000));
  const doneOn = (key) => doneDays.filter((d) => d === key).length;

  let streak = 0;
  for (let i = doneOn(dayKey(0)) ? 0 : 1; doneOn(dayKey(i)); i++) streak++;

  const week = [6, 5, 4, 3, 2, 1, 0].map((back) => ({
    n: doneOn(dayKey(back)),
    label: new Date(dayKey(back) + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short' })
  }));
  const open = todoList.filter((t) => !t.done);
  const overdue = open.filter((t) => dueMoment(t) < new Date()).length;
  const categories = {};
  all.forEach((t) => { if (t.category) categories[t.category] = (categories[t.category] || 0) + 1; });
  const top = Object.entries(categories).sort((a, b) => b[1] - a[1])[0];

  const stat = (value, label) => `<div class="stat panel"><strong>${value}</strong><span>${label}</span></div>`;
  $('.js-stat-grid').innerHTML =
    stat(streak + (streak === 1 ? ' day' : ' days'), 'Current streak') +
    stat(week.reduce((sum, d) => sum + d.n, 0), 'Done in the last 7 days') +
    stat(todoList.filter((t) => t.done).length, 'Completed in total') +
    stat(open.length, 'Still open') +
    stat(overdue, 'Overdue') +
    stat(top ? top[0] : '—', top ? `Top category (${top[1]} tasks)` : 'Top category');

  const most = Math.max(1, ...week.map((d) => d.n));
  $('.js-bars').innerHTML = week.map((d) =>
    `<div class="bar"><b>${d.n}</b><i style="height:${Math.max(4, (d.n / most) * 90)}px"></i><span>${d.label}</span></div>`).join('');
}

// Reminders work while the app is open (browser or installed)
navigator.serviceWorker?.register('sw.js').catch(() => {});

$('.js-reminder').addEventListener('change', (event) => {
  if (event.target.value === '' || !('Notification' in window)) return;
  if (Notification.permission === 'default') Notification.requestPermission();
  if (Notification.permission === 'denied') showToast('Notifications are blocked in your browser. You will still see alerts inside the app.');
});

async function notify(task, msLeft) {
  const body = msLeft > 60000 ? `Due in ${Math.round(msLeft / 60000)} min` : 'Due now';
  showToast(`⏰ ${task.name}: ${body}`);
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const options = { body, icon: 'pics/icon-192.png', tag: task.id };
  try {
    const registration = await navigator.serviceWorker?.ready;
    if (registration) registration.showNotification(task.name, options);
    else new Notification(task.name, options);
  } catch {}
}

function checkReminders() {
  if (!currentUser || !prefs.reminder && prefs.reminder !== '0') return;
  const lead = Number(prefs.reminder) * 60000;
  const storeKey = 'reminded:' + currentUser;
  const sent = readJSON(storeKey, []);
  const now = Date.now();
  todoList.filter((t) => !t.done && t.dueTime).forEach((t) => {
    const due = dueMoment(t).getTime();
    const tag = `${t.id}@${t.dueDate}T${t.dueTime}`;
    if (sent.includes(tag) || now < due - lead || now > due + 2 * 3600000) return;
    sent.push(tag);
    notify(t, due - now);
  });
  localStorage.setItem(storeKey, JSON.stringify(sent.slice(-300)));
}
setInterval(checkReminders, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkReminders(); });

/* ===== Shared lists, invitations and live updates ===== */
let channel = null;
let reloadTimer;

function applyList() {
  const mine = allTasks.filter((t) => (t.listId || null) === currentList);
  todoList = mine.filter((t) => !t.deletedAt);
  trash = mine.filter((t) => t.deletedAt);
}

const currentListInfo = () => lists.find((l) => l.id === currentList);

async function loadLists() {
  const { data, error } = await db.rpc('my_lists');
  if (error && !error.code) lists = readJSON('lists:' + currentUser, []);   // offline
  else {
    lists = error ? [] : data;
    try { localStorage.setItem('lists:' + currentUser, JSON.stringify(lists)); } catch {}
  }
  if (currentList && !currentListInfo()) currentList = null;
  await loadPeople();
  renderLists();
}

async function loadPeople() {
  peopleRows = [];
  people = {};
  if (!currentList) return;
  const { data } = await db.rpc('list_people', { lid: currentList });
  peopleRows = data || [];
  peopleRows.forEach((p) => { people[p.user_id] = p.username; });
}

function renderLists() {
  const info = currentListInfo();
  $('.js-list-name').textContent = info ? info.name : 'To Do List';
  $('.js-list-menu').innerHTML =
    `<button data-list="" class="${info ? '' : 'on'}">My tasks</button>` +
    lists.map((l) => `<button data-list="${l.id}" class="${l.id === currentList ? 'on' : ''}">${escapeHTML(l.name)} <small>${l.members} people</small></button>`).join('') +
    '<button data-new class="new">＋ New shared list</button>';
  updateAssignUI();
  $('.js-shared-current').hidden = !info;
  if (!info) return;
  $('.js-people-list').innerHTML = peopleRows.map((p) =>
    `<div class="trash-item" data-uid="${p.user_id}"><span>${escapeHTML(p.username)}${p.role === 'owner' ? ' (owner)' : ''}</span>${info.is_owner && p.role !== 'owner' ? '<button class="plain-button" data-remove>Remove</button>' : ''}</div>`).join('');
  $('.js-invite-box').hidden = !info.is_owner;
  const leave = $('.js-leave-list');
  delete leave.dataset.sure;
  leave.textContent = info.is_owner ? 'Delete this list' : 'Leave this list';
}

async function switchList(id) {
  currentList = id || null;
  localStorage.setItem('list:' + currentUser, currentList || '');
  $('.js-list-menu').hidden = true;
  resetForm();
  await loadPeople();
  renderLists();
  applyList();
  renderTodoList();
  loadTodos();
}

$('.js-list-switch').addEventListener('click', () => {
  closeSettings();
  $('.js-inbox').hidden = true;
  const menu = $('.js-list-menu');
  menu.hidden = !menu.hidden;
  $('.js-list-switch').setAttribute('aria-expanded', String(!menu.hidden));
});
$('.js-list-menu').addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  if ('new' in button.dataset) {
    $('.js-list-menu').hidden = true;
    // wait until this click has finished, or the settings panel treats it as an outside click and closes
    setTimeout(() => {
      openSettings();
      $('.js-newlist-form').hidden = false;
      $('.js-newlist-name').focus();
    }, 0);
  } else {
    switchList(button.dataset.list);
  }
});

$('.js-newlist-toggle').addEventListener('click', () => { $('.js-newlist-form').hidden = !$('.js-newlist-form').hidden; });
$('.js-people-toggle').addEventListener('click', () => { $('.js-people-form').hidden = !$('.js-people-form').hidden; });

$('.js-newlist-save').addEventListener('click', async () => {
  const name = $('.js-newlist-name').value.trim();
  if (!name) { $('.js-settings-message').textContent = 'Give the list a name.'; return; }
  const { data, error } = await db.rpc('create_list', { list_name: name });
  if (error) { $('.js-settings-message').textContent = error.message; return; }
  resetSettingsForms();
  await loadLists();
  await switchList(data);
  showToast('Created ' + name + '. Invite people from Settings.');
});

$('.js-invite-save').addEventListener('click', async () => {
  const uname = $('.js-invite-name').value.trim();
  if (!uname) { $('.js-settings-message').textContent = 'Type their username.'; return; }
  const { error } = await db.rpc('invite_to_list', { lid: currentList, uname });
  if (error) { $('.js-settings-message').textContent = error.message; return; }
  resetSettingsForms();
  showToast('Invitation sent to ' + uname.toLowerCase());
});

$('.js-people-list').addEventListener('click', async (event) => {
  if (!('remove' in event.target.dataset)) return;
  const { error } = await db.rpc('remove_member', { lid: currentList, uid: event.target.closest('[data-uid]').dataset.uid });
  if (error) { $('.js-settings-message').textContent = error.message; return; }
  await loadLists();
});

$('.js-leave-list').addEventListener('click', async (event) => {
  if (!event.target.dataset.sure) {
    event.target.dataset.sure = '1';
    event.target.textContent = 'Tap again to confirm';
    return;
  }
  const owner = currentListInfo()?.is_owner;
  const { error } = await db.rpc(owner ? 'delete_list' : 'leave_list', { lid: currentList });
  if (error) { $('.js-settings-message').textContent = error.message; return; }
  closeSettings();
  await switchList(null);
  await loadLists();
  showToast(owner ? 'List deleted' : 'You left the list');
});

/* Inbox */
async function pushNotice(title, body, tag) {
  showToast(body);
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const options = { body, icon: 'pics/icon-192.png', tag };
  try {
    const registration = await navigator.serviceWorker?.ready;
    if (registration) registration.showNotification(title, options);
    else new Notification(title, options);
  } catch {}
}

async function loadInbox() {
  const { data, error } = await db.rpc('my_invites');
  invites = error ? [] : data;
  $('.js-inbox-badge').textContent = invites.length;
  $('.js-inbox-badge').hidden = !invites.length;
  $('.js-inbox-list').innerHTML = invites.map((i) =>
    `<div class="inbox-item" data-id="${i.id}"><p><strong>${escapeHTML(i.from_username)}</strong> has invited you to <strong>${escapeHTML(i.list_name)}</strong></p>
      <div class="inbox-actions"><button class="add-todo-button" data-accept>Accept</button><button class="plain-button" data-decline>Decline</button></div></div>`
  ).join('') || '<p class="empty-message">No invitations.</p>';

  // announce each invitation once
  const key = 'invite-seen:' + currentUser;
  const seen = readJSON(key, []);
  const fresh = invites.filter((i) => !seen.includes(i.id));
  if (!fresh.length) return;
  localStorage.setItem(key, JSON.stringify(seen.concat(fresh.map((i) => i.id)).slice(-200)));
  const text = `${fresh[0].from_username} has invited you to ${fresh[0].list_name}`;
  pushNotice('New invitation', fresh.length > 1 ? `${text} (+${fresh.length - 1} more)` : text, 'invite-' + fresh[0].id);
}

$('.js-inbox-button').addEventListener('click', () => {
  closeSettings();
  $('.js-list-menu').hidden = true;
  const panel = $('.js-inbox');
  panel.hidden = !panel.hidden;
  if (!panel.hidden) {
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    loadInbox();
  }
});
$('.js-settings-button').addEventListener('click', () => { $('.js-inbox').hidden = $('.js-list-menu').hidden = true; });

$('.js-inbox-list').addEventListener('click', async (event) => {
  const item = event.target.closest('[data-id]');
  const accept = 'accept' in event.target.dataset;
  if (!item || !(accept || 'decline' in event.target.dataset)) return;
  const invite = invites.find((i) => i.id === item.dataset.id);
  const { error } = await db.rpc('respond_invite', { invite: item.dataset.id, accept });
  if (error) { showToast(error.message); return; }
  await loadInbox();
  if (accept && invite) {
    $('.js-inbox').hidden = true;
    await loadLists();
    await loadTodos();
    await switchList(invite.list_id);
    showToast('You joined ' + invite.list_name);
  }
});

document.addEventListener('click', (event) => {
  const path = event.composedPath();
  if (!path.includes($('.js-inbox')) && !path.includes($('.js-inbox-button'))) $('.js-inbox').hidden = true;
  if (!path.includes($('.js-list-menu')) && !path.includes($('.js-list-switch'))) $('.js-list-menu').hidden = true;
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') $('.js-inbox').hidden = $('.js-list-menu').hidden = true;
});
document.addEventListener('visibilitychange', () => { if (currentUser && !document.hidden) loadInbox(); });

/* Live updates: other people's changes and new invitations show up by themselves */
function startRealtime() {
  if (channel) db.removeChannel(channel);
  const me = currentUser;
  channel = db.channel('app-' + me)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(loadTodos, 400);
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'list_invites', filter: 'to_user=eq.' + me }, loadInbox)
    .subscribe();
}

/* ===== Focus timer ===== */
const baseTitle = document.title;
let focus = null;   // { taskId, name, phase: 'focus' | 'break', endAt, left }

function setFocus(state) {
  focus = state;
  if (state) localStorage.setItem('focus', JSON.stringify({ ...state, user: currentUser }));
  else localStorage.removeItem('focus');
  tickFocus();
}

function startFocus(task) {
  const minutes = Number(prefs.focus) || 25;
  setFocus({ taskId: task.id, name: task.name, phase: 'focus', endAt: Date.now() + minutes * 60000, left: null });
  showToast(`Focus started: ${minutes} minutes`);
}

function restoreFocus() {
  const saved = readJSON('focus', null);
  if (saved && saved.user === currentUser) setFocus(saved);
}

function beep() {
  try {
    const audio = new (window.AudioContext || window.webkitAudioContext)();
    const tone = audio.createOscillator();
    tone.frequency.value = 880;
    tone.connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.35);
  } catch {}
  navigator.vibrate?.(200);
}

function finishPhase() {
  const minutes = Number(prefs.focus) || 25;
  const rest = minutes >= 45 ? 10 : 5;
  beep();
  if (focus.phase === 'focus') {
    pushNotice('Focus finished', `Nice work on ${focus.name}. Take a ${rest}-minute break.`, 'focus');
    setFocus({ ...focus, phase: 'break', endAt: Date.now() + rest * 60000, left: null });
  } else {
    pushNotice('Break over', 'Ready for another round?', 'focus');
    setFocus(null);
  }
}

function tickFocus() {
  const pill = $('.js-focus');
  pill.hidden = !focus;
  document.body.classList.toggle('focusing', !!focus);
  if (!focus) { document.title = baseTitle; return; }
  const left = focus.left ?? focus.endAt - Date.now();
  if (focus.left == null && left <= 0) { finishPhase(); return; }
  const seconds = Math.max(0, Math.ceil(left / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  $('.js-focus-phase').textContent = focus.phase === 'focus' ? 'Focus' : 'Break';
  $('.js-focus-time').textContent = clock;
  $('.js-focus-task').textContent = focus.name;
  $('.js-focus-pause').textContent = focus.left == null ? 'Pause' : 'Resume';
  document.title = `${clock} · ${baseTitle}`;
}

$('.js-focus-pause').addEventListener('click', () => {
  if (focus.left == null) setFocus({ ...focus, left: focus.endAt - Date.now() });
  else setFocus({ ...focus, endAt: Date.now() + focus.left, left: null });
});
$('.js-focus-stop').addEventListener('click', () => setFocus(null));
setInterval(tickFocus, 1000);

/* ===== Offline ===== */
function showOnlineState() { $('.js-offline').hidden = navigator.onLine; }
window.addEventListener('offline', showOnlineState);
window.addEventListener('online', async () => {
  showOnlineState();
  if (!currentUser) return;
  await flushOutbox();
  loadLists();
  loadTodos();
});
showOnlineState();

// Opening the app with no connection: use the login saved on this device
function storedUser() {
  try {
    const key = 'sb-' + new URL(SUPABASE_URL.trim()).hostname.split('.')[0] + '-auth-token';
    return JSON.parse(sessionStore.getItem(key))?.user || null;
  } catch { return null; }
}
setTimeout(() => {
  if (!currentUser && !navigator.onLine) {
    const user = storedUser();
    if (user) startUser(user);
  }
}, 1500);

/* ===== Grouped navigation ===== */
const TASK_VIEWS = ['all', 'today', 'upcoming', 'completed'];
const navGroup = $('.js-nav-group');
const onPhone = () => window.matchMedia?.('(max-width: 700px)').matches;

function renderNavCounts() {
  const today = dateKey(new Date());
  const open = todoList.filter((t) => !t.done);
  const counts = {
    all: open.length,
    today: open.filter((t) => t.dueDate === today).length,
    upcoming: open.filter((t) => t.dueDate > today).length,
    completed: todoList.length - open.length
  };
  document.querySelectorAll('[data-count]').forEach((el) => { el.textContent = counts[el.dataset.count] || ''; });
}

function updateNav() {
  const inTasks = TASK_VIEWS.includes(currentFilter);
  const name = $('.js-filter-button.active .nav-text')?.textContent;
  $('.js-nav-parent').classList.toggle('active', inTasks);
  $('.nav-current').textContent = inTasks && currentFilter !== 'all' ? name : 'Tasks';
}

$('.js-nav-parent').addEventListener('click', () => {
  const open = onPhone() ? navGroup.classList.toggle('open') : !navGroup.classList.toggle('collapsed');
  $('.js-nav-parent').setAttribute('aria-expanded', String(open));
});
document.querySelectorAll('.js-filter-button').forEach((button) => button.addEventListener('click', () => {
  navGroup.classList.remove('open');
  updateNav();
}));
document.addEventListener('click', (event) => { if (!event.composedPath().includes(navGroup)) navGroup.classList.remove('open'); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') navGroup.classList.remove('open'); });
updateNav();

/* ===== Private notes ===== */
let notes = [];
let notesShown = false;
let openNote = null;     // { id, locked, isNew }
let vault = null;        // { salt, verifier } from the database, or null until a PIN is chosen
let vaultKey = null;     // the unlocked key: kept in memory only, never saved
let saveTimer = null;
let idleTimer;
let hideTimer;
let pinResolve = null;
let pinValidate = null;

/* Encryption: AES-GCM, with the key made from the PIN (PBKDF2). Only this device can read locked notes. */
function bytesToB64(buffer) {
  let text = '';
  new Uint8Array(buffer).forEach((byte) => { text += String.fromCharCode(byte); });
  return btoa(text);
}
const b64ToBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function deriveKey(pin, saltB64) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64ToBytes(saltB64), iterations: 300000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(key, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
  return bytesToB64(iv) + '.' + bytesToB64(data);
}
async function unseal(key, sealed) {
  const [iv, data] = sealed.split('.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(iv) }, key, b64ToBytes(data));
  return new TextDecoder().decode(plain);
}

/* Slows down guessing: 5 wrong PINs in a row means a wait */
const failKey = () => 'pinfail:' + currentUser;
function pinWait() {
  const fails = readJSON(failKey(), { n: 0, until: 0 });
  return Math.max(0, Math.ceil((fails.until - Date.now()) / 1000));
}
function pinFailed() {
  const fails = readJSON(failKey(), { n: 0, until: 0 });
  fails.n++;
  if (fails.n % 5 === 0) fails.until = Date.now() + 30000 * (fails.n / 5);
  localStorage.setItem(failKey(), JSON.stringify(fails));
}

// Returns the key when the PIN is right, otherwise null
async function checkPin(pin) {
  if (pinWait()) return null;
  try {
    const key = await deriveKey(pin, vault.salt);
    if (await unseal(key, vault.verifier) !== 'ok') throw new Error('wrong');
    localStorage.removeItem(failKey());
    return key;
  } catch {
    pinFailed();
    return null;
  }
}

/* PIN box */
function askPin({ title, confirm = false, button, forgot = false, validate }) {
  $('.js-pin-title').textContent = title;
  $('.js-pin-input').value = $('.js-pin-confirm').value = '';
  $('.js-pin-confirm').hidden = !confirm;
  $('.js-pin-ok').textContent = button;
  $('.js-pin-forgot').hidden = !forgot;
  $('.js-pin-forgot').textContent = 'Forgot PIN?';
  $('.js-pin-error').textContent = '';
  $('.js-pin').hidden = false;
  $('.js-pin-input').focus();
  return new Promise((resolve) => { pinResolve = resolve; pinValidate = validate; });
}
function closePin(result) {
  $('.js-pin').hidden = true;
  const resolve = pinResolve;
  pinResolve = null;
  resolve?.(result);
}
async function submitPin() {
  const pin = $('.js-pin-input').value;
  const error = $('.js-pin-error');
  if (!/^\d{4}$/.test(pin)) { error.textContent = 'Use exactly 4 digits.'; return; }
  if (!$('.js-pin-confirm').hidden && $('.js-pin-confirm').value !== pin) { error.textContent = 'The two PINs do not match.'; return; }
  const problem = await pinValidate(pin);
  if (problem) { error.textContent = problem; $('.js-pin-input').value = ''; return; }
  closePin(pin);
}
$('.js-pin-ok').addEventListener('click', submitPin);
$('.js-pin-cancel').addEventListener('click', () => closePin(null));
[$('.js-pin-input'), $('.js-pin-confirm')].forEach((input) => {
  input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, ''); });
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') submitPin(); });
});
$('.js-pin-forgot').addEventListener('click', async (event) => {
  if (!event.target.dataset.sure) {
    event.target.dataset.sure = '1';
    event.target.textContent = 'This deletes all locked notes. Tap again to confirm';
    return;
  }
  delete event.target.dataset.sure;
  const { error } = await db.rpc('reset_vault');
  if (error) { $('.js-pin-error').textContent = error.message; return; }
  vault = null;
  vaultKey = null;
  closePin(null);
  closeEditor();
  await loadNotes();
  showToast('PIN removed along with the locked notes');
});

/* Keeping the vault open only as long as needed */
function touchVault() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(lockVault, 5 * 60000);
}
async function lockVault() {
  clearTimeout(idleTimer);
  if (openNote?.locked) await closeEditor();
  vaultKey = null;
}
document.addEventListener('visibilitychange', () => {
  clearTimeout(hideTimer);
  if (document.hidden && vaultKey) hideTimer = setTimeout(lockVault, 60000);
});

async function unlockVault() {
  if (vaultKey) { touchVault(); return true; }
  if (!vault) return false;
  const pin = await askPin({
    title: 'Enter your PIN', button: 'Unlock', forgot: true,
    validate: async (value) => {
      const wait = pinWait();
      if (wait) return `Too many tries. Wait ${wait} seconds.`;
      const key = await checkPin(value);
      if (!key) return pinWait() ? `Wrong PIN. Wait ${pinWait()} seconds.` : 'Wrong PIN.';
      vaultKey = key;
      return '';
    }
  });
  if (pin !== null) touchVault();
  return pin !== null;
}

async function createVault() {
  const pin = await askPin({ title: 'Choose a 4-digit PIN', confirm: true, button: 'Set PIN', validate: async () => '' });
  if (pin === null) return false;
  const salt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveKey(pin, salt);
  const row = { user_id: currentUser, salt, verifier: await seal(key, 'ok') };
  const { error } = await db.from('note_vault').insert(row);
  if (error) { showToast('Could not set the PIN: ' + error.message); return false; }
  vault = row;
  vaultKey = key;
  touchVault();
  showToast('PIN set. Remember it: it cannot be recovered.');
  return true;
}

/* Notes list and editor */
async function loadVault() {
  const { data } = await db.from('note_vault').select('*').maybeSingle();
  vault = data || null;
}

async function loadNotes() {
  const { data, error } = await db.from('notes').select('*').order('updated_at', { ascending: false });
  if (error) {
    $('.js-notes-items').innerHTML = `<p class="empty-message">${error.code ? 'Notes are not set up yet. Run notes.sql in Supabase.' : 'Notes need an internet connection.'}</p>`;
    return;
  }
  notes = data;
  renderNotesList();
}

function renderNotesList() {
  const query = $('.js-note-search').value.trim().toLowerCase();
  const items = notes.filter((n) => n.locked || !query || (n.title + ' ' + n.body).toLowerCase().includes(query))
    .filter((n) => !query || !n.locked);
  const when = (n) => new Date(n.updated_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  $('.js-notes-items').innerHTML = items.map((n) => n.locked
    ? `<button class="note-card ${openNote?.id === n.id ? 'on' : ''}" data-id="${escapeHTML(n.id)}"><strong>🔒 Locked note</strong><small>${when(n)}</small></button>`
    : `<button class="note-card ${openNote?.id === n.id ? 'on' : ''}" data-id="${escapeHTML(n.id)}"><strong>${escapeHTML(n.title || 'Untitled')}</strong><span>${escapeHTML(n.body.replace(/\s+/g, ' ').slice(0, 80))}</span><small>${when(n)}</small></button>`
  ).join('') || `<p class="empty-message">${query ? 'No notes match.' : 'No notes yet.'}</p>`;
}

async function enterNotes() {
  notesShown = true;
  await loadVault();
  await loadNotes();
}
async function leaveNotes() {
  notesShown = false;
  await lockVault();
  await closeEditor();
}

function setLockButton() {
  $('.js-note-lock').textContent = openNote?.locked ? '🔓 Remove lock' : '🔒 Lock';
}

function showEditor(note, title, body) {
  openNote = note;
  $('.js-note-title').value = title;
  $('.js-note-body').value = body;
  $('.js-note-status').textContent = '';
  $('.js-note-empty').hidden = true;
  $('.js-note-fields').hidden = false;
  $('.js-note-delete').textContent = 'Delete';
  notesPage().classList.add('editing');
  setLockButton();
  renderNotesList();
  (note.isNew ? $('.js-note-title') : $('.js-note-body')).focus();
}
const notesPage = () => $('.js-notes-page');

async function closeEditor() {
  await flushSave();
  openNote = null;
  $('.js-note-title').value = $('.js-note-body').value = '';
  $('.js-note-fields').hidden = true;
  $('.js-note-empty').hidden = false;
  notesPage().classList.remove('editing');
  renderNotesList();
}

async function openNoteById(id) {
  const note = notes.find((n) => n.id === id);
  if (!note) return;
  await flushSave();
  let title = note.title;
  let body = note.body;
  if (note.locked) {
    if (!(await unlockVault())) return;
    try {
      const inside = JSON.parse(await unseal(vaultKey, note.secret));
      title = inside.t;
      body = inside.b;
    } catch {
      showToast('Could not open this note.');
      return;
    }
  }
  showEditor({ id, locked: note.locked, isNew: false }, title, body);
}

async function saveNote() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const note = openNote;
  if (!note) return;
  const title = $('.js-note-title').value;
  const body = $('.js-note-body').value;
  if (note.isNew && !title.trim() && !body.trim()) return;
  if (note.locked && !vaultKey) return;
  const row = { id: note.id, user_id: currentUser, locked: note.locked, title: '', body: '', secret: '', updated_at: new Date().toISOString() };
  if (note.locked) row.secret = await seal(vaultKey, JSON.stringify({ t: title, b: body }));
  else { row.title = title; row.body = body; }
  $('.js-note-status').textContent = 'Saving…';
  const { error } = await db.from('notes').upsert(row);
  if (error) { $('.js-note-status').textContent = 'Not saved: ' + error.message; return; }
  note.isNew = false;
  const at = notes.findIndex((n) => n.id === note.id);
  if (at < 0) notes.unshift(row); else notes[at] = row;
  notes.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  renderNotesList();
  $('.js-note-status').textContent = 'Saved';
}
const flushSave = async () => { if (saveTimer) await saveNote(); };

function typed() {
  if (!openNote) return;
  if (openNote.locked) touchVault();
  $('.js-note-status').textContent = 'Typing…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNote, 900);
}
$('.js-note-title').addEventListener('input', typed);
$('.js-note-body').addEventListener('input', typed);
$('.js-note-search').addEventListener('input', renderNotesList);
$('.js-notes-items').addEventListener('click', (event) => {
  const card = event.target.closest('[data-id]');
  if (card) openNoteById(card.dataset.id);
});
$('.js-note-new').addEventListener('click', async () => {
  await flushSave();
  showEditor({ id: newId(), locked: false, isNew: true }, '', '');
});
$('.js-note-back').addEventListener('click', closeEditor);

$('.js-note-lock').addEventListener('click', async () => {
  if (!openNote) return;
  if (openNote.locked) {
    openNote.locked = false;
  } else {
    const ready = vault ? await unlockVault() : await createVault();
    if (!ready) return;
    openNote.locked = true;
  }
  setLockButton();
  await saveNote();
  showToast(openNote.locked ? 'Note locked' : 'Lock removed');
});

$('.js-note-delete').addEventListener('click', async (event) => {
  if (!openNote) return;
  if (!event.target.dataset.sure) {
    event.target.dataset.sure = '1';
    event.target.textContent = 'Tap again to delete';
    return;
  }
  delete event.target.dataset.sure;
  const id = openNote.id;
  const { error } = await db.from('notes').delete().eq('id', id);
  if (error) { showToast('Not deleted: ' + error.message); return; }
  notes = notes.filter((n) => n.id !== id);
  openNote = null;
  clearTimeout(saveTimer);
  saveTimer = null;
  await closeEditor();
  showToast('Note deleted');
});

/* Settings: change the PIN */
$('.js-pin-toggle').addEventListener('click', () => { $('.js-pin-form').hidden = !$('.js-pin-form').hidden; });
$('.js-pin-save').addEventListener('click', async () => {
  const message = $('.js-settings-message');
  const [oldPin, newPin, again] = ['.js-pin-old', '.js-pin-new', '.js-pin-new2'].map((s) => $(s).value);
  if (!vault) await loadVault();
  if (!vault) { message.textContent = 'You choose a PIN when you lock your first note.'; return; }
  if (!/^\d{4}$/.test(newPin)) { message.textContent = 'The new PIN needs exactly 4 digits.'; return; }
  if (newPin !== again) { message.textContent = 'The new PINs do not match.'; return; }
  if (pinWait()) { message.textContent = `Too many tries. Wait ${pinWait()} seconds.`; return; }
  const oldKey = await checkPin(oldPin);
  if (!oldKey) { message.textContent = 'Current PIN is wrong.'; return; }
  const { data, error } = await db.from('notes').select('id,secret').eq('locked', true);
  if (error) { message.textContent = error.message; return; }
  const salt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const newKey = await deriveKey(newPin, salt);
  let secrets;
  try {
    secrets = await Promise.all(data.map(async (n) => ({ id: n.id, secret: await seal(newKey, await unseal(oldKey, n.secret)) })));
  } catch { message.textContent = 'A locked note could not be read, so nothing was changed.'; return; }
  const verifier = await seal(newKey, 'ok');
  const result = await db.rpc('change_vault', { new_salt: salt, new_verifier: verifier, new_secrets: secrets });
  if (result.error) { message.textContent = result.error.message; return; }
  vault = { user_id: currentUser, salt, verifier };
  vaultKey = newKey;
  touchVault();
  await loadNotes();
  resetSettingsForms();
  showToast('PIN changed');
});

/* ===== Assigning tasks in shared lists ===== */
const memberIds = () => peopleRows.map((p) => p.user_id);

function updateAssignUI(reset = false) {
  $('.js-assign-option').hidden = !currentList;
  const checked = reset ? [] : [...assignPeople.querySelectorAll('input:checked')].map((i) => i.value);
  assignPeople.innerHTML = peopleRows.map((p) =>
    `<label class="check-row"><input type="checkbox" value="${p.user_id}" ${checked.includes(p.user_id) ? 'checked' : ''}> ${escapeHTML(p.username)}${p.user_id === currentUser ? ' (you)' : ''}</label>`).join('');
  if (reset) assignMode.value = 'anyone';
  assignPeople.hidden = assignMode.value !== 'some';
}

function readAssignees() {
  if (!currentList) return [];
  if (assignMode.value === 'everyone') return memberIds();
  if (assignMode.value === 'some') return [...assignPeople.querySelectorAll('input:checked')].map((i) => i.value);
  return [];
}

function fillAssign(task) {
  updateAssignUI(true);
  const list = task.assignees || [];
  const all = memberIds();
  if (!list.length) assignMode.value = 'anyone';
  else if (all.length && all.every((id) => list.includes(id))) assignMode.value = 'everyone';
  else {
    assignMode.value = 'some';
    assignPeople.querySelectorAll('input').forEach((box) => { box.checked = list.includes(box.value); });
  }
  assignPeople.hidden = assignMode.value !== 'some';
}
assignMode.addEventListener('change', () => { assignPeople.hidden = assignMode.value !== 'some'; markChanges(); });

// The tick shows YOUR part when a task is assigned, otherwise the task itself
function myTick(t) {
  return t.assignees?.length ? (t.doneBy || []).includes(currentUser) : t.done;
}

function assignTag(t) {
  if (!t.assignees?.length) return '';
  const done = (id) => (t.doneBy || []).includes(id);
  const names = t.assignees.map((id) => (id === currentUser ? 'you' : people[id] || 'someone') + (done(id) ? ' ✓' : ''));
  const everyone = peopleRows.length > 1 && peopleRows.every((p) => t.assignees.includes(p.user_id));
  const label = everyone
    ? `Everyone ${t.assignees.filter(done).length}/${t.assignees.length}`
    : names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
  return `<span class="tag assigned" title="${escapeHTML(names.join(', '))}">👥 ${escapeHTML(label)}</span>`;
}

function toggleAssigned(task) {
  if (!task.assignees.includes(currentUser)) {
    showToast('Assigned to ' + task.assignees.map((id) => people[id] || 'someone').join(', ') + '. Only they can tick it.');
    return;
  }
  const mine = (task.doneBy || []).includes(currentUser);
  task.doneBy = mine ? task.doneBy.filter((id) => id !== currentUser) : [...(task.doneBy || []), currentUser];
  const active = task.assignees.filter((id) => people[id]);        // people still in the list
  if (active.length) {
    task.done = active.every((id) => task.doneBy.includes(id));
    task.completedAt = task.done ? new Date().toISOString() : null;
  }
  queueOp({ type: 'toggle', id: task.id });
  rememberTasks();
  syncSoon();
  if (task.done && task.repeatEvery) addNextRepeat(task);
}
