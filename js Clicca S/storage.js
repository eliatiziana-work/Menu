/**
 * Livello dati Multi-Sede per Menù PDF Diretto via QR Code
 *
 * Supporta più sedi indipendenti (es. Milano, Roma, Firenze + aggiunta dinamica)
 * sullo STESSO sito, ciascuna con il proprio PDF e il proprio QR code permanente (?sede=...).
 *
 * Modalità supportate automaticamente:
 * 1. GITHUB PAGES (100% gratis per sempre, senza dominio e senza pause)
 * 2. SERVER LOCALE WI-FI (condivisione in tempo reale con cellulari)
 * 3. LOCALE BROWSER (IndexedDB fallback)
 */
(function (global) {
  'use strict';

  const CONFIG = global.APP_CONFIG || {};

  const GITHUB_OWNER = (CONFIG.GITHUB_OWNER || '').trim();
  const GITHUB_REPO = (CONFIG.GITHUB_REPO || '').trim();
  const GITHUB_BRANCH = (CONFIG.GITHUB_BRANCH || 'main').trim();
  const GITHUB_MODE = Boolean(GITHUB_OWNER && GITHUB_REPO);
  const ACTIVE_MODE = GITHUB_MODE ? 'github' : 'local';

  const SESSION_STORAGE_KEY = 'menu_pdf_session_v4';
  const SYNC_STORAGE_KEY = 'menu_pdf_sync_v4';
  const IDB_NAME = 'MenuPdfMultiSedeDB_v4';
  const IDB_VERSION = 1;
  const DEFAULT_PDF_ASSET = 'data/pdfs/menu-food-drink-wincity.pdf';
  const DEFAULT_PDF_FILENAME = 'menu-food-drink-wincity.pdf';

  const LOCAL_DEFAULT_USER = 'Sergio';
  const LOCAL_DEFAULT_PASS = 'Spingereenonpiangere';

  let syncChannel = null;
  try {
    syncChannel = new BroadcastChannel('menu-pdf-multisede-sync');
  } catch (_) {
    syncChannel = null;
  }

  function notifyDataChanged() {
    const ts = String(Date.now());
    try {
      localStorage.setItem(SYNC_STORAGE_KEY, ts);
    } catch (_) {}
    if (syncChannel) {
      try {
        syncChannel.postMessage({ type: 'DATA_UPDATED', ts });
      } catch (_) {}
    }
  }

  function onDataChanged(callback) {
    const handleStorage = (e) => {
      if (e.key === SYNC_STORAGE_KEY) callback();
    };
    window.addEventListener('storage', handleStorage);
    const handleMessage = (e) => {
      if (e.data && e.data.type === 'DATA_UPDATED') callback();
    };
    if (syncChannel) syncChannel.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('storage', handleStorage);
      if (syncChannel) syncChannel.removeEventListener('message', handleMessage);
    };
  }

  function slugifyLocationId(name) {
    const base = String(name || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    return base || 'sede';
  }

  function createDefaultManifest(legacyPdf = null, publicUrl = '') {
    return {
      publicUrl: publicUrl || (CONFIG.PUBLIC_MENU_URL || '').trim(),
      defaultLocationId: 'milano',
      locations: [
        { id: 'milano', name: 'Milano (Diaz)', activePdf: legacyPdf || null },
        { id: 'roma', name: 'Roma', activePdf: null },
        { id: 'firenze', name: 'Firenze', activePdf: null }
      ]
    };
  }

  function normalizeManifest(raw) {
    if (!raw || typeof raw !== 'object') return createDefaultManifest();
    if (Array.isArray(raw.locations) && raw.locations.length > 0) {
      const locs = raw.locations
        .filter((l) => l && l.id)
        .map((l) => ({
          id: String(l.id).trim().toLowerCase(),
          name: String(l.name || l.id).trim(),
          activePdf: l.activePdf || null
        }));
      const defId =
        raw.defaultLocationId && locs.some((l) => l.id === raw.defaultLocationId)
          ? raw.defaultLocationId
          : locs[0].id;
      return {
        publicUrl: String(raw.publicUrl || '').trim(),
        defaultLocationId: defId,
        locations: locs
      };
    }
    return createDefaultManifest(raw.activePdf || null, raw.publicUrl || '');
  }

  function generateUuid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  async function hashPassword(password, salt) {
    const input = `${salt}::${password}`;
    if (global.crypto && global.crypto.subtle) {
      const data = new TextEncoder().encode(input);
      const digest = await global.crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
    let hash = 2166136261;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return 'fnv-' + (hash >>> 0).toString(16).padStart(8, '0');
  }

  function bytesToBase64(uint8) {
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < uint8.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, uint8.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function utf8ToBase64(str) {
    return bytesToBase64(new TextEncoder().encode(str));
  }

  function base64ToUtf8(b64) {
    const binary = atob(String(b64 || '').replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  function readStoredSession() {
    try {
      const raw = localStorage.getItem(SESSION_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeStoredSession(session) {
    try {
      if (!session) localStorage.removeItem(SESSION_STORAGE_KEY);
      else localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    } catch (_) {}
  }

  // ===========================================================================
  // MOTORE 1: GITHUB PAGES (100% GRATIS PER SEMPRE)
  // ===========================================================================
  const GITHUB_DATA_FILE = 'data/menu.json';

  function githubRawUrl(repoPath, cacheBuster) {
    const encoded = repoPath.split('/').map(encodeURIComponent).join('/');
    const base = `https://raw.githubusercontent.com/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/${encodeURIComponent(GITHUB_BRANCH)}/${encoded}`;
    return cacheBuster ? `${base}?v=${cacheBuster}` : base;
  }

  function getGithubToken() {
    const s = readStoredSession();
    return s && s.mode === 'github' && s.token ? s.token : null;
  }

  async function githubApi(endpoint, { method = 'GET', body, token } = {}) {
    const authToken = token || getGithubToken();
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    if (body) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }

    const res = await fetch(`https://api.github.com${endpoint}`, { method, headers, body });
    if (!res.ok) {
      let msg = `Errore GitHub (${res.status})`;
      try {
        const err = await res.json();
        if (res.status === 401) msg = 'Chiave di accesso Direttore non valida o scaduta.';
        else if (res.status === 403) msg = 'Permessi insufficienti sul repository GitHub (verifica Contenuti: Lettura e scrittura).';
        else if (res.status === 404) msg = 'Repository o file non trovato su GitHub.';
        else if (err && err.message) msg = err.message;
      } catch (_) {}
      const e = new Error(msg);
      e.status = res.status;
      throw e;
    }
    if (res.status === 204) return null;
    return res.json();
  }

  async function githubGetFileSha(repoPath) {
    try {
      const encoded = repoPath.split('/').map(encodeURIComponent).join('/');
      const data = await githubApi(
        `/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${encoded}?ref=${encodeURIComponent(GITHUB_BRANCH)}`
      );
      return data && data.sha ? data.sha : null;
    } catch (err) {
      if (err && err.status === 404) return null;
      throw err;
    }
  }

  async function githubPutFile(repoPath, base64Content, commitMessage, knownSha) {
    const encoded = repoPath.split('/').map(encodeURIComponent).join('/');
    const sha = knownSha !== undefined ? knownSha : await githubGetFileSha(repoPath);
    const payload = { message: commitMessage, content: base64Content, branch: GITHUB_BRANCH };
    if (sha) payload.sha = sha;
    return githubApi(
      `/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${encoded}`,
      { method: 'PUT', body: payload }
    );
  }

  async function githubDeleteFile(repoPath, commitMessage) {
    const sha = await githubGetFileSha(repoPath);
    if (!sha) return;
    const encoded = repoPath.split('/').map(encodeURIComponent).join('/');
    await githubApi(
      `/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${encoded}`,
      { method: 'DELETE', body: { message: commitMessage, sha, branch: GITHUB_BRANCH } }
    );
  }

  async function githubReadManifest(preferApi = false) {
    if (preferApi && getGithubToken()) {
      try {
        const res = await githubApi(
          `/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${GITHUB_DATA_FILE}?ref=${encodeURIComponent(GITHUB_BRANCH)}`
        );
        const cleanJson = base64ToUtf8(res.content).replace(/^\uFEFF/, '').trim();
        return { data: normalizeManifest(JSON.parse(cleanJson)), sha: res.sha };
      } catch (err) {
        if (err && err.status === 404) return { data: createDefaultManifest(), sha: null };
        throw err;
      }
    }

    const candidates = [
      githubRawUrl(GITHUB_DATA_FILE, Date.now()),
      `data/menu.json?t=${Date.now()}`
    ];
    for (const url of candidates) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) return { data: normalizeManifest(await res.json()), sha: null };
      } catch (_) {}
    }
    return { data: createDefaultManifest(), sha: null };
  }

  async function githubSaveManifest(manifest, commitMessage, knownSha) {
    const normalized = normalizeManifest(manifest);
    await githubPutFile(
      GITHUB_DATA_FILE,
      utf8ToBase64(JSON.stringify(normalized, null, 2)),
      commitMessage,
      knownSha
    );
    notifyDataChanged();
    return normalized;
  }

  // ===========================================================================
  // MOTORE 2: SERVER WI-FI LOCALE + INDEXEDDB FALLBACK
  // ===========================================================================
  let detectedLocalBase = '';

  async function fetchLocalWifiServerInfo() {
    if (ACTIVE_MODE !== 'local') return null;
    const bases =
      window.location.protocol === 'file:'
        ? ['http://localhost:8765', 'http://127.0.0.1:8765']
        : [''];
    for (const base of bases) {
      try {
        const resp = await fetch(`${base}/api/info?t=${Date.now()}`, { cache: 'no-store' });
        if (!resp.ok) continue;
        const data = await resp.json();
        if (data && data.localServer) {
          detectedLocalBase = base;
          return data;
        }
      } catch (_) {}
    }
    return null;
  }

  let dbPromise = null;

  function openLocalDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'path' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Impossibile aprire archivio locale'));
    });
    return dbPromise;
  }

  function idbGet(storeName, key) {
    return openLocalDb().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, 'readonly');
          const req = tx.objectStore(storeName).get(key);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        })
    );
  }

  function idbPut(storeName, value) {
    return openLocalDb().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, 'readwrite');
          const req = tx.objectStore(storeName).put(value);
          req.onsuccess = () => resolve(value);
          req.onerror = () => reject(req.error);
        })
    );
  }

  function idbDelete(storeName, key) {
    return openLocalDb().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, 'readwrite');
          const req = tx.objectStore(storeName).delete(key);
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        })
    );
  }

  let localSeedPromise = null;

  async function ensureLocalSeeded() {
    if (localSeedPromise) return localSeedPromise;
    localSeedPromise = (async () => {
      const authSeeded = await idbGet('meta', 'auth_sergio_v4');
      if (!authSeeded) {
        const salt = generateUuid();
        const passwordHash = await hashPassword(LOCAL_DEFAULT_PASS, salt);
        await idbPut('meta', {
          key: 'admin_auth',
          value: { username: LOCAL_DEFAULT_USER, salt, passwordHash }
        });
        await idbPut('meta', { key: 'auth_sergio_v4', value: true });
      }

      const manifestRec = await idbGet('meta', 'manifest_v4');
      if (!manifestRec) {
        let initialPdf = null;
        try {
          const resp = await fetch(DEFAULT_PDF_ASSET, { cache: 'no-store' });
          if (resp.ok) {
            const blob = await resp.blob();
            const now = new Date().toISOString();
            const localPath = 'local/milano-initial.pdf';
            await idbPut('files', { path: localPath, blob, mimeType: 'application/pdf', updatedAt: now });
            initialPdf = {
              filename: DEFAULT_PDF_FILENAME,
              path: localPath,
              size: blob.size,
              pages: 6,
              updatedAt: now
            };
          }
        } catch (_) {}
        await idbPut('meta', { key: 'manifest_v4', value: createDefaultManifest(initialPdf) });
      }
    })();
    return localSeedPromise;
  }

  // ===========================================================================
  // API PUBBLICA MULTI-SEDE
  // ===========================================================================
  const DataService = {
    getMode: () => ACTIVE_MODE,
    isCloudMode: () => ACTIVE_MODE !== 'local',

    getModeInfo: () => ({
      mode: ACTIVE_MODE,
      isCloud: ACTIVE_MODE !== 'local',
      isGithub: GITHUB_MODE,
      isSupabase: false,
      label: GITHUB_MODE ? 'GitHub Pages (Gratis Per Sempre)' : 'Locale Wi-Fi (PC)',
      githubRepoSlug: GITHUB_MODE ? `${GITHUB_OWNER}/${GITHUB_REPO}` : '',
      defaultLocalUser: LOCAL_DEFAULT_USER
    }),

    onDataChanged,
    slugifyLocationId,

    buildLocationUrl(baseUrl, locationId, defaultLocationId) {
      const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '') + '/';
      if (!locationId) return cleanBase;
      return `${cleanBase}?sede=${encodeURIComponent(locationId)}`;
    },

    // --- AUTH ---
    async getSession() {
      const stored = readStoredSession();
      if (GITHUB_MODE) {
        return stored && stored.mode === 'github' && stored.token
          ? { authenticated: true, username: stored.username || GITHUB_OWNER, mode: 'github' }
          : { authenticated: false, mode: 'github' };
      }
      await ensureLocalSeeded();
      const refreshed = readStoredSession();
      return refreshed && refreshed.mode === 'local' && refreshed.authenticated
        ? { authenticated: true, username: refreshed.username || LOCAL_DEFAULT_USER, mode: 'local' }
        : { authenticated: false, mode: 'local' };
    },

    async login(usernameInput, passwordOrToken) {
      if (GITHUB_MODE) {
        const token = String(passwordOrToken || '').trim();
        if (!token) throw new Error('Inserisci la Chiave di Accesso Direttore (Token GitHub).');
        const repoInfo = await githubApi(
          `/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}`,
          { token }
        );
        if (!repoInfo || !repoInfo.permissions || !repoInfo.permissions.push) {
          throw new Error('Questa chiave non ha i permessi di scrittura sul repository.');
        }
        const identity = String(usernameInput || '').trim() || `Direzione (${GITHUB_OWNER})`;
        writeStoredSession({ mode: 'github', token, username: identity, loggedInAt: Date.now() });
        return { authenticated: true, username: identity, mode: 'github' };
      }

      const cleanUser = String(usernameInput || '').trim();
      const cleanPass = String(passwordOrToken || '');
      if (!cleanUser || !cleanPass) throw new Error('Inserisci User e Password.');

      await ensureLocalSeeded();
      const authRecord = await idbGet('meta', 'admin_auth');
      const auth = authRecord && authRecord.value;
      const expectedUser = (auth && (auth.username || '')).trim().toLowerCase();
      if (!auth || expectedUser !== cleanUser.toLowerCase()) {
        throw new Error('Credenziali non valide. Controlla User e Password.');
      }
      const computed = await hashPassword(cleanPass, auth.salt);
      if (computed !== auth.passwordHash) {
        throw new Error('Credenziali non valide. Controlla User e Password.');
      }
      const displayUser = auth.username || cleanUser;
      writeStoredSession({ mode: 'local', authenticated: true, username: displayUser, loggedInAt: Date.now() });
      return { authenticated: true, username: displayUser, mode: 'local' };
    },

    async logout() {
      writeStoredSession(null);
    },

    async updateLocalCredentials(currentPassword, newUser, newPassword) {
      if (ACTIVE_MODE !== 'local') throw new Error('Disponibile solo in Modalità Locale.');
      await ensureLocalSeeded();
      const authRecord = await idbGet('meta', 'admin_auth');
      const auth = authRecord && authRecord.value;
      const checkHash = await hashPassword(currentPassword, auth.salt);
      if (checkHash !== auth.passwordHash) throw new Error('La password attuale non è corretta.');
      if (!newPassword || newPassword.length < 8) throw new Error('La nuova password deve avere almeno 8 caratteri.');
      const nextSalt = generateUuid();
      const nextHash = await hashPassword(newPassword, nextSalt);
      const cleanUser = String(newUser || auth.username || LOCAL_DEFAULT_USER).trim();
      if (!cleanUser) throw new Error('Inserisci un User valido.');
      await idbPut('meta', {
        key: 'admin_auth',
        value: { username: cleanUser, salt: nextSalt, passwordHash: nextHash }
      });
      writeStoredSession({ mode: 'local', authenticated: true, username: cleanUser, loggedInAt: Date.now() });
      return { username: cleanUser };
    },

    // --- MANIFEST & SEDI ---
    async getManifest() {
      if (GITHUB_MODE) {
        const { data } = await githubReadManifest(Boolean(getGithubToken()));
        if (!data.publicUrl) {
          data.publicUrl = (CONFIG.PUBLIC_MENU_URL || '').trim() || `https://${GITHUB_OWNER}.github.io/${GITHUB_REPO}/`;
        }
        return data;
      }

      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo && wifiInfo.manifest) {
        const m = normalizeManifest(wifiInfo.manifest);
        if (!m.publicUrl && wifiInfo.wifiUrl) m.publicUrl = wifiInfo.wifiUrl;
        return m;
      }

      await ensureLocalSeeded();
      const rec = await idbGet('meta', 'manifest_v4');
      return normalizeManifest(rec && rec.value);
    },

    async saveManifestInternal(manifest, commitMessage, knownSha) {
      const normalized = normalizeManifest(manifest);
      if (GITHUB_MODE) {
        return githubSaveManifest(normalized, commitMessage, knownSha);
      }
      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo) {
        const resp = await fetch(`${detectedLocalBase}/api/manifest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(normalized)
        });
        if (!resp.ok) throw new Error('Impossibile salvare le sedi sul server locale.');
        notifyDataChanged();
        return normalized;
      }
      await ensureLocalSeeded();
      await idbPut('meta', { key: 'manifest_v4', value: normalized });
      notifyDataChanged();
      return normalized;
    },

    async getPublicUrl() {
      const m = await this.getManifest();
      return m.publicUrl || '';
    },

    async savePublicUrl(url) {
      const clean = String(url || '').trim();
      if (GITHUB_MODE) {
        const { data, sha } = await githubReadManifest(true);
        data.publicUrl = clean;
        await githubSaveManifest(data, 'Aggiornamento indirizzo pubblico', sha);
        return clean;
      }
      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo) {
        const resp = await fetch(`${detectedLocalBase}/api/public-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ publicUrl: clean })
        });
        if (!resp.ok) throw new Error('Errore salvataggio URL.');
        notifyDataChanged();
        return clean;
      }
      const m = await this.getManifest();
      m.publicUrl = clean;
      await this.saveManifestInternal(m, 'Aggiornamento URL pubblico');
      return clean;
    },

    async addLocation(name) {
      const cleanName = String(name || '').trim();
      if (!cleanName) throw new Error('Inserisci il nome della sede (es. Torino).');

      let manifest, sha;
      if (GITHUB_MODE) {
        const res = await githubReadManifest(true);
        manifest = res.data;
        sha = res.sha;
      } else {
        manifest = await this.getManifest();
      }

      const baseSlug = slugifyLocationId(cleanName);
      let id = baseSlug;
      let n = 2;
      while (manifest.locations.some((l) => l.id === id)) {
        id = `${baseSlug}-${n++}`;
      }

      const created = { id, name: cleanName, activePdf: null };
      manifest.locations.push(created);
      await this.saveManifestInternal(manifest, `Nuova sede: ${cleanName}`, sha);
      return created;
    },

    async renameLocation(locationId, newName) {
      const cleanName = String(newName || '').trim();
      if (!cleanName) throw new Error('Inserisci un nome valido per la sede.');

      let manifest, sha;
      if (GITHUB_MODE) {
        const res = await githubReadManifest(true);
        manifest = res.data;
        sha = res.sha;
      } else {
        manifest = await this.getManifest();
      }

      const loc = manifest.locations.find((l) => l.id === locationId);
      if (!loc) throw new Error('Sede non trovata.');
      loc.name = cleanName;
      await this.saveManifestInternal(manifest, `Rinomina sede: ${cleanName}`, sha);
      return loc;
    },

    async deleteLocation(locationId) {
      let manifest, sha;
      if (GITHUB_MODE) {
        const res = await githubReadManifest(true);
        manifest = res.data;
        sha = res.sha;
      } else {
        manifest = await this.getManifest();
      }

      if (manifest.locations.length <= 1) {
        throw new Error('Deve rimanere attiva almeno una sede.');
      }
      const target = manifest.locations.find((l) => l.id === locationId);
      if (!target) return;

      manifest.locations = manifest.locations.filter((l) => l.id !== locationId);
      if (manifest.defaultLocationId === locationId) {
        manifest.defaultLocationId = manifest.locations[0].id;
      }

      await this.saveManifestInternal(manifest, `Rimozione sede: ${target.name}`, sha);

      if (GITHUB_MODE && target.activePdf && target.activePdf.path) {
        githubDeleteFile(target.activePdf.path, `Rimozione PDF sede ${target.name}`).catch(() => {});
      }
    },

    async setDefaultLocation(locationId) {
      let manifest, sha;
      if (GITHUB_MODE) {
        const res = await githubReadManifest(true);
        manifest = res.data;
        sha = res.sha;
      } else {
        manifest = await this.getManifest();
      }
      if (!manifest.locations.some((l) => l.id === locationId)) throw new Error('Sede non trovata.');
      manifest.defaultLocationId = locationId;
      await this.saveManifestInternal(manifest, `Sede predefinita: ${locationId}`, sha);
    },

    // --- PDF PER SEDE ---
    async getLocationPdfSource(location) {
      if (!location || !location.activePdf) return null;
      const meta = location.activePdf;

      if (GITHUB_MODE) {
        if (meta.url) return `${meta.url}${meta.url.includes('?') ? '&' : '?'}t=${Date.now()}`;
        if (meta.path) return githubRawUrl(meta.path, Date.now());
        return null;
      }

      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo && meta.path) {
        const prefix = detectedLocalBase ? `${detectedLocalBase}/` : '';
        return `${prefix}${meta.path}?v=${encodeURIComponent(meta.updatedAt || '')}&t=${Date.now()}`;
      }

      await ensureLocalSeeded();
      if (meta.path) {
        const fileRec = await idbGet('files', meta.path);
        if (fileRec && fileRec.blob) return fileRec.blob;
      }
      return null;
    },

    async publishLocationPdf(locationId, { file, pages = 1 }) {
      const now = new Date().toISOString();
      const ts = Date.now();
      const safeLocId = slugifyLocationId(locationId);

      if (GITHUB_MODE) {
        const { data, sha } = await githubReadManifest(true);
        const loc = data.locations.find((l) => l.id === locationId);
        if (!loc) throw new Error('Sede non trovata.');

        const prevPath = loc.activePdf && loc.activePdf.path;
        const repoPath = `data/pdfs/menu-${safeLocId}-${ts}.pdf`;
        const bytes = new Uint8Array(await file.arrayBuffer());

        await githubPutFile(repoPath, bytesToBase64(bytes), `Aggiornamento PDF sede ${loc.name} (${file.name})`);

        const nextMeta = {
          filename: file.name,
          path: repoPath,
          url: githubRawUrl(repoPath, ts),
          size: file.size,
          pages,
          updatedAt: now
        };
        loc.activePdf = nextMeta;

        await githubSaveManifest(data, `Pubblicazione menù sede ${loc.name}`, sha);

        if (prevPath && prevPath !== repoPath && prevPath.startsWith('data/pdfs/menu-') && !prevPath.endsWith('wincity.pdf')) {
          githubDeleteFile(prevPath, `Rimozione vecchio PDF sede ${loc.name}`).catch(() => {});
        }
        return nextMeta;
      }

      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo) {
        const resp = await fetch(`${detectedLocalBase}/api/upload-pdf`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/pdf',
            'X-Filename': encodeURIComponent(file.name),
            'X-Pages': String(pages || 1),
            'X-Location-Id': encodeURIComponent(locationId)
          },
          body: file
        });
        if (!resp.ok) {
          let errMsg = 'Errore salvataggio PDF sul server locale.';
          try {
            const j = await resp.json();
            if (j && j.error) errMsg = j.error;
          } catch (_) {}
          throw new Error(errMsg);
        }
        const saved = await resp.json();
        notifyDataChanged();
        return saved.activePdf;
      }

      await ensureLocalSeeded();
      const manifest = await this.getManifest();
      const loc = manifest.locations.find((l) => l.id === locationId);
      if (!loc) throw new Error('Sede non trovata.');
      const prevPath = loc.activePdf && loc.activePdf.path;
      const localPath = `local/menu-${safeLocId}-${ts}.pdf`;
      await idbPut('files', { path: localPath, blob: file, mimeType: 'application/pdf', updatedAt: now });
      loc.activePdf = { filename: file.name, path: localPath, size: file.size, pages, updatedAt: now };
      await idbPut('meta', { key: 'manifest_v4', value: manifest });
      if (prevPath && prevPath !== localPath) await idbDelete('files', prevPath).catch(() => {});
      notifyDataChanged();
      return loc.activePdf;
    },

    // --- STATISTICHE SCANSIONI QR PER SEDE ---
    async getScanStats(locations = []) {
      const d = new Date();
      const todayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

      if (GITHUB_MODE) {
        const owner = GITHUB_OWNER.toLowerCase().replace(/[^a-z0-9\-]/g, '');
        const repo = GITHUB_REPO.toLowerCase().replace(/[^a-z0-9\-]/g, '');
        const ns = `wincity-${owner}-${repo}`;

        const fetchCount = async (key) => {
          try {
            const res = await fetch(`https://abacus.jasoncameron.dev/get/${encodeURIComponent(ns)}/${encodeURIComponent(key)}`, { cache: 'no-store' });
            if (!res.ok) return 0;
            const j = await res.json();
            return Number(j && j.value) || 0;
          } catch (_) {
            return 0;
          }
        };

        const rows = await Promise.all(
          locations.map(async (loc) => {
            const safeId = slugifyLocationId(loc.id);
            const [total, today] = await Promise.all([
              fetchCount(`sede-${safeId}`),
              fetchCount(`day-${todayKey}-${safeId}`)
            ]);
            return { id: loc.id, name: loc.name, total, today };
          })
        );

        const totalScans = rows.reduce((s, r) => s + r.total, 0);
        const todayScans = rows.reduce((s, r) => s + r.today, 0);
        return {
          mode: 'cloud',
          todayKey,
          totalScans,
          todayScans,
          rows: rows.map((r) => ({
            ...r,
            pct: totalScans > 0 ? Math.round((r.total / totalScans) * 100) : 0
          }))
        };
      }

      // Modalità Server Locale Wi-Fi
      const wifiInfo = await fetchLocalWifiServerInfo();
      let totalsMap = {};
      let todayMap = {};
      if (wifiInfo) {
        try {
          const resp = await fetch(`${detectedLocalBase}/api/stats?t=${Date.now()}`, { cache: 'no-store' });
          if (resp.ok) {
            const data = await resp.json();
            totalsMap = (data && data.totals) || {};
            const tk = (data && data.todayKey) || todayKey;
            todayMap = (data && data.daily && data.daily[tk]) || {};
          }
        } catch (_) {}
      }

      const rows = locations.map((loc) => ({
        id: loc.id,
        name: loc.name,
        total: Number(totalsMap[loc.id]) || 0,
        today: Number(todayMap[loc.id]) || 0
      }));
      const totalScans = rows.reduce((s, r) => s + r.total, 0);
      const todayScans = rows.reduce((s, r) => s + r.today, 0);
      return {
        mode: 'local',
        todayKey,
        totalScans,
        todayScans,
        rows: rows.map((r) => ({
          ...r,
          pct: totalScans > 0 ? Math.round((r.total / totalScans) * 100) : 0
        }))
      };
    },

    async resetLocalStats() {
      if (GITHUB_MODE) throw new Error('In modalità online i contatori sono cumulativi permanenti.');
      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo) {
        await fetch(`${detectedLocalBase}/api/stats/reset`, { method: 'POST' });
        notifyDataChanged();
      }
    }
  };

  global.DataService = DataService;
})(window);
