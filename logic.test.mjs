import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS,
  MAX_PRESETS,
  addPreset,
  autoDepth,
  clamp,
  depthFromGray,
  depthToRGBA,
  directionLabel,
  displace,
  formatDuration,
  isValidProject,
  loopPhase,
  makePreset,
  parallaxOffset,
  removePreset,
  safeParseJSON,
  sanitizeSettings,
  smoothDepth,
  validateSettings,
} from "./logic.js";

test("clamp keeps values inside a range", () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(99, 0, 10), 10);
  assert.equal(clamp("nope", 3, 10), 3);
});

test("sanitizeSettings fills defaults and clamps out-of-range values", () => {
  assert.deepEqual(sanitizeSettings(null), { ...DEFAULT_SETTINGS });
  const s = sanitizeSettings({ amplitude: 999, direction: 725, duration: 99, brushStrength: 0 });
  assert.equal(s.amplitude, 60);
  assert.equal(s.direction, 5);
  assert.equal(s.duration, 10);
  assert.equal(s.brushStrength, 0.05);
  assert.equal(s.brushMode, "near");
  assert.equal(sanitizeSettings({ brushMode: "far" }).brushMode, "far");
});

test("validateSettings reports bad values with Korean messages", () => {
  assert.equal(validateSettings({ ...DEFAULT_SETTINGS }).ok, true);
  const bad = validateSettings({ ...DEFAULT_SETTINGS, amplitude: "loud" });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /숫자/);
  const range = validateSettings({ ...DEFAULT_SETTINGS, duration: 1 });
  assert.equal(range.ok, false);
  assert.match(range.errors[0], /2/);
  assert.equal(validateSettings(null).ok, false);
});

test("autoDepth is low at bright top and high at dark bottom", () => {
  const rgba = new Uint8ClampedArray([
    255, 255, 255, 255,
    255, 255, 255, 255,
    0, 0, 0, 255,
    0, 0, 0, 255,
  ]);
  const depth = autoDepth(rgba, 2, 2);
  assert.equal(depth.length, 4);
  assert.ok(depth[0] < 0.1);
  assert.ok(depth[2] > 0.6);
  assert.ok(depth.every((v) => v >= 0 && v <= 1));
});

test("smoothDepth averages a uniform field and keeps bounds", () => {
  const depth = new Float32Array(9).fill(0.5);
  const smoothed = smoothDepth(depth, 3, 3, 1);
  assert.equal(smoothed.length, 9);
  for (const v of smoothed) assert.ok(Math.abs(v - 0.5) < 1e-6);
  const edge = smoothDepth(new Float32Array([0, 1, 0, 1, 0, 1, 0, 1, 0]), 3, 3, 1);
  assert.ok(edge.every((v) => v >= 0 && v <= 1));
});

test("depthFromGray maps white to near and black to far", () => {
  const rgba = new Uint8ClampedArray([
    255, 255, 255, 255,
    0, 0, 0, 255,
    128, 128, 128, 255,
  ]);
  const depth = depthFromGray(rgba, 3, 1);
  assert.equal(depth[0], 1);
  assert.equal(depth[1], 0);
  assert.ok(Math.abs(depth[2] - 0.502) < 0.01);
});

test("depthToRGBA writes grayscale pixels with full alpha", () => {
  const rgba = depthToRGBA(new Float32Array([0, 0.5, 1]), 3, 1);
  assert.deepEqual(Array.from(rgba.slice(0, 4)), [0, 0, 0, 255]);
  assert.deepEqual(Array.from(rgba.slice(8, 12)), [255, 255, 255, 255]);
});

test("loopPhase wraps seamlessly", () => {
  assert.equal(loopPhase(0, 4), 0);
  assert.equal(loopPhase(2000, 4), 0.5);
  assert.ok(loopPhase(4000, 4) < 1e-9);
  assert.ok(loopPhase(-2000, 4) > 0.49 && loopPhase(-2000, 4) < 0.51);
});

test("parallaxOffset is zero at rest and at neutral depth", () => {
  assert.deepEqual(parallaxOffset(1, 0, 20, 0), { dx: 0, dy: 0 });
  const neutral = parallaxOffset(0.5, 0.25, 20, 0);
  assert.equal(neutral.dx, 0);
  assert.equal(neutral.dy, 0);
});

test("parallaxOffset respects amplitude and direction", () => {
  const right = parallaxOffset(1, 0.25, 10, 0);
  assert.ok(Math.abs(right.dx - 10) < 1e-6);
  assert.ok(Math.abs(right.dy) < 1e-6);
  const down = parallaxOffset(1, 0.25, 10, 90);
  assert.ok(Math.abs(down.dx) < 1e-6);
  assert.ok(Math.abs(down.dy - 10) < 1e-6);
});

test("displace is identity when depth is neutral", () => {
  const w = 3;
  const h = 2;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    src[i * 4] = i * 10;
    src[i * 4 + 1] = i * 10 + 1;
    src[i * 4 + 2] = i * 10 + 2;
    src[i * 4 + 3] = 255;
  }
  const depth = new Float32Array(w * h).fill(0.5);
  const out = displace(src, depth, w, h, 30, 45, 0.3);
  assert.deepEqual(Array.from(out), Array.from(src));
});

test("displace samples shifted pixels and clamps at edges", () => {
  const w = 4;
  const h = 1;
  const src = new Uint8ClampedArray(w * 4);
  for (let i = 0; i < w; i += 1) {
    src[i * 4] = i + 1;
    src[i * 4 + 3] = 255;
  }
  const depth = new Float32Array([0.55, 0.55, 0.55, 0.55]);
  const out = displace(src, depth, w, h, 10, 0, 0.25);
  assert.equal(out[0], 2);
  assert.equal(out[4], 3);
  assert.equal(out[12], 4);
  const left = displace(src, depth, w, h, 10, 180, 0.25);
  assert.equal(left[0], 1);
});

test("makePreset trims names and sanitizes settings", () => {
  const p = makePreset("  나의 무드  ", { ...DEFAULT_SETTINGS, amplitude: 999 }, "p1");
  assert.equal(p.name, "나의 무드");
  assert.equal(p.settings.amplitude, 60);
  assert.equal(makePreset("", DEFAULT_SETTINGS, "p2").name, "이름 없는 프리셋");
});

test("addPreset keeps newest first, dedupes and caps the list", () => {
  let list = [];
  for (let i = 0; i < MAX_PRESETS + 3; i += 1) {
    list = addPreset(list, makePreset(`p${i}`, DEFAULT_SETTINGS, `id-${i}`));
  }
  assert.equal(list.length, MAX_PRESETS);
  assert.equal(list[0].id, `id-${MAX_PRESETS + 2}`);
  list = addPreset(list, makePreset("again", DEFAULT_SETTINGS, "id-4"));
  assert.equal(list[0].id, "id-4");
  assert.equal(list.filter((p) => p.id === "id-4").length, 1);
});

test("removePreset removes only the matching id", () => {
  const list = [makePreset("a", DEFAULT_SETTINGS, "a"), makePreset("b", DEFAULT_SETTINGS, "b")];
  assert.deepEqual(removePreset(list, "a").map((p) => p.id), ["b"]);
  assert.deepEqual(removePreset(list, "missing").map((p) => p.id), ["a", "b"]);
});

test("safeParseJSON returns fallback instead of throwing", () => {
  assert.deepEqual(safeParseJSON('{"a":1}'), { a: 1 });
  assert.equal(safeParseJSON("{oops"), null);
  assert.equal(safeParseJSON("", "fallback"), "fallback");
});

test("isValidProject checks version, image data and settings", () => {
  const good = {
    version: 1,
    image: "data:image/jpeg;base64,abc",
    depth: "data:image/png;base64,def",
    settings: { ...DEFAULT_SETTINGS },
  };
  assert.equal(isValidProject(good), true);
  assert.equal(isValidProject({ ...good, version: 2 }), false);
  assert.equal(isValidProject({ ...good, image: "https://example.com/x.jpg" }), false);
  assert.equal(isValidProject({ ...good, depth: "nope" }), false);
  assert.equal(isValidProject({ ...good, settings: { amplitude: 999 } }), false);
});

test("formatDuration and directionLabel produce Korean labels", () => {
  assert.equal(formatDuration(4), "4.0초");
  assert.equal(formatDuration("x"), "0.0초");
  assert.equal(directionLabel(0), "오른쪽");
  assert.equal(directionLabel(90), "아래");
  assert.equal(directionLabel(180), "왼쪽");
  assert.equal(directionLabel(270), "위");
  assert.equal(directionLabel(360), "오른쪽");
});
