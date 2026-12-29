/**
 * Generatore QR Code ISO/IEC 18004 puro (zero dipendenze esterne)
 * + Esportazione PNG ad alta risoluzione (2048px)
 * + Esportazione PDF vettoriale pronto per la stampa (A5 da tavolo / Foglio QR)
 */
(function (global) {
  'use strict';

  // Tabelle ISO/IEC 18004 per livello di correzione errori M (15% recupero)
  // Ideale per ristorazione: alta leggibilità anche con poca luce e moduli nitidi
  const VERSION_SPECS_M = [
    null,
    { total: 26, ecPerBlock: 10, blocks: [[1, 16]], align: [] },
    { total: 44, ecPerBlock: 16, blocks: [[1, 28]], align: [6, 18] },
    { total: 70, ecPerBlock: 26, blocks: [[1, 44]], align: [6, 22] },
    { total: 100, ecPerBlock: 18, blocks: [[2, 32]], align: [6, 26] },
    { total: 134, ecPerBlock: 24, blocks: [[2, 43]], align: [6, 30] },
    { total: 172, ecPerBlock: 16, blocks: [[4, 27]], align: [6, 34] },
    { total: 196, ecPerBlock: 18, blocks: [[4, 31]], align: [6, 22, 38] },
    { total: 242, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
    { total: 292, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
    { total: 346, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] },
    { total: 404, ecPerBlock: 30, blocks: [[1, 50], [4, 51]], align: [6, 30, 54] },
    { total: 466, ecPerBlock: 22, blocks: [[6, 36], [2, 37]], align: [6, 32, 58] }
  ];

  // Aritmetica GF(256) con polinomio primitivo 0x11D
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeEC(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecCount - 1; j++) {
        rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
      }
      rem[ecCount - 1] = gfMul(gen[ecCount], factor);
    }
    return rem;
  }

  function utf8Bytes(str) {
    return new TextEncoder().encode(str);
  }

  function getDataCapacity(version) {
    const spec = VERSION_SPECS_M[version];
    return spec.blocks.reduce((sum, [count, dataLen]) => sum + count * dataLen, 0);
  }

  function chooseVersion(byteLength) {
    for (let v = 1; v < VERSION_SPECS_M.length; v++) {
      const countBits = v < 10 ? 8 : 16;
      const totalBitsNeeded = 4 + countBits + byteLength * 8;
      const capacityBits = getDataCapacity(v) * 8;
      if (totalBitsNeeded <= capacityBits) return v;
    }
    throw new Error('URL troppo lungo per il generatore QR (massimo ~280 caratteri).');
  }

  function buildDataCodewords(bytes, version) {
    const capacity = getDataCapacity(version);
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    // Modalità Byte: 0100
    pushBits(0b0100, 4);
    pushBits(bytes.length, version < 10 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) {
      pushBits(bytes[i], 8);
    }

    const capacityBits = capacity * 8;
    const terminatorLen = Math.min(4, capacityBits - bits.length);
    pushBits(0, terminatorLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      codewords.push(b);
    }

    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (codewords.length < capacity) {
      codewords.push(padBytes[padIdx % 2]);
      padIdx++;
    }
    return codewords;
  }

  function interleaveBlocks(dataCodewords, version) {
    const spec = VERSION_SPECS_M[version];
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;

    for (const [count, dataLen] of spec.blocks) {
      for (let i = 0; i < count; i++) {
        const block = dataCodewords.slice(offset, offset + dataLen);
        offset += dataLen;
        dataBlocks.push(block);
        ecBlocks.push(rsComputeEC(block, spec.ecPerBlock));
      }
    }

    const result = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const b of dataBlocks) {
        if (i < b.length) result.push(b[i]);
      }
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (const ec of ecBlocks) {
        result.push(ec[i]);
      }
    }
    return result;
  }

  function computeFormatBits(mask) {
    // EC level M = 00
    const data = (0b00 << 3) | mask;
    let rem = data << 10;
    for (let i = 4; i >= 0; i--) {
      if ((rem >>> (i + 10)) & 1) {
        rem ^= 0x537 << i;
      }
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function computeVersionBits(version) {
    let rem = version << 12;
    for (let i = 5; i >= 0; i--) {
      if ((rem >>> (i + 12)) & 1) {
        rem ^= 0x1f25 << i;
      }
    }
    return (version << 12) | rem;
  }

  function createBaseMatrix(version) {
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, dark) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunction[r][c] = 1;
    };

    // Finder patterns + separatori
    const drawFinder = (top, left) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark =
            inOuter &&
            (dr === 0 ||
              dr === 6 ||
              dc === 0 ||
              dc === 6 ||
              (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, dark);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    const centers = VERSION_SPECS_M[version].align;
    for (const r of centers) {
      for (const c of centers) {
        if (isFunction[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(r + dr, c + dc, dist !== 1);
          }
        }
      }
    }

    // Riserva area format info + dark module
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        setFunc(8, i, false);
        setFunc(i, 8, false);
      }
    }
    for (let i = 0; i < 8; i++) {
      setFunc(8, size - 1 - i, false);
      setFunc(size - 1 - i, 8, false);
    }
    setFunc(size - 8, 8, true);

    // Version info (per versione >= 7)
    if (version >= 7) {
      const vBits = computeVersionBits(version);
      for (let i = 0; i < 18; i++) {
        const dark = ((vBits >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(a, b, dark);
        setFunc(b, a, dark);
      }
    }

    return { size, modules, isFunction };
  }

  function placeData(base, allCodewords) {
    const { size, modules, isFunction } = base;
    let bitIdx = 0;
    const totalBits = allCodewords.length * 8;
    let upward = true;

    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let offset = 0; offset < 2; offset++) {
          const c = right - offset;
          if (!isFunction[r][c]) {
            let dark = 0;
            if (bitIdx < totalBits) {
              const byte = allCodewords[bitIdx >>> 3];
              dark = (byte >>> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            modules[r][c] = dark;
          }
        }
      }
      upward = !upward;
    }
  }

  function applyFormatInfo(modules, size, mask) {
    const bits = computeFormatBits(mask);
    // Bit 0..14: posizionamento ISO 18004
    const getBit = (i) => (bits >>> i) & 1;

    // Copia 1 (intorno al finder in alto a sinistra)
    for (let i = 0; i <= 5; i++) modules[8][i] = getBit(14 - i);
    modules[8][7] = getBit(8);
    modules[8][8] = getBit(7);
    modules[7][8] = getBit(6);
    for (let i = 0; i <= 5; i++) modules[5 - i][8] = getBit(5 - i);

    // Copia 2 (basso-sinistra e alto-destra)
    for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = getBit(i);
    for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = getBit(14 - i);
    modules[size - 8][8] = 1; // Dark module fisso
  }

  function maskBit(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function penaltyScore(modules, size) {
    let score = 0;

    // Regola 1: sequenze di 5+ moduli dello stesso colore
    for (let r = 0; r < size; r++) {
      let runColor = modules[r][0];
      let runLen = 1;
      for (let c = 1; c < size; c++) {
        if (modules[r][c] === runColor) {
          runLen++;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = modules[r][c];
          runLen = 1;
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let runColor = modules[0][c];
      let runLen = 1;
      for (let r = 1; r < size; r++) {
        if (modules[r][c] === runColor) {
          runLen++;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = modules[r][c];
          runLen = 1;
        }
      }
    }

    // Regola 2: blocchi 2x2 dello stesso colore
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = modules[r][c];
        if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
          score += 3;
        }
      }
    }

    // Regola 3: pattern simili al finder
    const pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c <= size - 11; c++) {
        let m1 = true, m2 = true;
        for (let k = 0; k < 11; k++) {
          if (modules[r][c + k] !== pat1[k]) m1 = false;
          if (modules[r][c + k] !== pat2[k]) m2 = false;
        }
        if (m1 || m2) score += 40;
      }
    }
    for (let c = 0; c < size; c++) {
      for (let r = 0; r <= size - 11; r++) {
        let m1 = true, m2 = true;
        for (let k = 0; k < 11; k++) {
          if (modules[r + k][c] !== pat1[k]) m1 = false;
          if (modules[r + k][c] !== pat2[k]) m2 = false;
        }
        if (m1 || m2) score += 40;
      }
    }

    // Regola 4: bilanciamento moduli scuri
    let dark = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) dark += modules[r][c];
    }
    const ratio = Math.abs((dark * 100) / (size * size) - 50);
    score += Math.floor(ratio / 5) * 10;

    return score;
  }

  function generateMatrix(text) {
    const bytes = utf8Bytes(String(text || ''));
    const version = chooseVersion(bytes.length);
    const dataCodewords = buildDataCodewords(bytes, version);
    const allCodewords = interleaveBlocks(dataCodewords, version);

    const base = createBaseMatrix(version);
    placeData(base, allCodewords);

    let bestMask = 0;
    let bestScore = Infinity;
    let bestModules = null;

    for (let mask = 0; mask < 8; mask++) {
      const candidate = base.modules.map((row) => new Uint8Array(row));
      for (let r = 0; r < base.size; r++) {
        for (let c = 0; c < base.size; c++) {
          if (!base.isFunction[r][c] && maskBit(mask, r, c)) {
            candidate[r][c] ^= 1;
          }
        }
      }
      applyFormatInfo(candidate, base.size, mask);
      const score = penaltyScore(candidate, base.size);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
        bestModules = candidate;
      }
    }

    return {
      version,
      size: base.size,
      mask: bestMask,
      modules: bestModules
    };
  }

  // Rendering su Canvas (per anteprima live o esportazione PNG ad alta risoluzione)
  function renderToCanvas(canvas, text, options = {}) {
    const qr = generateMatrix(text);
    const quietZone = options.quietZone ?? 4;
    const totalModules = qr.size + quietZone * 2;
    const pxSize = options.size || 512;
    const fg = options.fg || '#0F0F0F';
    const bg = options.bg || '#FFFFFF';

    canvas.width = pxSize;
    canvas.height = pxSize;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, pxSize, pxSize);

    const modulePx = pxSize / totalModules;
    ctx.fillStyle = fg;
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          const x = Math.floor((c + quietZone) * modulePx);
          const y = Math.floor((r + quietZone) * modulePx);
          const w = Math.ceil((c + quietZone + 1) * modulePx) - x;
          const h = Math.ceil((r + quietZone + 1) * modulePx) - y;
          ctx.fillRect(x, y, w, h);
        }
      }
    }
    return qr;
  }

  // Esportazione PNG alta risoluzione:
  // - 'a5-stand': Foglio A5 da espositore da tavolo (1748 x 2480 px = 148x210 mm a 300 DPI)
  //               Se viene passato bgImg (sfondo-espositore.jpg), posiziona il QR al centro esatto del riquadro bianco.
  // - 'qr-only':  Solo QR Code puro 2048 x 2048 px
  async function createHighResPngBlob(text, options = {}) {
    const style = options.style || 'a5-stand';
    const bgImg = options.bgImg || null;
    const logoImg = options.logoImg || null;
    const canvas = document.createElement('canvas');

    if (style === 'qr-only') {
      renderToCanvas(canvas, text, { size: 2048, fg: '#0F0F0F', bg: '#FFFFFF', quietZone: 4 });
      return new Promise((resolve) => canvas.toBlob(resolve, 'image/png', 1.0));
    }

    // Foglio A5 verticale pronto per espositore da tavolo (148 x 210 mm @ 300 DPI = 1748 x 2480 px)
    const W = 1748;
    const H = 2480;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Se è presente lo sfondo grafico personalizzato dell'espositore (Sisal Wincity Diaz)
    if (bgImg && bgImg.naturalWidth > 0) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(bgImg, 0, 0, W, H);

      // Centro esatto del riquadro bianco misurato nel template (centrato con margini bianchi uniformi su tutti e 4 i lati)
      const qrSize = Math.round(H * 0.375); // ~930 px quadrati, perfettamente dentro il box bianco arrotondato
      const qrX = Math.round((W - qrSize) / 2);
      const qrY = Math.round(H * 0.602 - qrSize / 2);

      const qrCanvas = document.createElement('canvas');
      renderToCanvas(qrCanvas, text, { size: qrSize, fg: '#111111', bg: '#FFFFFF', quietZone: 1 });
      ctx.drawImage(qrCanvas, qrX, qrY);

      return new Promise((resolve) => canvas.toBlob(resolve, 'image/png', 1.0));
    }

    // Fallback elegante su sfondo bianco se non è presente sfondo grafico
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#B88E3F';
    ctx.lineWidth = 5;
    ctx.strokeRect(118, 118, W - 236, H - 236);
    ctx.lineWidth = 2;
    ctx.strokeRect(146, 146, W - 292, H - 292);
    ctx.textAlign = 'center';

    let qrBoxY = 625;
    if (logoImg && logoImg.naturalWidth > 0) {
      const scale = Math.min(760 / logoImg.naturalWidth, 250 / logoImg.naturalHeight);
      const drawW = Math.round(logoImg.naturalWidth * scale);
      const drawH = Math.round(logoImg.naturalHeight * scale);
      ctx.drawImage(logoImg, Math.round((W - drawW) / 2), 215, drawW, drawH);
      ctx.fillStyle = '#161615';
      ctx.font = '700 84px Georgia, "Times New Roman", serif';
      ctx.fillText('MENÙ', W / 2, 565);
      qrBoxY = 675;
    } else {
      ctx.fillStyle = '#161615';
      ctx.font = '700 132px Georgia, "Times New Roman", serif';
      ctx.fillText('MENÙ', W / 2, 470);
    }

    const qrBoxSize = 1120;
    const qrBoxX = Math.round((W - qrBoxSize) / 2);
    const qrCanvas = document.createElement('canvas');
    renderToCanvas(qrCanvas, text, { size: qrBoxSize, fg: '#111111', bg: '#FFFFFF', quietZone: 4 });
    ctx.drawImage(qrCanvas, qrBoxX, qrBoxY);

    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png', 1.0));
  }

  // Utility per codificare testo italiano in PDF WinAnsiEncoding
  function pdfEscapeWinAnsi(str) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code === 0x20ac) {
        out += '\\200'; // € in WinAnsiEncoding
      } else if (code === 0x2019 || code === 0x2018) {
        out += "'";
      } else if (code === 0x2013 || code === 0x2014) {
        out += '-';
      } else if (code === 0x5c || code === 0x28 || code === 0x29) {
        out += '\\' + str[i];
      } else if (code >= 32 && code <= 126) {
        out += str[i];
      } else if (code >= 160 && code <= 255) {
        out += '\\' + code.toString(8).padStart(3, '0');
      } else {
        out += ' ';
      }
    }
    return out;
  }

  // Calcola una larghezza precisa del testo in punti tipografici per centrare esattamente
  function estimatePdfTextWidth(str, font, sizePt) {
    let units = 0;
    const isSerif = font === 'F1' || font === 'F3';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === ' ') units += 0.27;
      else if ('ilIjtfr.,;:\'!|'.includes(ch)) units += isSerif ? 0.30 : 0.26;
      else if ('MWm@'.includes(ch)) units += isSerif ? 0.84 : 0.86;
      else if (ch >= 'A' && ch <= 'Z') units += isSerif ? 0.68 : 0.66;
      else units += isSerif ? 0.48 : 0.51;
    }
    return units * sizePt;
  }

  // Converte una HTMLImageElement in byte JPEG RGB per XObject PDF 1.4
  function imageToJpegBytes(img, maxW = 1600, maxH = 2400) {
    if (!img || !img.naturalWidth || !img.naturalHeight) return null;
    try {
      const scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = c.toDataURL('image/jpeg', 0.95);
      const b64 = dataUrl.split(',')[1];
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { bytes, width: w, height: h };
    } catch (_) {
      return null;
    }
  }

  /**
   * Genera un vero PDF 1.4 VETTORIALE pronto per la stampa:
   * - 'a5-stand': Foglio A5 (148 x 210 mm) per espositore fisso da tavolo.
   *               Se è passato bgImg (sfondo-espositore.jpg), lo stampa a piena pagina
   *               e disegna il QR Code VETTORIALE al centro esatto del riquadro bianco.
   * - 'qr-only':  Solo QR Code puro vettoriale 150 x 150 mm.
   */
  function createPrintReadyPdfBlob(text, options = {}) {
    const qr = generateMatrix(text);
    const style = options.style || 'a5-stand';
    const bgJpeg = style === 'a5-stand' && options.bgImg ? imageToJpegBytes(options.bgImg, 1800, 2600) : null;
    const logoJpeg = !bgJpeg && style === 'a5-stand' && options.logoImg ? imageToJpegBytes(options.logoImg, 900, 360) : null;
    const embeddedImg = bgJpeg || logoJpeg;

    // Conversione mm -> punti tipografici PDF (1 pt = 1/72 pollice)
    const mm = (val) => (val * 72) / 25.4;

    let pageW, pageH;
    const ops = [];

    const drawCenteredText = (font, sizePt, yPt, colorRgb, content) => {
      const safe = pdfEscapeWinAnsi(content);
      const estW = estimatePdfTextWidth(content, font, sizePt);
      const x = Math.max(20, (pageW - estW) / 2);
      ops.push(`${colorRgb} rg`);
      ops.push(`BT /${font} ${sizePt.toFixed(2)} Tf ${x.toFixed(2)} ${yPt.toFixed(2)} Td (${safe}) Tj ET`);
    };

    if (style === 'qr-only') {
      pageW = mm(150);
      pageH = mm(150);
      ops.push(`1 1 1 rg 0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)} re f`);
      const margin = mm(15);
      const qrDrawSize = pageW - margin * 2;
      const modSize = qrDrawSize / qr.size;
      ops.push('0.0588 0.0588 0.0588 rg');
      for (let r = 0; r < qr.size; r++) {
        for (let c = 0; c < qr.size; c++) {
          if (qr.modules[r][c]) {
            const x = margin + c * modSize;
            const y = pageH - margin - (r + 1) * modSize;
            ops.push(`${x.toFixed(3)} ${y.toFixed(3)} ${(modSize + 0.05).toFixed(3)} ${(modSize + 0.05).toFixed(3)} re f`);
          }
        }
      }
    } else if (bgJpeg) {
      // Formato A5 verticale (148 x 210 mm) con sfondo grafico ufficiale + QR vettoriale nel box bianco
      pageW = mm(148);
      pageH = mm(210);

      // Sfondo grafico a piena pagina A5
      ops.push(`q ${pageW.toFixed(2)} 0 0 ${pageH.toFixed(2)} 0 0 cm /Im1 Do Q`);

      // Posizione esatta del riquadro bianco nel template (centrato con margini bianchi uniformi su tutti e 4 i lati)
      const boxSize = pageH * 0.375; // ~78.75 mm quadrati, perfettamente dentro il box bianco arrotondato
      const boxX = (pageW - boxSize) / 2;
      const boxCenterYFromBottom = pageH * (1 - 0.602);
      const boxY = boxCenterYFromBottom - boxSize / 2;

      const quiet = 1;
      const modSize = boxSize / (qr.size + quiet * 2);
      ops.push('0.0667 0.0667 0.0667 rg');
      for (let r = 0; r < qr.size; r++) {
        for (let c = 0; c < qr.size; c++) {
          if (qr.modules[r][c]) {
            const x = boxX + (c + quiet) * modSize;
            const y = boxY + boxSize - (r + quiet + 1) * modSize;
            ops.push(`${x.toFixed(3)} ${y.toFixed(3)} ${(modSize + 0.04).toFixed(3)} ${(modSize + 0.04).toFixed(3)} re f`);
          }
        }
      }
    } else {
      // Formato A5 verticale per espositore fisso da tavolo (148 x 210 mm)
      pageW = mm(148);
      pageH = mm(210);

      // Sfondo bianco puro
      ops.push(`1 1 1 rg 0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)} re f`);

      // Doppia cornice sottile oro caldo
      const goldRgb = '0.7216 0.5569 0.2471';
      const darkRgb = '0.0863 0.0863 0.0824';
      const mutedRgb = '0.3400 0.3250 0.3000';
      const softGoldRgb = '0.8431 0.7725 0.6196';

      const m1 = mm(9.5);
      const m2 = mm(12);
      ops.push(`${goldRgb} RG 1.4 w ${m1.toFixed(2)} ${m1.toFixed(2)} ${(pageW - m1 * 2).toFixed(2)} ${(pageH - m1 * 2).toFixed(2)} re S`);
      ops.push(`${goldRgb} RG 0.5 w ${m2.toFixed(2)} ${m2.toFixed(2)} ${(pageW - m2 * 2).toFixed(2)} ${(pageH - m2 * 2).toFixed(2)} re S`);

      let qrBoxBottomY;
      if (logoJpeg) {
        const maxLogoW = mm(64);
        const maxLogoH = mm(22);
        const ratio = Math.min(maxLogoW / logoJpeg.width, maxLogoH / logoJpeg.height);
        const drawW = logoJpeg.width * ratio;
        const drawH = logoJpeg.height * ratio;
        const logoX = (pageW - drawW) / 2;
        const logoY = pageH - mm(18) - drawH;
        ops.push(`q ${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${logoX.toFixed(2)} ${logoY.toFixed(2)} cm /Im1 Do Q`);

        drawCenteredText('F1', 22, pageH - mm(49), darkRgb, 'MENÙ');
        const lineY = pageH - mm(54);
        ops.push(`${goldRgb} RG 0.9 w ${(pageW / 2 - mm(18)).toFixed(2)} ${lineY.toFixed(2)} m ${(pageW / 2 + mm(18)).toFixed(2)} ${lineY.toFixed(2)} l S`);
        qrBoxBottomY = pageH - mm(154);
      } else {
        drawCenteredText('F2', 9.5, pageH - mm(26), goldRgb, 'MENÙ DIGITALE');
        drawCenteredText('F1', 34, pageH - mm(41), darkRgb, 'MENÙ');
        const lineY = pageH - mm(47.5);
        ops.push(`${goldRgb} RG 0.9 w ${(pageW / 2 - mm(20)).toFixed(2)} ${lineY.toFixed(2)} m ${(pageW / 2 + mm(20)).toFixed(2)} ${lineY.toFixed(2)} l S`);
        qrBoxBottomY = pageH - mm(150);
      }

      // Box QR grande vettoriale (94 x 94 mm) con cornice oro leggera
      const boxSize = mm(94);
      const boxX = (pageW - boxSize) / 2;
      ops.push(`${softGoldRgb} RG 1.1 w ${(boxX - mm(1.8)).toFixed(2)} ${(qrBoxBottomY - mm(1.8)).toFixed(2)} ${(boxSize + mm(3.6)).toFixed(2)} ${(boxSize + mm(3.6)).toFixed(2)} re S`);
      ops.push(`1 1 1 rg ${boxX.toFixed(2)} ${qrBoxBottomY.toFixed(2)} ${boxSize.toFixed(2)} ${boxSize.toFixed(2)} re f`);

      const quiet = 4;
      const modSize = boxSize / (qr.size + quiet * 2);
      ops.push('0.0667 0.0667 0.0667 rg');
      for (let r = 0; r < qr.size; r++) {
        for (let c = 0; c < qr.size; c++) {
          if (qr.modules[r][c]) {
            const x = boxX + (c + quiet) * modSize;
            const y = qrBoxBottomY + boxSize - (r + quiet + 1) * modSize;
            ops.push(`${x.toFixed(3)} ${y.toFixed(3)} ${(modSize + 0.04).toFixed(3)} ${(modSize + 0.04).toFixed(3)} re f`);
          }
        }
      }

      // Istruzioni cliente sopra il margine di sicurezza della base dell'espositore A5 (24 mm liberi in basso)
      drawCenteredText('F1', 15.5, mm(42), darkRgb, 'Inquadra con la fotocamera');
      drawCenteredText('F2', 10.5, mm(34.5), mutedRgb, 'per consultare il menù dal tuo smartphone');
      drawCenteredText('F3', 9.2, mm(26.5), goldRgb, 'Scan with your smartphone camera to view the menu');
    }

    const streamContent = ops.join('\n');
    const chunks = [];
    const offsets = [0];
    let byteCursor = 0;

    const pushAscii = (str) => {
      const b = new Uint8Array(str.length);
      for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 0xff;
      chunks.push(b);
      byteCursor += b.length;
    };
    const pushBytes = (uint8) => {
      chunks.push(uint8);
      byteCursor += uint8.length;
    };
    const pushObj = (objNum, bodyStr) => {
      offsets[objNum] = byteCursor;
      pushAscii(`${objNum} 0 obj\n${bodyStr}\nendobj\n`);
    };

    pushAscii('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

    const xObjResource = embeddedImg ? ' /XObject << /Im1 8 0 R >>' : '';
    pushObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    pushObj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    pushObj(
      3,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] ` +
        `/Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >>${xObjResource} >> /Contents 7 0 R >>`
    );
    pushObj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>');
    pushObj(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    pushObj(6, '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>');
    pushObj(7, `<< /Length ${streamContent.length} >>\nstream\n${streamContent}\nendstream`);

    let objCount = 7;
    if (embeddedImg) {
      objCount = 8;
      offsets[8] = byteCursor;
      pushAscii(
        `8 0 obj\n<< /Type /XObject /Subtype /Image /Width ${embeddedImg.width} /Height ${embeddedImg.height} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${embeddedImg.bytes.length} >>\nstream\n`
      );
      pushBytes(embeddedImg.bytes);
      pushAscii('\nendstream\nendobj\n');
    }

    const xrefStart = byteCursor;
    pushAscii(`xref\n0 ${objCount + 1}\n0000000000 65535 f \n`);
    for (let i = 1; i <= objCount; i++) {
      pushAscii(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    pushAscii(`trailer\n<< /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

    return new Blob(chunks, { type: 'application/pdf' });
  }

  global.QRCodeStudio = {
    generateMatrix,
    renderToCanvas,
    createHighResPngBlob,
    createPrintReadyPdfBlob
  };
})(window);
