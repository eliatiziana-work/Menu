/**
 * Validatore rigoroso per file PDF e immagini Logo caricati dal Direttore
 */
(function (global) {
  'use strict';

  const DEFAULT_MAX_PDF_MB = (global.APP_CONFIG && global.APP_CONFIG.MAX_PDF_SIZE_MB) || 20;
  const DEFAULT_MAX_LOGO_MB = (global.APP_CONFIG && global.APP_CONFIG.MAX_LOGO_SIZE_MB) || 5;

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  /**
   * Stima il numero di pagine direttamente dai byte del PDF come fallback
   * nel caso PDF.js non sia ancora caricato o sia offline.
   */
  function estimatePdfPagesFromBytes(uint8) {
    try {
      const text = new TextDecoder('latin1').decode(uint8);
      // Cerca l'oggetto /Pages con /Count N
      const pagesMatch = text.match(/\/Type\s*\/Pages\b[\s\S]{0,300}?\/Count\s+(\d+)/);
      if (pagesMatch && Number(pagesMatch[1]) > 0) {
        return Number(pagesMatch[1]);
      }
      // Altrimenti conta le occorrenze di /Type /Page (escludendo /Pages)
      const matches = text.match(/\/Type\s*\/Page(?!s)\b/g);
      if (matches && matches.length > 0) return matches.length;
    } catch (_) {
      // ignore
    }
    return 1;
  }

  /**
   * Verifica completa di un file PDF prima dell'anteprima e della pubblicazione:
   * 1. Estensione .pdf e tipo MIME compatibile
   * 2. Dimensione non nulla e sotto la soglia configurata
   * 3. Intestazione binaria reale "%PDF-"
   * 4. Verifica strutturale (non corrotto / non protetto da password) e conteggio pagine
   */
  async function validatePdfFile(file, options = {}) {
    const maxMb = options.maxMb || DEFAULT_MAX_PDF_MB;
    const maxBytes = maxMb * 1024 * 1024;

    if (!file) {
      return { valid: false, error: 'Nessun file selezionato.' };
    }

    const fileName = (file.name || '').trim();
    if (!fileName.toLowerCase().endsWith('.pdf')) {
      return {
        valid: false,
        error: 'Formato non valido: seleziona un file con estensione .pdf.'
      };
    }

    if (file.type && file.type !== 'application/pdf' && file.type !== 'application/x-pdf') {
      return {
        valid: false,
        error: `Tipo file non supportato (${file.type}). È ammesso solo il formato PDF.`
      };
    }

    if (file.size === 0) {
      return { valid: false, error: 'Il file PDF selezionato è vuoto (0 byte).' };
    }

    if (file.size > maxBytes) {
      return {
        valid: false,
        error: `Il file supera il limite massimo consentito di ${maxMb} MB (dimensione attuale: ${formatBytes(file.size)}). Comprimi il PDF prima di caricarlo.`
      };
    }

    let arrayBuffer;
    try {
      arrayBuffer = await file.arrayBuffer();
    } catch (_) {
      return { valid: false, error: 'Impossibile leggere il file selezionato.' };
    }

    const bytes = new Uint8Array(arrayBuffer);

    // Controllo firma binaria "%PDF-" nei primi 1024 byte (come previsto dallo standard PDF)
    const headerSlice = bytes.subarray(0, Math.min(1024, bytes.length));
    const headerText = new TextDecoder('latin1').decode(headerSlice);
    if (!headerText.includes('%PDF-')) {
      return {
        valid: false,
        error: 'Il file non è un documento PDF autentico (intestazione %PDF- assente o file rinominato).'
      };
    }

    // Controllo coda %%EOF negli ultimi 16 KB (tollerante a eventuali byte finali di esportazione)
    const tailSlice = bytes.subarray(Math.max(0, bytes.length - 16384));
    const tailText = new TextDecoder('latin1').decode(tailSlice);
    if (!tailText.includes('%%EOF')) {
      return {
        valid: false,
        error: 'Il file PDF sembra incompleto o danneggiato (marcatore finale %%EOF mancante).'
      };
    }

    let pageCount = estimatePdfPagesFromBytes(bytes);

    // Verifica approfondita tramite PDF.js se disponibile
    if (global.PDFViewer && typeof global.PDFViewer.ensurePdfJs === 'function') {
      const pdfjsLib = await global.PDFViewer.ensurePdfJs();
      if (pdfjsLib) {
        try {
          const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
          const doc = await loadingTask.promise;
          pageCount = doc.numPages;
          await doc.destroy();
          if (pageCount < 1) {
            return { valid: false, error: 'Il PDF non contiene alcuna pagina visibile.' };
          }
        } catch (err) {
          if (err && err.name === 'PasswordException') {
            return {
              valid: false,
              error: 'Questo PDF è protetto da password. Rimuovi la password prima di caricarlo per i clienti.'
            };
          }
          return {
            valid: false,
            error: 'Il file PDF risulta corrotto o non leggibile dai dispositivi mobili.'
          };
        }
      }
    }

    return {
      valid: true,
      pages: pageCount,
      size: file.size,
      sizeFormatted: formatBytes(file.size),
      filename: fileName,
      arrayBuffer
    };
  }

  /**
   * Validazione file immagine per il logo del ristorante
   */
  async function validateLogoFile(file, options = {}) {
    const maxMb = options.maxMb || DEFAULT_MAX_LOGO_MB;
    const maxBytes = maxMb * 1024 * 1024;
    const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

    if (!file) {
      return { valid: false, error: 'Nessun file immagine selezionato.' };
    }
    if (!allowedTypes.includes(file.type)) {
      return {
        valid: false,
        error: 'Formato logo non supportato. Usa PNG, JPG, WebP o SVG.'
      };
    }
    if (file.size === 0 || file.size > maxBytes) {
      return {
        valid: false,
        error: `La dimensione del logo deve essere inferiore a ${maxMb} MB.`
      };
    }

    return {
      valid: true,
      size: file.size,
      sizeFormatted: formatBytes(file.size),
      filename: file.name
    };
  }

  global.FileValidator = {
    validatePdfFile,
    validateLogoFile,
    formatBytes
  };
})(window);
