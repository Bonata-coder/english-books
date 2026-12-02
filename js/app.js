// Головний файл: кнопки, завантаження PDF, експорт/імпорт, запуск
(function (App) {
  const state = App.state;
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  const $ = (id) => document.getElementById(id);

  // ---------- Анотації поточної сторінки ----------

  App.loadAnnotations = async function () {
    const key = App.annKey();
    let saved = null;
    try { saved = await App.storage.get('annotations', key); } catch (_) {}
    // Користувач уже перегорнув далі — ці дані застаріли, не підставляємо їх
    if (key !== App.annKey()) return false;
    state.pageData = {
      strokes: saved && Array.isArray(saved.strokes) ? saved.strokes : [],
      notes: saved && Array.isArray(saved.notes) ? saved.notes : []
    };
    state.pageDataKey = key;
    state.history = [];
    App.translate.close();
    App.notes.render();
    return true;
  };

  App.saveAnnotations = async function () {
    if (!state.pageDataKey) return;
    try {
      await App.storage.put('annotations', state.pageDataKey, state.pageData);
    } catch (err) {
      console.error('Не вдалося зберегти нотатки', err);
    }
  };

  // ---------- Навігація ----------

  App.goToPage = async function (n) {
    const page = App.clamp(parseInt(n, 10) || 1, 1, App.maxPage());
    state.pages[state.currentBook] = page;
    App.saveSettings();
    $('page-input').value = String(page);
    if (!(await App.loadAnnotations())) return;
    await App.viewer.render(state.fitMode ? { fit: true } : {});
    $('viewer-scroll').scrollTop = 0;
  };

  App.switchBook = switchBook;
  async function switchBook(book) {
    state.currentBook = book;
    App.saveSettings();
    $('book-select').value = book;
    $('offset-input').value = String(App.currentOffset());
    await App.toc.loadOutline(book);
    App.toc.render();
    await App.loadAnnotations();
    await App.viewer.render({ fit: true });
  }

  // ---------- Інструменти ----------

  App.selectTool = function (tool) {
    state.tool = tool;
    document.querySelectorAll('.tool-btn').forEach((btn) => {
      const isActive = btn.dataset.tool === tool;
      btn.className = isActive
        ? 'tool-btn px-2.5 py-1.5 rounded-lg btn-active text-xs font-semibold'
        : 'tool-btn px-2.5 py-1.5 rounded-lg btn-soft text-xs font-semibold';
    });
    // «Навігація»: полотно не перехоплює дотики, будь-що (і Pencil теж) гортає сторінку
    $('ink-canvas').style.pointerEvents = tool === 'pan' ? 'none' : 'auto';
  };

  function updatePencilButton() {
    const btn = $('btn-pencil-only');
    btn.textContent = state.pencilOnly ? 'Лише Pencil' : 'Pencil + Палець';
    btn.className = state.pencilOnly
      ? 'px-2.5 py-1.5 rounded-lg btn-pencil-on text-xs font-semibold shrink-0'
      : 'px-2.5 py-1.5 rounded-lg btn-pencil-off text-xs font-semibold shrink-0';
  }

  function updateTranslateButton() {
    const btn = $('btn-translate');
    btn.textContent = state.translateOn ? 'Переклад ✓' : 'Переклад';
    btn.title = state.translateOn
      ? 'Переклад увімкнено: виділіть слово маркером'
      : 'Переклад вимкнено';
    btn.className = state.translateOn
      ? 'px-2.5 py-1.5 rounded-lg btn-lilac-grad text-xs font-semibold shrink-0'
      : 'px-2.5 py-1.5 rounded-lg btn-soft text-xs font-semibold shrink-0';
  }

  // ---------- PDF-файли ----------

  function updateLibraryStatus() {
    const text = (doc) => (doc ? `Збережено (${doc.numPages} стор.)` : 'Не завантажено');
    $('status-vocab').textContent = text(state.pdfDocs.vocab);
    $('status-oxford').textContent = text(state.pdfDocs.oxford);
    $('del-vocab').classList.toggle('hidden', !state.pdfDocs.vocab);
    $('del-oxford').classList.toggle('hidden', !state.pdfDocs.oxford);
  }

  // Видалити PDF з пам'яті браузера, щоб завантажити інший файл. Записи й словник залишаються.
  async function deletePdf(book) {
    const title = App.BOOKS[book].title;
    if (!confirm(`Видалити PDF «${title}» з пам'яті браузера?\n\nВаші записи, нотатки і словник залишаться. Після цього можна завантажити файл заново.`)) return;
    try {
      await App.storage.del('pdfs', book);
    } catch (err) {
      alert(`Не вдалося видалити: ${err && err.message ? err.message : err}`);
      return;
    }
    const doc = state.pdfDocs[book];
    state.pdfDocs[book] = null;
    state.outlines[book] = null;
    App.translate.resetCache(book);
    if (doc) { try { doc.destroy(); } catch (_) {} }
    updateLibraryStatus();
    if (state.currentBook === book) {
      App.translate.close();
      App.toc.render();
      await App.viewer.render();
    }
  }

  function openPdf(buf) {
    // pdf.js «забирає» буфер собі, тому передаємо копію
    return pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
  }

  async function handlePdfFile(book, file) {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const doc = await openPdf(buf);
      const oldDoc = state.pdfDocs[book];
      state.pdfDocs[book] = doc;
      state.outlines[book] = null;
      App.translate.resetCache(book);
      if (oldDoc) { try { oldDoc.destroy(); } catch (_) {} }
      try {
        await App.storage.put('pdfs', book, buf);
      } catch (err) {
        alert('PDF відкрито, але не вдалося зберегти його в пам\'яті браузера (можливо, бракує місця). Після перезапуску його доведеться обрати знову.');
      }
      await App.toc.loadOutline(book);
      updateLibraryStatus();
      closeModal();
      if (state.currentBook === book) {
        App.toc.render();
        await App.loadAnnotations();
        await App.viewer.render({ fit: true });
      } else {
        await switchBook(book);
      }
    } catch (err) {
      alert(`Не вдалося відкрити PDF: ${err && err.message ? err.message : err}`);
    }
  }

  // ---------- Модальне вікно ----------

  function openModal() {
    updateLibraryStatus();
    $('library-modal').classList.remove('hidden');
    $('library-modal').classList.add('flex');
  }

  function closeModal() {
    $('library-modal').classList.add('hidden');
    $('library-modal').classList.remove('flex');
  }

  // ---------- Експорт / імпорт ----------

  async function exportNotes() {
    const dump = await App.storage.getAll('annotations');
    dump.__dictionary__ = await App.dictionary.getWords();
    const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `study-annotations-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importNotes(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('неправильний формат');
      let count = 0;
      for (const [k, v] of Object.entries(data)) {
        if (!/^(vocab|oxford):p:\d+$/.test(k) || !v || typeof v !== 'object') continue;
        await App.storage.put('annotations', k, {
          strokes: Array.isArray(v.strokes) ? v.strokes : [],
          notes: Array.isArray(v.notes) ? v.notes : []
        });
        count++;
      }
      const words = Array.isArray(data.__dictionary__) ? await App.dictionary.importWords(data.__dictionary__) : 0;
      await App.loadAnnotations();
      App.ink.redraw();
      if (App.dictionary.isOpen()) App.dictionary.render();
      alert(`Імпортовано сторінок із записами: ${count}\nСлів у словник: ${words}`);
    } catch (err) {
      alert(`Не вдалося імпортувати файл: ${err.message}`);
    }
  }

  // ---------- Події ----------

  function bindUI() {
    $('book-select').addEventListener('change', (e) => switchBook(e.target.value));
    $('btn-prev').addEventListener('click', () => App.goToPage(App.currentPage() - 1));
    $('btn-next').addEventListener('click', () => App.goToPage(App.currentPage() + 1));
    $('page-input').addEventListener('change', (e) => App.goToPage(e.target.value));

    document.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => App.selectTool(btn.dataset.tool));
    });

    $('color-picker').addEventListener('input', (e) => {
      state.penColor = e.target.value;
      App.saveSettings();
    });

    $('btn-pencil-only').addEventListener('click', () => {
      state.pencilOnly = !state.pencilOnly;
      updatePencilButton();
      App.saveSettings();
    });

    $('btn-translate').addEventListener('click', () => {
      state.translateOn = !state.translateOn;
      if (!state.translateOn) App.translate.close();
      updateTranslateButton();
      App.saveSettings();
    });

    $('btn-clear-page').addEventListener('click', () => {
      const count = state.pageData.strokes.length;
      if (!count) {
        alert('На цій сторінці немає записів пером чи маркером.\nЯкщо ви бачите тут напис, він є частиною самого PDF-файлу, і застосунок не може його стерти.');
        return;
      }
      if (!confirm(`Стерти всі записи пером і маркером на цій сторінці (${count})?\nНотатки залишаться. Повернути можна кнопкою ↶.`)) return;
      App.ink.clearPage();
      App.saveAnnotations();
    });

    $('btn-undo').addEventListener('click', () => {
      if (App.ink.undo()) App.saveAnnotations();
    });

    $('btn-fit').addEventListener('click', () => App.viewer.render({ fit: true }));
    $('btn-zoom-in').addEventListener('click', () => App.viewer.zoomBy(App.ZOOM.step));
    $('btn-zoom-out').addEventListener('click', () => App.viewer.zoomBy(-App.ZOOM.step));

    // Зміст і Словник — по черзі, щоб сторінці лишалося місце
    $('btn-toc').addEventListener('click', () => { App.dictionary.close(); App.toc.toggle(); });
    $('btn-dict').addEventListener('click', () => { App.toc.close(); App.dictionary.toggle(); });
    $('del-vocab').addEventListener('click', () => deletePdf('vocab'));
    $('del-oxford').addEventListener('click', () => deletePdf('oxford'));
    $('btn-close-toc').addEventListener('click', () => App.toc.close());
    $('toc-search').addEventListener('input', () => App.toc.render());

    $('offset-input').addEventListener('change', (e) => {
      state.offsets[state.currentBook] = parseInt(e.target.value, 10) || 0;
      App.saveSettings();
      App.toc.render();
      App.goToPage(App.currentPage());
    });

    $('btn-library').addEventListener('click', openModal);
    $('btn-close-modal').addEventListener('click', closeModal);
    $('upload-vocab').addEventListener('change', (e) => handlePdfFile('vocab', e.target.files[0]));
    $('upload-oxford').addEventListener('change', (e) => handlePdfFile('oxford', e.target.files[0]));
    document.querySelectorAll('.modal-upload').forEach((inp) => {
      inp.addEventListener('change', (e) => handlePdfFile(inp.dataset.book, e.target.files[0]));
    });

    $('btn-export-json').addEventListener('click', exportNotes);
    $('import-json').addEventListener('change', (e) => {
      importNotes(e.target.files[0]);
      e.target.value = '';
    });

    // Поворот iPad, Split View, зміна розміру вікна
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        // Не перемальовуємо, коли відкрита клавіатура (друкуємо нотатку)
        const a = document.activeElement;
        if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT')) return;
        App.viewer.render(state.fitMode ? { fit: true } : {});
      }, 200);
    });

    // Стрілки на клавіатурі гортають сторінки
    document.addEventListener('keydown', (e) => {
      const a = document.activeElement;
      if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT' || a.tagName === 'SELECT')) return;
      if (e.key === 'ArrowLeft') App.goToPage(App.currentPage() - 1);
      if (e.key === 'ArrowRight') App.goToPage(App.currentPage() + 1);
    });
  }

  // ---------- Запуск ----------

  async function init() {
    App.viewer.init();
    App.ink.init();
    App.notes.init();
    App.gestures.init();
    App.toc.init();
    App.dictionary.init();
    bindUI();

    $('book-select').value = state.currentBook;
    $('offset-input').value = String(App.currentOffset());
    $('color-picker').value = state.penColor;
    updatePencilButton();
    updateTranslateButton();
    App.selectTool('pen');

    const status = $('storage-status');
    try {
      await App.storage.open();
      const persisted = await App.storage.requestPersist();
      for (const key of Object.keys(App.BOOKS)) {
        const buf = await App.storage.get('pdfs', key);
        if (!buf) continue;
        try { state.pdfDocs[key] = await openPdf(buf); } catch (_) {}
      }
      status.textContent = persisted
        ? 'Локальне сховище готове.'
        : 'Локальне сховище готове. Порада: додайте сайт на «Екран Додому» і час від часу робіть експорт нотаток.';
    } catch (_) {
      status.textContent = 'Увага: локальне сховище недоступне у поточному режимі браузера.';
    }

    updateLibraryStatus();
    await App.toc.loadOutline(state.currentBook);
    App.toc.render();
    // Повертаємося на сторінку, де зупинилися минулого разу
    state.pages[state.currentBook] = App.clamp(App.currentPage(), 1, App.maxPage());
    await App.loadAnnotations();
    await App.viewer.render({ fit: true });
  }

  init();
})(window.App);
