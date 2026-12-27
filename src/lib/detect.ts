// Finds parking bays in a photo taken from above, entirely in the browser.
//
// 1. Learn the ground colour. Paint is thin, brighter than the ground and touches it.
// 2. Paint shows which way the bay lines run, so tilted photos and angled bays work.
// 3. Bay lines repeat at an even spacing. The best-fitting spacing also gives the
//    lines hidden under parked cars.
// 4. A bay is taken when enough of its middle doesn't look like ground.

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface FoundBay {
  taken: boolean;
  /** Four corners, in order, as percentages of the photo's width and height. */
  corners: [x: number, y: number][];
}

type Rgb = [number, number, number];

/** Correct readings score 0.39 or more here, photos taken from the side 0.18 or less. */
const MIN_EXPLAINED = 0.28;

/** Every bay in reading order, or an empty list when no painted rows were found. */
export function findBays(original: Pixels): FoundBay[] {
  const ground = groundColour(original);
  const photo = evenLight(original, ground);
  const paint = paintMap(photo, ground);
  let best: Layout | null = null;
  // Only directions with a good share of long lines are worth a closer look.
  const directions = lineAngles(paint, photo.width, photo.height).map((angle) => lookAlong(paint, photo, angle));
  const most = Math.max(0, ...directions.map((d) => d.length));
  for (const direction of directions) {
    if (direction.length < most * 0.3) continue;
    const layout = readLayout(direction);
    if (layout && (!best || layout.score > best.score)) best = layout;
  }
  // Bays that leave most of the paint unexplained are a guess, as on photos taken from the side.
  if (!best || best.score < most * MIN_EXPLAINED) return [];
  const { view } = best;
  const away = awayFromGround(photo, ground);
  const plants = plantMap(photo);
  const rows = best.rows;
  coverHiddenEnds(rows, view, away, plants, photo);
  const bays: (FoundBay & { row: number; at: number })[] = [];
  for (const row of rows) {
    for (let i = 1; i < row.lines.length; i++) {
      const cell = { left: row.lines[i - 1], right: row.lines[i], top: row.top, bottom: row.bottom };
      const corners = ([[cell.left, cell.top], [cell.right, cell.top], [cell.right, cell.bottom], [cell.left, cell.bottom]] as const)
        .map(([x, y]) => toPhoto(view, x, y));
      const cx = corners.reduce((s, c) => s + c[0], 0) / 4;
      const cy = corners.reduce((s, c) => s + c[1], 0) / 4;
      // Skip bays the photo cuts through the middle.
      if (cx < 0 || cy < 0 || cx >= photo.width || cy >= photo.height) continue;
      if (shareOf(plants, photo, view, cell) > PLANT_SHARE) continue;
      bays.push({
        taken: shareOf(away, photo, view, cell) > TAKEN_SHARE,
        corners: corners.map(([x, y]) => [(x / photo.width) * 100, (y / photo.height) * 100]),
        row: row.top,
        at: row.lines[i],
      });
    }
  }
  return inReadingOrder(bays).map(({ taken, corners }) => ({ taken, corners }));
}

// ------------------------------------------------------------ colour

/** The most common colour among smooth pixels. In a photo from above, that is the ground. */
function groundColour({ data, width: w, height: h }: Pixels): Rgb {
  const BIN = 12;
  const N = Math.ceil(256 / BIN);
  const bins = new Float32Array(N * N * N);
  const smooth: number[] = [];
  for (let y = 2; y < h - 2; y += 2) {
    for (let x = 2; x < w - 2; x += 2) {
      const i = (y * w + x) * 4;
      let rough = 0;
      for (const j of [i - 8, i + 8, i - w * 8, i + w * 8]) rough = Math.max(rough, Math.abs(data[i + 1] - data[j + 1]));
      const light = data[i] + data[i + 1] + data[i + 2];
      // Near-black is shadow, dark cars or the edge of a rotated picture.
      if (rough > 14 || light < 75) continue;
      smooth.push(i);
      bins[Math.floor(data[i] / BIN) * N * N + Math.floor(data[i + 1] / BIN) * N + Math.floor(data[i + 2] / BIN)]++;
    }
  }
  let top = 0;
  let centre: Rgb = [128, 128, 128];
  for (let r = 1; r < N - 1; r++) for (let g = 1; g < N - 1; g++) for (let b = 1; b < N - 1; b++) {
    if (!bins[r * N * N + g * N + b]) continue;
    let sum = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) sum += bins[(r + i) * N * N + (g + j) * N + b + k];
    if (sum > top) { top = sum; centre = [(r + 0.5) * BIN, (g + 0.5) * BIN, (b + 0.5) * BIN]; }
  }
  const sums = [0, 0, 0, 0];
  for (const i of smooth) {
    if (Math.max(Math.abs(data[i] - centre[0]), Math.abs(data[i + 1] - centre[1]), Math.abs(data[i + 2] - centre[2])) > BIN * 1.5) continue;
    sums[0] += data[i]; sums[1] += data[i + 1]; sums[2] += data[i + 2]; sums[3]++;
  }
  return sums[3] ? [sums[0] / sums[3], sums[1] / sums[3], sums[2] / sums[3]] : centre;
}

/**
 * Brightens shaded parts of the lot so the ground looks the same everywhere.
 * Fits a smooth curve to the brightness of the ground, starting from its usual colour.
 */
function evenLight({ data, width: w, height: h }: Pixels, ground: Rgb): Pixels {
  const level = ground[0] + ground[1] + ground[2];
  const terms = (x: number, y: number) => {
    const u = (x / w) * 2 - 1;
    const v = (y / h) * 2 - 1;
    return [1, u, v, u * u, u * v, v * v];
  };
  const samples: { t: number[]; light: number }[] = [];
  for (let y = 3; y < h - 3; y += 5) for (let x = 3; x < w - 3; x += 5) {
    const i = (y * w + x) * 4;
    const sum = data[i] + data[i + 1] + data[i + 2];
    const ratio = sum / level;
    if (ratio < 0.55 || ratio > 1.6) continue;
    // Same tint as the ground, only lighter or darker.
    if (Math.max(...ground.map((g, c) => Math.abs(data[i + c] - g * ratio))) > 9) continue;
    if (Math.max(Math.abs(data[i + 1] - data[i + 9]), Math.abs(data[i + 1] - data[i + 1 + w * 8])) > 12) continue;
    samples.push({ t: terms(x, y), light: Math.log(ratio) });
  }
  let curve = [0, 0, 0, 0, 0, 0];
  const at = (t: number[]) => t.reduce((s, v, k) => s + v * curve[k], 0);
  for (let round = 0; round < 8; round++) {
    const m = curve.map((_, r) => curve.map((_, c) => (r === c ? samples.length * 0.002 + 1e-6 : 0)).concat(0));
    for (const { t, light } of samples) {
      if (Math.abs(light - at(t)) > 0.13) continue;
      for (let r = 0; r < 6; r++) { for (let c = 0; c < 6; c++) m[r][c] += t[r] * t[c]; m[r][6] += t[r] * light; }
    }
    curve = solve(m);
  }
  const out = new Uint8ClampedArray(data.length);
  const BLOCK = 4;
  for (let by = 0; by < h; by += BLOCK) for (let bx = 0; bx < w; bx += BLOCK) {
    const gain = Math.exp(-Math.max(-0.5, Math.min(0.4, at(terms(bx + 1.5, by + 1.5)))));
    for (let y = by; y < Math.min(h, by + BLOCK); y++) for (let x = bx; x < Math.min(w, bx + BLOCK); x++) {
      const i = (y * w + x) * 4;
      out[i] = data[i] * gain;
      out[i + 1] = data[i + 1] * gain;
      out[i + 2] = data[i + 2] * gain;
      out[i + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/** Solves linear equations given as rows with the right-hand side last. */
function solve(m: number[][]): number[] {
  const n = m.length;
  for (let c = 0; c < n; c++) {
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/** Marks grass, hedges and trees: green, with more red than blue, unlike most green cars. */
function plantMap({ data, width, height }: Pixels): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    out[i] = g > r + 4 && g > b + 22 && r > b - 4 ? 1 : 0;
  }
  return out;
}

const contrastLimit = (ground: Rgb) => Math.min(38, Math.max(18, Math.max(...ground) * 0.23));

/** Marks pixels that don't look like ground. Shade on the ground still counts as ground. */
function awayFromGround({ data, width, height }: Pixels, ground: Rgb): Uint8Array {
  const limit = contrastLimit(ground);
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) {
    const p = i * 4;
    out[i] = Math.max(Math.abs(data[p] - ground[0]), Math.abs(data[p + 1] - ground[1]), Math.abs(data[p + 2] - ground[2])) > limit ? 1 : 0;
  }
  return out;
}

// ------------------------------------------------------------- paint

/** 0 to 1 for how much each pixel looks like a painted line, whatever its direction. */
function paintMap({ data, width: w, height: h }: Pixels, ground: Rgb): Float32Array {
  const n = w * h;
  const gray = new Float32Array(n);
  const nearGround = new Float32Array(n);
  const level = ground[0] * 0.3 + ground[1] * 0.59 + ground[2] * 0.11;
  const limit = contrastLimit(ground) * 0.8;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    gray[i] = data[p] * 0.3 + data[p + 1] * 0.59 + data[p + 2] * 0.11;
    if (Math.max(Math.abs(data[p] - ground[0]), Math.abs(data[p + 1] - ground[1]), Math.abs(data[p + 2] - ground[2])) < limit) nearGround[i] = 1;
  }
  const reach = Math.max(3, Math.round(Math.max(w, h) / 160));
  // Opening removes anything thinner than the window; what it removed is thin and bright.
  const opened = slide(slide(gray, w, h, reach, Math.min), w, h, reach, Math.max);
  // Paint lies on the ground, so there is plenty of ground right beside it.
  const beside = boxMean(nearGround, w, h, reach + 2);
  // How far grain alone rises above plain ground in this photo.
  const seen = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < n; i += 3) if (nearGround[i] && beside[i] > 0.9) { seen[Math.max(0, Math.round(gray[i] - opened[i]))]++; total++; }
  let grain = 0;
  for (let left = total * 0.6; grain < 60 && (left -= seen[grain]) > 0; ) grain++;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const rise = Math.min(gray[i] - opened[i], gray[i] - level + grain / 2) - grain - 3;
    if (rise > 0 && beside[i] > 0.22) out[i] = Math.min(1, rise / 15);
  }
  return out;
}

/** Sliding minimum or maximum over a square window. */
function slide(src: Float32Array, w: number, h: number, r: number, pick: (a: number, b: number) => number): Float32Array {
  const mid = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = src[y * w + x];
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) v = pick(v, src[y * w + k]);
    mid[y * w + x] = v;
  }
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
    let v = mid[y * w + x];
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) v = pick(v, mid[k * w + x]);
    out[y * w + x] = v;
  }
  return out;
}

function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const sum = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let line = 0;
    for (let x = 0; x < w; x++) {
      line += src[y * w + x];
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + line;
    }
  }
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    out[y * w + x] = (sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
  }
  return out;
}

// --------------------------------------------------------- direction

/** Directions that long straight paint runs in, strongest first. 0 is straight up; degrees. */
function lineAngles(paint: Float32Array, w: number, h: number): number[] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (paint[y * w + x] > 0.35) { xs.push(x - w / 2); ys.push(y - h / 2); }
  if (xs.length < 50) return [];
  const every = Math.max(1, Math.floor(xs.length / 9000));
  const size = Math.ceil(Math.hypot(w, h)) + 4;
  const sharp = (deg: number) => {
    // Seen end-on, parallel lines collapse into a few tall spikes.
    const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    const hist = new Float32Array(size);
    for (let i = 0; i < xs.length; i += every) {
      // Shared between two bins, or the pixel grid itself makes spikes at 45 degrees.
      const at = xs[i] * c + ys[i] * s + size / 2;
      const k = Math.floor(at);
      hist[k] += 1 - (at - k);
      hist[k + 1] += at - k;
    }
    let e = 0;
    for (let i = 3; i < size; i++) e += (hist[i] + hist[i - 1] - hist[i - 2] - hist[i - 3]) ** 2;
    return e;
  };
  const score = Array.from({ length: 180 }, (_, d) => sharp(d - 90));
  const order = score.map((_, i) => i).sort((a, b) => score[b] - score[a]);
  const picked: number[] = [];
  for (const i of order) {
    if (picked.length === 5) break;
    if (picked.every((p) => { const d = Math.abs(p - i); return Math.min(d, 180 - d) > 6; })) picked.push(i);
  }
  return picked.map((i) => {
    let fine = i - 90;
    let top = score[i];
    for (let d = i - 91; d <= i - 89; d += 0.25) { const v = sharp(d); if (v > top) { top = v; fine = d; } }
    return fine;
  });
}

// ------------------------------------------------------------ layout

/** A straightened view: bay lines run straight up, row edges run straight across. */
interface View {
  cos: number;
  sin: number;
  shear: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

interface Row {
  top: number;
  bottom: number;
  lines: number[];
}

interface Layout {
  view: View;
  rows: Row[];
  score: number;
}

function toPhoto(v: View, x: number, y: number): [number, number] {
  const dx = x - v.w / 2;
  const dy = y - v.h / 2 + v.shear * dx;
  return [v.cx + dx * v.cos - dy * v.sin, v.cy + dx * v.sin + dy * v.cos];
}

interface Segment {
  x: number;
  y0: number;
  y1: number;
}

interface Direction {
  flat: View;
  lines: Float32Array;
  segments: Segment[];
  /** Total length of the lines found. */
  length: number;
}

function lookAlong(paint: Float32Array, photo: Pixels, angle: number): Direction {
  const t = (angle * Math.PI) / 180;
  const size = Math.ceil(Math.hypot(photo.width, photo.height));
  const flat: View = { cos: Math.cos(t), sin: Math.sin(t), shear: 0, w: size, h: size, cx: photo.width / 2, cy: photo.height / 2 };
  const lines = alongLines(warp(paint, photo.width, photo.height, flat), size, size);
  const segments = findSegments(lines, size, size, Math.min(photo.width, photo.height) * 0.06);
  return { flat, lines, segments, length: segments.reduce((s, l) => s + l.y1 - l.y0, 0) };
}

function readLayout({ flat, lines, segments }: Direction): Layout | null {
  if (segments.length < 3) return null;
  const size = flat.w;
  let best: Layout | null = null;
  for (const shear of rowSlopes(segments, size)) {
    const view = { ...flat, shear };
    const bands = findBands(segments.map((s) => {
      const d = -shear * (s.x - size / 2);
      return { x: s.x, y0: s.y0 + d, y1: s.y1 + d };
    }), size);
    // Bays in one photo are all about the same size. Let the clearest rows suggest it.
    const sizes = bands.map((band) => guessSize(lines, view, band)).filter((g) => g !== null);
    sizes.sort((p, q) => q.score - p.score);
    for (const bay of sizes.slice(0, 3)) {
      const fits = bands.map((band) => fitBand(lines, view, band, bay)).filter((f) => f !== null);
      const score = fits.reduce((sum, f) => sum + f.score, 0) * bay.shape * (Math.abs(shear) > 0.1 ? 0.9 : 1);
      if (fits.length && (!best || score > best.score)) best = { view, rows: fits.flatMap((f) => f.rows), score };
    }
  }
  return best;
}

/** Samples a map in a turned view, before any slant is removed. */
function warp(src: Float32Array, sw: number, sh: number, v: View): Float32Array {
  const out = new Float32Array(v.w * v.h);
  for (let y = 0; y < v.h; y++) {
    for (let x = 0; x < v.w; x++) {
      const dx = x - v.w / 2;
      const dy = y - v.h / 2;
      const px = v.cx + dx * v.cos - dy * v.sin;
      const py = v.cy + dx * v.sin + dy * v.cos;
      const x0 = Math.floor(px), y0 = Math.floor(py);
      if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) continue;
      const fx = px - x0, fy = py - y0, i = y0 * sw + x0;
      out[y * v.w + x] = (src[i] * (1 - fx) + src[i + 1] * fx) * (1 - fy) + (src[i + sw] * (1 - fx) + src[i + sw + 1] * fx) * fy;
    }
  }
  return out;
}

/** Averages up and down: paint continues along its line, specks and car edges don't. */
function alongLines(src: Float32Array, w: number, h: number): Float32Array {
  const half = Math.max(4, Math.round(h / 90));
  const out = new Float32Array(src.length);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -half; y < h; y++) {
      if (y + half < h) sum += src[(y + half) * w + x];
      if (y - half - 1 >= 0) sum -= src[(y - half - 1) * w + x];
      if (y >= 0) out[y * w + x] = sum / (2 * half + 1);
    }
  }
  return out;
}

const LINE = 0.3;

function findSegments(lines: Float32Array, w: number, h: number, minLength: number): Segment[] {
  const all: Segment[] = [];
  for (let x = 1; x < w - 1; x++) {
    let start = -1;
    for (let y = 0; y <= h; y++) {
      const i = y * w + x;
      const on = y < h && Math.max(lines[i - 1], lines[i], lines[i + 1]) > LINE;
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        if (y - start >= minLength) all.push({ x, y0: start, y1: y });
        start = -1;
      }
    }
  }
  // Neighbouring columns see the same line; keep the longest.
  all.sort((a, b) => b.y1 - b.y0 - (a.y1 - a.y0));
  const kept: Segment[] = [];
  const gap = Math.max(4, w / 130);
  for (const s of all) {
    if (kept.every((k) => Math.abs(k.x - s.x) > gap || Math.min(k.y1, s.y1) - Math.max(k.y0, s.y0) < (s.y1 - s.y0) * 0.3)) kept.push(s);
  }
  return kept;
}

/** Slopes at which the ends of the bay lines fall into straight rows. */
function rowSlopes(segments: Segment[], size: number): number[] {
  const slopes: { slope: number; score: number }[] = [];
  for (let deg = -48; deg <= 48; deg += 0.5) {
    const slope = Math.tan((deg * Math.PI) / 180);
    const ends = new Float32Array(size * 3);
    for (const s of segments) {
      const d = size - slope * (s.x - size / 2);
      for (const y of [s.y0 + d, s.y1 + d]) {
        const k = Math.round(y);
        for (let i = -4; i <= 4; i++) if (k + i >= 0 && k + i < ends.length) ends[k + i] += 5 - Math.abs(i);
      }
    }
    let score = 0;
    for (const v of ends) score += v * v;
    // Bays are usually square to their row.
    slopes.push({ slope, score: score * (deg === 0 ? 1.15 : 1) });
  }
  slopes.sort((a, b) => b.score - a.score);
  const picked = [0];
  for (const { slope } of slopes) if (picked.length < 5 && picked.every((p) => Math.abs(p - slope) > 0.012)) picked.push(slope);
  return picked;
}

interface Band {
  top: number;
  bottom: number;
}

/** Heights at which several bay lines run side by side. */
function findBands(segments: Segment[], h: number): Band[] {
  const count = new Float32Array(h);
  for (const s of segments) for (let y = Math.max(0, Math.round(s.y0)); y < Math.min(h, s.y1); y++) count[y]++;
  let most = 0;
  for (const c of count) most = Math.max(most, c);
  const needed = Math.max(2.5, most * 0.3);
  const bands: Band[] = [];
  let start = -1;
  for (let y = 0; y <= h; y++) {
    const on = y < h && count[y] >= needed;
    if (on && start < 0) start = y;
    if (!on && start >= 0) { bands.push({ top: start, bottom: y }); start = -1; }
  }
  return bands;
}

// A line has to be at least this visible to count in favour of a spacing.
const SUPPORT = 0.4;

interface BaySize {
  step: number;
  depth: number;
  /** 1 for a bay of the usual shape, less for odd ones. */
  shape: number;
}

/** Bay size that suits a band best, taking it as one row or as two parked nose to nose. */
function guessSize(lines: Float32Array, view: View, band: Band): (BaySize & { score: number }) | null {
  let best: (BaySize & { score: number }) | null = null;
  const p = profile(lines, view, band.top, band.bottom);
  for (const deep of [1, 2]) {
    const depth = (band.bottom - band.top) / deep;
    // A bay is about twice as long as it is wide.
    const comb = fitSpacing(p, depth / 3, depth / 1.45);
    if (!comb) continue;
    const shape = 1 - Math.min(0.6, Math.abs(Math.log(depth / comb.step / 2.1)) * 0.6);
    const score = linesInRow(p, comb).covered * depth * deep * shape;
    if (!best || score > best.score) best = { step: comb.step, depth, shape, score };
  }
  return best;
}

/** Fits rows of a known bay size to a band. */
function fitBand(lines: Float32Array, view: View, band: Band, bay: BaySize): { rows: Row[]; score: number } | null {
  const height = band.bottom - band.top;
  if (height < bay.depth * 0.3) return null;
  const reach = bay.depth * 0.15;
  const cutTop = outside(view, band.top - reach);
  const cutBottom = outside(view, band.bottom + reach);
  // The edge of the photo may cut a row off. Elsewhere a row has to be whole.
  const count = height / bay.depth;
  const deep = Math.min(2, Math.max(1, cutTop || cutBottom ? Math.ceil(count - 0.2) : Math.round(count)));
  const whole = deep * bay.depth;
  let top = (band.top + band.bottom - whole) / 2;
  if (cutTop && !cutBottom) top = band.bottom - whole;
  else if (cutBottom && !cutTop) top = band.top;
  else if (!cutTop && height < whole * 0.65) return null;
  const neat = cutTop || cutBottom ? 1 : 1 - Math.min(0.5, Math.abs(height - whole) / whole);
  const comb = fitSpacing(profile(lines, view, band.top, band.bottom), bay.step * 0.93, bay.step * 1.07);
  if (!comb) return null;
  const rows: Row[] = [];
  let score = 0;
  for (let i = 0; i < deep; i++) {
    const row = { top: top + bay.depth * i, bottom: top + bay.depth * (i + 1) };
    const seen = { top: Math.max(row.top, band.top), bottom: Math.min(row.bottom, band.bottom) };
    if (seen.bottom - seen.top < bay.depth * 0.25) continue;
    const p = profile(lines, view, seen.top, seen.bottom);
    // A traffic island can split a row, so look again beside what was found.
    for (let part = 0, spacing: Comb | null = comb; part < 4 && spacing; part++) {
      const found = linesInRow(p, spacing);
      if (found.lines.length < 3 || found.covered <= 0) break;
      if (part && found.covered / found.lines.length < 0.35) break;
      rows.push({ ...row, lines: found.lines });
      // Length of paint explained, so a few long lines beat many short scraps.
      score += found.covered * (seen.bottom - seen.top);
      p.fill(0, Math.max(0, Math.round(found.lines[0] - bay.step * 0.8)), Math.round(found.lines[found.lines.length - 1] + bay.step * 0.8));
      spacing = fitSpacing(p, bay.step * 0.93, bay.step * 1.07);
    }
  }
  return rows.length ? { rows, score: score * neat } : null;
}

/** Whether most of a height in the view lies beyond the photo. */
function outside(view: View, y: number): boolean {
  let out = 0;
  for (let i = 0; i <= 20; i++) {
    const [px, py] = toPhoto(view, view.w * (0.2 + 0.03 * i), y);
    if (px < 0 || py < 0 || px >= view.cx * 2 || py >= view.cy * 2) out++;
  }
  return out > 10;
}

/** Line strength for each x, from 0 (ground) to 1 (a clear line). */
function profile(lines: Float32Array, { w, h, shear }: View, top: number, bottom: number): Float32Array {
  const out = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    // Slanted rows only move each column up or down.
    const move = shear * (x - w / 2);
    const from = Math.max(0, Math.round(top + move));
    const to = Math.min(h, Math.round(bottom + move));
    let hits = 0;
    for (let y = from; y < to; y++) if (lines[y * w + x] > LINE) hits++;
    out[x] = hits / (bottom - top);
  }
  return out;
}

function peakNear(p: Float32Array, x: number, reach: number): { x: number; value: number } {
  let best = { x, value: 0 };
  let sum = 0;
  let weight = 0;
  for (let k = Math.max(0, Math.ceil(x - reach)); k <= Math.min(p.length - 1, Math.floor(x + reach)); k++) {
    if (p[k] > best.value) best = { x: k, value: p[k] };
  }
  // Paint is a few pixels wide: use its middle.
  for (let k = Math.max(0, Math.round(best.x - reach)); k <= Math.min(p.length - 1, best.x + reach); k++) {
    if (p[k] > best.value * 0.8) { sum += k * p[k]; weight += p[k]; }
  }
  return weight ? { x: sum / weight, value: best.value } : best;
}

interface Comb {
  step: number;
  offset: number;
}

/** Tries every spacing and keeps the one that explains the most lines with the fewest gaps. */
function fitSpacing(p: Float32Array, min: number, max: number): Comb | null {
  let best: (Comb & { score: number }) | null = null;
  // Smaller bays than this hold too few pixels to judge.
  for (let step = Math.max(p.length / 70, min); step <= max; step += 0.25) {
    const reach = Math.max(1, step * 0.05);
    const near = new Float32Array(p.length);
    for (let x = 0; x < p.length; x++) for (let k = Math.max(0, x - Math.floor(reach)); k <= Math.min(p.length - 1, x + reach); k++) near[x] = Math.max(near[x], p[k]);
    for (let offset = 0; offset < step; offset += 1) {
      let run = 0;
      let score = 0;
      for (let x = offset; x < p.length; x += step) {
        run = Math.max(0, run + near[Math.round(x)] - SUPPORT || 0);
        score = Math.max(score, run);
      }
      if (!best || score > best.score) best = { step, offset, score };
    }
  }
  return best && best.score >= 1 ? best : null;
}

/** The longest well-supported stretch of lines. Lines hidden by cars are filled in. */
function linesInRow(p: Float32Array, { step, offset }: Comb): { lines: number[]; covered: number } {
  const marks: { x: number; value: number }[] = [];
  for (let x = offset; x < p.length; x += step) marks.push(peakNear(p, x, Math.max(2, step * 0.12)));
  let run = 0;
  let start = 0;
  let best = { score: 0, from: 0, to: -1 };
  marks.forEach((m, i) => {
    if (run <= 0) { run = 0; start = i; }
    run += m.value - SUPPORT;
    if (run > best.score) best = { score: run, from: start, to: i };
  });
  const lines = marks.slice(best.from, best.to + 1).map((m, i) => (m.value >= SUPPORT ? m.x : offset + (best.from + i) * step));
  const covered = marks.slice(best.from, best.to + 1).reduce((s, m) => s + m.value - 0.25, 0);
  return { lines, covered };
}

// --------------------------------------------------------- occupancy

// On test lots, free bays stay below 0.13 and even ground-coloured cars pass 0.17.
const TAKEN_SHARE = 0.2;
const PLANT_SHARE = 0.35;

interface Cell {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Share of the middle of a bay that is marked in a map. */
function shareOf(map: Uint8Array, photo: Pixels, view: View, c: Cell): number {
  let marked = 0;
  let all = 0;
  for (let i = 0; i < 16; i++) {
    for (let j = 0; j < 28; j++) {
      const x = c.left + (c.right - c.left) * (0.22 + (0.56 * (i + 0.5)) / 16);
      const y = c.top + (c.bottom - c.top) * (0.16 + (0.68 * (j + 0.5)) / 28);
      const [px, py] = toPhoto(view, x, y).map(Math.round);
      if (px < 0 || py < 0 || px >= photo.width || py >= photo.height) continue;
      marked += map[py * photo.width + px];
      all++;
    }
  }
  return all ? marked / all : 0;
}

/**
 * A car in the last bay often hides its outer line. Rows are extended over such
 * cars, but never past the widest row, so a hedge beside the lot isn't a bay.
 */
function coverHiddenEnds(rows: Row[], view: View, away: Uint8Array, plants: Uint8Array, photo: Pixels) {
  const first = Math.min(...rows.map((r) => r.lines[0]));
  const last = Math.max(...rows.map((r) => r.lines[r.lines.length - 1]));
  for (const row of rows) {
    const start = row.lines[0];
    const end = row.lines[row.lines.length - 1];
    const step = (end - start) / (row.lines.length - 1);
    // Other parts of the same row are not to be covered twice.
    const beside = rows.filter((r) => r !== row && r.top === row.top);
    const before = Math.max(first, ...beside.map((r) => r.lines[r.lines.length - 1]).filter((x) => x < start));
    const after = Math.min(last, ...beside.map((r) => r.lines[0]).filter((x) => x > end));
    const extend = (from: number, dir: 1 | -1, limit: number) => {
      const add: number[] = [];
      let keep = 0;
      for (let x = from + dir * step; dir * (limit - x) >= -step * 0.3; x += dir * step) {
        add.push(x);
        const cell = { left: Math.min(x, x - dir * step), right: Math.max(x, x - dir * step), top: row.top, bottom: row.bottom };
        if (shareOf(plants, photo, view, cell) > PLANT_SHARE) break;
        if (shareOf(away, photo, view, cell) > TAKEN_SHARE) keep = add.length;
      }
      return add.slice(0, keep);
    };
    const right = extend(end, 1, after);
    const left = extend(start, -1, before);
    row.lines = [...left.reverse(), ...row.lines, ...right];
  }
}

/** Rows from the top of the photo down (or left to right when they run upwards), bays along each row. */
function inReadingOrder<T extends { corners: [number, number][]; row: number; at: number }>(bays: T[]): T[] {
  const mid = (b: T, axis: 0 | 1) => b.corners.reduce((s, c) => s + c[axis], 0) / 4;
  const rows = [...new Set(bays.map((b) => b.row))].map((r) => bays.filter((b) => b.row === r).sort((a, b) => a.at - b.at));
  const across = rows.every((r) => Math.abs(mid(r[r.length - 1], 0) - mid(r[0], 0)) >= Math.abs(mid(r[r.length - 1], 1) - mid(r[0], 1)));
  const along = across ? 0 : 1;
  const down = across ? 1 : 0;
  for (const r of rows) if (mid(r[0], along) > mid(r[r.length - 1], along)) r.reverse();
  const place = (r: T[]) => r.reduce((s, b) => s + mid(b, down), 0) / r.length;
  return rows.sort((a, b) => place(a) - place(b)).flat();
}
