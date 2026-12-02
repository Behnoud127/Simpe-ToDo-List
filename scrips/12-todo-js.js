// ===== TOP OF FILE =====

// [1] Replaces your old `const todoList = [{ name: 'Read A Book', ... }];`
let todoList = [];            // now loaded per user after login
let currentFilter = 'all';
let currentUser = null;

function saveTodos() {
  if (!currentUser) return;
  localStorage.setItem('todoList:' + currentUser, JSON.stringify(todoList));
}

// [2] New function, anywhere above renderTodoList()
function escapeHTML(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}




// ===== renderTodoList() =====
function renderTodoList() {
  let todoListHTML = '';
  const today = new Date().toLocaleDateString('en-CA');

  const filteredTodoList = todoList
    .map((todoObject, index) => ({...todoObject, index}))
   .filter((todoObject) => {
      // Completed view: only finished tasks
      if (currentFilter === 'completed') {
        return todoObject.done;
      }

      // Every other view: hide finished tasks
      if (todoObject.done) {
        return false;
      }

      if (currentFilter === 'today') {
        return todoObject.dueDate === today;
      }

      if (currentFilter === 'upcoming') {
        return todoObject.dueDate > today;
      }

      return true;
    });

  // [9] Sort: goes AFTER the filter, BEFORE the forEach
  filteredTodoList.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  filteredTodoList.forEach((todoObject) => {
    const name = escapeHTML(todoObject.name);          // [2] wrap the name
    const dueDate = todoObject.dueDate;

    // [7] overdue check, inside the forEach
    const isOverdue = todoObject.dueDate < today && !todoObject.done;

    // [6] + [7] the template now has checkbox, done class, overdue class
   const html =
    `<div class="todo-item">
      <label class="task-label ${todoObject.done ? 'done' : ''}">
        <input type="checkbox" class="task-checkbox"
          ${todoObject.done ? 'checked' : ''}
          onchange="toggleDone(${todoObject.index})">
        <span class="custom-check"></span>
        <span class="task-name">${name}</span>
      </label>
      <div class="todo-date ${isOverdue ? 'overdue' : ''}">${dueDate}</div>
      <button onclick="
        todoList.splice(${todoObject.index}, 1);
        saveTodos();
        renderTodoList();
      " class="delete-button">Delete</button>
    </div>`;

    todoListHTML += html;
  });

  // [8] Empty message: goes AFTER the forEach, BEFORE the innerHTML line
  if (filteredTodoList.length === 0) {
    todoListHTML = '<p class="empty-message">Nothing here yet 🎉</p>';
  }

  document.querySelector('.js-todo-list').innerHTML = todoListHTML;
}


// ===== NEW: toggleDone() [6], put it right after renderTodoList() =====
function toggleDone(index) {
  todoList[index].done = !todoList[index].done;
  saveTodos();
  renderTodoList();
}


// ===== addTodo() =====
function addTodo() {
  const inputElement = document.querySelector('.js-input');
  const name = inputElement.value;

  const dateInputElement = document.querySelector('.js-due-date-input');
  const dueDate = dateInputElement.value;

  if (name.trim() === '') {
    alert('Todo Name field is necessary.');
    return;
  }

  if (dueDate === '') {
    alert('Due Date field is necessary.');
    return;
  }

  // [6] added done: false
  todoList.push({
    name: name,
    dueDate: dueDate,
    done: false
  });

  saveTodos();            // [1] new line here (you can also delete console.log)

  inputElement.value = '';
  renderTodoList();
}

// [4] New: Enter key, put it right after addTodo()
document.querySelector('.js-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    addTodo();
  }
});


// ===== Theme switch =====
const themeButton = document.querySelector('.js-theme-button');
const themeIcon = document.querySelector('.js-theme-icon');

// [10] New helper, put it above the click handler
function applyTheme(theme) {
  const isDay = theme === 'day-theme';
  document.body.classList.remove('night-theme', 'day-theme');
  document.body.classList.add(theme);
  themeIcon.textContent = isDay ? '☾' : '☼';
  themeButton.setAttribute('aria-label', isDay ? 'Switch to night theme' : 'Switch to day theme');
}

// [10] Load saved theme on page start
applyTheme(localStorage.getItem('theme') || 'night-theme');

// [10] Your click handler becomes this (replaces the old one)
themeButton.addEventListener('click', () => {
  const newTheme = document.body.classList.contains('night-theme') ? 'day-theme' : 'night-theme';
  applyTheme(newTheme);
  localStorage.setItem('theme', newTheme);
});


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

/* ===== Accounts ===== */

const authOverlay = document.querySelector('.js-auth-overlay');
const authTitle = document.querySelector('.js-auth-title');
const authUsername = document.querySelector('.js-auth-username');
const authPassword = document.querySelector('.js-auth-password');
const authConfirm = document.querySelector('.js-auth-confirm');
const authError = document.querySelector('.js-auth-error');
const authSubmit = document.querySelector('.js-auth-submit');
const authSwitch = document.querySelector('.js-auth-switch');
const rememberBox = document.querySelector('.js-remember');
const userNameLabel = document.querySelector('.js-user-name');

let isSignUpMode = false;

function getUsers() {
  return JSON.parse(localStorage.getItem('users')) || {};
}

function bufferToHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

// Turns a password into a salted hash (PBKDF2). Same password + same salt = same hash.
async function hashPassword(password, saltHex) {
  const salt = saltHex
    ? Uint8Array.from(saltHex.match(/.{2}/g).map((h) => parseInt(h, 16)))
    : crypto.getRandomValues(new Uint8Array(16));

  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']
  );

  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    key, 256
  );

  return { salt: bufferToHex(salt), hash: bufferToHex(bits) };
}

async function signUp(username, password) {
  const users = getUsers();

  if (users[username]) {
    return 'That username is already taken.';
  }

  const { salt, hash } = await hashPassword(password);
  users[username] = { salt, hash };
  localStorage.setItem('users', JSON.stringify(users));
  return null; // null means success
}

async function logIn(username, password) {
  const user = getUsers()[username];

  if (!user) {
    return 'Wrong username or password.';
  }

  const { hash } = await hashPassword(password, user.salt);

  if (hash !== user.hash) {
    return 'Wrong username or password.';
  }

  return null;
}

/* ===== Session ===== */

function showApp(username) {
  currentUser = username;
  todoList = JSON.parse(localStorage.getItem('todoList:' + username)) || [];
  userNameLabel.textContent = username;
  authOverlay.hidden = true;
  renderTodoList();
}

function startSession(username, remember) {
  localStorage.removeItem('currentUser');
  sessionStorage.removeItem('currentUser');

  // Remember me → survives closing the browser. Otherwise → ends with the tab.
  (remember ? localStorage : sessionStorage).setItem('currentUser', username);

  showApp(username);
}

function logOut() {
  closeSettings();            // new line
  localStorage.removeItem('currentUser');
  sessionStorage.removeItem('currentUser');
  currentUser = null;
  todoList = [];
  authPassword.value = '';
  authConfirm.value = '';
  authError.textContent = '';
  authOverlay.hidden = false;
}

/* ===== Panel behaviour ===== */

function setAuthMode(signUp) {
  isSignUpMode = signUp;
  authTitle.textContent = signUp ? 'Create account' : 'Log in';
  authSubmit.textContent = signUp ? 'Create account' : 'Log in';
  authSwitch.textContent = signUp ? 'Already have an account? Log in' : 'No account? Create one';
  authConfirm.hidden = !signUp;
  authPassword.autocomplete = signUp ? 'new-password' : 'current-password';
  authError.textContent = '';
}

async function handleAuthSubmit() {
  const username = authUsername.value.trim().toLowerCase();
  const password = authPassword.value;

  if (username.length < 3) {
    authError.textContent = 'Username must be at least 3 characters.';
    return;
  }

  if (password.length < 6) {
    authError.textContent = 'Password must be at least 6 characters.';
    return;
  }

  if (!window.crypto || !crypto.subtle) {
    authError.textContent = 'Needs https or localhost (try VS Code Live Server).';
    return;
  }

  let error;

  if (isSignUpMode) {
    if (password !== authConfirm.value) {
      authError.textContent = 'Passwords do not match.';
      return;
    }
    error = await signUp(username, password);
  } else {
    error = await logIn(username, password);
  }

  if (error) {
    authError.textContent = error;
    return;
  }

  startSession(username, rememberBox.checked);
}

authSubmit.addEventListener('click', handleAuthSubmit);
authSwitch.addEventListener('click', () => setAuthMode(!isSignUpMode));
document.querySelector('.js-logout-button').addEventListener('click', logOut);

[authUsername, authPassword, authConfirm].forEach((input) => {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      handleAuthSubmit();
    }
  });
});

/* ===== On page load: auto-login if remembered ===== */

const savedUser =
  localStorage.getItem('currentUser') || sessionStorage.getItem('currentUser');

if (savedUser && getUsers()[savedUser]) {
  showApp(savedUser);
}


/* ===== Settings panel ===== */

const settingsButton = document.querySelector('.js-settings-button');
const settingsPanel = document.querySelector('.js-settings-panel');

function openSettings() {
  settingsPanel.hidden = false;
  settingsButton.setAttribute('aria-expanded', 'true');
}

function closeSettings() {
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

  const clickedInsidePanel = settingsPanel.contains(event.target);
  const clickedGear = settingsButton.contains(event.target);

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