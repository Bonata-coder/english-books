// Автоматичний зміст.
//  • PDF з текстом: шукаємо надруковану сторінку «Зміст» на початку/в кінці книги і читаємо рядки «Назва …… 25».
//    Якщо такої сторінки немає — збираємо заголовки (рядки, набрані помітно більшим шрифтом).
//  • Скан без тексту: розпізнаємо (OCR, Tesseract.js) сторінку зі змістом, яку відкрив користувач.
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

  async function hasTextLayer(doc) {
    const n = doc.numPages;
    const sample = [...new Set([1, 2, 3, 5, 8, Math.floor(n / 3), Math.floor(n / 2), Math.floor((2 * n) / 3)])]
      .filter((p) => p >= 1 && p <= n);
    let chars = 0;
    for (const p of sample) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      for (const it of content.items) chars += (it.str || '').replace(/\s/g, '').length;
      if (chars > 300) return true;
    }
    return false;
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

  // ---------- Заголовки за розміром шрифту ----------

  async function headingsFromText(doc) {
    const n = doc.numPages;
    const sizes = new Map();
    const perPage = [];
    for (let p = 1; p <= n; p++) {
      if (p % 10 === 0) status(`Шукаю заголовки… стор. ${p} з ${n}`);
      let lines = [];
      try { lines = await textLines(doc, p); } catch (_) {}
      for (const l of lines) {
        const k = Math.round(l.size * 2) / 2;
        sizes.set(k, (sizes.get(k) || 0) + l.text.length);
      }
      perPage.push({ p, lines });
    }
    // Розмір основного тексту — той, яким набрано найбільше літер
    let body = 0;
    let best = -1;
    for (const [k, v] of sizes) if (v > best) { best = v; body = k; }

    const found = [];
    for (const { p, lines } of perPage) {
      const cands = lines.filter((l) => {
        const t = l.text;
        if (t.length < 3 || t.length > 80 || !LETTER.test(t)) return false;
        if (l.y < 0.04 || l.y > 0.96) return false;
        return l.size >= body * 1.3 || CHAPTER_RE.test(t);
      });
      if (cands.length) found.push({ label: cands[0].text, pdfPage: p });
    }
    // Колонтитул (та сама назва вгорі багатьох сторінок) — це початок розділу: лишаємо першу появу
    const seen = new Set();
    return found.filter((f) => {
      if (seen.has(f.label)) return false;
      seen.add(f.label);
      return true;
    });
  }

  // ---------- Сторінка «Зміст» у PDF з текстом ----------

  async function findContentsInText(doc) {
    const n = doc.numPages;
    const cand = [];
    for (let p = 1; p <= Math.min(n, 20); p++) cand.push(p);
    for (let p = Math.max(21, n - 14); p <= n; p++) cand.push(p);
    const scored = [];
    for (const p of cand) {
      status(`Шукаю сторінку «Зміст»… стор. ${p}`);
      let lines = [];
      try { lines = await textLines(doc, p); } catch (_) {}
      const entries = parseEntries(lines, n);
      const titled = lines.slice(0, 6).some((l) => CONTENTS_WORD.test(l.text));
      scored.push({ p, entries, score: entries.length + (titled ? 6 : 0), titled });
    }
    const bestPage = scored.reduce((a, b) => (b.score > a.score ? b : a), { score: 0 });
    if (!bestPage.p || bestPage.entries.length < 4) return [];
    // Зміст на кількох сторінках поспіль
    const result = [...bestPage.entries];
    const idx = scored.indexOf(bestPage);
    for (let i = idx + 1; i < scored.length && scored[i].p === scored[i - 1].p + 1 && scored[i].entries.length >= 3; i++) {
      result.push(...scored[i].entries);
    }
    return result;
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
          const canvas = await renderCanvas(doc, p, 1200);
          const h = Math.floor(canvas.height * 0.1);
          for (const top of [0, canvas.height - h]) {
            const { data } = await w.recognize(canvas, { rectangle: { left: 0, top, width: canvas.width, height: h } });
            numbers.push(...((data.text || '').match(/\b\d{1,4}\b/g) || []).map(Number));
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
    App.toc.setBusy(true);
    try {
      await fn(doc);
    } catch (err) {
      status(`Помилка: ${err && err.message ? err.message : err}`);
    } finally {
      await freeWorker();
      busy = false;
      App.toc.setBusy(false);
    }
  }

  // Кнопка «✨ Автоматично»
  function auto() {
    return guard(async (doc) => {
      status('Перевіряю, чи є в PDF текст…');
      if (!(await hasTextLayer(doc))) {
        status('Це сканована книга — в PDF лише зображення сторінок. Відкрийте сторінку, де надруковано зміст книги (зазвичай на початку або в кінці), і натисніть «📷 Зміст з цієї сторінки».');
        return;
      }
      const fromContents = await findContentsInText(doc);
      const offset = await detectOffset(doc, true);
      if (fromContents.length >= 3) {
        await apply(fromContents, { printed: true, offset });
        return;
      }
      const heads = await headingsFromText(doc);
      if (heads.length < 2) {
        status('Не вдалося знайти ні сторінку «Зміст», ні заголовки. Відкрийте сторінку зі змістом і натисніть «📷 Зміст з цієї сторінки» або додайте розділи вручну.');
        return;
      }
      await apply(heads, { printed: false, offset });
    });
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

  App.autoToc = { auto, fromCurrentPage, isBusy: () => busy, _parseEntries: parseEntries, _voteOffset: voteOffset };
})(window.App);
