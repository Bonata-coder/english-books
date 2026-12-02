// IndexedDB: PDF-файли, анотації сторінок і словник
(function (App) {
  const DB_NAME = 'StudyWorkspaceDB_v2';
  const DB_VERSION = 2; // v2: додано сховище «dictionary»
  let db = null;

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('pdfs')) d.createObjectStore('pdfs');
        if (!d.objectStoreNames.contains('annotations')) d.createObjectStore('annotations');
        if (!d.objectStoreNames.contains('dictionary')) d.createObjectStore('dictionary');
      };
      req.onsuccess = () => { db = req.result; resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }

  function get(storeName, key) {
    return new Promise((resolve, reject) => {
      if (!db) return resolve(null);
      const req = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  function put(storeName, key, value) {
    return new Promise((resolve, reject) => {
      if (!db) return resolve();
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function del(storeName, key) {
    return new Promise((resolve, reject) => {
      if (!db) return resolve();
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function getAll(storeName) {
    return new Promise((resolve, reject) => {
      if (!db) return resolve({});
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      tx.oncomplete = () => {
        const out = {};
        keysReq.result.forEach((k, i) => { out[k] = valsReq.result[i]; });
        resolve(out);
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  // Просимо браузер не видаляти дані автоматично (Safari може стерти їх через 7 днів без відвідувань)
  async function requestPersist() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        return await navigator.storage.persist();
      }
    } catch (_) { /* ignore */ }
    return false;
  }

  App.storage = { open, get, put, del, getAll, requestPersist, isOpen: () => !!db };
})(window.App);
