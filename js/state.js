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

  const state = {
    books: [],                       // [{id, title, hasPdf, numPages, addedAt}] — заповнює app.js зі сховища
    currentBook: saved.currentBook || 'vocab',
    pages: Object.assign({}, saved.pages),
    offsets: Object.assign({}, saved.offsets),
    penColor: saved.penColor || '#1d4ed8',
    pencilOnly: saved.pencilOnly !== false,
    translateOn: saved.translateOn !== false,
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
        pencilOnly: state.pencilOnly,
        translateOn: state.translateOn
      }));
    } catch (_) { /* приватний режим — просто не зберігаємо */ }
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
