const todoList = [{
  name: 'Read A Book',
  dueDate: '2026-12-30'
}];
let currentFilter = 'all';
renderTodoList();

function renderTodoList() {
  let todoListHTML = '';

    const today = new Date().toLocaleDateString('en-CA');

    const filteredTodoList = todoList
    .map((todoObject, index) => ({...todoObject, index}))
    .filter((todoObject) => {

      if (currentFilter === 'today') {
        return todoObject.dueDate === today;
      }

      if (currentFilter === 'upcoming') {
        return todoObject.dueDate > today;
      }

      return true;

  });

  filteredTodoList.forEach((todoObject) => {
    const name = todoObject.name;
    const dueDate = todoObject.dueDate;

    const html =
      `<div>
        ${name}
      </div>
      <div>${dueDate}</div>
      <button onclick="
       todoList.splice(${todoObject.index}, 1);
        renderTodoList();
      " class="delete-button">Delete</button>`;

    todoListHTML += html;
  });

  document.querySelector('.js-todo-list').innerHTML = todoListHTML;
}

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

  todoList.push({
    name: name,
    dueDate: dueDate
  });

  console.log(todoList);

  inputElement.value = '';
  renderTodoList();
}

/* Theme switch */
const themeButton = document.querySelector('.js-theme-button');
const themeIcon = document.querySelector('.js-theme-icon');

themeButton.addEventListener('click', () => {
  const isNightTheme = document.body.classList.contains('night-theme');

  if (isNightTheme) {
    document.body.classList.replace('night-theme', 'day-theme');
    themeIcon.textContent = '☾';
    themeButton.setAttribute('aria-label', 'Switch to night theme');
  } else {
    document.body.classList.replace('day-theme', 'night-theme');
    themeIcon.textContent = '☼';
    themeButton.setAttribute('aria-label', 'Switch to day theme');
  }
});

/* Live Clock and Date */

function updateDateTime() {
  const now = new Date();

  const clockElement = document.querySelector('.js-clock');
  const dateElement = document.querySelector('.js-date');

  clockElement.innerHTML = now.toLocaleTimeString('en-GB');

  dateElement.innerHTML = now.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
}

updateDateTime();

setInterval(updateDateTime, 1000);

/* Sidebar Filters */

document.querySelectorAll('.js-filter-button')
.forEach((button) => {

  button.addEventListener('click', () => {

    currentFilter = button.dataset.filter;

    document.querySelectorAll('.js-filter-button')
      .forEach((btn) => {
        btn.classList.remove('active');
      });

    button.classList.add('active');

    renderTodoList();

  });

});