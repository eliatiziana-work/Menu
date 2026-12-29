/**
 * Controller Area Direttore — Gestione Menù PDF Diretto + QR Code Permanente
 */
(function () {
  'use strict';

  const state = {
    session: null,
    activeMeta: null,
    activeSource: null,
    publicUrl: '',
    pendingDraft: null,
    previewViewer: null
  };

  const $ = (id) => document.getElementById(id);

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : ''}`;
    el.textContent = message;
    $('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 4000);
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

  function getDefaultPublicUrl() {
    if (window.APP_CONFIG && window.APP_CONFIG.PUBLIC_MENU_URL) {
      return window.APP_CONFIG.PUBLIC_MENU_URL;
    }
    try {
      const url = new URL('index.html', window.location.href);
      return url.href.replace(/index\.html$/i, '');
    } catch (_) {
      return 'https://tuo-username.github.io/menu/';
    }
  }

  function getEffectivePublicUrl() {
    return (state.publicUrl && state.publicUrl.trim()) || getDefaultPublicUrl();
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

    $('localModeBanner').classList.toggle('hidden', modeInfo.isCloud);
    $('localSecurityBlock').classList.toggle('hidden', modeInfo.isCloud);
    $('cloudSecurityBlock').classList.toggle('hidden', !modeInfo.isCloud);
    $('securityStatusDesc').textContent = modeInfo.isGithub
      ? `Connesso a GitHub Pages (${modeInfo.githubRepoSlug}) — 100% gratis per sempre, senza dominio e senza pause.`
      : modeInfo.isSupabase
      ? 'Archiviazione permanente Supabase attiva.'
      : 'Attualmente in Modalità Locale Wi-Fi sul PC.';

    if (!modeInfo.isCloud && session.username) {
      $('secUser').value = session.username;
    }

    await refreshAll();
    window.PDFViewer.ensurePdfJs().catch(() => {});
  }

  async function refreshAll() {
    const [pdfData, savedUrl] = await Promise.all([
      window.DataService.getActiveMenuPdf(),
      window.DataService.getPublicUrl()
    ]);

    state.activeMeta = pdfData.meta;
    state.activeSource = pdfData.source;
    state.publicUrl = savedUrl || '';

    renderActivePdfCard();
    updateQrStudio();
  }

  function renderActivePdfCard() {
    const meta = state.activeMeta;
    if (!meta || !state.activeSource) {
      $('activePdfBadge').className = 'status-badge no-pdf';
      $('activePdfBadge').textContent = 'Nessun PDF';
      $('activePdfFilename').textContent = 'Nessun menù caricato';
      $('activePdfMeta').textContent = 'Carica un file PDF per renderlo subito visibile tramite QR code.';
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
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `tab-${tabName}`);
    });
    if (tabName === 'qrcode') updateQrStudio();
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-goto-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.gotoTab));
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
  // CARICAMENTO, VALIDAZIONE E ANTEPRIMA PRIMA DELLA PUBBLICAZIONE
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
  dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('drag-over');
  });
  dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) await handleSelectedPdf(file);
  });

  async function handleSelectedPdf(file) {
    const errBox = $('uploadErrorBox');
    if (errBox) errBox.classList.add('hidden');
    showToast('Validazione PDF in corso…');
    const validation = await window.FileValidator.validatePdfFile(file);
    if (!validation.valid) {
      if (errBox) {
        errBox.textContent = validation.error;
        errBox.classList.remove('hidden');
      }
      showToast(validation.error, 'error');
      return;
    }

    state.pendingDraft = {
      file,
      pages: validation.pages,
      sizeFormatted: validation.sizeFormatted
    };

    openPreviewModal({
      isDraft: true,
      title: 'Anteprima prima della pubblicazione',
      subtitle: 'Controlla tutte le pagine prima di sostituire il menù aperto dal QR code.',
      validationText: `✓ PDF valido · ${validation.pages} ${validation.pages === 1 ? 'pagina' : 'pagine'} · ${validation.sizeFormatted}`,
      footerInfo: `Nuovo file: ${file.name} (non ancora pubblicato)`,
      source: file
    });
  }

  $('btnPreviewCurrentPdf').addEventListener('click', () => {
    if (!state.activeSource || !state.activeMeta) return;
    state.pendingDraft = null;
    openPreviewModal({
      isDraft: false,
      title: 'Menù PDF Attualmente Pubblicato',
      subtitle: 'Questo è esattamente ciò che si apre scansionando il QR code.',
      validationText: `${state.activeMeta.pages || 1} ${(state.activeMeta.pages || 1) === 1 ? 'pagina' : 'pagine'} · ${window.FileValidator.formatBytes(state.activeMeta.size || 0)}`,
      footerInfo: state.activeMeta.filename || 'menu.pdf',
      source: state.activeSource
    });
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
      await window.DataService.publishActiveMenuPdf({
        file: state.pendingDraft.file,
        pages: state.pendingDraft.pages
      });
      closePreviewModal(true);
      await refreshAll();
      showToast('Nuovo menù PDF pubblicato e attivo subito sul QR code!', 'success');
    } catch (err) {
      showToast(err.message || 'Errore durante la pubblicazione.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Conferma e Pubblica Menù';
    }
  });

  // ===========================================================================
  // FOGLIO ESPOSITORE A5 & QR CODE PERMANENTE
  // ===========================================================================
  function getLoadedStandBgImage() {
    const img = $('a5BgPreviewImg');
    if (img && img.complete && img.naturalWidth > 0) {
      return img;
    }
    return null;
  }

  function updateQrStudio() {
    const url = getEffectivePublicUrl();
    $('inputPublicUrl').value = url;
    $('qrPreviewUrlLabel').textContent = url;

    const isLocalUrl =
      /^file:/i.test(url) || /localhost|127\.0\.0\.1|192\.168\.|10\.0\./i.test(url);
    $('qrLocalWarning').classList.toggle('hidden', !isLocalUrl);

    try {
      window.QRCodeStudio.renderToCanvas($('qrPreviewCanvas'), url, {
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
      showToast('Inserisci un indirizzo completo che inizi con http:// o https://', 'error');
      return;
    }
    try {
      await window.DataService.savePublicUrl(raw);
      await refreshAll();
      showToast('Indirizzo del QR code salvato.', 'success');
    } catch (err) {
      showToast(err.message || 'Errore salvataggio URL.', 'error');
    }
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
    const url = $('inputPublicUrl').value.trim() || getEffectivePublicUrl();
    try {
      const blob = window.QRCodeStudio.createPrintReadyPdfBlob(url, {
        style: 'a5-stand',
        bgImg: getLoadedStandBgImage()
      });
      triggerBlobDownload(blob, 'cartello-espositore-a5-wincity-diaz.pdf');
      showToast('Cartello Espositore A5 (PDF stampa vettoriale) scaricato!', 'success');
    } catch (err) {
      showToast(err.message || 'Errore generazione PDF A5.', 'error');
    }
  });

  $('btnDownloadA5Png').addEventListener('click', async () => {
    const url = $('inputPublicUrl').value.trim() || getEffectivePublicUrl();
    try {
      const blob = await window.QRCodeStudio.createHighResPngBlob(url, {
        style: 'a5-stand',
        bgImg: getLoadedStandBgImage()
      });
      triggerBlobDownload(blob, 'cartello-espositore-a5-wincity-diaz-300dpi.png');
      showToast('Cartello Espositore A5 (PNG 300 DPI) scaricato!', 'success');
    } catch (err) {
      showToast(err.message || 'Errore generazione PNG A5.', 'error');
    }
  });

  $('btnDownloadQrPng').addEventListener('click', async () => {
    const url = $('inputPublicUrl').value.trim() || getEffectivePublicUrl();
    try {
      const blob = await window.QRCodeStudio.createHighResPngBlob(url, { style: 'qr-only' });
      triggerBlobDownload(blob, 'qr-code-puro-2048px.png');
      showToast('QR Code puro PNG (2048 px) scaricato!', 'success');
    } catch (err) {
      showToast(err.message || 'Errore generazione PNG.', 'error');
    }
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
    if (e.key === 'Escape' && !$('pdfPreviewModal').classList.contains('hidden')) {
      closePreviewModal(true);
    }
  });

  init();
})();
