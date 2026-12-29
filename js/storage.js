/**
 * Livello dati per Menù PDF Diretto via QR Code
 *
 * Supporta 3 modalità:
 * 1. GITHUB PAGES (Consigliata — 100% gratis per sempre, senza dominio e senza pause)
 * 2. SUPABASE CLOUD (Alternativa gratuita)
 * 3. LOCALE (IndexedDB nel browser, parte subito con il PDF reale importato)
 */
(function (global) {
  'use strict';

  const CONFIG = global.APP_CONFIG || {};

  const GITHUB_OWNER = (CONFIG.GITHUB_OWNER || '').trim();
  const GITHUB_REPO = (CONFIG.GITHUB_REPO || '').trim();
  const GITHUB_BRANCH = (CONFIG.GITHUB_BRANCH || 'main').trim();
  const GITHUB_MODE = Boolean(GITHUB_OWNER && GITHUB_REPO);

  const SUPABASE_URL = (CONFIG.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const SUPABASE_ANON_KEY = (CONFIG.SUPABASE_ANON_KEY || '').trim();
  const STORAGE_BUCKET = (CONFIG.STORAGE_BUCKET || 'menus').trim();
  const SUPABASE_MODE = !GITHUB_MODE && Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

  const ACTIVE_MODE = GITHUB_MODE ? 'github' : SUPABASE_MODE ? 'supabase' : 'local';

  const SESSION_STORAGE_KEY = 'menu_pdf_session_v3';
  const SYNC_STORAGE_KEY = 'menu_pdf_sync_v3';
  const IDB_NAME = 'MenuPdfDirettoDB_v3';
  const IDB_VERSION = 1;
  const DEFAULT_PDF_ASSET = 'data/pdfs/menu-food-drink-wincity.pdf';
  const DEFAULT_PDF_FILENAME = 'menu-food-drink-wincity.pdf';

  const LOCAL_DEFAULT_USER = 'Sergio';
  const LOCAL_DEFAULT_PASS = 'Spingereenonpiangere';

  let syncChannel = null;
  try {
    syncChannel = new BroadcastChannel('menu-pdf-diretto-sync');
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
  // MOTORE 1: GITHUB PAGES (GRATIS PER SEMPRE, SENZA DOMINIO E SENZA PAUSE)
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
        else if (res.status === 403) msg = 'Permessi insufficienti sul repository GitHub (verifica Contents: Read & Write).';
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
        return { data: JSON.parse(base64ToUtf8(res.content)), sha: res.sha };
      } catch (err) {
        if (err && err.status === 404) return { data: { publicUrl: '', activePdf: null }, sha: null };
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
        if (res.ok) return { data: await res.json(), sha: null };
      } catch (_) {}
    }
    return { data: { publicUrl: '', activePdf: null }, sha: null };
  }

  // ===========================================================================
  // MOTORE 2: LOCALE (IndexedDB)
  // ===========================================================================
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
        writeStoredSession(null);
      }

      const seeded = await idbGet('meta', 'seeded_v3');
      if (seeded) return;

      await idbPut('meta', {
        key: 'public_url',
        value: (CONFIG.PUBLIC_MENU_URL || '').trim()
      });

      // Carica subito il vero PDF importato (menu-food-drink-wincity.pdf)
      try {
        const resp = await fetch(DEFAULT_PDF_ASSET, { cache: 'no-store' });
        if (resp.ok) {
          const blob = await resp.blob();
          const now = new Date().toISOString();
          const localPath = 'local/active-menu.pdf';
          await idbPut('files', {
            path: localPath,
            blob,
            mimeType: 'application/pdf',
            updatedAt: now
          });
          await idbPut('meta', {
            key: 'active_pdf',
            value: {
              filename: DEFAULT_PDF_FILENAME,
              path: localPath,
              size: blob.size,
              pages: 6,
              updatedAt: now
            }
          });
        }
      } catch (_) {}

      await idbPut('meta', { key: 'seeded_v3', value: true });
    })();
    return localSeedPromise;
  }

  // ===========================================================================
  // MOTORE 3: SUPABASE CLOUD (Opzionale)
  // ===========================================================================
  async function getValidSupabaseToken() {
    const s = readStoredSession();
    if (!s || s.mode !== 'supabase' || !s.access_token) return null;
    return s.access_token;
  }

  async function supabaseRequest(path, { method = 'GET', body, auth = false, headers = {} } = {}) {
    const reqHeaders = { apikey: SUPABASE_ANON_KEY, ...headers };
    if (auth) {
      const token = await getValidSupabaseToken();
      if (!token) throw new Error('Sessione scaduta. Effettua nuovamente l’accesso.');
      reqHeaders.Authorization = `Bearer ${token}`;
    } else {
      reqHeaders.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
    }
    if (body && !(body instanceof Blob) && typeof body !== 'string') {
      reqHeaders['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(`${SUPABASE_URL}${path}`, { method, headers: reqHeaders, body });
    if (!res.ok) throw new Error(`Errore Supabase (${res.status})`);
    const ct = res.headers.get('content-type') || '';
    if (res.status === 204 || !ct.includes('application/json')) return null;
    return res.json();
  }

  // ===========================================================================
  // RILEVAMENTO SERVER WI-FI LOCALE (condivisione PDF in tempo reale con cellulari)
  // Supporta sia http://localhost:8765 / http://192.168.x.x:8765 sia file://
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

  // ===========================================================================
  // API PUBBLICA SEMPLIFICATA
  // ===========================================================================
  const DataService = {
    getMode: () => ACTIVE_MODE,
    isCloudMode: () => ACTIVE_MODE !== 'local',

    getModeInfo: () => ({
      mode: ACTIVE_MODE,
      isCloud: ACTIVE_MODE !== 'local',
      isGithub: GITHUB_MODE,
      isSupabase: SUPABASE_MODE,
      label:
        ACTIVE_MODE === 'github'
          ? 'GitHub Pages (Gratis Per Sempre)'
          : ACTIVE_MODE === 'supabase'
          ? 'Cloud Online (Supabase)'
          : 'Anteprima Locale (PC)',
      githubRepoSlug: GITHUB_MODE ? `${GITHUB_OWNER}/${GITHUB_REPO}` : '',
      defaultLocalUser: LOCAL_DEFAULT_USER
    }),

    onDataChanged,

    async getSession() {
      const stored = readStoredSession();
      if (GITHUB_MODE) {
        return stored && stored.mode === 'github' && stored.token
          ? { authenticated: true, username: stored.username || GITHUB_OWNER, mode: 'github' }
          : { authenticated: false, mode: 'github' };
      }
      if (SUPABASE_MODE) {
        return stored && stored.mode === 'supabase' && stored.access_token
          ? { authenticated: true, username: stored.username || stored.email, mode: 'supabase' }
          : { authenticated: false, mode: 'supabase' };
      }
      await ensureLocalSeeded();
      const refreshed = readStoredSession();
      return refreshed && refreshed.mode === 'local' && refreshed.authenticated
        ? { authenticated: true, username: refreshed.username || refreshed.email, mode: 'local' }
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
        const identity = String(usernameInput || '').trim() || `Direttore (${GITHUB_OWNER})`;
        writeStoredSession({ mode: 'github', token, username: identity, loggedInAt: Date.now() });
        return { authenticated: true, username: identity, mode: 'github' };
      }

      const cleanUser = String(usernameInput || '').trim();
      const cleanPass = String(passwordOrToken || '');
      if (!cleanUser || !cleanPass) throw new Error('Inserisci User e Password.');

      if (SUPABASE_MODE) {
        const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
          method: 'POST',
          headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: cleanUser.toLowerCase(), password: cleanPass })
        });
        if (!res.ok) throw new Error('Credenziali non valide. Controlla User e Password.');
        const data = await res.json();
        writeStoredSession({
          mode: 'supabase',
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          username: (data.user && data.user.email) || cleanUser
        });
        return { authenticated: true, username: cleanUser, mode: 'supabase' };
      }

      await ensureLocalSeeded();
      const authRecord = await idbGet('meta', 'admin_auth');
      const auth = authRecord && authRecord.value;
      const expectedUser = (auth && (auth.username || auth.email || '')).trim().toLowerCase();
      if (!auth || expectedUser !== cleanUser.toLowerCase()) {
        throw new Error('Credenziali non valide. Controlla User e Password.');
      }
      const computed = await hashPassword(cleanPass, auth.salt);
      if (computed !== auth.passwordHash) {
        throw new Error('Credenziali non valide. Controlla User e Password.');
      }
      const displayUser = auth.username || auth.email || cleanUser;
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

    async getPublicUrl() {
      if (GITHUB_MODE) {
        const { data } = await githubReadManifest(Boolean(getGithubToken()));
        return (data && data.publicUrl) || `https://${GITHUB_OWNER}.github.io/${GITHUB_REPO}/`;
      }
      if (SUPABASE_MODE) {
        const rows = await supabaseRequest('/rest/v1/restaurant_settings?id=eq.1&select=public_url');
        return (rows && rows[0] && rows[0].public_url) || '';
      }
      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo) {
        const saved = wifiInfo.manifest && wifiInfo.manifest.publicUrl ? wifiInfo.manifest.publicUrl.trim() : '';
        return saved || wifiInfo.wifiUrl || '';
      }
      await ensureLocalSeeded();
      const rec = await idbGet('meta', 'public_url');
      return (rec && rec.value) || '';
    },

    async savePublicUrl(url) {
      const clean = String(url || '').trim();
      if (GITHUB_MODE) {
        const { data, sha } = await githubReadManifest(true);
        const next = { ...(data || {}), publicUrl: clean };
        await githubPutFile(GITHUB_DATA_FILE, utf8ToBase64(JSON.stringify(next, null, 2)), 'Aggiornamento URL pubblico QR', sha);
        notifyDataChanged();
        return clean;
      }
      if (SUPABASE_MODE) {
        await supabaseRequest('/rest/v1/restaurant_settings?id=eq.1', {
          method: 'PATCH',
          auth: true,
          body: { public_url: clean, updated_at: new Date().toISOString() }
        });
        notifyDataChanged();
        return clean;
      }
      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo) {
        const resp = await fetch(`${detectedLocalBase}/api/public-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ publicUrl: clean })
        });
        if (!resp.ok) throw new Error('Impossibile salvare URL sul server locale.');
        notifyDataChanged();
        return clean;
      }
      await ensureLocalSeeded();
      await idbPut('meta', { key: 'public_url', value: clean });
      notifyDataChanged();
      return clean;
    },

    /**
     * Restituisce il PDF attivo pronto per la visualizzazione diretta ({ meta, source })
     */
    async getActiveMenuPdf() {
      if (GITHUB_MODE) {
        const { data } = await githubReadManifest(Boolean(getGithubToken()));
        const meta = data && data.activePdf;
        if (!meta || (!meta.url && !meta.path)) return { meta: null, source: null };
        const source = meta.url || githubRawUrl(meta.path, encodeURIComponent(meta.updatedAt || ''));
        return { meta, source };
      }

      if (SUPABASE_MODE) {
        const rows = await supabaseRequest('/rest/v1/menu_categories?select=*&order=sort_order.asc&limit=1');
        const row = rows && rows[0];
        if (!row || !row.pdf_url) return { meta: null, source: null };
        return {
          meta: {
            filename: row.pdf_filename || 'menu.pdf',
            path: row.pdf_path,
            url: row.pdf_url,
            size: row.pdf_size,
            pages: row.pdf_pages,
            updatedAt: row.pdf_updated_at
          },
          source: row.pdf_url
        };
      }

      // Se è attivo il server locale Wi-Fi, legge direttamente il PDF condiviso su disco (senza cache)!
      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo && wifiInfo.manifest && wifiInfo.manifest.activePdf && wifiInfo.manifest.activePdf.path) {
        const meta = wifiInfo.manifest.activePdf;
        const prefix = detectedLocalBase ? `${detectedLocalBase}/` : '';
        return { meta, source: `${prefix}${meta.path}?v=${encodeURIComponent(meta.updatedAt || '')}&t=${Date.now()}` };
      }

      await ensureLocalSeeded();
      const metaRec = await idbGet('meta', 'active_pdf');
      const meta = metaRec && metaRec.value;
      if (meta && meta.path) {
        const fileRec = await idbGet('files', meta.path);
        if (fileRec && fileRec.blob) {
          return { meta, source: fileRec.blob };
        }
      }

      return {
        meta: {
          filename: DEFAULT_PDF_FILENAME,
          path: DEFAULT_PDF_ASSET,
          size: 1376318,
          pages: 6,
          updatedAt: new Date().toISOString()
        },
        source: `${DEFAULT_PDF_ASSET}?v=${Date.now()}`
      };
    },

    /**
     * Sostituisce e pubblica immediatamente il nuovo PDF del menù
     */
    async publishActiveMenuPdf({ file, pages = 1 }) {
      const now = new Date().toISOString();
      const ts = Date.now();

      if (GITHUB_MODE) {
        const { data, sha } = await githubReadManifest(true);
        const prevPath = data && data.activePdf && data.activePdf.path;
        const repoPath = `data/pdfs/menu-${ts}.pdf`;
        const bytes = new Uint8Array(await file.arrayBuffer());

        await githubPutFile(repoPath, bytesToBase64(bytes), `Aggiornamento PDF menù (${file.name})`);

        const nextMeta = {
          filename: file.name,
          path: repoPath,
          url: githubRawUrl(repoPath, ts),
          size: file.size,
          pages,
          updatedAt: now
        };
        const nextManifest = {
          publicUrl: (data && data.publicUrl) || '',
          activePdf: nextMeta
        };

        await githubPutFile(
          GITHUB_DATA_FILE,
          utf8ToBase64(JSON.stringify(nextManifest, null, 2)),
          'Pubblicazione nuovo menù PDF',
          sha
        );

        if (prevPath && prevPath !== repoPath) {
          githubDeleteFile(prevPath, 'Rimozione PDF precedente').catch(() => {});
        }
        notifyDataChanged();
        return nextMeta;
      }

      if (SUPABASE_MODE) {
        const rows = await supabaseRequest('/rest/v1/menu_categories?select=*&order=sort_order.asc&limit=1');
        const target = rows && rows[0];
        if (!target) throw new Error('Tabella menù non inizializzata su Supabase.');
        const storagePath = `pdfs/menu-${ts}.pdf`;
        await supabaseRequest(`/storage/v1/object/${encodeURIComponent(STORAGE_BUCKET)}/${storagePath}`, {
          method: 'POST',
          auth: true,
          headers: { 'Content-Type': 'application/pdf', 'x-upsert': 'true' },
          body: file
        });
        const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${encodeURIComponent(STORAGE_BUCKET)}/${storagePath}?v=${ts}`;
        await supabaseRequest(`/rest/v1/menu_categories?id=eq.${encodeURIComponent(target.id)}`, {
          method: 'PATCH',
          auth: true,
          body: {
            pdf_url: publicUrl,
            pdf_path: storagePath,
            pdf_filename: file.name,
            pdf_size: file.size,
            pdf_pages: pages,
            pdf_updated_at: now,
            updated_at: now
          }
        });
        notifyDataChanged();
        return { filename: file.name, path: storagePath, url: publicUrl, size: file.size, pages, updatedAt: now };
      }

      // Se è attivo il server locale Wi-Fi, salva il PDF su disco così TUTTI i cellulari vedono subito il nuovo file!
      const wifiInfo = await fetchLocalWifiServerInfo();
      if (wifiInfo) {
        const resp = await fetch(`${detectedLocalBase}/api/upload-pdf`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/pdf',
            'X-Filename': encodeURIComponent(file.name),
            'X-Pages': String(pages || 1)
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
      const prevRec = await idbGet('meta', 'active_pdf');
      const prevPath = prevRec && prevRec.value && prevRec.value.path;
      const localPath = `local/menu-${ts}.pdf`;

      await idbPut('files', {
        path: localPath,
        blob: file,
        mimeType: 'application/pdf',
        updatedAt: now
      });

      const nextMeta = {
        filename: file.name,
        path: localPath,
        size: file.size,
        pages,
        updatedAt: now
      };
      await idbPut('meta', { key: 'active_pdf', value: nextMeta });

      if (prevPath && prevPath !== localPath) {
        await idbDelete('files', prevPath).catch(() => {});
      }
      notifyDataChanged();
      return nextMeta;
    }
  };

  global.DataService = DataService;
})(window);
