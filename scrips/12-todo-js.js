// ===== TOP OF FILE =====

// [1] Replaces your old `const todoList = [{ name: 'Read A Book', ... }];`
const todoList = JSON.parse(localStorage.getItem('todoList')) || [];
let currentFilter = 'all';

// [1] New function, put it right under the variables
function saveTodos() {
  localStorage.setItem('todoList', JSON.stringify(todoList));
}

// [2] New function, anywhere above renderTodoList()
function escapeHTML(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

renderTodoList();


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