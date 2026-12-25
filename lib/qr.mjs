/**
 * Pure-JS QR Code Generator (Byte Mode, Error Correction Level L, Versions 1-10)
 * Supports URLs up to 271 UTF-8 bytes (works in both browsers and Node.js).
 * Zero external dependencies.
 */

const utf8Encoder = new TextEncoder();

function encodeUtf8(text) {
  return utf8Encoder.encode(String(text));
}

// GF(256) tables with primitive polynomial 0x11d
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// Level L specs for versions 1..10 (ISO/IEC 18004 Table 9 & Annex E)
const VERSIONS = [
  null,
  { v: 1, size: 21, totalData: 19, ecPerBlock: 7, blocks: [19], align: [] },
  { v: 2, size: 25, totalData: 34, ecPerBlock: 10, blocks: [34], align: [6, 18] },
  { v: 3, size: 29, totalData: 55, ecPerBlock: 15, blocks: [55], align: [6, 22] },
  { v: 4, size: 33, totalData: 80, ecPerBlock: 20, blocks: [80], align: [6, 26] },
  { v: 5, size: 37, totalData: 108, ecPerBlock: 26, blocks: [108], align: [6, 30] },
  { v: 6, size: 41, totalData: 136, ecPerBlock: 18, blocks: [68, 68], align: [6, 34] },
  { v: 7, size: 45, totalData: 156, ecPerBlock: 20, blocks: [78, 78], align: [6, 22, 38] },
  { v: 8, size: 49, totalData: 194, ecPerBlock: 24, blocks: [97, 97], align: [6, 24, 42] },
  { v: 9, size: 53, totalData: 232, ecPerBlock: 30, blocks: [116, 116], align: [6, 26, 46] },
  { v: 10, size: 57, totalData: 274, ecPerBlock: 18, blocks: [68, 68, 69, 69], align: [6, 28, 50] },
];

// Format info strings for Error Correction Level L (01) and masks 0..7
// Precomputed with BCH(15,5) and XOR 0x5412
const FORMAT_L = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
];

// Compute 18-bit BCH(18,6) version information for QR versions >= 7
function computeVersionInfo(v) {
  let d = v << 12;
  for (let i = 5; i >= 0; i--) {
    if (d & (1 << (i + 12))) {
      d ^= 0x1f25 << i;
    }
  }
  return (v << 12) | d;
}

function chooseVersion(byteLen) {
  // Byte mode overhead:
  // v1-v9: 4 bits mode + 8 bits len = 12 bits (+ up to 4 bits terminator => 2 bytes)
  // v10+:  4 bits mode + 16 bits len = 20 bits (+ up to 4 bits terminator => 3 bytes)
  for (let v = 1; v < VERSIONS.length; v++) {
    const spec = VERSIONS[v];
    const headerBits = v <= 9 ? 12 : 20;
    if (headerBits + byteLen * 8 <= spec.totalData * 8) return spec;
  }
  throw new Error('Text too long for QR v1-v10');
}

function buildCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.v <= 9 ? 8 : 16); // Char count (8 bits for v1-v9, 16 bits for v10+)
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.totalData * 8;
  // Terminator (up to 4 zeros)
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.totalData);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    data[byteIdx++] = val;
  }

  // Pad codewords 0xEC, 0x11
  let toggle = true;
  while (byteIdx < spec.totalData) {
    data[byteIdx++] = toggle ? 0xec : 0x11;
    toggle = !toggle;
  }

  // Split into blocks and interleave
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const bLen of spec.blocks) {
    const slice = data.slice(offset, offset + bLen);
    offset += bLen;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, spec.ecPerBlock));
  }

  const out = [];
  const maxBlockLen = Math.max(...spec.blocks);
  for (let i = 0; i < maxBlockLen; i++) {
    for (const db of dataBlocks) {
      if (i < db.length) out.push(db[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const eb of ecBlocks) {
      out.push(eb[i]);
    }
  }
  return out;
}

function createMatrix(spec, codewords) {
  const n = spec.size;
  const grid = Array.from({ length: n }, () => new Int8Array(n)); // 0=white, 1=black
  const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

  const setFunc = (r, c, val) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      grid[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  const drawFinder = (tr, tc) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFunc(tr + r, tc + c, inOuter && (onBorder || inInner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const align = spec.align;
  for (const r of align) {
    for (const c of align) {
      if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Dark module
  setFunc(n - 8, 8, 1);

  // Version information (18-bit BCH(18,6) in two 6x3 blocks for v >= 7)
  if (spec.v >= 7) {
    const vBits = computeVersionInfo(spec.v);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >> i) & 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFunc(a, n - 11 + b, bit); // Top-right 6x3 block
      setFunc(n - 11 + b, a, bit); // Bottom-left 3x6 block
    }
  }

  // Reserve format info areas
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8][n - 1 - i] = 1;
    isFunc[n - 1 - i][8] = 1;
  }

  // Place data bits in 2-column zigzag from bottom-right
  const bitStream = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bitStream.push((cw >> i) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--; // Skip vertical timing column
    for (let step = 0; step < n; step++) {
      const row = upward ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!isFunc[row][c]) {
          grid[row][c] = bitIdx < bitStream.length ? bitStream[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate masks 0..7 and pick lowest penalty
  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = null;

  for (let m = 0; m < 8; m++) {
    const candidate = grid.map((row) => Int8Array.from(row));
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!isFunc[r][c] && maskFn[m](r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    applyFormatInfo(candidate, n, FORMAT_L[m]);
    const score = computePenalty(candidate, n);
    if (score < bestScore) {
      bestScore = score;
      bestMask = m;
      bestGrid = candidate;
    }
  }

  void bestMask;
  return bestGrid;
}

function applyFormatInfo(grid, n, bits) {
  // Place 15 bits around top-left finder & split across top-right / bottom-left
  const getBit = (i) => (bits >> i) & 1;

  // Vertical along col 8 (top) & col 8 (bottom)
  const vCoords = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
    [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = vCoords[i];
    grid[r][c] = getBit(i);
  }

  // Second copy
  for (let i = 0; i < 8; i++) {
    grid[8][n - 1 - i] = getBit(i);
  }
  for (let i = 8; i < 15; i++) {
    grid[n - 15 + i][8] = getBit(i);
  }
}

function computePenalty(grid, n) {
  let penalty = 0;
  // Rule 1: 5+ consecutive same color in rows/cols
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        run++;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === grid[r - 1][c]) {
        run++;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }
  // Rule 4: Balance of dark modules
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += grid[r][c];
  const pct = (dark * 100) / (n * n);
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return penalty;
}

export function generateQrMatrix(text) {
  const bytes = encodeUtf8(text);
  const spec = chooseVersion(bytes.length);
  const codewords = buildCodewords(bytes, spec);
  return createMatrix(spec, codewords);
}

export function generateQrSvg(text, { margin = 2, fg = '#0b1020', bg = '#ffffff' } = {}) {
  const grid = generateQrMatrix(text);
  const n = grid.length;
  const total = n + margin * 2;
  let paths = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) {
        paths += `M${c + margin},${r + margin}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="${bg}"/>` +
    `<path d="${paths}" fill="${fg}"/></svg>`;
}

export function generateQrTerminal(text) {
  const grid = generateQrMatrix(text);
  const n = grid.length;
  const pad = 2;
  const rows = [];
  const get = (r, c) => (r >= 0 && r < n && c >= 0 && c < n ? grid[r][c] : 0);
  // Use half-block characters (▀ ▄ █ ' ') so QR code is compact & square in terminal
  // Note: terminal background is usually dark, so invert: 0 (white quiet zone) = full block
  for (let r = -pad; r < n + pad; r += 2) {
    let line = '  ';
    for (let c = -pad; c < n + pad; c++) {
      const topWhite = get(r, c) === 0;
      const botWhite = get(r + 1, c) === 0;
      if (topWhite && botWhite) line += '█';
      else if (topWhite && !botWhite) line += '▀';
      else if (!topWhite && botWhite) line += '▄';
      else line += ' ';
    }
    rows.push(line);
  }
  return rows.join('\n');
}
