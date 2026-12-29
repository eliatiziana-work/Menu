/**
 * Controller Area Clienti — Apertura diretta ed esclusiva del PDF del menù
 */
(function () {
  'use strict';

  const els = {
    pdfPageStatus: document.getElementById('pdfPageStatus'),
    pdfViewport: document.getElementById('pdfViewport'),
    btnDownloadPdf: document.getElementById('btnDownloadPdf'),
    btnZoomIn: document.getElementById('btnZoomIn'),
    btnZoomOut: document.getElementById('btnZoomOut'),
    btnZoomReset: document.getElementById('btnZoomReset'),
    zoomLevelLabel: document.getElementById('zoomLevelLabel'),
    toastContainer: document.getElementById('toastContainer')
  };

  let activeViewer = null;
  let activePdfSource = null;
  let activePdfMeta = null;

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'toast-error' : ''}`;
    el.textContent = message;
    els.toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  async function loadDirectMenu() {
    if (activeViewer) {
      activeViewer.destroy();
      activeViewer = null;
    }
    activePdfSource = null;
    activePdfMeta = null;
    els.btnDownloadPdf.disabled = true;
    els.pdfPageStatus.textContent = 'Caricamento menù…';
    els.zoomLevelLabel.textContent = '100%';

    try {
      const { meta, source } = await window.DataService.getActiveMenuPdf();
      if (!source) {
        els.pdfPageStatus.textContent = 'Menù non disponibile';
        els.pdfViewport.innerHTML = `
          <div class="pdf-error-state">
            <p>Nessun menù PDF pubblicato al momento.</p>
          </div>
        `;
        return;
      }

      activePdfMeta = meta;
      activePdfSource = source;
      els.btnDownloadPdf.disabled = false;

      activeViewer = await window.PDFViewer.mountViewer({
        container: els.pdfViewport,
        source,
        onStateChange: ({ zoom, currentPage, totalPages, usingFallback }) => {
          els.zoomLevelLabel.textContent = `${zoom}%`;
          if (usingFallback) {
            els.pdfPageStatus.textContent = 'Menù PDF';
          } else {
            els.pdfPageStatus.textContent =
              totalPages > 1 ? `Pagina ${currentPage} di ${totalPages}` : '1 pagina';
          }
        }
      });
    } catch (err) {
      els.pdfPageStatus.textContent = 'Errore caricamento';
      els.pdfViewport.innerHTML = `
        <div class="pdf-error-state">
          <p>Impossibile caricare il menù.</p>
          <p class="muted-small">${err.message || 'Ricarica la pagina e riprova.'}</p>
        </div>
      `;
      showToast(err.message || 'Impossibile aprire il menù PDF.', 'error');
    }
  }

  els.btnZoomIn.addEventListener('click', () => activeViewer && activeViewer.zoomIn());
  els.btnZoomOut.addEventListener('click', () => activeViewer && activeViewer.zoomOut());
  els.btnZoomReset.addEventListener('click', () => activeViewer && activeViewer.fitWidth());

  els.btnDownloadPdf.addEventListener('click', () => {
    if (!activePdfSource) return;
    const filename = (activePdfMeta && activePdfMeta.filename) || 'menu.pdf';
    window.PDFViewer.triggerDownload(activePdfSource, filename);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === '+' || e.key === '=') activeViewer && activeViewer.zoomIn();
    if (e.key === '-') activeViewer && activeViewer.zoomOut();
    if (e.key === '0') activeViewer && activeViewer.fitWidth();
  });

  // Aggiornamento immediato quando il Direttore pubblica un nuovo PDF
  window.DataService.onDataChanged(() => {
    loadDirectMenu();
  });

  window.PDFViewer.ensurePdfJs().catch(() => {});
  loadDirectMenu();
})();
