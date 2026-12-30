/**
 * Controller Area Admin Multi-Sede (Milano, Roma, Firenze + aggiunta sedi)
 */
(function () {
  'use strict';

  const DEFAULT_STAND_BG_SRC = 'data/sfondo-espositore.jpg?v=13';
  const STAT_BAR_PALETTE = ['#D9272E', '#B88E3F', '#157A3E', '#2563EB', '#7C3AED', '#0F766E', '#EA580C', '#334155'];

  const state = {
    session: null,
    manifest: null,
    selectedLocationId: null,
    activeTab: 'pdf',
    pendingDraft: null,
    previewViewer: null,
    locationModalMode: 'add', // 'add' | 'rename'
    confirmCallback: null,
    customStandBgUrl: null,
    statsData: null,
    statsMetric: 'total' // 'total' | 'today'
  };

  const $ = (id) => document.getElementById(id);

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : ''}`;
    el.textContent = message;
    $('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function formatDateTime(iso) {
    if (!iso) return '';
    try {
      return new Intl.DateTimeFormat('it-IT', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date(iso));
    } catch (_) {
      return '';
    }
  }

  function getSelectedLocation() {
    if (!state.manifest || !state.manifest.locations || !state.manifest.locations.length) return null;
    return (
      state.manifest.locations.find((l) => l.id === state.selectedLocationId) ||
      state.manifest.locations.find((l) => l.id === state.manifest.defaultLocationId) ||
      state.manifest.locations[0]
    );
  }

  function getDefaultBaseUrl() {
    if (window.APP_CONFIG && window.APP_CONFIG.PUBLIC_MENU_URL) {
      return window.APP_CONFIG.PUBLIC_MENU_URL;
    }
    try {
      const url = new URL('index.html', window.location.href);
      return url.href.replace(/index\.html$/i, '');
    } catch (_) {
      return 'https://eliatiziana-work.github.io/Menu/';
    }
  }

  function getEffectiveBaseUrl() {
    const saved = state.manifest && state.manifest.publicUrl ? state.manifest.publicUrl.trim() : '';
    return saved || getDefaultBaseUrl();
  }

  function getSelectedLocationQrUrl() {
    const loc = getSelectedLocation();
    const base = getEffectiveBaseUrl();
    if (!loc) return base;
    return window.DataService.buildLocationUrl(base, loc.id, state.manifest.defaultLocationId);
  }

  // ===========================================================================
  // INIT & AUTH
  // ===========================================================================
  async function init() {
    const modeInfo = window.DataService.getModeInfo();
    if (modeInfo.isGithub) {
      $('loginUserGroup').classList.add('hidden');
      $('loginUser').required = false;
      $('loginPasswordLabel').textContent = 'Chiave di Accesso Direttore (Token GitHub)';
      $('loginPassword').placeholder = 'github_pat_...';
      $('githubTokenHelp').classList.remove('hidden');
    }

    const session = await window.DataService.getSession();
    if (session.authenticated) {
      await enterDashboard(session);
    } else {
      $('dashboardView').classList.add('hidden');
      $('loginView').classList.remove('hidden');
    }
  }

  async function enterDashboard(session) {
    state.session = session;
    $('loginView').classList.add('hidden');
    $('dashboardView').classList.remove('hidden');

    const modeInfo = window.DataService.getModeInfo();
    $('modePill').classList.toggle('cloud', modeInfo.isCloud);
    $('modePillText').textContent = modeInfo.label;
    $('topbarDirectorUser').textContent = `Utente: ${session.username || 'Admin'}`;

    $('localSecurityBlock').classList.toggle('hidden', modeInfo.isCloud);
    $('cloudSecurityBlock').classList.toggle('hidden', !modeInfo.isCloud);
    $('securityStatusDesc').textContent = modeInfo.isGithub
      ? `Connesso a GitHub Pages (${modeInfo.githubRepoSlug}) — 100% gratis per sempre, gestione Multi-Sede attiva.`
      : 'Modalità Locale Wi-Fi Multi-Sede attiva.';

    if (!modeInfo.isCloud && session.username) {
      $('secUser').value = session.username;
    }

    await refreshAll();
    window.PDFViewer.ensurePdfJs().catch(() => {});
  }

  async function refreshAll() {
    state.manifest = await window.DataService.getManifest();
    const loc = getSelectedLocation();
    state.selectedLocationId = loc ? loc.id : null;

    renderLocationsBar();
    renderSelectedLocationPanel();
    updateQrStudio();
    if (state.activeTab === 'stats') {
      await loadAndRenderStats(false);
    }
  }

  // ===========================================================================
  // BARRA SELETTORE SEDI
  // ===========================================================================
  function renderLocationsBar() {
    const container = $('locationsPills');
    const locs = (state.manifest && state.manifest.locations) || [];
    const withPdfCount = locs.filter((l) => Boolean(l.activePdf)).length;
    $('locationsSummaryText').textContent = `${locs.length} ${locs.length === 1 ? 'sede' : 'sedi'} · ${withPdfCount} con menù pubblicato`;

    container.innerHTML = '';

    locs.forEach((loc) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `loc-pill ${loc.id === state.selectedLocationId ? 'active' : ''}`;
      const isDefault = loc.id === state.manifest.defaultLocationId;

      const dot = document.createElement('span');
      dot.className = `loc-dot ${loc.activePdf ? 'has-pdf' : ''}`;
      dot.title = loc.activePdf ? 'Menù PDF attivo' : 'Nessun PDF caricato';

      const label = document.createElement('span');
      label.textContent = isDefault ? `${loc.name} ★` : loc.name;

      btn.appendChild(dot);
      btn.appendChild(label);
      btn.addEventListener('click', () => {
        state.selectedLocationId = loc.id;
        $('uploadErrorBox').classList.add('hidden');
        renderLocationsBar();
        renderSelectedLocationPanel();
        updateQrStudio();
      });
      container.appendChild(btn);
    });

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'loc-pill loc-pill-add';
    addBtn.textContent = '+ Aggiungi Sede';
    addBtn.addEventListener('click', () => openLocationModal('add'));
    container.appendChild(addBtn);
  }

  function renderSelectedLocationPanel() {
    const loc = getSelectedLocation();
    if (!loc) return;

    const isDefault = loc.id === state.manifest.defaultLocationId;
    const sedeQuery = `?sede=${encodeURIComponent(loc.id)}`;
    $('btnOpenMenuTop').href = `index.html${sedeQuery}`;
    $('btnOpenMenuTop').textContent = `Apri Menù ${loc.name} ↗`;
    $('btnOpenQrTop').href = `qr.html${sedeQuery}`;

    $('pdfCardHeading').textContent = `Menù PDF — ${loc.name}`;
    $('pdfCardSub').textContent = `Chi scansiona il QR code sui tavoli della sede "${loc.name}" apre direttamente questo file PDF.`;

    $('btnSetDefaultLocation').classList.toggle('hidden', isDefault);
    $('btnDeleteLocation').disabled = state.manifest.locations.length <= 1;

    const meta = loc.activePdf;
    if (!meta) {
      $('activePdfBadge').className = 'status-badge no-pdf';
      $('activePdfBadge').textContent = 'Nessun PDF';
      $('activePdfFilename').textContent = `Nessun menù caricato per ${loc.name}`;
      $('activePdfMeta').textContent = 'Clicca "Carica / Sostituisci PDF" o trascina qui il PDF di questa sede.';
      $('btnPreviewCurrentPdf').disabled = true;
      return;
    }

    $('activePdfBadge').className = 'status-badge published';
    $('activePdfBadge').textContent = 'Pubblicato · Attivo';
    $('activePdfFilename').textContent = meta.filename || 'menu.pdf';
    const parts = [];
    if (meta.pages) parts.push(`${meta.pages} ${meta.pages === 1 ? 'pagina' : 'pagine'}`);
    if (meta.size) parts.push(window.FileValidator.formatBytes(meta.size));
    if (meta.updatedAt) parts.push(`Aggiornato il ${formatDateTime(meta.updatedAt)}`);
    $('activePdfMeta').textContent = parts.join(' · ');
    $('btnPreviewCurrentPdf').disabled = false;
  }

  // ===========================================================================
  // TABS
  // ===========================================================================
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `tab-${tabName}`);
    });
    const locBar = $('locationsBarSection');
    if (locBar) {
      locBar.classList.toggle('hidden', tabName === 'stats' || tabName === 'security');
    }
    if (tabName === 'qrcode') updateQrStudio();
    if (tabName === 'stats') loadAndRenderStats(false);
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // ===========================================================================
  // LOGIN / LOGOUT
  // ===========================================================================
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('loginError');
    errBox.classList.add('hidden');
    const btn = $('btnLoginSubmit');
    btn.disabled = true;
    btn.textContent = 'Verifica in corso…';

    try {
      const session = await window.DataService.login(
        $('loginUser').value,
        $('loginPassword').value
      );
      $('loginPassword').value = '';
      await enterDashboard(session);
      showToast('Accesso effettuato.', 'success');
    } catch (err) {
      errBox.textContent = err.message || 'Credenziali non valide.';
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Accedi';
    }
  });

  $('btnLogout').addEventListener('click', async () => {
    await window.DataService.logout();
    state.session = null;
    $('dashboardView').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    showToast('Disconnessione completata.');
  });

  // ===========================================================================
  // AGGIUNGI / RINOMINA / ELIMINA / PREDEFINITA SEDE
  // ===========================================================================
  function openLocationModal(mode) {
    state.locationModalMode = mode;
    const loc = getSelectedLocation();
    if (mode === 'rename' && loc) {
      $('locationModalTitle').textContent = `Rinomina sede "${loc.name}"`;
      $('locationNameInput').value = loc.name;
      $('locationModalHelp').textContent = 'Il QR code permanente della sede non cambierà.';
    } else {
      $('locationModalTitle').textContent = 'Aggiungi Nuova Sede';
      $('locationNameInput').value = '';
      $('locationModalHelp').textContent = 'Verrà creato un QR code permanente dedicato solo a questa sede (es. ?sede=torino).';
    }
    $('locationModal').classList.remove('hidden');
    $('locationNameInput').focus();
  }

  $('btnCancelLocationModal').addEventListener('click', () => $('locationModal').classList.add('hidden'));

  $('locationModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('locationNameInput').value.trim();
    if (!name) return;
    const saveBtn = $('btnSaveLocationModal');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvataggio…';

    try {
      if (state.locationModalMode === 'rename') {
        const loc = getSelectedLocation();
        await window.DataService.renameLocation(loc.id, name);
        showToast(`Sede rinominata in "${name}".`, 'success');
      } else {
        const created = await window.DataService.addLocation(name);
        state.selectedLocationId = created.id;
        showToast(`Nuova sede "${created.name}" aggiunta! Carica ora il suo PDF.`, 'success');
      }
      $('locationModal').classList.add('hidden');
      await refreshAll();
    } catch (err) {
      showToast(err.message || 'Errore salvataggio sede.', 'error');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Salva';
    }
  });

  $('btnRenameLocation').addEventListener('click', () => openLocationModal('rename'));

  $('btnSetDefaultLocation').addEventListener('click', async () => {
    const loc = getSelectedLocation();
    if (!loc) return;
    try {
      await window.DataService.setDefaultLocation(loc.id);
      await refreshAll();
      showToast(`"${loc.name}" impostata come sede principale.`, 'success');
    } catch (err) {
      showToast(err.message || 'Errore aggiornamento sede principale.', 'error');
    }
  });

  $('btnDeleteLocation').addEventListener('click', () => {
    const loc = getSelectedLocation();
    if (!loc) return;
    $('confirmModalTitle').textContent = `Elimina sede "${loc.name}"`;
    $('confirmModalText').textContent = `Sei sicuro di voler eliminare definitivamente la sede "${loc.name}" e il suo menù PDF? Le altre sedi non verranno toccate.`;
    $('btnConfirmOk').textContent = 'Elimina';
    state.confirmCallback = async () => {
      await window.DataService.deleteLocation(loc.id);
      state.selectedLocationId = null;
      await refreshAll();
      showToast(`Sede "${loc.name}" eliminata.`, 'success');
    };
    $('confirmModal').classList.remove('hidden');
  });

  $('btnConfirmCancel').addEventListener('click', () => {
    state.confirmCallback = null;
    $('confirmModal').classList.add('hidden');
  });

  $('btnConfirmOk').addEventListener('click', async () => {
    if (!state.confirmCallback) return;
    const fn = state.confirmCallback;
    state.confirmCallback = null;
    $('confirmModal').classList.add('hidden');
    try {
      await fn();
    } catch (err) {
      showToast(err.message || 'Errore eliminazione sede.', 'error');
    }
  });

  // ===========================================================================
  // CARICAMENTO, VALIDAZIONE E ANTEPRIMA PDF PER LA SEDE SELEZIONATA
  // ===========================================================================
  $('btnSelectNewPdf').addEventListener('click', () => {
    $('hiddenPdfInput').value = '';
    $('hiddenPdfInput').click();
  });

  $('hiddenPdfInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) await handleSelectedPdf(file);
  });

  const dropZone = $('pdfDropZone');
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
  dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) await handleSelectedPdf(file);
  });

  async function handleSelectedPdf(file) {
    const loc = getSelectedLocation();
    if (!loc) return;

    const errBox = $('uploadErrorBox');
    errBox.classList.add('hidden');
    showToast('Validazione PDF in corso…');

    const validation = await window.FileValidator.validatePdfFile(file);
    if (!validation.valid) {
      errBox.textContent = validation.error;
      errBox.classList.remove('hidden');
      showToast(validation.error, 'error');
      return;
    }

    state.pendingDraft = {
      locationId: loc.id,
      locationName: loc.name,
      file,
      pages: validation.pages,
      sizeFormatted: validation.sizeFormatted
    };

    openPreviewModal({
      isDraft: true,
      title: `Anteprima Sede: ${loc.name}`,
      subtitle: 'Controlla tutte le pagine prima di aggiornare il menù di questa sede.',
      validationText: `✓ PDF valido · ${validation.pages} ${validation.pages === 1 ? 'pagina' : 'pagine'} · ${validation.sizeFormatted}`,
      footerInfo: `Sede: ${loc.name} · Nuovo file: ${file.name} (non ancora pubblicato)`,
      source: file
    });
  }

  $('btnPreviewCurrentPdf').addEventListener('click', async () => {
    const loc = getSelectedLocation();
    if (!loc || !loc.activePdf) return;
    try {
      const source = await window.DataService.getLocationPdfSource(loc);
      if (!source) throw new Error('File PDF non trovato.');
      state.pendingDraft = null;
      openPreviewModal({
        isDraft: false,
        title: `Menù pubblicato — ${loc.name}`,
        subtitle: 'Questo è esattamente il PDF aperto dal QR code di questa sede.',
        validationText: `${loc.activePdf.pages || 1} ${(loc.activePdf.pages || 1) === 1 ? 'pagina' : 'pagine'} · ${window.FileValidator.formatBytes(loc.activePdf.size || 0)}`,
        footerInfo: loc.activePdf.filename || 'menu.pdf',
        source
      });
    } catch (err) {
      showToast(err.message || 'Impossibile aprire l’anteprima.', 'error');
    }
  });

  async function openPreviewModal({ isDraft, title, subtitle, validationText, footerInfo, source }) {
    closePreviewModal(false);
    $('previewModalTitle').textContent = title;
    $('previewModalSub').textContent = subtitle;
    $('previewValidationPill').textContent = validationText;
    $('previewFooterInfo').textContent = footerInfo;
    $('previewZoomLabel').textContent = '100%';
    $('btnPreviewPublish').classList.toggle('hidden', !isDraft);
    $('btnPreviewCancel').textContent = isDraft ? 'Annulla' : 'Chiudi';
    $('pdfPreviewModal').classList.remove('hidden');

    state.previewViewer = await window.PDFViewer.mountViewer({
      container: $('previewModalViewport'),
      source,
      onStateChange: ({ zoom }) => {
        $('previewZoomLabel').textContent = `${zoom}%`;
      }
    });
  }

  function closePreviewModal(clearDraft = true) {
    if (state.previewViewer) {
      state.previewViewer.destroy();
      state.previewViewer = null;
    }
    if (clearDraft) state.pendingDraft = null;
    $('pdfPreviewModal').classList.add('hidden');
    $('previewModalViewport').innerHTML = '';
  }

  $('btnPreviewCancel').addEventListener('click', () => closePreviewModal(true));
  $('btnPreviewZoomIn').addEventListener('click', () => state.previewViewer && state.previewViewer.zoomIn());
  $('btnPreviewZoomOut').addEventListener('click', () => state.previewViewer && state.previewViewer.zoomOut());
  $('btnPreviewZoomFit').addEventListener('click', () => state.previewViewer && state.previewViewer.fitWidth());

  $('btnPreviewPublish').addEventListener('click', async () => {
    if (!state.pendingDraft) return;
    const btn = $('btnPreviewPublish');
    btn.disabled = true;
    btn.textContent = 'Pubblicazione in corso…';

    try {
      const draft = state.pendingDraft;
      await window.DataService.publishLocationPdf(draft.locationId, {
        file: draft.file,
        pages: draft.pages
      });
      closePreviewModal(true);
      await refreshAll();
      showToast(`Menù della sede "${draft.locationName}" pubblicato e attivo subito!`, 'success');
    } catch (err) {
      showToast(err.message || 'Errore durante la pubblicazione.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Conferma e Pubblica Menù';
    }
  });

  // ===========================================================================
  // CARTELLO ESPOSITORE A5 & QR CODE PER LA SEDE SELEZIONATA
  // ===========================================================================
  function getLoadedStandBgImage() {
    const img = $('a5BgPreviewImg');
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }

  function updateQrStudio() {
    const loc = getSelectedLocation();
    const baseUrl = getEffectiveBaseUrl();
    const locUrl = getSelectedLocationQrUrl();

    $('inputPublicUrl').value = baseUrl;
    $('qrCardHeading').textContent = loc ? `Cartello Espositore A5 — ${loc.name}` : 'Cartello Espositore A5';
    $('qrPreviewBadge').textContent = loc ? `Anteprima A5 · Sede: ${loc.name}` : 'Anteprima Cartello A5';
    $('qrFullLocationUrl').textContent = locUrl;
    $('qrPreviewUrlLabel').textContent = locUrl;

    try {
      window.QRCodeStudio.renderToCanvas($('qrPreviewCanvas'), locUrl, {
        size: 460,
        fg: '#111111',
        bg: '#FFFFFF',
        quietZone: 2
      });
    } catch (err) {
      showToast(err.message || 'Errore generazione QR code.', 'error');
    }
  }

  $('btnSavePublicUrl').addEventListener('click', async () => {
    const raw = $('inputPublicUrl').value.trim();
    if (raw && !/^https?:\/\//i.test(raw)) {
      showToast('Inserisci un indirizzo completo che inizi con https://', 'error');
      return;
    }
    try {
      await window.DataService.savePublicUrl(raw);
      await refreshAll();
      showToast('Indirizzo base aggiornato per tutte le sedi.', 'success');
    } catch (err) {
      showToast(err.message || 'Errore salvataggio URL.', 'error');
    }
  });

  // Sfondo grafico personalizzato opzionale (es. se Roma o Firenze hanno il proprio template A5)
  $('inputCustomStandBg').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (state.customStandBgUrl) URL.revokeObjectURL(state.customStandBgUrl);
    state.customStandBgUrl = URL.createObjectURL(file);
    $('a5BgPreviewImg').src = state.customStandBgUrl;
    $('btnResetStandBg').classList.remove('hidden');
    showToast('Sfondo cartello aggiornato per il download.', 'success');
  });

  $('btnResetStandBg').addEventListener('click', () => {
    if (state.customStandBgUrl) {
      URL.revokeObjectURL(state.customStandBgUrl);
      state.customStandBgUrl = null;
    }
    $('a5BgPreviewImg').src = DEFAULT_STAND_BG_SRC;
    $('btnResetStandBg').classList.add('hidden');
  });

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  $('btnDownloadA5Pdf').addEventListener('click', () => {
    const loc = getSelectedLocation();
    const slug = loc ? loc.id : 'menu';
    const url = getSelectedLocationQrUrl();
    try {
      const blob = window.QRCodeStudio.createPrintReadyPdfBlob(url, {
        style: 'a5-stand',
        bgImg: getLoadedStandBgImage()
      });
      triggerBlobDownload(blob, `cartello-espositore-a5-${slug}.pdf`);
      showToast(`Cartello A5 (${loc ? loc.name : 'sede'}) scaricato in PDF!`, 'success');
    } catch (err) {
      showToast(err.message || 'Errore generazione PDF A5.', 'error');
    }
  });

  $('btnDownloadA5Png').addEventListener('click', async () => {
    const loc = getSelectedLocation();
    const slug = loc ? loc.id : 'menu';
    const url = getSelectedLocationQrUrl();
    try {
      const blob = await window.QRCodeStudio.createHighResPngBlob(url, {
        style: 'a5-stand',
        bgImg: getLoadedStandBgImage()
      });
      triggerBlobDownload(blob, `cartello-espositore-a5-${slug}-300dpi.png`);
      showToast(`Cartello A5 (${loc ? loc.name : 'sede'}) scaricato in PNG 300 DPI!`, 'success');
    } catch (err) {
      showToast(err.message || 'Errore generazione PNG A5.', 'error');
    }
  });

  $('btnDownloadQrPng').addEventListener('click', async () => {
    const loc = getSelectedLocation();
    const slug = loc ? loc.id : 'menu';
    const url = getSelectedLocationQrUrl();
    try {
      const blob = await window.QRCodeStudio.createHighResPngBlob(url, { style: 'qr-only' });
      triggerBlobDownload(blob, `qr-code-puro-${slug}-2048px.png`);
      showToast(`QR Code puro (${loc ? loc.name : 'sede'}) scaricato!`, 'success');
    } catch (err) {
      showToast(err.message || 'Errore generazione PNG.', 'error');
    }
  });

  // ===========================================================================
  // STATISTICHE SCANSIONI QR CODE (CONFRONTO TRA SEDI)
  // ===========================================================================
  function formatItalianNumber(n) {
    return new Intl.NumberFormat('it-IT').format(Number(n) || 0);
  }

  function formatItalianDateKey(key) {
    if (!key) return 'Oggi';
    const parts = String(key).split('-');
    if (parts.length !== 3) return key;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  async function loadAndRenderStats(showFeedback = false) {
    const btn = $('btnRefreshStats');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Caricamento…';
    }
    try {
      const locs = (state.manifest && state.manifest.locations) || [];
      state.statsData = await window.DataService.getScanStats(locs);
      renderStatsView();
      if (showFeedback) {
        showToast('Statistiche aggiornate.', 'success');
      }
    } catch (err) {
      showToast(err.message || 'Errore lettura statistiche.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Aggiorna dati';
      }
    }
  }

  function renderStatsView() {
    const data = state.statsData;
    if (!data) return;

    const nowTime = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' }).format(new Date());
    $('statsSubtitle').textContent =
      data.mode === 'cloud'
        ? `Conteggio online in tempo reale (tutte le reti Wi-Fi e 4G/5G) · Aggiornato alle ${nowTime}`
        : `Conteggio locale sul PC server · Aggiornato alle ${nowTime}`;

    $('btnResetLocalStats').classList.toggle('hidden', data.mode !== 'local');

    $('kpiTotalScans').textContent = formatItalianNumber(data.totalScans);
    $('kpiTotalSub').textContent = `${data.rows.length} ${data.rows.length === 1 ? 'sede monitorata' : 'sedi monitorate'}`;
    $('kpiTodayScans').textContent = formatItalianNumber(data.todayScans);
    $('kpiTodayDate').textContent = `Giornata del ${formatItalianDateKey(data.todayKey)}`;

    const sortedByTotal = [...data.rows].sort((a, b) => b.total - a.total);
    if (sortedByTotal.length && sortedByTotal[0].total > 0) {
      const top = sortedByTotal[0];
      $('kpiTopLocation').textContent = top.name;
      $('kpiTopLocationSub').textContent = `${formatItalianNumber(top.total)} scansioni (${top.pct}% del totale)`;
    } else {
      $('kpiTopLocation').textContent = '—';
      $('kpiTopLocationSub').textContent = 'Nessuna scansione registrata';
    }

    const isToday = state.statsMetric === 'today';
    $('btnStatsMetricTotal').classList.toggle('active', !isToday);
    $('btnStatsMetricToday').classList.toggle('active', isToday);
    $('statsChartHeading').textContent = isToday
      ? `Confronto Scansioni di Oggi (${formatItalianDateKey(data.todayKey)})`
      : 'Confronto Scansioni Totali tra Sedi';

    const metricSum = data.rows.reduce((sum, r) => sum + (isToday ? r.today : r.total), 0);
    const maxVal = Math.max(1, ...data.rows.map((r) => (isToday ? r.today : r.total)));

    const chartWrap = $('statsChartColumns');
    chartWrap.innerHTML = '';

    data.rows.forEach((row, idx) => {
      const color = STAT_BAR_PALETTE[idx % STAT_BAR_PALETTE.length];
      const val = isToday ? row.today : row.total;
      const pct = metricSum > 0 ? Math.round((val / metricSum) * 100) : 0;
      const barPx = val > 0 ? Math.max(14, Math.round((val / maxVal) * 145)) : 6;

      const col = document.createElement('div');
      col.className = 'stats-col-item';

      const stage = document.createElement('div');
      stage.className = 'stats-col-bar-stage';

      const countEl = document.createElement('span');
      countEl.className = 'stats-col-count';
      countEl.textContent = formatItalianNumber(val);

      const bar = document.createElement('div');
      bar.className = 'stats-col-bar';
      bar.style.height = `${barPx}px`;
      bar.style.background = val > 0 ? color : '#dedbd3';
      bar.title = `${row.name}: ${val} scansioni (${pct}%)`;

      stage.appendChild(countEl);
      stage.appendChild(bar);

      const nameEl = document.createElement('span');
      nameEl.className = 'stats-col-name';
      nameEl.textContent = row.name;

      const pctEl = document.createElement('span');
      pctEl.className = 'stats-col-pct';
      pctEl.textContent = `${pct}%`;

      col.appendChild(stage);
      col.appendChild(nameEl);
      col.appendChild(pctEl);
      chartWrap.appendChild(col);
    });

    $('statsEmptyNote').classList.toggle('hidden', metricSum > 0);

    // Tabella riepilogativa
    const tbody = $('statsTableBody');
    tbody.innerHTML = '';
    data.rows.forEach((row, idx) => {
      const color = STAT_BAR_PALETTE[idx % STAT_BAR_PALETTE.length];
      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      const sedeCell = document.createElement('span');
      sedeCell.className = 'stats-sede-cell';
      const swatch = document.createElement('span');
      swatch.className = 'stats-color-swatch';
      swatch.style.background = color;
      const txt = document.createElement('span');
      txt.textContent = row.name;
      sedeCell.appendChild(swatch);
      sedeCell.appendChild(txt);
      tdName.appendChild(sedeCell);

      const tdToday = document.createElement('td');
      tdToday.className = 'num';
      tdToday.textContent = formatItalianNumber(row.today);

      const tdTotal = document.createElement('td');
      tdTotal.className = 'num';
      tdTotal.style.fontWeight = '700';
      tdTotal.textContent = formatItalianNumber(row.total);

      const tdPct = document.createElement('td');
      tdPct.className = 'num';
      const inline = document.createElement('span');
      inline.className = 'stats-inline-bar';
      const track = document.createElement('span');
      track.className = 'stats-inline-track';
      const fill = document.createElement('span');
      fill.className = 'stats-inline-fill';
      fill.style.width = `${row.pct}%`;
      fill.style.background = color;
      track.appendChild(fill);
      const pctLabel = document.createElement('span');
      pctLabel.textContent = `${row.pct}%`;
      pctLabel.style.minWidth = '34px';
      inline.appendChild(track);
      inline.appendChild(pctLabel);
      tdPct.appendChild(inline);

      tr.appendChild(tdName);
      tr.appendChild(tdToday);
      tr.appendChild(tdTotal);
      tr.appendChild(tdPct);
      tbody.appendChild(tr);
    });
  }

  $('btnRefreshStats').addEventListener('click', () => loadAndRenderStats(true));

  $('btnStatsMetricTotal').addEventListener('click', () => {
    state.statsMetric = 'total';
    renderStatsView();
  });

  $('btnStatsMetricToday').addEventListener('click', () => {
    state.statsMetric = 'today';
    renderStatsView();
  });

  $('btnExportStatsCsv').addEventListener('click', () => {
    const data = state.statsData;
    if (!data) return;
    const lines = [
      'Sede;Scansioni Oggi;Scansioni Totali;Quota %;Data Esportazione',
      ...data.rows.map((r) => `"${String(r.name).replace(/"/g, '""')}";${r.today};${r.total};${r.pct}%;${data.todayKey}`),
      `"TOTALE";${data.todayScans};${data.totalScans};100%;${data.todayKey}`
    ];
    const csvBlob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    triggerBlobDownload(csvBlob, `statistiche-scansioni-menu-${data.todayKey}.csv`);
    showToast('Report CSV esportato per Excel!', 'success');
  });

  $('btnResetLocalStats').addEventListener('click', () => {
    $('confirmModalTitle').textContent = 'Azzera conteggi locali';
    $('confirmModalText').textContent =
      'Vuoi azzerare tutti i contatori delle scansioni salvati sul server locale? Utile per ripartire da zero dopo i test.';
    $('btnConfirmOk').textContent = 'Azzera';
    state.confirmCallback = async () => {
      await window.DataService.resetLocalStats();
      await loadAndRenderStats(false);
      showToast('Conteggi locali azzerati.', 'success');
    };
    $('confirmModal').classList.remove('hidden');
  });

  // ===========================================================================
  // CREDENZIALI LOCALI
  // ===========================================================================
  $('localPassForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await window.DataService.updateLocalCredentials(
        $('secCurrentPass').value,
        $('secUser').value,
        $('secNewPass').value
      );
      $('secCurrentPass').value = '';
      $('secNewPass').value = '';
      $('topbarDirectorUser').textContent = `Utente: ${res.username}`;
      showToast('Credenziali aggiornate.', 'success');
    } catch (err) {
      showToast(err.message || 'Errore aggiornamento credenziali.', 'error');
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('pdfPreviewModal').classList.contains('hidden')) closePreviewModal(true);
    if (!$('locationModal').classList.contains('hidden')) $('locationModal').classList.add('hidden');
    if (!$('confirmModal').classList.contains('hidden')) $('confirmModal').classList.add('hidden');
  });

  init();
})();
