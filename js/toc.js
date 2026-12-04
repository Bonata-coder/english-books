// Зміст: спершу вбудований зміст (закладки) з PDF, інакше — орієнтовний з config.js
(function (App) {
  const state = App.state;
  let drawer, list, search, note;

  function init() {
    drawer = document.getElementById('toc-drawer');
    list = document.getElementById('toc-list');
    search = document.getElementById('toc-search');
    note = document.getElementById('toc-note');
  }

  async function resolvePage(doc, dest) {
    if (typeof dest === 'string') dest = await doc.getDestination(dest);
    if (!Array.isArray(dest) || dest[0] == null) return null;
    const ref = dest[0];
    if (typeof ref === 'object') return (await doc.getPageIndex(ref)) + 1;
    if (Number.isInteger(ref)) return ref + 1;
    return null;
  }

  async function loadOutline(book) {
    const doc = state.pdfDocs[book];
    if (!doc || state.outlines[book]) return;
    const items = [];
    try {
      const outline = await doc.getOutline();
      const walk = async (nodes, depth) => {
        for (const n of nodes || []) {
          let pdfPage = null;
          try { pdfPage = await resolvePage(doc, n.dest); } catch (_) {}
          if (pdfPage) items.push({ label: (n.title || '').trim() || '—', pdfPage, depth });
          if (depth < 2) await walk(n.items, depth + 1);
        }
      };
      await walk(outline, 0);
    } catch (_) { /* у PDF немає змісту */ }
    state.outlines[book] = items;
  }

  function currentItems() {
    const outline = state.outlines[state.currentBook];
    const offset = App.currentOffset();
    if (outline && outline.length) {
      return {
        approx: false,
        items: outline.map((i) => ({ label: i.label, page: i.pdfPage - offset, depth: i.depth }))
      };
    }
    const fallback = App.FALLBACK_TOC[state.currentBook];
    if (!fallback) return { approx: false, items: [] };
    return { approx: true, items: fallback.map((i) => ({ ...i, depth: 0 })) };
  }

  function render() {
    const q = search.value.trim().toLowerCase();
    const { approx, items } = currentItems();

    note.classList.toggle('hidden', !approx);
    note.textContent = approx
      ? 'У цьому PDF немає вбудованого змісту, тому номери сторінок орієнтовні.'
      : '';

    list.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'dict-empty';
      empty.textContent = App.currentDoc()
        ? 'У цьому PDF немає вбудованого змісту. Переходьте за номером сторінки вгорі.'
        : 'Спершу завантажте PDF цієї книги.';
      list.appendChild(empty);
      return;
    }
    items
      .filter((item) => !q || item.label.toLowerCase().includes(q) || String(item.page).includes(q))
      .forEach((item) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'toc-row w-full px-3 py-2 flex items-center justify-between text-left';
        row.style.paddingLeft = `${12 + item.depth * 14}px`;

        const label = document.createElement('span');
        label.className = 'truncate pr-2';
        label.textContent = item.label;

        const page = document.createElement('span');
        page.className = 'toc-page font-semibold shrink-0';
        page.textContent = `стор. ${item.page}`;

        row.append(label, page);
        row.addEventListener('click', () => App.goToPage(item.page));
        list.appendChild(row);
      });
  }

  function toggle() {
    drawer.classList.toggle('hidden');
    render();
  }

  function close() {
    drawer.classList.add('hidden');
  }

  App.toc = { init, loadOutline, render, toggle, close };
})(window.App);
