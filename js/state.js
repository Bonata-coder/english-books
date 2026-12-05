// Спільний стан застосунку + збереження налаштувань (остання сторінка, зсув, колір...)
(function (App) {
  const SETTINGS_KEY = 'studyWorkspace.settings.v1';

  function loadSettings() {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
    } catch (_) {
      return {};
    }
  }

  const saved = loadSettings();

  // Значення змінної з :root у css/styles.css
  function cssVar(name) {
    try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); } catch (_) { return ''; }
  }

  const state = {
    books: [],                       // [{id, title, hasPdf, numPages, addedAt}] — заповнює app.js зі сховища
    currentBook: saved.currentBook || 'vocab',
    pages: Object.assign({}, saved.pages),
    offsets: Object.assign({}, saved.offsets),
    penColor: saved.penColor || cssVar('--pen-default') || '#1d4ed8',
    penWidth: saved.penWidth || 2.5,
    hlWidth: saved.hlWidth || 16,
    pencilOnly: saved.pencilOnly !== false,
    translateOn: saved.translateOn !== false,
    tocAutoCollapsed: !!saved.tocAutoCollapsed,
    tool: 'pen',
    scale: 1,
    fitMode: true,
    pdfDocs: {},
    outlines: {},
    pageData: { strokes: [], notes: [] },
    pageDataKey: null,
    history: []
  };
  App.state = state;

  App.saveSettings = function () {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        currentBook: state.currentBook,
        pages: state.pages,
        offsets: state.offsets,
        penColor: state.penColor,
        penWidth: state.penWidth,
        hlWidth: state.hlWidth,
        pencilOnly: state.pencilOnly,
        translateOn: state.translateOn,
        tocAutoCollapsed: state.tocAutoCollapsed
      }));
    } catch (_) { /* приватний режим — просто не зберігаємо */ }
  };

  // Іконка зі спрайта в index.html: App.icon('pencil') → <svg class="ic"><use href="#i-pencil"/></svg>
  const SVG_NS = 'http://www.w3.org/2000/svg';
  App.icon = function (name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'ic');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.appendChild(use);
    return svg;
  };
  // Кнопка/елемент: іконка + (необов'язково) текст
  App.setIconText = function (node, name, text) {
    node.replaceChildren(App.icon(name));
    if (text) node.append(` ${text}`);
    return node;
  };

  App.clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  App.currentPage = () => state.pages[state.currentBook] || 1;
  App.currentOffset = () => state.offsets[state.currentBook] || 0;
  App.currentDoc = () => state.pdfDocs[state.currentBook];
  App.currentPdfPageNum = () => {
    const doc = App.currentDoc();
    const n = App.currentPage() + App.currentOffset();
    return doc ? App.clamp(n, 1, doc.numPages) : n;
  };
  App.annKey = () => (state.currentBook ? `${state.currentBook}:p:${App.currentPage()}` : null);

  App.getBook = (id) => state.books.find((b) => b.id === id) || null;
  App.bookTitle = (id) => {
    const b = App.getBook(id);
    return b ? b.title : 'Видалена книга';
  };

  // Перша сторінка: сторінки PDF перед «1» (обкладинка, зміст) мають номери 0, −1…
  App.minPage = () => Math.min(1, 1 - App.currentOffset());

  // Остання сторінка книги: беремо з реального PDF, якщо він завантажений
  App.maxPage = function () {
    const doc = App.currentDoc();
    if (!doc) {
      const b = App.getBook(state.currentBook);
      return Math.max(1, (b && (b.numPages || b.totalPages)) || 1);
    }
    return Math.max(1, doc.numPages - App.currentOffset());
  };
})(window.App);
