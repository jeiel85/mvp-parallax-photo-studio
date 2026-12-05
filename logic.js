export const DEFAULT_SETTINGS = Object.freeze({
  amplitude: 24,
  direction: 0,
  duration: 4,
  brushSize: 36,
  brushStrength: 0.6,
  brushMode: "near",
});

export const LIMITS = Object.freeze({
  amplitude: [0, 60],
  direction: [0, 360],
  duration: [2, 10],
  brushSize: [8, 120],
  brushStrength: [0.05, 1],
});

export const MAX_PRESETS = 12;

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function sanitizeSettings(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const pick = (key) =>
    source[key] === undefined || source[key] === null
      ? DEFAULT_SETTINGS[key]
      : source[key];
  return {
    amplitude: Math.round(clamp(pick("amplitude"), ...LIMITS.amplitude)),
    direction: ((Math.round(Number(pick("direction")) || 0) % 360) + 360) % 360,
    duration: Math.round(clamp(pick("duration"), ...LIMITS.duration) * 10) / 10,
    brushSize: Math.round(clamp(pick("brushSize"), ...LIMITS.brushSize)),
    brushStrength:
      Math.round(clamp(pick("brushStrength"), ...LIMITS.brushStrength) * 100) / 100,
    brushMode: pick("brushMode") === "far" ? "far" : "near",
  };
}

export function validateSettings(raw) {
  const errors = [];
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: ["설정 형식이 올바르지 않습니다."], value: sanitizeSettings(null) };
  }
  const checks = [
    ["amplitude", "움직임 크기"],
    ["direction", "방향"],
    ["duration", "루프 길이"],
    ["brushSize", "붓 크기"],
    ["brushStrength", "붓 강도"],
  ];
  for (const [key, label] of checks) {
    const value = raw[key];
    const [min, max] = LIMITS[key];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push(`${label} 값이 숫자가 아닙니다.`);
    } else if (value < min || value > max) {
      errors.push(`${label} 값은 ${min}에서 ${max} 사이여야 합니다.`);
    }
  }
  if (raw.brushMode !== undefined && raw.brushMode !== "near" && raw.brushMode !== "far") {
    errors.push("붓 종류가 올바르지 않습니다.");
  }
  return { ok: errors.length === 0, errors, value: sanitizeSettings(raw) };
}

export function autoDepth(rgba, width, height) {
  const count = Math.max(0, Math.floor(width) * Math.floor(height));
  const out = new Float32Array(count);
  if (!count || !rgba || rgba.length < count * 4) return out;
  const yDenom = Math.max(1, height - 1);
  for (let y = 0; y < height; y += 1) {
    const vertical = y / yDenom;
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const i = (row + x) * 4;
      const lum = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255;
      out[row + x] = clamp(0.62 * vertical + 0.38 * (1 - lum), 0, 1);
    }
  }
  return out;
}

export function smoothDepth(depth, width, height, radius = 1) {
  const count = Math.max(0, Math.floor(width) * Math.floor(height));
  if (!depth || depth.length < count) return new Float32Array(count);
  const r = Math.max(0, Math.floor(radius));
  if (!r) return Float32Array.from(depth.slice(0, count));
  const out = new Float32Array(count);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let n = 0;
      for (let dy = -r; dy <= r; dy += 1) {
        const sy = y + dy;
        if (sy < 0 || sy >= height) continue;
        for (let dx = -r; dx <= r; dx += 1) {
          const sx = x + dx;
          if (sx < 0 || sx >= width) continue;
          sum += depth[sy * width + sx];
          n += 1;
        }
      }
      out[y * width + x] = n ? sum / n : depth[y * width + x];
    }
  }
  return out;
}

export function depthFromGray(rgba, width, height) {
  const count = Math.max(0, Math.floor(width) * Math.floor(height));
  const out = new Float32Array(count);
  if (!rgba || rgba.length < count * 4) return out;
  for (let i = 0; i < count; i += 1) {
    const p = i * 4;
    out[i] = clamp((0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) / 255, 0, 1);
  }
  return out;
}

export function depthToRGBA(depth, width, height) {
  const count = Math.max(0, Math.floor(width) * Math.floor(height));
  const out = new Uint8ClampedArray(count * 4);
  if (!depth || depth.length < count) return out;
  for (let i = 0; i < count; i += 1) {
    const gray = Math.round(clamp(depth[i], 0, 1) * 255);
    const p = i * 4;
    out[p] = gray;
    out[p + 1] = gray;
    out[p + 2] = gray;
    out[p + 3] = 255;
  }
  return out;
}

export function loopPhase(timeMs, durationSec) {
  const duration = clamp(durationSec, 0.001, 3600);
  const t = (Number(timeMs) || 0) / 1000 / duration;
  return ((t % 1) + 1) % 1;
}

export function parallaxOffset(depth, phase, amplitude, directionDeg) {
  const d = clamp(depth, 0, 1);
  const p = ((Number(phase) % 1) + 1) % 1;
  const swing = Math.sin(2 * Math.PI * p) * amplitude * 2 * (d - 0.5);
  const rad = (directionDeg * Math.PI) / 180;
  return { dx: Math.cos(rad) * swing, dy: Math.sin(rad) * swing };
}

export function displace(srcRGBA, depth, width, height, amplitude, directionDeg, phase) {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  const out = new Uint8ClampedArray(w * h * 4);
  if (!w || !h || !srcRGBA || !depth || srcRGBA.length < w * h * 4 || depth.length < w * h) {
    return out;
  }
  const src32 = new Uint32Array(srcRGBA.buffer, srcRGBA.byteOffset, w * h);
  const out32 = new Uint32Array(out.buffer);
  const p = ((Number(phase) % 1) + 1) % 1;
  const swing = Math.sin(2 * Math.PI * p) * amplitude * 2;
  const rad = (directionDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      const offset = swing * (depth[row + x] - 0.5);
      let sx = Math.round(x + cos * offset);
      let sy = Math.round(y + sin * offset);
      if (sx < 0) sx = 0;
      else if (sx >= w) sx = w - 1;
      if (sy < 0) sy = 0;
      else if (sy >= h) sy = h - 1;
      out32[row + x] = src32[sy * w + sx];
    }
  }
  return out;
}

export function makePreset(name, settings, id) {
  const clean = String(name || "").trim().slice(0, 24);
  return {
    id: String(id || ""),
    name: clean || "이름 없는 프리셋",
    settings: sanitizeSettings(settings),
    createdAt: Date.now(),
  };
}

export function addPreset(list, preset) {
  const next = Array.isArray(list) ? list.filter((item) => item && item.id !== preset.id) : [];
  next.unshift(preset);
  return next.slice(0, MAX_PRESETS);
}

export function removePreset(list, id) {
  return Array.isArray(list) ? list.filter((item) => item && item.id !== id) : [];
}

export function safeParseJSON(text, fallback = null) {
  if (typeof text !== "string" || !text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function isValidProject(project) {
  if (!project || typeof project !== "object") return false;
  if (project.version !== 1) return false;
  if (typeof project.image !== "string" || !project.image.startsWith("data:image/")) return false;
  if (typeof project.depth !== "string" || !project.depth.startsWith("data:image/")) return false;
  return validateSettings(project.settings).ok;
}

export function formatDuration(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n)) return "0.0초";
  return `${n.toFixed(1)}초`;
}

export function directionLabel(degrees) {
  const d = ((Math.round(Number(degrees) || 0) % 360) + 360) % 360;
  const labels = [
    [22.5, "오른쪽"],
    [67.5, "오른쪽 아래"],
    [112.5, "아래"],
    [157.5, "왼쪽 아래"],
    [202.5, "왼쪽"],
    [247.5, "왼쪽 위"],
    [292.5, "위"],
    [337.5, "오른쪽 위"],
  ];
  for (const [limit, label] of labels) {
    if (d < limit) return label;
  }
  return "오른쪽";
}
