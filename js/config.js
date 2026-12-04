// Початкові підручники і запасний (орієнтовний) зміст.
// Якщо в PDF є вбудований зміст (закладки), js/toc.js використає його замість цього.
window.App = window.App || {};

(function (App) {
  // Книги, з яких застосунок починав. Їх можна видалити, а нових додати скільки завгодно —
  // список книг зберігається в IndexedDB (сховище «books»).
  App.DEFAULT_BOOKS = [
    { id: 'vocab', title: 'English Vocabulary in Use', totalPages: 265, addedAt: 1 },
    { id: 'oxford', title: 'Oxford Exam Trainer B1', totalPages: 207, addedAt: 2 }
  ];

  App.ZOOM = { min: 0.45, max: 2.8, step: 0.15 };

  function buildVocabToc() {
    const items = [
      { label: 'Contents & Introduction', page: 1 },
      { label: 'How to use the book', page: 5 }
    ];
    for (let u = 1; u <= 100; u++) {
      const page = u <= 75
        ? Math.round(10 + ((u - 1) / 74) * (155 - 10))
        : Math.round(155 + ((u - 75) / 25) * (209 - 155));
      items.push({ label: `Unit ${u}`, page });
    }
    items.push(
      { label: 'Answer key', page: 210 },
      { label: 'Phonemic symbols', page: 245 },
      { label: 'Index', page: 247 }
    );
    return items;
  }

  function buildOxfordToc() {
    const items = [{ label: 'Contents & Exam Overview', page: 1 }];
    for (let u = 1; u <= 12; u++) {
      const startPage = 5 + (u - 1) * 12;
      items.push({ label: `Unit ${u}`, page: startPage });
      items.push({ label: `Unit ${u} — Reading & Use of English`, page: startPage + 2 });
      items.push({ label: `Unit ${u} — Listening, Speaking & Writing`, page: startPage + 6 });
    }
    items.push(
      { label: 'Grammar Bank', page: 149 },
      { label: 'Speaking Bank', page: 171 },
      { label: 'Writing Bank', page: 179 },
      { label: 'Wordlist', page: 185 },
      { label: 'Practice Test', page: 197 }
    );
    return items;
  }

  App.FALLBACK_TOC = {
    vocab: buildVocabToc(),
    oxford: buildOxfordToc()
  };
})(window.App);
