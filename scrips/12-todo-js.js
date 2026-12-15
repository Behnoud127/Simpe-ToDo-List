// ===== Data =====
let todoList = [];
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
const toRow = (t) => ({ id: t.id, user_id: currentUser, name: t.name, due_date: t.dueDate, due_time: t.dueTime || '', done: !!t.done, priority: Number(t.priority) || 0, category: t.category || '', repeat_every: t.repeatEvery || '' });
const fromRow = (r) => ({ id: r.id, name: r.name, dueDate: r.due_date, dueTime: r.due_time, done: r.done, priority: r.priority || 0, category: r.category || '', repeatEvery: r.repeat_every || '' });

let writeQueue = Promise.resolve(); // saves run one at a time, in order

function write(request) {
  writeQueue = writeQueue.then(async () => {
    const { error } = await request();
    if (error) showToast('Not saved: ' + error.message);
  });
}

function saveTask(task) {
  const row = toRow(task);
  write(() => db.from('tasks').upsert(row));
}

function removeTask(id) {
  write(() => db.from('tasks').delete().eq('id', id));
}

async function loadTodos() {
  const user = currentUser;
  await writeQueue;
  const { data, error } = await db.from('tasks').select('*');
  if (user !== currentUser) return;
  if (error) {
    showToast('Could not load your tasks: ' + error.message);
    return;
  }
  todoList = data.map(fromRow);
  renderTodoList();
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

  let shown = todoList.filter((t) => {
    if (isCalendar) return t.dueDate === selectedDate;
    if (currentFilter === 'completed') return t.done;
    if (t.done) return false;
    if (currentFilter === 'today') return t.dueDate === today;
    if (currentFilter === 'upcoming') return t.dueDate > today;
    return true;
  });
  if (!isCalendar && categoryFilter.value) shown = shown.filter((t) => t.category === categoryFilter.value);
  shown.sort((a, b) => a.done - b.done || dueMoment(a) - dueMoment(b));

  $('.js-todo-list').innerHTML = shown.map((t) => {
    const overdue = !t.done && dueMoment(t) < new Date();
    return `<article class="task-card panel ${overdue ? 'is-overdue' : ''}" data-id="${escapeHTML(t.id)}">
      <label class="task-label ${t.done ? 'done' : ''}">
        <input type="checkbox" class="task-checkbox" data-action="toggle" ${t.done ? 'checked' : ''}>
        <span class="custom-check"></span>
        <span class="task-name">${escapeHTML(t.name)}</span>
      </label>
      <div class="task-meta">
        <span>${formatDay(t.dueDate)}${t.dueTime ? ', ' + escapeHTML(t.dueTime) : ''}</span>
        ${t.repeatEvery ? `<span class="tag">↻ ${escapeHTML(t.repeatEvery)}</span>` : ''}
        ${t.category ? `<span class="tag">${escapeHTML(t.category)}</span>` : ''}
        ${t.priority ? `<span class="priority p${t.priority}">${PRIORITY_NAMES[t.priority]} priority</span>` : ''}
        <span class="badge">${t.done ? 'Done' : timeLeft(t)}</span>
      </div>
      <div class="task-actions">
        <button class="plain-button" data-action="edit">Edit</button>
        <button class="plain-button" data-action="delete">Delete</button>
      </div>
    </article>`;
  }).join('') || `<p class="empty-message">${isCalendar ? 'No tasks on this day.' : 'No tasks here. Add one above.'}</p>`;

  $('.js-calendar').hidden = !isCalendar;
  categoryFilter.hidden = isCalendar;
  $('.summary').hidden = isCalendar;
  $('.task-form').hidden = isCalendar;
  $('.js-list-title').textContent = isCalendar ? formatDay(selectedDate) : $('.js-filter-button.active').textContent;
  if (isCalendar) renderCalendar();
  renderSummary();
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

function renderCalendar() {
  const year = calMonth.getFullYear();
  const month = calMonth.getMonth();
  const weekStart = Number(prefs.weekStart ?? 1);
  const offset = (new Date(year, month, 1).getDay() - weekStart + 7) % 7;
  const days = new Date(year, month + 1, 0).getDate();

  $('.js-cal-title').textContent = calMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

  let html = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((_, i, all) => `<b>${all[(i + weekStart) % 7]}</b>`).join('');
  html += '<span></span>'.repeat(offset);

  for (let day = 1; day <= days; day++) {
    const key = dateKey(new Date(year, month, day));
    const tasks = todoList.filter((t) => t.dueDate === key).sort((a, b) => dueMoment(a) - dueMoment(b));
    const top = Math.max(0, ...tasks.filter((t) => !t.done).map((t) => t.priority || 0));
    const classes = ['cal-day', top && `top-${top}`, key === dateKey(new Date()) && 'is-today', key === selectedDate && 'is-selected'].filter(Boolean).join(' ');
    const chips = [...tasks].sort((a, b) => a.done - b.done || (b.priority || 0) - (a.priority || 0)).slice(0, 2)
      .map((t) => `<span class="chip p${t.priority || 0} ${t.done ? 'chip-done' : ''}">${escapeHTML((t.dueTime ? t.dueTime + ' ' : '') + t.name)}</span>`)
      .join('');
    const more = tasks.length > 2 ? `<small>+${tasks.length - 2} more</small>` : '';
    const count = tasks.length ? `<i>${tasks.length}</i>` : '';
    html += `<button class="${classes}" data-date="${key}" aria-label="${formatDay(key)}, ${tasks.length} tasks${top ? ', highest priority ' + PRIORITY_NAMES[top] : ''}">${day}${count}${chips}${more}</button>`;
  }
  html += `<div class="legend">${[1, 2, 3].map((p) => `<span class="priority p${p}">${PRIORITY_NAMES[p]}</span>`).join('')}</div>`;
  $('.js-cal-grid').innerHTML = html;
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

  const details = { name, dueDate: dateInput.value, dueTime: timeInput.value, priority: Number(priorityInput.value), category: categoryInput.value, repeatEvery: repeatInput.value };
  const existing = todoList.find((t) => t.id === editingId);
  const task = existing || { id: newId(), done: false };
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
    markChanges();
    setOptionsOpen(true);
    $('.js-add-button').textContent = 'Save task';
    $('.js-cancel-edit').hidden = false;
    nameInput.focus();
    return;
  }

  if (action === 'toggle') {
    task.done = !task.done;
    saveTask(task);
    if (task.done && task.repeatEvery) addNextRepeat(task);
  }
  if (action === 'delete') {
    deletedTask = task;
    todoList.splice(index, 1);
    removeTask(id);
    if (editingId === id) resetForm();
    showToast('Task deleted', true);
  }
  renderTodoList();
});

$('.js-undo').addEventListener('click', () => {
  if (!deletedTask) return;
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
  const next = { ...task, id, done: false, dueDate: nextRepeatDate(task.dueDate, task.repeatEvery) };
  todoList.push(next);
  saveTask(next);
  showToast('Next one added for ' + formatDay(next.dueDate));
}

// ===== Calendar buttons =====
$('.js-cal-grid').addEventListener('click', (event) => {
  const day = event.target.closest('[data-date]');
  if (!day) return;
  selectedDate = day.dataset.date;
  if (!editingId) dateInput.value = selectedDate;
  renderTodoList();
});

function moveMonth(step) {
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + step, 1);
  renderCalendar();
}
$('.js-cal-prev').addEventListener('click', () => moveMonth(-1));
$('.js-cal-next').addEventListener('click', () => moveMonth(1));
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

  clockElement.textContent = now.toLocaleTimeString('en-GB');

  dateElement.textContent = now.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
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
  prefs = { ...user.user_metadata.prefs };
  showPrefs();
  const username = user.user_metadata.username || user.email;
  $('.js-user-name').textContent = username;
  $('.js-auth-overlay').hidden = true;
  authPassword.value = authConfirm.value = '';
  resetForm();
  renderTodoList();
  await loadTodos();
  importOldTasks(username);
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
    priorityInput.value !== (prefs.priority || '0') || categoryInput.value !== (prefs.category || '') || repeatInput.value;
  $('.js-options-button').classList.toggle('has-changes', !!changed);
}

$('.js-options-button').addEventListener('click', () => setOptionsOpen(!$('.js-options').classList.contains('open')));
$('.js-options-done').addEventListener('click', () => setOptionsOpen(false));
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
}

[['.js-density', 'density'], ['.js-def-priority', 'priority'], ['.js-def-category', 'category'], ['.js-week-start', 'weekStart']].forEach(([selector, key]) => {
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
  todoList = todoList.filter((t) => !t.done);
  write(() => db.from('tasks').delete().eq('done', true));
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
