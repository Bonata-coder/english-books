// Стікери-нотатки на сторінці
(function (App) {
  const state = App.state;
  let layer;

  function init() {
    layer = document.getElementById('notes-layer');
  }

  function add(pt, text = '', opts = {}) {
    state.pageData.notes.push({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      x: Math.min(0.75, pt.x),
      y: Math.min(0.85, pt.y),
      text
    });
    render();
    App.saveAnnotations();
    if (opts.focus === false) return;
    const areas = layer.querySelectorAll('textarea');
    if (areas.length) areas[areas.length - 1].focus();
  }

  function render() {
    layer.innerHTML = '';
    for (const n of state.pageData.notes) {
      const box = document.createElement('div');
      box.className = 'sticky-note p-2 pointer-events-auto';
      box.style.left = `${n.x * 100}%`;
      box.style.top = `${n.y * 100}%`;
      // Дотики по нотатці не повинні прокручувати сторінку чи малювати
      box.addEventListener('pointerdown', (e) => e.stopPropagation());

      const header = document.createElement('div');
      header.className = 'flex justify-between items-center mb-1 text-[11px] note-title font-semibold';
      const title = document.createElement('span');
      title.textContent = 'Нотатка';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.textContent = '✕';
      delBtn.className = 'px-1.5 py-0.5 hover:text-red-700 font-bold';
      delBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.pageData.notes = state.pageData.notes.filter((item) => item.id !== n.id);
        render();
        App.saveAnnotations();
      });
      header.append(title, delBtn);

      const ta = document.createElement('textarea');
      ta.className = 'w-full bg-transparent resize-none focus:outline-none note-text text-xs';
      ta.rows = 3;
      ta.placeholder = 'Введіть текст...';
      ta.value = n.text || '';
      ta.addEventListener('input', () => {
        n.text = ta.value;
        App.saveAnnotations();
      });

      box.append(header, ta);
      layer.appendChild(box);
    }
  }

  App.notes = { init, add, render };
})(window.App);
