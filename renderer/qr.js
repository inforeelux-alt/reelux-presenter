// Compact standards-compliant QR Code (Model 2, Byte mode, ECC Level M) SVG generator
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
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsPoly(ecCount) {
  let p = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(p.length + 1).fill(0);
    const root = EXP[i];
    for (let j = 0; j < p.length; j++) {
      next[j] ^= p[j];
      next[j + 1] ^= gfMul(p[j], root);
    }
    p = next;
  }
  return p;
}

function rsEncode(data, ecCount) {
  const gen = rsPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = res[i];
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], factor);
      }
    }
  }
  return res.slice(data.length);
}

// Versions 1..6 ECC Level M capacities (byte mode): [version, size, totalDataBytes, ecBytesPerBlock, numBlocks, alignPos]
const VERSIONS = [
  [1, 21, 16, 10, 1, []],
  [2, 25, 28, 16, 1, [6, 18]],
  [3, 29, 44, 26, 1, [6, 22]],
  [4, 33, 64, 18, 2, [6, 26]],
  [5, 37, 86, 24, 2, [6, 30]],
  [6, 41, 108, 16, 4, [6, 34]],
];

function encodeData(text) {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSIONS.find(([, , cap]) => cap >= bytes.length + 2) || VERSIONS[VERSIONS.length - 1];
  const [ver, size, dataCap, ecPerBlock, blocks, align] = spec;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(Math.min(bytes.length, dataCap - 2), 8);
  for (let i = 0; i < Math.min(bytes.length, dataCap - 2); i++) {
    pushBits(bytes[i], 8);
  }
  pushBits(0, Math.min(4, dataCap * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    codewords.push(b);
  }
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (codewords.length < dataCap) {
    codewords.push(padBytes[pi % 2]);
    pi++;
  }

  // Split into blocks & interleave
  const blockSize = Math.floor(dataCap / blocks);
  const extra = dataCap % blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let b = 0; b < blocks; b++) {
    const len = blockSize + (b >= blocks - extra ? 1 : 0);
    const slice = Uint8Array.from(codewords.slice(offset, offset + len));
    offset += len;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, ecPerBlock));
  }

  const finalBytes = [];
  const maxD = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxD; i++) {
    for (const blk of dataBlocks) if (i < blk.length) finalBytes.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) finalBytes.push(blk[i]);
  }

  return { ver, size, align, finalBytes };
}

function buildMatrix(text) {
  const { size, align, finalBytes } = encodeData(text);
  const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFixed = (r, c, v) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r][c] = v ? 1 : 0;
      reserved[r][c] = 1;
    }
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const val =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFixed(r, c, val);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  if (align.length >= 2) {
    for (const ar of align) {
      for (const ac of align) {
        if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFixed(ar + dr, ac + dc, Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0));
          }
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }
  setFixed(size - 8, 8, 1);

  // Reserve format info cells
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  const bitStream = [];
  for (const byte of finalBytes) {
    for (let i = 7; i >= 0; i--) bitStream.push((byte >> i) & 1);
  }
  let bi = 0;
  let up = true;
  for (let c = size - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (const cc of [c, c - 1]) {
        if (!reserved[r][cc]) {
          const bit = bi < bitStream.length ? bitStream[bi++] : 0;
          grid[r][cc] = bit ^ ((r + cc) % 2 === 0 ? 1 : 0);
        }
      }
    }
    up = !up;
  }

  // Format bits for ECC Level M (00) + Mask 0 (000) -> 00000, BCH + mask 101010000010010
  // Precomputed 15-bit format string for ECC M (00) + Mask 0 (000) = 101010000010010
  const fmt = 0b101010000010010;
  const fCoords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const fCoords2 = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> (14 - i)) & 1;
    grid[fCoords1[i][0]][fCoords1[i][1]] = bit;
    grid[fCoords2[i][0]][fCoords2[i][1]] = bit;
  }

  return { size, grid };
}

export function renderQrSvg(text, px = 168) {
  const { size, grid } = buildMatrix(text);
  const pad = 2;
  const full = size + pad * 2;
  let rects = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c] === 1) {
        rects += `<rect x="${c + pad}" y="${r + pad}" width="1" height="1" fill="#050505"/>`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" width="${px}" height="${px}" style="background:#ffffff;border-radius:8px;display:block;">${rects}</svg>`;
}
