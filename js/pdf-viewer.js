/**
 * Visualizzatore PDF universale (Android, iPhone/iOS Safari, Tablet e Desktop)
 * Utilizza PDF.js su canvas HiDPI per garantire visualizzazione diretta inline,
 * zoom fluido (+/-, adatta larghezza, pinch-to-zoom) e download su ogni dispositivo.
 * Include fallback automatico al visualizzatore nativo del browser in assenza di rete.
 */
(function (global) {
  'use strict';

  const PDFJS_SOURCES = [
    {
      lib: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
      worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
    },
    {
      lib: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
      worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
    }
  ];

  let pdfjsPromise = null;

  function loadScript(src, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      const timer = setTimeout(() => {
        script.remove();
        reject(new Error('Timeout caricamento PDF.js'));
      }, timeoutMs);
      script.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      script.onerror = () => {
        clearTimeout(timer);
        script.remove();
        reject(new Error('Errore caricamento PDF.js'));
      };
      document.head.appendChild(script);
    });
  }

  async function ensurePdfJs() {
    if (global.pdfjsLib) return global.pdfjsLib;
    if (pdfjsPromise) return pdfjsPromise;

    pdfjsPromise = (async () => {
      for (const source of PDFJS_SOURCES) {
        try {
          await loadScript(source.lib);
          if (global.pdfjsLib) {
            global.pdfjsLib.GlobalWorkerOptions.workerSrc = source.worker;
            return global.pdfjsLib;
          }
        } catch (_) {
          // prova CDN successivo
        }
      }
      return null;
    })();

    return pdfjsPromise;
  }

  function sanitizeFilename(name) {
    const base = String(name || 'menu')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return (base || 'menu') + '.pdf';
  }

  function triggerDownload(blobOrUrl, filename) {
    const safeName = filename.toLowerCase().endsWith('.pdf')
      ? filename
      : sanitizeFilename(filename);

    if (blobOrUrl instanceof Blob) {
      const url = URL.createObjectURL(blobOrUrl);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      return;
    }

    // Per URL remoti (es. Supabase Storage), scarica come Blob per forzare download pulito
    fetch(blobOrUrl)
      .then((res) => {
        if (!res.ok) throw new Error('Download fallito');
        return res.blob();
      })
      .then((blob) => triggerDownload(blob, safeName))
      .catch(() => {
        window.open(blobOrUrl, '_blank', 'noopener');
      });
  }

  /**
   * Crea un'istanza interattiva del visualizzatore PDF dentro un elemento contenitore.
   * Restituisce un controller con { zoomIn, zoomOut, fitWidth, destroy, getState }.
   */
  async function mountViewer({
    container,
    source, // URL stringa, Blob o Uint8Array/ArrayBuffer
    onStateChange
  }) {
    container.innerHTML = `
      <div class="pdf-loading-state">
        <div class="luxury-spinner"></div>
        <p>Caricamento menù in corso…</p>
      </div>
    `;

    let destroyed = false;
    let pdfDoc = null;
    let currentZoom = 1.0; // Moltiplicatore rispetto alla larghezza schermo
    let currentPage = 1;
    let totalPages = 1;
    let renderToken = 0;
    let objectUrlToRevoke = null;
    let fallbackIframe = null;
    let pagesWrapper = null;

    const notify = () => {
      if (typeof onStateChange === 'function') {
        onStateChange({
          zoom: Math.round(currentZoom * 100),
          currentPage,
          totalPages,
          usingFallback: Boolean(fallbackIframe)
        });
      }
    };

    // Ottiene i byte binari o URL per PDF.js
    let pdfData = null;
    let fallbackUrl = null;

    try {
      if (source instanceof Blob) {
        pdfData = new Uint8Array(await source.arrayBuffer());
        objectUrlToRevoke = URL.createObjectURL(source);
        fallbackUrl = objectUrlToRevoke;
      } else if (source instanceof ArrayBuffer) {
        pdfData = new Uint8Array(source);
        objectUrlToRevoke = URL.createObjectURL(new Blob([pdfData], { type: 'application/pdf' }));
        fallbackUrl = objectUrlToRevoke;
      } else if (source instanceof Uint8Array) {
        pdfData = source;
        objectUrlToRevoke = URL.createObjectURL(new Blob([pdfData], { type: 'application/pdf' }));
        fallbackUrl = objectUrlToRevoke;
      } else if (typeof source === 'string') {
        fallbackUrl = source;
        // Fetch esplicito così gestiamo bene errori e CORS
        const resp = await fetch(source);
        if (!resp.ok) throw new Error('Impossibile scaricare il PDF');
        pdfData = new Uint8Array(await resp.arrayBuffer());
      }
    } catch (err) {
      if (!destroyed) {
        container.innerHTML = `
          <div class="pdf-error-state">
            <p>Impossibile aprire il file PDF.</p>
            <p class="muted-small">${err.message || 'Verifica la connessione internet e riprova.'}</p>
          </div>
        `;
      }
      return {
        zoomIn() {},
        zoomOut() {},
        fitWidth() {},
        goToPage() {},
        destroy() {
          destroyed = true;
          if (objectUrlToRevoke) URL.revokeObjectURL(objectUrlToRevoke);
        }
      };
    }

    if (destroyed) {
      if (objectUrlToRevoke) URL.revokeObjectURL(objectUrlToRevoke);
      return { zoomIn() {}, zoomOut() {}, fitWidth() {}, goToPage() {}, destroy() {} };
    }

    const pdfjsLib = await ensurePdfJs();

    async function renderAllPages() {
      if (destroyed || !pdfDoc || !pagesWrapper) return;
      const myToken = ++renderToken;
      pagesWrapper.innerHTML = '';

      const rectWidth = container.getBoundingClientRect().width;
      const rawWidth = Math.min(
        rectWidth > 0 ? rectWidth : window.innerWidth,
        container.clientWidth > 0 ? container.clientWidth : window.innerWidth
      );
      const availableWidth = Math.min(860, Math.max(240, Math.floor(rawWidth) - 36));
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

      // Allinea la larghezza dello stack per evitare overflow orizzontale al 100%
      pagesWrapper.style.minWidth = currentZoom <= 1 ? '0' : 'max-content';
      pagesWrapper.style.width = currentZoom <= 1 ? '100%' : 'auto';

      notify();

      for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
        if (destroyed || myToken !== renderToken) return;
        const page = await pdfDoc.getPage(pageNum);
        const baseViewport = page.getViewport({ scale: 1 });
        const fitScale = availableWidth / baseViewport.width;
        const displayScale = Math.max(0.3, fitScale * currentZoom);
        const viewport = page.getViewport({ scale: displayScale });

        const pageFrame = document.createElement('div');
        pageFrame.className = 'pdf-page-frame';
        pageFrame.dataset.pageNumber = String(pageNum);

        const canvas = document.createElement('canvas');
        canvas.className = 'pdf-page-canvas';
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        if (currentZoom <= 1) {
          pageFrame.style.maxWidth = '100%';
          canvas.style.maxWidth = '100%';
          canvas.style.height = 'auto';
        }

        const ctx = canvas.getContext('2d', { alpha: false });
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        pageFrame.appendChild(canvas);
        if (pdfDoc.numPages > 1) {
          const badge = document.createElement('span');
          badge.className = 'pdf-page-badge';
          badge.textContent = `Pagina ${pageNum} di ${pdfDoc.numPages}`;
          pageFrame.appendChild(badge);
        }
        pagesWrapper.appendChild(pageFrame);

        await page.render({ canvasContext: ctx, viewport }).promise;
      }
      notify();
    }

    // Aggiorna la pagina corrente allo scorrimento
    const onScroll = () => {
      if (!pagesWrapper) return;
      const frames = pagesWrapper.querySelectorAll('.pdf-page-frame');
      if (!frames.length) return;
      const containerRect = container.getBoundingClientRect();
      const midY = containerRect.top + containerRect.height * 0.35;
      let detected = currentPage;
      frames.forEach((frame) => {
        const rect = frame.getBoundingClientRect();
        if (rect.top <= midY && rect.bottom >= midY) {
          detected = Number(frame.dataset.pageNumber);
        }
      });
      if (detected !== currentPage) {
        currentPage = detected;
        notify();
      }
    };

    // Supporto Pinch-to-Zoom su smartphone e tablet
    let pinchStartDist = 0;
    let pinchStartZoom = 1;
    const onTouchStart = (e) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchStartDist = Math.hypot(dx, dy);
        pinchStartZoom = currentZoom;
      }
    };
    const onTouchEnd = (e) => {
      if (pinchStartDist > 0 && e.touches.length < 2) {
        pinchStartDist = 0;
      }
    };
    let pinchDebounce = null;
    const onTouchMove = (e) => {
      if (e.touches.length === 2 && pinchStartDist > 0) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const nextZoom = Math.min(3.0, Math.max(0.6, pinchStartZoom * (dist / pinchStartDist)));
        if (Math.abs(nextZoom - currentZoom) > 0.08) {
          currentZoom = nextZoom;
          notify();
          clearTimeout(pinchDebounce);
          pinchDebounce = setTimeout(() => {
            if (pdfDoc) renderAllPages();
          }, 140);
        }
      }
    };

    let resizeDebounce = null;
    const onResize = () => {
      clearTimeout(resizeDebounce);
      resizeDebounce = setTimeout(() => {
        if (!destroyed && pdfDoc) renderAllPages();
      }, 180);
    };

    if (pdfjsLib && pdfData) {
      try {
        pdfDoc = await pdfjsLib.getDocument({ data: pdfData.slice() }).promise;
        if (destroyed) {
          await pdfDoc.destroy();
          return { zoomIn() {}, zoomOut() {}, fitWidth() {}, goToPage() {}, destroy() {} };
        }
        totalPages = pdfDoc.numPages;
        currentPage = 1;

        container.innerHTML = '';
        pagesWrapper = document.createElement('div');
        pagesWrapper.className = 'pdf-pages-stack';
        container.appendChild(pagesWrapper);

        container.addEventListener('scroll', onScroll, { passive: true });
        container.addEventListener('touchstart', onTouchStart, { passive: true });
        container.addEventListener('touchmove', onTouchMove, { passive: true });
        container.addEventListener('touchend', onTouchEnd, { passive: true });
        window.addEventListener('resize', onResize, { passive: true });

        await renderAllPages();
      } catch (_) {
        pdfDoc = null;
      }
    }

    // Fallback nativo se PDF.js non disponibile (es. offline senza cache CDN)
    if (!pdfDoc && !destroyed) {
      container.innerHTML = '';
      const wrap = document.createElement('div');
      wrap.className = 'pdf-fallback-wrap';
      fallbackIframe = document.createElement('iframe');
      fallbackIframe.className = 'pdf-fallback-frame';
      fallbackIframe.title = 'Anteprima documento PDF';
      fallbackIframe.src = `${fallbackUrl}#toolbar=0&navpanes=0&view=FitH`;
      wrap.appendChild(fallbackIframe);
      container.appendChild(wrap);
      notify();
    }

    const applyZoom = (next) => {
      currentZoom = Math.min(3.0, Math.max(0.5, Number(next.toFixed(2))));
      if (pdfDoc) {
        renderAllPages();
      } else if (fallbackIframe) {
        fallbackIframe.style.transform = `scale(${currentZoom})`;
        fallbackIframe.style.transformOrigin = 'top center';
        fallbackIframe.style.width = `${100 / Math.min(1, currentZoom)}%`;
        notify();
      }
    };

    const goToPage = (pageNum) => {
      if (!pagesWrapper) return;
      const target = Math.max(1, Math.min(totalPages, pageNum));
      const frame = pagesWrapper.querySelector(`[data-page-number="${target}"]`);
      if (frame) {
        frame.scrollIntoView({ behavior: 'smooth', block: 'start' });
        currentPage = target;
        notify();
      }
    };

    return {
      zoomIn: () => applyZoom(currentZoom + 0.25),
      zoomOut: () => applyZoom(currentZoom - 0.25),
      fitWidth: () => applyZoom(1.0),
      goToPage,
      getState: () => ({
        zoom: Math.round(currentZoom * 100),
        currentPage,
        totalPages
      }),
      destroy: () => {
        destroyed = true;
        renderToken++;
        clearTimeout(pinchDebounce);
        clearTimeout(resizeDebounce);
        container.removeEventListener('scroll', onScroll);
        container.removeEventListener('touchstart', onTouchStart);
        container.removeEventListener('touchmove', onTouchMove);
        container.removeEventListener('touchend', onTouchEnd);
        window.removeEventListener('resize', onResize);
        if (pdfDoc) {
          pdfDoc.destroy().catch(() => {});
          pdfDoc = null;
        }
        if (objectUrlToRevoke) {
          URL.revokeObjectURL(objectUrlToRevoke);
          objectUrlToRevoke = null;
        }
      }
    };
  }

  global.PDFViewer = {
    ensurePdfJs,
    mountViewer,
    triggerDownload,
    sanitizeFilename
  };
})(window);
