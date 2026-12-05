// Переклад слів, виділених маркером.
// 1) Беремо текстовий шар сторінки PDF (де стоїть кожне слово).
// 2) Дивимось, які слова «накрив» штрих маркера.
// 3) Показуємо бульбашку: переклад (MyMemory), для одного слова — ще транскрипцію і тлумачення (dictionaryapi.dev).
(function (App) {
  const state = App.state;
  const TRANSLATE_URL = 'https://api.mymemory.translated.net/get';
  const DICT_URL = 'https://api.dictionaryapi.dev/api/v2/entries/en/';
  const MAX_WORDS = 8;
  const MIN_COVERAGE = 0.45;     // яку частку слова має перекрити маркер

  const wordCache = new Map();   // "book:pdfPage" -> [{text, x0, x1, top, bottom}] (у частках сторінки 0..1)
  const resultCache = new Map(); // текст -> результат перекладу
  let bubble = null;
  let requestSeq = 0;
  let warnedNoText = false;

  // ---------- Слова на сторінці ----------

  async function getWords() {
    const doc = App.currentDoc();
    if (!doc) return [];
    const pdfPage = App.currentPdfPageNum();
    const key = `${state.currentBook}:${pdfPage}`;
    if (wordCache.has(key)) return wordCache.get(key);

    const page = await doc.getPage(pdfPage);
    const vp = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const words = [];

    for (const item of content.items) {
      const str = item.str || '';
      if (!str.trim()) continue;
      const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
      const fontSize = Math.hypot(tx[2], tx[3]);
      if (!fontSize) continue;
      const x = tx[4];
      const baseline = tx[5];
      const width = item.width * vp.scale;
      const charW = width / str.length;
      const top = (baseline - fontSize * 0.85) / vp.height;
      const bottom = (baseline + fontSize * 0.25) / vp.height;

      // Ділимо рядок тексту на окремі слова (ширину рахуємо пропорційно до кількості літер)
      const re = /[A-Za-zÀ-ÿ'’-]+/g;
      let m;
      while ((m = re.exec(str))) {
        const x0 = (x + m.index * charW) / vp.width;
        const x1 = (x + (m.index + m[0].length) * charW) / vp.width;
        words.push({ text: m[0], x0, x1, top, bottom });
      }
    }
    wordCache.set(key, words);
    return words;
  }

  // Точки штриха через кожні ~2 пікселі, щоб не пропустити слова між подіями пера
  function densify(points, stepPx) {
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (i === 0) { out.push(p); continue; }
      const q = points[i - 1];
      const dist = Math.hypot((p.x - q.x) * 1000, (p.y - q.y) * 1000);
      const steps = Math.max(1, Math.ceil(dist / stepPx));
      for (let k = 1; k <= steps; k++) {
        out.push({ x: q.x + (p.x - q.x) * (k / steps), y: q.y + (p.y - q.y) * (k / steps) });
      }
    }
    return out;
  }

  function wordsUnderStroke(words, stroke) {
    const pts = densify(stroke.points, 2);
    const half = (stroke.relWidth || 0.02) / 2; // половина товщини маркера (частка ширини сторінки)
    const picked = [];
    for (const w of words) {
      const padY = Math.min(half, (w.bottom - w.top) * 0.6);
      let minX = Infinity;
      let maxX = -Infinity;
      for (const p of pts) {
        if (p.y >= w.top - padY && p.y <= w.bottom + padY && p.x >= w.x0 - half && p.x <= w.x1 + half) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
        }
      }
      if (minX === Infinity) continue;
      const covered = Math.min(w.x1, maxX + half) - Math.max(w.x0, minX - half);
      if (covered / (w.x1 - w.x0) >= MIN_COVERAGE) picked.push(w);
    }
    // Порядок читання: рядок за рядком, зліва направо
    picked.sort((a, b) => (Math.abs(a.top - b.top) < 0.006 ? a.x0 - b.x0 : a.top - b.top));
    return picked.slice(0, MAX_WORDS);
  }

  // ---------- Переклад ----------

  async function fetchJson(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function translateText(text) {
    const data = await fetchJson(`${TRANSLATE_URL}?q=${encodeURIComponent(text)}&langpair=en|uk`);
    const main = data && data.responseData && data.responseData.translatedText;
    if (!main || data.responseStatus !== 200 || /MYMEMORY WARNING/i.test(main)) {
      throw new Error('translate failed');
    }
    // Кілька варіантів перекладу без повторів
    const variants = [main];
    for (const m of data.matches || []) {
      const t = (m.translation || '').trim();
      if (t && !/MYMEMORY/i.test(t) && !variants.some((v) => v.toLowerCase() === t.toLowerCase())) {
        variants.push(t);
      }
      if (variants.length >= 3) break;
    }
    const lowerFirst = text[0] === text[0].toLowerCase();
    return variants.map((v) => (lowerFirst ? v.charAt(0).toLowerCase() + v.slice(1) : v));
  }

  async function lookupWord(word) {
    try {
      const data = await fetchJson(DICT_URL + encodeURIComponent(word.toLowerCase()));
      const entry = Array.isArray(data) ? data[0] : null;
      if (!entry) return null;
      const phonetic = entry.phonetic || ((entry.phonetics || []).find((p) => p.text) || {}).text || '';
      const meaning = (entry.meanings || [])[0];
      const def = meaning && meaning.definitions && meaning.definitions[0];
      return {
        phonetic,
        partOfSpeech: meaning ? meaning.partOfSpeech : '',
        definition: def ? def.definition : ''
      };
    } catch (_) {
      return null; // тлумачення — приємний бонус, без нього теж добре
    }
  }

  async function getResult(text) {
    if (resultCache.has(text)) return resultCache.get(text);
    const single = !/\s/.test(text);
    const [variants, dict] = await Promise.all([
      translateText(text),
      single ? lookupWord(text) : Promise.resolve(null)
    ]);
    const result = { text, variants, dict };
    resultCache.set(text, result);
    return result;
  }

  // ---------- Бульбашка ----------

  function removeBubble() {
    if (bubble) bubble.remove();
    bubble = null;
  }

  // Закрити бульбашку і скасувати переклад, що ще в дорозі
  function close() {
    requestSeq++;
    removeBubble();
  }

  function makeBubble(anchor) {
    removeBubble();
    const layer = document.getElementById('notes-layer');
    bubble = document.createElement('div');
    bubble.className = 'translate-bubble pointer-events-auto';
    bubble.style.left = `${App.clamp(anchor.x, 0.02, 0.62) * 100}%`;
    // Під виділеним рядком, а якщо внизу сторінки мало місця — над ним, щоб не закривати текст
    if (anchor.bottom < 0.72) {
      bubble.style.top = `${(anchor.bottom + 0.012) * 100}%`;
    } else {
      bubble.style.bottom = `${(1 - anchor.top + 0.012) * 100}%`;
    }
    bubble.addEventListener('pointerdown', (e) => e.stopPropagation());
    layer.appendChild(bubble);
    return bubble;
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function header(title) {
    const head = el('div', 'tb-head');
    head.append(el('span', 'tb-word', title));
    const x = el('button', 'tb-close ui-close');
    x.append(App.icon('x'));
    x.type = 'button';
    x.addEventListener('click', close);
    head.append(x);
    return head;
  }

  function showMessage(anchor, title, message) {
    const b = makeBubble(anchor);
    b.append(header(title), el('div', 'tb-muted', message));
  }

  function showResult(anchor, r) {
    const b = makeBubble(anchor);
    b.append(header(r.text));
    if (r.dict && (r.dict.phonetic || r.dict.partOfSpeech)) {
      b.append(el('div', 'tb-phonetic', [r.dict.phonetic, r.dict.partOfSpeech].filter(Boolean).join(' · ')));
    }
    b.append(el('div', 'tb-translation', r.variants[0]));
    if (r.variants.length > 1) b.append(el('div', 'tb-muted', r.variants.slice(1).join(', ')));
    if (r.dict && r.dict.definition) b.append(el('div', 'tb-definition', r.dict.definition));

    const save = el('button', 'tb-save btn-soft', '+ У словник');
    save.type = 'button';
    save.addEventListener('click', async () => {
      save.disabled = true;
      try {
        const isNew = await App.dictionary.add({
          word: r.text,
          phonetic: r.dict ? r.dict.phonetic : '',
          partOfSpeech: r.dict ? r.dict.partOfSpeech : '',
          definition: r.dict ? r.dict.definition : '',
          translations: r.variants
        });
        App.setIconText(save, 'check', isNew ? 'Додано в словник' : 'Вже є — оновлено');
        setTimeout(() => { if (bubble && bubble.contains(save)) close(); }, 1000);
      } catch (_) {
        save.disabled = false;
        save.textContent = 'Не вдалося зберегти — ще раз';
      }
    });
    b.append(save);
  }

  async function onHighlight(stroke) {
    if (!state.translateOn || !stroke || !stroke.points.length) return;
    const seq = ++requestSeq;
    const last = stroke.points[stroke.points.length - 1];
    const ys = stroke.points.map((p) => p.y);
    const half = (stroke.relWidth || 0.02) / 2;
    const anchor = { x: last.x - 0.1, top: Math.min(...ys) - half, bottom: Math.max(...ys) + half };

    let words;
    try {
      words = await getWords();
    } catch (_) {
      words = [];
    }
    if (seq !== requestSeq) return;

    const picked = wordsUnderStroke(words, stroke);
    if (!picked.length) {
      if (!words.length && !warnedNoText) {
        warnedNoText = true;
        showMessage(anchor, 'Переклад', 'На цій сторінці немає тексту, який можна прочитати (схоже, PDF відсканований). Переклад працює лише з текстовими PDF.');
      }
      return;
    }

    const text = picked.map((w) => w.text).join(' ').replace(/^[-'’]+|[-'’]+$/g, '');
    showMessage(anchor, text, 'Перекладаю…');
    try {
      const result = await getResult(text);
      if (seq !== requestSeq) return;
      showResult(anchor, result);
    } catch (_) {
      if (seq !== requestSeq) return;
      showMessage(anchor, text, 'Не вдалося отримати переклад. Перевірте інтернет і спробуйте ще раз.');
    }
  }

  // Після видалення чи заміни PDF забуваємо, де стояли слова на його сторінках
  function resetCache(book) {
    for (const key of [...wordCache.keys()]) {
      if (key.startsWith(`${book}:`)) wordCache.delete(key);
    }
  }

  App.translate = { onHighlight, close, resetCache, wordsOnPage: getWords };
})(window.App);
