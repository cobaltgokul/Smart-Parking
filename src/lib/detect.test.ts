import test from "node:test";
import assert from "node:assert/strict";
import { findBays, type Pixels } from "./detect.ts";

const W = 600;
const H = 400;
const STEP = 50;
const TAKEN = [1, 4, 5, 9];

/** One row of ten painted bays, with cars in some of them. */
function lot(ground: number, paint: number): Pixels {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const fill = (x0: number, y0: number, x1: number, y1: number, rgb: number[]) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set(rgb, (y * W + x) * 4);
  };
  fill(0, 0, W, H, [ground, ground, ground]);
  for (let i = 0; i <= 10; i++) fill(49 + i * STEP, 140, 52 + i * STEP, 250, [paint, paint, paint]);
  for (const i of TAKEN) fill(60 + i * STEP, 148, 92 + i * STEP, 242, [160, 30, 30]);
  return { data, width: W, height: H };
}

const taken = (photo: Pixels) => findBays(photo).flatMap((b, i) => (b.taken ? [i] : []));

test("finds every bay and which ones are taken", () => {
  assert.equal(findBays(lot(150, 190)).length, 10);
  assert.deepEqual(taken(lot(150, 190)), TAKEN);
});

test("works on dark ground", () => {
  assert.equal(findBays(lot(60, 200)).length, 10);
  assert.deepEqual(taken(lot(60, 200)), TAKEN);
});

test("reads rows that run down the photo", () => {
  const from = lot(150, 190);
  const data = new Uint8ClampedArray(from.data.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set(from.data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4), (x * H + y) * 4);
  const turned = { data, width: H, height: W };
  assert.equal(findBays(turned).length, 10);
  assert.deepEqual(taken(turned), TAKEN);
});

test("reads a tilted photo and draws the bays tilted too", () => {
  const from = lot(150, 190);
  const angle = (12 * Math.PI) / 180;
  const data = new Uint8ClampedArray(from.data.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x - W / 2, dy = y - H / 2;
    const fx = Math.round(dx * Math.cos(angle) + dy * Math.sin(angle) + W / 2);
    const fy = Math.round(dy * Math.cos(angle) - dx * Math.sin(angle) + H / 2);
    const inside = fx >= 0 && fy >= 0 && fx < W && fy < H;
    data.set(inside ? from.data.subarray((fy * W + fx) * 4, (fy * W + fx) * 4 + 4) : [150, 150, 150, 255], (y * W + x) * 4);
  }
  const tilted = { data, width: W, height: H };
  assert.equal(findBays(tilted).length, 10);
  assert.deepEqual(taken(tilted), TAKEN);
  const [[x0, y0], [x1, y1]] = findBays(tilted)[0].corners;
  const slope = (Math.atan2(((y1 - y0) * H) / 100, ((x1 - x0) * W) / 100) * 180) / Math.PI;
  assert.ok(Math.abs(slope - 12) < 1.5, `bays drawn at ${slope.toFixed(1)} degrees`);
});

test("shade across the lot is not mistaken for cars", () => {
  const shaded = lot(150, 200);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const shade = 1 - 0.32 * (x / W) ** 2;
    for (let c = 0; c < 3; c++) shaded.data[(y * W + x) * 4 + c] *= shade;
  }
  assert.equal(findBays(shaded).length, 10);
  assert.deepEqual(taken(shaded), TAKEN);
});

test("finds nothing on empty ground", () => {
  assert.deepEqual(findBays(lot(150, 150 + 1)), []);
});
