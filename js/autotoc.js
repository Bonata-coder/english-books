// Автоматичний зміст.
//  • «Сканувати книгу»: проходимо всі сторінки (текст PDF або розпізнавання скану) і для кожної
//    додаємо в зміст один рядок — першу вправу на сторінці, а якщо вправ немає — перший заголовок.
//  • «Зчитати надрукований зміст»: розпізнаємо сторінку «Зміст» книги, яку відкрив користувач.
//  • В обох випадках пробуємо визначити зсув: який номер надруковано на сторінках PDF.
(function (App) {
  const state = App.state;
  const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
  const LETTER = /[A-Za-zА-Яа-яЇїІіЄєҐґЁёЪъЫыЭэ]/;
  const CONTENTS_WORD = /^\s*(зміст|contents|содержание|table of contents)\b/i;
  const CHAPTER_RE = /^(unit|розділ|тема|lesson|урок|глава|chapter|module|модуль|частина|section|part)\s*\d+/i;

  let busy = false;
  let worker = null;

  function status(text) {
    App.toc.setStatus(text);
  }

  // ---------- Текстовий шар PDF ----------

  // Рядки сторінки: [{text, y (0..1, від верху), size}]. Широкі проміжки ділять рядок на колонки.
  async function textLines(doc, pdfPageNum) {
    const page = await doc.getPage(pdfPageNum);
    const vp = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items = [];
    for (const it of content.items) {
      if (!it.str || !it.str.trim()) continue;
      const tx = pdfjsLib.Util.transform(vp.transform, it.transform);
      const size = Math.hypot(tx[2], tx[3]);
      if (!size) continue;
      items.push({ str: it.str, x: tx[4], base: tx[5], size, w: (it.width || 0) * vp.scale });
    }
    items.sort((a, b) => a.base - b.base || a.x - b.x);

    const rows = [];
    for (const it of items) {
      let row = rows.find((r) => Math.abs(r.base - it.base) < Math.max(r.size, it.size) * 0.5);
      if (!row) { row = { base: it.base, size: it.size, items: [] }; rows.push(row); }
      row.items.push(it);
      row.size = Math.max(row.size, it.size);
    }

    const out = [];
    for (const row of rows.sort((a, b) => a.base - b.base)) {
      row.items.sort((a, b) => a.x - b.x);
      let seg = null;
      for (const it of row.items) {
        const gap = seg ? it.x - seg.end : 0;
        if (!seg || gap > row.size * 2.5) {
          if (seg) out.push(seg);
          seg = { text: '', end: it.x, y: row.base / vp.height, size: row.size };
        }
        if (seg.text && gap > row.size * 0.15 && !/\s$/.test(seg.text) && !/^\s/.test(it.str)) seg.text += ' ';
        seg.text += it.str;
        seg.end = it.x + it.w;
      }
      if (seg) out.push(seg);
    }
    return out.map((l) => ({ text: l.text.replace(/\s+/g, ' ').trim(), y: l.y, size: l.size }));
  }

  // ---------- Розпізнавання (OCR) ----------

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Не вдалося завантажити модуль розпізнавання тексту. Перевірте інтернет.'));
      document.head.appendChild(s);
    });
  }

  async function getWorker() {
    if (worker) return worker;
    if (!window.Tesseract) await loadScript(TESS_URL);
    status('Готую розпізнавання тексту… Перший раз завантажуються мовні дані (кілька МБ), далі буде швидше.');
    // Якщо мовні дані не завантажились (немає інтернету) — не чекаємо вічно
    let fail;
    const failed = new Promise((_, reject) => { fail = reject; });
    const timer = setTimeout(() => fail(new Error('Розпізнавання не запустилося за 2 хвилини. Перевірте інтернет і спробуйте ще раз.')), 120000);
    try {
      worker = await Promise.race([
        window.Tesseract.createWorker(['ukr', 'eng'], 1, {
          logger: (m) => {
            if (m.status === 'recognizing text' && ocrLabel) status(`${ocrLabel} ${Math.round(m.progress * 100)}%`);
          },
          errorHandler: () => fail(new Error('Не вдалося завантажити мовні дані для розпізнавання. Перевірте інтернет.'))
        }),
        failed
      ]);
    } finally {
      clearTimeout(timer);
    }
    status('');
    return worker;
  }
  let ocrLabel = '';

  async function freeWorker() {
    if (!worker) return;
    try { await worker.terminate(); } catch (_) {}
    worker = null;
  }

  async function renderCanvas(doc, pdfPageNum, width) {
    const page = await doc.getPage(pdfPageNum);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: width / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return canvas;
  }

  // Крапки-заповнювачі («Назва ……… 25») OCR читає як широке «слово» зі сміття — відрізаємо його за шириною
  function isLeader(word, pxPerChar) {
    const t = word.text || '';
    if (/\.{2,}|…|_{2,}|—|·{2,}/.test(t)) return true;
    const width = word.bbox.x1 - word.bbox.x0;
    return t.length > 0 && width / t.length > pxPerChar * 2.2;
  }

  function cleanLabel(t) {
    return t.replace(/\s+/g, ' ').replace(/(\.{2,}|…|_{2,}).*$/, '').replace(/[\s.·•…_\-:]+$/, '').replace(/^[\s•·*\-–]+/, '').trim();
  }

  function tidyLabel(label) {
    // «ІМЕННИК» → «Іменник», «займенник» → «Займенник»
    label = label.charAt(0).toUpperCase() + label.slice(1);
    return label.split(' ').map((w) => (w.length > 3 && w === w.toUpperCase() && LETTER.test(w)
      ? w[0] + w.slice(1).toLowerCase() : w)).join(' ');
  }

  // Розпізнати сторінку змісту: назви + номери (номери перечитуємо окремо в режимі «лише цифри»)
  async function ocrEntries(doc, pdfPageNum, label, maxPage) {
    const w = await getWorker();
    const canvas = await renderCanvas(doc, pdfPageNum, 2000);
    const W = canvas.width;
    await w.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' });
    ocrLabel = label;
    const { data } = await w.recognize(canvas);
    ocrLabel = '';

    const rows = [];
    for (const line of data.lines || []) {
      const words = (line.words || []).filter((x) => (x.text || '').trim());
      if (words.length < 2) continue;
      const last = words[words.length - 1];
      if (last.bbox.x0 < W * 0.55) continue; // номер сторінки стоїть праворуч
      const first = words[0];
      const pxPerChar = (first.bbox.x1 - first.bbox.x0) / Math.max(1, first.text.length);
      const labelWords = [];
      for (const x of words.slice(0, -1)) {
        if (isLeader(x, pxPerChar)) break;
        labelWords.push(x);
      }
      const text = cleanLabel(labelWords.map((x) => x.text).join(' '));
      if (!LETTER.test(text) || text.length < 2 || (CONTENTS_WORD.test(text) && text.length < 15)) continue;
      const conf = labelWords.reduce((sum, x) => sum + x.confidence, 0) / labelWords.length;
      const box = labelWords.length ? {
        left: Math.max(0, labelWords[0].bbox.x0 - 12),
        top: Math.max(0, line.bbox.y0 - 10),
        right: labelWords[labelWords.length - 1].bbox.x1 + 12,
        bottom: line.bbox.y1 + 10
      } : null;
      rows.push({ label: text, conf, box, last, line });
    }
    if (!rows.length) return [];

    // Назви перечитуємо окремо українською й англійською — і беремо впевненіший варіант.
    // Так «Прикметник» не перетвориться на латинське «Tiphkmethhk».
    for (const lang of ['ukr', 'eng']) {
      status(`Уточнюю назви розділів (${lang === 'ukr' ? 'українська' : 'англійська'})…`);
      await w.reinitialize(lang, 1);
      await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '' });
      for (const r of rows) {
        if (!r.box) continue;
        const rect = { left: r.box.left, top: r.box.top, width: Math.min(W, r.box.right) - r.box.left, height: r.box.bottom - r.box.top };
        const { data: d } = await w.recognize(canvas, { rectangle: rect });
        const ws = (d.words || []).filter((x) => (x.text || '').trim());
        if (!ws.length) continue;
        const ppc = (ws[0].bbox.x1 - ws[0].bbox.x0) / Math.max(1, ws[0].text.length);
        const keep = [];
        for (const x of ws) { if (keep.length && isLeader(x, ppc)) break; keep.push(x); }
        const t = cleanLabel(keep.map((x) => x.text).join(' '));
        const c = keep.reduce((sum, x) => sum + x.confidence, 0) / keep.length;
        if (LETTER.test(t) && c > r.conf + 5) { r.label = t; r.conf = c; }
      }
    }
    await w.reinitialize(['ukr', 'eng'], 1);
    rows.forEach((r) => { r.label = tidyLabel(r.label); });

    await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789' });
    const out = [];
    try {
      for (let i = 0; i < rows.length; i++) {
        status(`Читаю номери сторінок… ${i + 1} з ${rows.length}`);
        const { last, line, label: name } = rows[i];
        const left = Math.max(0, last.bbox.x0 - 20);
        const top = Math.max(0, line.bbox.y0 - 10);
        const rect = { left, top, width: Math.min(W - left, last.bbox.x1 - left + 30), height: line.bbox.y1 - line.bbox.y0 + 20 };
        const { data: d } = await w.recognize(canvas, { rectangle: rect });
        let digits = (d.text || '').replace(/\D/g, '');
        if (!digits) digits = fixDigits(last.text).replace(/\D/g, '');
        const page = parseInt(digits.slice(-4), 10);
        if (page && page <= maxPage + 60) out.push({ label: name, page });
      }
    } finally {
      await w.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' });
    }
    return out;
  }

  // ---------- Рядки змісту: «Назва …… 25» ----------

  // OCR часто плутає цифри з літерами: О→0, З→3, l→1
  function fixDigits(tok) {
    return tok.replace(/[OoОо]/g, '0').replace(/[Зз]/g, '3').replace(/[lI|]/g, '1').replace(/[Ss]/g, '5').replace(/[Bb]/g, '8');
  }

  function parseEntries(lines, maxPage) {
    const out = [];
    for (const raw of lines) {
      const line = raw.text.replace(/[‐‑‒–—]/g, '-');
      const m = line.match(/^(.*?)[\s.·•…_\-:]*\s([0-9OoОоЗзlI|SsBb]{1,4})\s*$/) || line.match(/^(.*?)[.·•…_]{3,}\s*([0-9OoОоЗзlI|SsBb]{1,4})\s*$/);
      if (!m) continue;
      if (!/\d/.test(m[2])) continue;
      const page = parseInt(fixDigits(m[2]), 10);
      let label = m[1].replace(/[\s.·•…_\-:]+$/, '').replace(/^[\s•·*\-–]+/, '').replace(/\s+/g, ' ').trim();
      if (!page || page > maxPage + 60) continue;
      if (!LETTER.test(label) || label.length < 2 || label.length > 100) continue;
      if (CONTENTS_WORD.test(label) && label.length < 15) continue;
      // Кількість літер має переважати сміття розпізнавання
      const letters = (label.match(new RegExp(LETTER.source, 'g')) || []).length;
      if (letters < label.replace(/\s/g, '').length * 0.5) continue;
      out.push({ label, page });
    }
    // Однакові рядки (OCR інколи дублює) — лишаємо один
    return out.filter((e, i) => out.findIndex((x) => x.label === e.label && x.page === e.page) === i);
  }

  // ---------- Покрокове сканування книги: один рядок змісту на сторінку ----------
  // На кожній сторінці шукаємо першу вправу («Вправа 5», «Exercise 3»…), а якщо вправи немає —
  // перший заголовок. Колонтитули (той самий текст угорі багатьох сторінок) відкидаємо.

  const EXERCISE_RE = /^(вправа|впр|exercise|ex|task|завдання|упражнение)\.?№?(\d{1,3})(?!\d)/i;

  function exerciseOf(text) {
    const squashed = text.replace(/\s+/g, '');
    const m = squashed.match(EXERCISE_RE);
    if (!m) return null;
    const word = /^(вправа|впр)/i.test(m[1]) ? 'Вправа' : /^(завдання)/i.test(m[1]) ? 'Завдання'
      : /^(task)/i.test(m[1]) ? 'Task' : /^(упражнение)/i.test(m[1]) ? 'Упражнение' : 'Exercise';
    return `${word} ${parseInt(m[2], 10)}`;
  }

  function looksLikeHeading(text) {
    const t = text.trim();
    if (t.length < 3 || t.length > 60) return false;
    const letters = t.match(new RegExp(LETTER.source, 'g')) || [];
    if (letters.length < 3 || letters.length < t.replace(/\s/g, '').length * 0.6) return false;
    if (/^\d/.test(t)) return false;           // «1. This is …» — це речення вправи
    if (/[©®@#$%^*={}<>|\\~]/.test(t)) return false; // сміття розпізнавання
    // Має бути хоч одне справжнє слово з 4+ літер
    if (!new RegExp(`(${LETTER.source}){4,}`).test(t)) return false;
    if (/[.,;]$/.test(t) && t.length > 25) return false;
    return true;
  }

  // Що є на сторінці: {exercise, headings: [..]} з рядків [{text, y, size}]
  function analysePage(lines) {
    const body = lines.filter((l) => l.y > 0.06 && l.y < 0.94);
    let exercise = null;
    for (const l of body) {
      exercise = exerciseOf(l.text);
      if (exercise) break;
    }
    // Розмір основного тексту сторінки — той, яким набрано найбільше літер
    const weight = new Map();
    for (const l of body) {
      const k = Math.round(l.size);
      weight.set(k, (weight.get(k) || 0) + l.text.length);
    }
    let bodySize = 0;
    let best = -1;
    for (const [k, v] of weight) if (v > best) { best = v; bodySize = k; }

    const headings = [];
    for (const l of body) {
      if (!looksLikeHeading(l.text)) continue;
      const t = l.text.trim();
      const caps = t === t.toUpperCase() && /[A-ZА-ЯЇІЄҐ]/.test(t);
      if ((bodySize && l.size >= bodySize * 1.3) || (caps && t.replace(/[^A-Za-zА-Яа-яЇїІіЄєҐґ]/g, '').length >= 4)) {
        headings.push(tidyLabel(cleanLabel(t)));
        if (headings.length >= 3) break;
      }
    }
    return { exercise, headings };
  }

  async function ocrPageLines(doc, pdfPageNum) {
    const w = await getWorker();
    await w.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' });
    const canvas = await renderCanvas(doc, pdfPageNum, 1400);
    const { data } = await w.recognize(canvas);
    return (data.lines || []).map((l) => ({
      text: (l.text || '').replace(/\s+/g, ' ').trim(),
      y: l.bbox.y0 / canvas.height,
      size: l.bbox.y1 - l.bbox.y0
    })).filter((l) => l.text);
  }

  // Рядки змісту зі знайденого: один на сторінку
  function buildEntries(pages) {
    const freq = new Map();
    for (const pg of pages) for (const h of new Set(pg.headings)) freq.set(h, (freq.get(h) || 0) + 1);
    const out = [];
    for (const pg of pages) {
      const heading = pg.headings.find((h) => freq.get(h) <= 2) || null; // колонтитули повторюються
      let label = null;
      if (pg.exercise) label = heading ? `${heading} · ${pg.exercise}` : pg.exercise;
      else if (heading) label = heading;
      if (label) out.push({ label, pdfPage: pg.p });
    }
    return out;
  }

  let stopRequested = false;

  // 1 сторінка, 2 сторінки, 5 сторінок
  function pagesWord(n) {
    const a = n % 10;
    const b = n % 100;
    if (a === 1 && b !== 11) return `${n} сторінка`;
    if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return `${n} сторінки`;
    return `${n} сторінок`;
  }

  function fmtTime(sec) {
    if (sec < 60) return 'менше хвилини';
    const m = Math.round(sec / 60);
    return m < 60 ? `≈ ${m} хв` : `≈ ${Math.floor(m / 60)} год ${m % 60} хв`;
  }

  async function scanBook(doc) {
    const book = App.getBook(state.currentBook);
    const n = doc.numPages;
    let pages = [];
    let start = 1;
    if (book.scan && Array.isArray(book.scan.pages) && book.scan.next > 1 && book.scan.next <= n) {
      if (confirm(`Минулого разу сканування зупинилось на сторінці ${book.scan.next} з ${n}.\n\nПродовжити з цього місця? («Скасувати» — почати спочатку)`)) {
        pages = book.scan.pages;
        start = book.scan.next;
      }
    }

    stopRequested = false;
    App.toc.setProgress({ done: start - 1, total: n, text: 'Починаю…' });
    const t0 = Date.now();
    let usedOcr = false;
    let p = start;
    for (; p <= n; p++) {
      if (stopRequested) break;
      let lines = [];
      try { lines = await textLines(doc, p); } catch (_) {}
      const chars = lines.reduce((sum, l) => sum + l.text.length, 0);
      if (chars < 40) {
        usedOcr = true;
        App.toc.setProgress({ done: p - 1, total: n, text: `Сторінка ${p} з ${n} · розпізнаю скан…` });
        try { lines = await ocrPageLines(doc, p); } catch (err) { if (!worker) throw err; }
      }
      const info = analysePage(lines);
      pages.push({ p, exercise: info.exercise, headings: info.headings });

      const doneNow = p - start + 1;
      const left = ((Date.now() - t0) / 1000 / doneNow) * (n - p);
      App.toc.setProgress({ done: p, total: n, text: `Сторінка ${p} з ${n}${p < n ? ` · лишилось ${fmtTime(left)}` : ''}` });
      // Зберігаємо проміжний результат, щоб можна було продовжити після зупинки чи перезапуску
      if (p % 15 === 0) {
        book.scan = { next: p + 1, pages };
        await App.saveBookMeta(book);
      }
    }

    const finished = p > n;
    book.scan = finished ? null : { next: p, pages };
    await App.saveBookMeta(book);
    App.toc.setProgress(null);

    const entries = buildEntries(pages);
    if (!entries.length) {
      status(finished
        ? 'На сторінках не знайшлося ні вправ, ні заголовків. Можна додати розділи вручну кнопкою «Додати розділ».'
        : `Сканування зупинено на сторінці ${p}. Поки що нічого не знайдено — натисніть «Сканувати книгу», щоб продовжити.`);
      return;
    }

    const manual = App.toc.customItems().filter((i) => !i.auto);
    const off = App.currentOffset();
    const stamp = Date.now().toString(36);
    await App.toc.setCustom([...manual, ...entries.map((e, i) => ({ id: `a_${stamp}_${i}`, label: e.label, page: e.pdfPage - off, auto: true }))]);

    let msg = finished
      ? `Готово: у змісті ${pagesWord(entries.length)} із вправами чи заголовками.`
      : `Зупинено на сторінці ${p} з ${n}. У змісті вже ${pagesWord(entries.length)}; натисніть «Сканувати книгу», щоб продовжити.`;

    // Нумерацію сторінок книги визначаємо, якщо її ще не налаштовано
    if (finished && off === 0) {
      const offset = await detectOffset(doc, !usedOcr);
      if (offset != null && offset !== 0) {
        await App.setOffset(offset);
        msg += ` Нумерацію визначено автоматично: сторінка 1 книги — це ${1 + offset}-та сторінка PDF.`;
      }
    }
    status(msg);
  }

  // ---------- Зсув: номер, надрукований на сторінці ----------

  function voteOffset(samples) {
    // samples: [{pdfPage, numbers: [..]}]
    const votes = new Map();
    for (const s of samples) {
      const offs = new Set(s.numbers.map((num) => s.pdfPage - num).filter((o) => o >= -30 && o <= 80));
      for (const o of offs) votes.set(o, (votes.get(o) || 0) + 1);
    }
    const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
    if (!ranked.length || ranked[0][1] < 2) return null;
    if (ranked[1] && ranked[1][1] === ranked[0][1]) return null;
    return ranked[0][0];
  }

  function samplePages(n) {
    const out = [];
    for (let i = 1; i <= 7; i++) {
      const p = Math.round(n * (0.15 + (i - 1) * 0.11));
      if (p >= 1 && p <= n) out.push(p);
    }
    return [...new Set(out)];
  }

  async function detectOffset(doc, textMode) {
    const pages = samplePages(doc.numPages);
    const samples = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      status(`Визначаю нумерацію сторінок… ${i + 1} з ${pages.length}`);
      let numbers = [];
      try {
        if (textMode) {
          const lines = await textLines(doc, p);
          for (const l of lines) {
            if (l.y > 0.1 && l.y < 0.9) continue;
            numbers.push(...(l.text.match(/\b\d{1,4}\b/g) || []).map(Number));
          }
        } else {
          const w = await getWorker();
          await w.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' });
          const canvas = await renderCanvas(doc, p, 1400);
          const W = canvas.width;
          const h = Math.floor(canvas.height * 0.1);
          const read = async (rect) => {
            const { data } = await w.recognize(canvas, { rectangle: rect });
            return ((data.text || '').match(/\b\d{1,4}\b/g) || []).map(Number);
          };
          for (const top of [0, canvas.height - h]) {
            let found = await read({ left: 0, top, width: W, height: h });
            // Не знайшли — читаємо ліву, середню і праву третину смуги окремо
            if (!found.length) {
              for (let k = 0; k < 3; k++) found.push(...(await read({ left: Math.floor((W * k) / 3), top, width: Math.floor(W / 3), height: h })));
            }
            numbers.push(...found);
          }
        }
      } catch (_) { /* пропускаємо сторінку */ }
      samples.push({ pdfPage: p, numbers });
    }
    return voteOffset(samples);
  }

  // ---------- Застосувати знайдене ----------

  async function apply(entries, { printed, offset }) {
    if (offset != null && offset !== App.currentOffset()) await App.setOffset(offset);
    const off = App.currentOffset();
    const list = entries.map((e) => ({ label: e.label, page: printed ? e.page : e.pdfPage - off }));

    const preview = list.slice(0, 8).map((e) => `• ${e.label} — стор. ${e.page}`).join('\n');
    const more = list.length > 8 ? `\n…і ще ${list.length - 8}` : '';
    if (!confirm(`Знайдено розділів: ${list.length}\n\n${preview}${more}\n\nДодати до змісту? (Попередній автоматичний зміст буде замінено, ваші власні розділи залишаться.)`)) {
      status('');
      return false;
    }
    const manual = App.toc.customItems().filter((i) => !i.auto);
    const stamp = Date.now().toString(36);
    await App.toc.setCustom([...manual, ...list.map((e, i) => ({ id: `a_${stamp}_${i}`, label: e.label, page: e.page, auto: true }))]);

    let msg = `Готово: додано ${list.length} розділів.`;
    if (offset != null) {
      msg += ` Нумерацію визначено автоматично: сторінка 1 книги — це ${1 + off}-та сторінка PDF.`;
    } else if (printed && off === 0) {
      msg += ' Нумерацію сторінок визначити не вдалося. Відкрийте будь-який розділ — якщо сторінка не та, внизу панелі натисніть «Номер, надрукований на цій сторінці».';
    }
    status(msg);
    return true;
  }

  async function guard(fn) {
    if (busy) return;
    const doc = App.currentDoc();
    if (!doc) { alert('Спершу завантажте PDF цієї книги.'); return; }
    busy = true;
    clearTimeout(idleTimer);
    App.toc.setBusy(true);
    try {
      await fn(doc);
    } catch (err) {
      status(`Помилка: ${err && err.message ? err.message : err}`);
    } finally {
      App.toc.setProgress(null);
      await freeWorker();
      busy = false;
      App.toc.setBusy(false);
    }
  }

  // ---------- Слова сканованої сторінки (для перекладу маркером) ----------
  // Розпізнаємо всю сторінку один раз і повертаємо слова з положенням у частках сторінки (0..1).
  // Модуль розпізнавання тримаємо ще 3 хвилини — щоб наступні сторінки розпізнавались швидше.
  let idleTimer = null;
  async function ocrWords(doc, pdfPageNum) {
    if (busy) {
      const err = new Error('Зараз триває сканування змісту. Спробуйте переклад, коли воно завершиться.');
      err.busy = true;
      throw err;
    }
    busy = true;
    clearTimeout(idleTimer);
    try {
      const w = await getWorker();
      await w.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' });
      const canvas = await renderCanvas(doc, pdfPageNum, 2000);
      const { data } = await w.recognize(canvas);
      const W = canvas.width;
      const H = canvas.height;
      return (data.words || [])
        .filter((x) => x.text && x.text.trim() && x.confidence >= 35)
        .map((x) => ({
          text: x.text.trim(),
          x0: x.bbox.x0 / W,
          x1: x.bbox.x1 / W,
          top: x.bbox.y0 / H,
          bottom: x.bbox.y1 / H
        }));
    } finally {
      busy = false;
      idleTimer = setTimeout(() => { if (!busy) freeWorker(); }, 180000);
    }
  }

  // Кнопка «✨ Сканувати книгу»
  function auto() {
    return guard(async (doc) => {
      status('');
      await scanBook(doc);
    });
  }

  function stop() {
    stopRequested = true;
  }

  // Кнопка «📷 Зміст з цієї сторінки»: читає відкриту сторінку (і, за бажанням, наступні)
  function fromCurrentPage() {
    return guard(async (doc) => {
      const n = doc.numPages;
      let pdfPage = App.currentPdfPageNum();
      status('Перевіряю, чи є на сторінці текст…');
      const pageHasText = async (p) => (await textLines(doc, p)).reduce((s, l) => s + l.text.length, 0) > 80;
      const textMode = await pageHasText(pdfPage);

      const all = [];
      for (;;) {
        const found = textMode && (await pageHasText(pdfPage))
          ? parseEntries(await textLines(doc, pdfPage), n)
          : await ocrEntries(doc, pdfPage, 'Розпізнаю сторінку…', n);
        if (!found.length && !all.length) {
          status('На цій сторінці не знайшлося рядків змісту (назва … номер сторінки). Відкрийте сторінку, де надрукований зміст книги, і спробуйте ще раз.');
          return;
        }
        all.push(...found);
        if (!found.length || pdfPage >= n) break;
        if (!confirm(`На цій сторінці знайдено ${found.length} розділів (усього ${all.length}).\n\nЗміст продовжується на наступній сторінці? Якщо так — розпізнаю і її.`)) break;
        pdfPage += 1;
      }

      // Нумерацію визначаємо, лише якщо її ще не налаштовано
      let offset = null;
      if (App.currentOffset() === 0) offset = await detectOffset(doc, textMode);
      await apply(all, { printed: true, offset });
    });
  }

  App.autoToc = { auto, stop, fromCurrentPage, ocrWords, isBusy: () => busy, _analysePage: analysePage, _buildEntries: buildEntries, _parseEntries: parseEntries, _voteOffset: voteOffset };
})(window.App);
