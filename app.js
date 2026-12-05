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
  removePreset,
  safeParseJSON,
  sanitizeSettings,
  smoothDepth,
} from "./logic.js";

const STORE = {
  project: "sips.photo.project.v1",
  presets: "sips.photo.presets.v1",
  tier: "sips.photo.tier.v1",
};
const MAX_SIDE = 760;
const MAX_FILE_BYTES = 15 * 1024 * 1024;

const $ = (id) => document.getElementById(id);
const el = {
  canvas: $("canvas"),
  dropZone: $("dropZone"),
  fileInput: $("fileInput"),
  pickBtn: $("pickBtn"),
  sampleBtn: $("sampleBtn"),
  status: $("status"),
  modeBadge: $("modeBadge"),
  tierBadge: $("tierBadge"),
  tierBtn: $("tierBtn"),
  editToggle: $("editToggle"),
  autoDepthBtn: $("autoDepth"),
  clearDepthBtn: $("clearDepth"),
  brushNear: $("brushNear"),
  brushFar: $("brushFar"),
  brushSize: $("brushSize"),
  brushSizeOut: $("brushSizeOut"),
  brushStrength: $("brushStrength"),
  brushStrengthOut: $("brushStrengthOut"),
  amplitude: $("amplitude"),
  ampOut: $("ampOut"),
  direction: $("direction"),
  dirOut: $("dirOut"),
  duration: $("duration"),
  durationOut: $("durationOut"),
  playToggle: $("playToggle"),
  resetBtn: $("resetBtn"),
  exportBtn: $("exportBtn"),
  exportInfo: $("exportInfo"),
  watermarkHint: $("watermarkHint"),
  saveProjectBtn: $("saveProject"),
  loadProjectBtn: $("loadProject"),
  deleteProjectBtn: $("deleteProject"),
  presetName: $("presetName"),
  savePresetBtn: $("savePreset"),
  presetList: $("presetList"),
};

const ctx = el.canvas.getContext("2d");

const state = {
  settings: { ...DEFAULT_SETTINGS },
  tier: "free",
  mode: "preview",
  playing: true,
  hasImage: false,
  srcCanvas: null,
  srcData: null,
  depthCanvas: null,
  depth: null,
  width: 0,
  height: 0,
  outImage: null,
  phase: 0,
  startedAt: 0,
  lastRender: 0,
  lastPointer: null,
  recording: false,
  presets: [],
  raf: 0,
};

function showStatus(message, kind = "") {
  el.status.textContent = message;
  el.status.className = `status${kind ? ` ${kind}` : ""}`;
}

function updateOutputs() {
  const s = state.settings;
  el.ampOut.textContent = `${s.amplitude}px`;
  el.dirOut.textContent = `${s.direction}° · ${directionLabel(s.direction)}`;
  el.durationOut.textContent = formatDuration(s.duration);
  el.brushSizeOut.textContent = `${s.brushSize}px`;
  el.brushStrengthOut.textContent = `${Math.round(s.brushStrength * 100)}%`;
  el.brushNear.setAttribute("aria-pressed", String(s.brushMode === "near"));
  el.brushFar.setAttribute("aria-pressed", String(s.brushMode === "far"));
}

function syncSettingsUI() {
  const s = state.settings;
  el.amplitude.value = String(s.amplitude);
  el.direction.value = String(s.direction);
  el.duration.value = String(s.duration);
  el.brushSize.value = String(s.brushSize);
  el.brushStrength.value = String(Math.round(s.brushStrength * 100));
  updateOutputs();
}

function syncTierUI() {
  const pro = state.tier === "pro";
  el.tierBtn.textContent = pro
    ? "프로 데모 켜짐 · 무료로 돌아가기"
    : "무료 체험 중 · 프로 데모 켜기";
  el.tierBtn.setAttribute("aria-pressed", String(pro));
  el.tierBadge.textContent = pro ? "프로 데모" : "무료";
  el.tierBadge.className = `badge ${pro ? "badge-pro" : "badge-free"}`;
  el.watermarkHint.textContent = pro
    ? "프로 데모: 내보내기에 워터마크가 없습니다."
    : "무료 버전은 영상에 워터마크가 들어갑니다.";
}

function syncModeUI() {
  const depthMode = state.mode === "depth";
  el.dropZone.classList.toggle("depth-mode", depthMode);
  el.modeBadge.textContent = depthMode ? "깊이 편집" : "미리보기";
  el.editToggle.textContent = depthMode ? "미리보기로" : "깊이 편집";
  el.editToggle.setAttribute("aria-pressed", String(depthMode));
  el.canvas.style.cursor = depthMode ? "crosshair" : "default";
}

function syncPlayUI() {
  el.playToggle.textContent = state.playing ? "일시정지" : "재생";
  el.playToggle.setAttribute("aria-pressed", String(state.playing));
}

function roundRectPath(context, x, y, w, h, radius) {
  const r = Math.min(radius, w / 2, h / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + w, y, x + w, y + h, r);
  context.arcTo(x + w, y + h, x, y + h, r);
  context.arcTo(x, y + h, x, y, r);
  context.arcTo(x, y, x + w, y, r);
  context.closePath();
}

function drawWatermark(context, width, height) {
  const fontSize = Math.max(12, Math.round(width * 0.021));
  const pad = Math.round(fontSize * 0.65);
  const text = "사진입체 스튜디오";
  context.save();
  context.font = `700 ${fontSize}px system-ui, sans-serif`;
  const textWidth = context.measureText(text).width;
  const boxW = textWidth + pad * 2;
  const boxH = fontSize + pad * 1.5;
  const x = width - boxW - Math.round(width * 0.025);
  const y = height - boxH - Math.round(height * 0.035);
  context.globalAlpha = 0.86;
  roundRectPath(context, x, y, boxW, boxH, boxH / 2);
  context.fillStyle = "rgba(6, 12, 20, 0.66)";
  context.fill();
  context.globalAlpha = 1;
  context.fillStyle = "#eafff8";
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.fillText(text, x + pad, y + boxH / 2);
  context.restore();
}

function renderPreview(phase) {
  if (!state.hasImage) return;
  const pixels = displace(
    state.srcData,
    state.depth,
    state.width,
    state.height,
    state.settings.amplitude,
    state.settings.direction,
    phase,
  );
  state.outImage.data.set(pixels);
  ctx.putImageData(state.outImage, 0, 0);
  if (state.tier === "free") drawWatermark(ctx, state.width, state.height);
}

function drawDepth() {
  if (!state.hasImage) return;
  ctx.drawImage(state.depthCanvas, 0, 0);
}

function renderCurrent() {
  if (!state.hasImage) return;
  if (state.mode === "depth") drawDepth();
  else renderPreview(state.phase);
}

function startLoop() {
  if (state.raf) return;
  const frame = (now) => {
    if (state.hasImage && state.playing) {
      state.phase = loopPhase(now - state.startedAt, state.settings.duration);
      if (state.mode === "preview" && now - state.lastRender > 30) {
        renderPreview(state.phase);
        state.lastRender = now;
      }
    }
    state.raf = requestAnimationFrame(frame);
  };
  state.raf = requestAnimationFrame(frame);
}

function setPlaying(playing) {
  if (playing === state.playing) return;
  if (playing) {
    state.startedAt = performance.now() - state.phase * state.settings.duration * 1000;
  }
  state.playing = playing;
  syncPlayUI();
  if (!playing) renderCurrent();
}

function setTier(tier, announce = true) {
  state.tier = tier === "pro" ? "pro" : "free";
  try {
    localStorage.setItem(STORE.tier, state.tier);
  } catch {
    showStatus("브라우저 저장소를 사용할 수 없어 체험 상태를 유지하지 못합니다.", "warn");
  }
  syncTierUI();
  renderCurrent();
  if (announce) {
    showStatus(
      state.tier === "pro"
        ? "프로 데모를 켰습니다. 내보내기에 워터마크가 없습니다."
        : "무료 모드로 돌아왔습니다. 내보내기에 워터마크가 들어갑니다.",
      "ok",
    );
  }
}

function makeSampleCanvas() {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 800;
  const g = canvas.getContext("2d");
  const sky = g.createLinearGradient(0, 0, 0, 800);
  sky.addColorStop(0, "#0a1830");
  sky.addColorStop(0.45, "#23416b");
  sky.addColorStop(0.72, "#d98263");
  sky.addColorStop(1, "#f6c98f");
  g.fillStyle = sky;
  g.fillRect(0, 0, 1200, 800);

  const glow = g.createRadialGradient(850, 320, 20, 850, 320, 300);
  glow.addColorStop(0, "rgba(255, 230, 170, 0.95)");
  glow.addColorStop(0.35, "rgba(255, 190, 120, 0.55)");
  glow.addColorStop(1, "rgba(255, 160, 90, 0)");
  g.fillStyle = glow;
  g.fillRect(500, 0, 700, 700);
  g.fillStyle = "#ffe9b8";
  g.beginPath();
  g.arc(850, 320, 70, 0, Math.PI * 2);
  g.fill();

  const layers = [
    ["#2b3a5c", [[0, 470], [120, 390], [260, 450], [420, 350], [560, 440], [700, 380], [860, 450], [1010, 360], [1200, 440], [1200, 800], [0, 800]]],
    ["#1d2942", [[0, 540], [180, 460], [320, 520], [480, 430], [650, 520], [820, 450], [1000, 530], [1200, 470], [1200, 800], [0, 800]]],
    ["#111b2e", [[0, 620], [160, 560], [340, 610], [520, 545], [700, 620], [900, 555], [1080, 615], [1200, 570], [1200, 800], [0, 800]]],
  ];
  for (const [color, points] of layers) {
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points) g.lineTo(x, y);
    g.closePath();
    g.fill();
  }

  const water = g.createLinearGradient(0, 640, 0, 800);
  water.addColorStop(0, "rgba(240, 190, 130, 0.5)");
  water.addColorStop(1, "rgba(20, 28, 44, 0.95)");
  g.fillStyle = water;
  g.fillRect(0, 680, 1200, 120);
  g.fillStyle = "rgba(255, 225, 170, 0.55)";
  for (let i = 0; i < 16; i += 1) {
    g.fillRect(740 + ((i * 53) % 120), 690 + ((i * 29) % 80), 30 + ((i * 37) % 90), 3);
  }

  g.fillStyle = "#070d17";
  g.beginPath();
  g.moveTo(0, 800);
  g.lineTo(0, 730);
  g.bezierCurveTo(240, 690, 420, 770, 650, 740);
  g.bezierCurveTo(880, 710, 1040, 770, 1200, 735);
  g.lineTo(1200, 800);
  g.closePath();
  g.fill();

  g.fillStyle = "rgba(255, 238, 200, 0.85)";
  for (let i = 0; i < 22; i += 1) {
    g.globalAlpha = 0.3 + (i % 5) * 0.12;
    g.beginPath();
    g.arc(60 + ((i * 137) % 1080), 40 + ((i * 89) % 360), 1.6, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
  return canvas;
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image load failed"));
    img.src = src;
  });
}

function applySource({ srcCanvas, srcData, depth, width, height, name }) {
  state.srcCanvas = srcCanvas;
  state.srcData = srcData;
  state.depth = depth;
  state.width = width;
  state.height = height;

  const depthCanvas = document.createElement("canvas");
  depthCanvas.width = width;
  depthCanvas.height = height;
  depthCanvas.getContext("2d").putImageData(
    new ImageData(depthToRGBA(depth, width, height), width, height),
    0,
    0,
  );
  state.depthCanvas = depthCanvas;

  state.hasImage = true;
  el.canvas.width = width;
  el.canvas.height = height;
  state.outImage = ctx.createImageData(width, height);
  el.dropZone.classList.add("has-image");

  state.mode = "preview";
  state.phase = 0;
  state.startedAt = performance.now();
  state.lastRender = 0;
  state.playing = true;
  syncModeUI();
  syncPlayUI();
  updateOutputs();
  renderPreview(0);
  showStatus(`${name || "사진"} 불러오기 완료. 자동 깊이를 적용했어요.`, "ok");
}

function prepareFromSource(source, name) {
  const sw = source.naturalWidth || source.width;
  const sh = source.naturalHeight || source.height;
  if (!sw || !sh) throw new Error("empty image");
  const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const width = Math.max(2, Math.round(sw * scale));
  const height = Math.max(2, Math.round(sh * scale));

  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = width;
  srcCanvas.height = height;
  const sctx = srcCanvas.getContext("2d", { willReadFrequently: true });
  const cover = Math.max(width / sw, height / sh) * 1.12;
  const dw = sw * cover;
  const dh = sh * cover;
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(source, (width - dw) / 2, (height - dh) / 2, dw, dh);

  const srcData = sctx.getImageData(0, 0, width, height).data;
  const depth = smoothDepth(autoDepth(srcData, width, height), width, height, 2);
  applySource({ srcCanvas, srcData, depth, width, height, name });
}

function setMode(mode) {
  if (!state.hasImage) {
    showStatus("먼저 사진을 추가하세요. 사진 선택 또는 샘플로 시작을 눌러 주세요.", "warn");
    return;
  }
  state.mode = mode === "depth" ? "depth" : "preview";
  state.lastPointer = null;
  syncModeUI();
  if (state.mode === "depth") {
    drawDepth();
    showStatus("깊이 편집 모드입니다. 흰색은 가까움, 검정은 멂을 뜻합니다.", "ok");
  } else {
    renderPreview(state.phase);
    showStatus("미리보기 모드입니다.", "ok");
  }
}

function refreshDepthFromCanvas() {
  if (!state.depthCanvas) return;
  const dctx = state.depthCanvas.getContext("2d");
  const data = dctx.getImageData(0, 0, state.width, state.height).data;
  state.depth = depthFromGray(data, state.width, state.height);
}

function applyAutoDepth() {
  if (!state.hasImage) {
    showStatus("자동 깊이는 사진을 추가한 뒤 사용할 수 있습니다.", "warn");
    return;
  }
  state.depth = smoothDepth(autoDepth(state.srcData, state.width, state.height), state.width, state.height, 2);
  const dctx = state.depthCanvas.getContext("2d");
  dctx.putImageData(
    new ImageData(depthToRGBA(state.depth, state.width, state.height), state.width, state.height),
    0,
    0,
  );
  renderCurrent();
  showStatus("사진의 밝기와 세로 위치로 자동 깊이를 다시 계산했습니다.", "ok");
}

function clearDepth() {
  if (!state.hasImage) {
    showStatus("깊이를 지우려면 먼저 사진을 추가하세요.", "warn");
    return;
  }
  const dctx = state.depthCanvas.getContext("2d");
  dctx.fillStyle = "#808080";
  dctx.fillRect(0, 0, state.width, state.height);
  state.depth = new Float32Array(state.width * state.height).fill(0.5);
  renderCurrent();
  showStatus("깊이를 중간값으로 지웠습니다. 붓으로 다시 칠해 보세요.", "ok");
}

function canvasPoint(event) {
  const rect = el.canvas.getBoundingClientRect();
  const scaleX = el.canvas.width / rect.width;
  const scaleY = el.canvas.height / rect.height;
  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY,
    scale: scaleX,
  };
}

function paintSegment(point, from) {
  if (!state.depthCanvas) return;
  const dctx = state.depthCanvas.getContext("2d");
  const radius = Math.max(1.5, (state.settings.brushSize / 2) * point.scale);
  const color = state.settings.brushMode === "near" ? "#ffffff" : "#000000";
  dctx.save();
  dctx.globalAlpha = state.settings.brushStrength;
  dctx.fillStyle = color;
  dctx.strokeStyle = color;
  dctx.lineWidth = radius * 2;
  dctx.lineCap = "round";
  dctx.lineJoin = "round";
  if (from) {
    dctx.beginPath();
    dctx.moveTo(from.x, from.y);
    dctx.lineTo(point.x, point.y);
    dctx.stroke();
  } else {
    dctx.beginPath();
    dctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    dctx.fill();
  }
  dctx.restore();
  drawDepth();
}

function onPointerDown(event) {
  if (!state.hasImage || state.mode !== "depth") return;
  event.preventDefault();
  if (el.canvas.setPointerCapture) {
    try {
      el.canvas.setPointerCapture(event.pointerId);
    } catch {
      showStatus("이 브라우저에서는 붓 입력을 잡지 못했습니다.", "warn");
    }
  }
  state.lastPointer = canvasPoint(event);
  paintSegment(state.lastPointer, null);
}

function onPointerMove(event) {
  if (!state.lastPointer) return;
  event.preventDefault();
  const point = canvasPoint(event);
  paintSegment(point, state.lastPointer);
  state.lastPointer = point;
}

function onPointerUp(event) {
  if (!state.lastPointer) return;
  state.lastPointer = null;
  refreshDepthFromCanvas();
  if (el.canvas.hasPointerCapture && el.canvas.hasPointerCapture(event.pointerId)) {
    el.canvas.releasePointerCapture(event.pointerId);
  }
}

function onPointerCancel() {
  if (!state.lastPointer) return;
  state.lastPointer = null;
  refreshDepthFromCanvas();
}

async function loadImageFromFile(file) {
  if (!file) return;
  if (!file.type || !file.type.startsWith("image/")) {
    showStatus("이미지 파일만 열 수 있습니다. JPG, PNG, WebP를 사용해 주세요.", "warn");
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    showStatus("사진이 너무 큽니다. 15MB 이하 파일을 사용해 주세요.", "warn");
    return;
  }
  let source = null;
  let objectUrl = "";
  try {
    try {
      source = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      objectUrl = URL.createObjectURL(file);
      source = await loadImageElement(objectUrl);
    }
    prepareFromSource(source, file.name);
  } catch {
    showStatus("사진을 읽지 못했습니다. 다른 파일로 다시 시도해 주세요.", "warn");
  } finally {
    if (source && typeof source.close === "function") source.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function startSample() {
  try {
    prepareFromSource(makeSampleCanvas(), "샘플 사진");
  } catch {
    showStatus("샘플 사진을 만들지 못했습니다. 사진을 직접 선택해 주세요.", "warn");
  }
}

function persistPresets() {
  try {
    localStorage.setItem(STORE.presets, JSON.stringify(state.presets));
  } catch {
    showStatus("프리셋 저장 공간이 부족합니다. 오래된 프리셋을 지워 주세요.", "warn");
  }
}

function loadPresets() {
  let raw = [];
  try {
    raw = safeParseJSON(localStorage.getItem(STORE.presets), []);
  } catch {
    raw = [];
  }
  state.presets = Array.isArray(raw)
    ? raw
        .filter((p) => p && typeof p.id === "string" && typeof p.name === "string" && p.settings)
        .slice(0, MAX_PRESETS)
    : [];
  renderPresetList();
}

function renderPresetList() {
  el.presetList.replaceChildren();
  for (const preset of state.presets) {
    const item = document.createElement("li");
    item.className = "preset-item";
    const name = document.createElement("span");
    name.className = "preset-name";
    name.textContent = preset.name;
    name.title = preset.name;

    const apply = document.createElement("button");
    apply.type = "button";
    apply.className = "btn";
    apply.textContent = "적용";
    apply.setAttribute("aria-label", `${preset.name} 프리셋 적용`);
    apply.addEventListener("click", () => applyPreset(preset));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn-quiet";
    remove.textContent = "삭제";
    remove.setAttribute("aria-label", `${preset.name} 프리셋 삭제`);
    remove.addEventListener("click", () => {
      state.presets = removePreset(state.presets, preset.id);
      persistPresets();
      renderPresetList();
      showStatus(`"${preset.name}" 프리셋을 삭제했습니다.`);
    });

    item.append(name, apply, remove);
    el.presetList.append(item);
  }
}

function applyPreset(preset) {
  state.settings = sanitizeSettings(preset.settings);
  syncSettingsUI();
  if (state.hasImage) renderCurrent();
  showStatus(`"${preset.name}" 프리셋을 적용했습니다.`, "ok");
}

function savePreset() {
  const name = el.presetName.value.trim();
  if (!name) {
    showStatus("프리셋 이름을 먼저 입력해 주세요.", "warn");
    el.presetName.focus();
    return;
  }
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const preset = makePreset(name, state.settings, id);
  state.presets = addPreset(state.presets, preset);
  persistPresets();
  renderPresetList();
  el.presetName.value = "";
  showStatus(`"${preset.name}" 프리셋을 저장했습니다.`, "ok");
}

function saveProject() {
  if (!state.hasImage) {
    showStatus("저장할 사진이 없습니다. 먼저 사진을 추가하세요.", "warn");
    return;
  }
  try {
    const project = {
      version: 1,
      savedAt: Date.now(),
      image: state.srcCanvas.toDataURL("image/jpeg", 0.9),
      depth: state.depthCanvas.toDataURL("image/png"),
      settings: state.settings,
      tier: state.tier,
    };
    localStorage.setItem(STORE.project, JSON.stringify(project));
    showStatus("프로젝트를 이 브라우저에 저장했습니다.", "ok");
  } catch {
    showStatus("저장 공간이 부족해 프로젝트를 저장하지 못했습니다. 더 작은 사진으로 시도해 주세요.", "warn");
  }
}

async function loadProject() {
  let raw = "";
  try {
    raw = localStorage.getItem(STORE.project) || "";
  } catch {
    raw = "";
  }
  if (!raw) {
    showStatus("저장된 프로젝트가 없습니다. 먼저 프로젝트를 저장하세요.", "warn");
    return;
  }
  const project = safeParseJSON(raw);
  if (!isValidProject(project)) {
    showStatus("저장된 프로젝트를 읽을 수 없습니다. 형식이 손상되었을 수 있습니다.", "warn");
    return;
  }
  try {
    const [img, depthImg] = await Promise.all([
      loadImageElement(project.image),
      loadImageElement(project.depth),
    ]);
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (!width || !height || depthImg.naturalWidth !== width || depthImg.naturalHeight !== height) {
      throw new Error("size mismatch");
    }
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = width;
    srcCanvas.height = height;
    const sctx = srcCanvas.getContext("2d", { willReadFrequently: true });
    sctx.drawImage(img, 0, 0);
    const srcData = sctx.getImageData(0, 0, width, height).data;

    const depthCanvas = document.createElement("canvas");
    depthCanvas.width = width;
    depthCanvas.height = height;
    const dctx = depthCanvas.getContext("2d", { willReadFrequently: true });
    dctx.drawImage(depthImg, 0, 0);
    const depth = depthFromGray(dctx.getImageData(0, 0, width, height).data, width, height);

    state.settings = sanitizeSettings(project.settings);
    state.tier = project.tier === "pro" ? "pro" : "free";
    syncSettingsUI();
    syncTierUI();
    applySource({ srcCanvas, srcData, depth, width, height, name: "저장한 프로젝트" });
    showStatus("프로젝트를 불러왔습니다.", "ok");
  } catch {
    showStatus("프로젝트 이미지를 읽지 못했습니다. 다시 저장해 주세요.", "warn");
  }
}

function deleteProject() {
  let hadProject = false;
  try {
    hadProject = Boolean(localStorage.getItem(STORE.project));
    localStorage.removeItem(STORE.project);
  } catch {
    hadProject = false;
  }
  showStatus(
    hadProject ? "저장된 프로젝트를 삭제했습니다." : "삭제할 저장 프로젝트가 없습니다.",
    hadProject ? "ok" : "warn",
  );
}

function pickMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  const types = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  for (const type of types) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      return "";
    }
  }
  return "";
}

async function exportVideo() {
  if (!state.hasImage) {
    showStatus("내보내려면 먼저 사진을 추가하세요.", "warn");
    return;
  }
  if (state.recording) return;
  if (typeof MediaRecorder === "undefined" || typeof el.canvas.captureStream !== "function") {
    showStatus("이 브라우저는 WebM 녹화를 지원하지 않습니다. 최신 Chrome이나 Edge를 사용해 주세요.", "warn");
    return;
  }
  const mime = pickMimeType();
  if (!mime) {
    showStatus("사용 가능한 WebM 녹화 형식을 찾지 못했습니다.", "warn");
    return;
  }

  const duration = state.settings.duration;
  const scale = Math.min(1080 / Math.max(state.width, state.height), 2);
  const ew = Math.max(2, Math.round(state.width * scale));
  const eh = Math.max(2, Math.round(state.height * scale));
  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = ew;
  exportCanvas.height = eh;
  const ectx = exportCanvas.getContext("2d");
  const workCanvas = document.createElement("canvas");
  workCanvas.width = state.width;
  workCanvas.height = state.height;
  const wctx = workCanvas.getContext("2d");
  const workImage = wctx.createImageData(state.width, state.height);

  state.recording = true;
  el.exportBtn.disabled = true;
  el.exportBtn.textContent = "녹화 중…";
  showStatus(`녹화 중입니다. ${formatDuration(duration)} 루프를 만들고 있어요.`, "ok");

  try {
    const stream = exportCanvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5000000 });
    const chunks = [];
    const stopped = new Promise((resolve, reject) => {
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => resolve();
      recorder.onerror = (event) => reject((event && event.error) || new Error("recorder failed"));
    });
    let failure = null;
    const startedAt = performance.now();
    const drawFrame = (now) => {
      if (recorder.state === "inactive") return;
      const elapsed = (now - startedAt) / 1000;
      const phase = Math.min(elapsed / duration, 0.999);
      try {
        const pixels = displace(
          state.srcData,
          state.depth,
          state.width,
          state.height,
          state.settings.amplitude,
          state.settings.direction,
          phase,
        );
        workImage.data.set(pixels);
        wctx.putImageData(workImage, 0, 0);
        ectx.clearRect(0, 0, ew, eh);
        ectx.drawImage(workCanvas, 0, 0, ew, eh);
        if (state.tier === "free") drawWatermark(ectx, ew, eh);
      } catch (error) {
        failure = error;
        try {
          recorder.stop();
        } catch {
          showStatus("녹화를 중단하지 못했습니다.", "warn");
        }
        return;
      }
      if (elapsed < duration) requestAnimationFrame(drawFrame);
      else recorder.stop();
    };
    recorder.start(100);
    requestAnimationFrame(drawFrame);
    await stopped;
    if (failure) throw failure;

    const blob = new Blob(chunks, { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `parallax-${Date.now()}.webm`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    const kb = Math.max(1, Math.round(blob.size / 1024));
    showStatus(
      `WebM 파일을 내려받았습니다. 약 ${kb}KB${state.tier === "free" ? " · 워터마크 포함" : ""}.`,

      "ok",
    );
  } catch {
    showStatus("녹화에 실패했습니다. 사진 크기를 줄이거나 잠시 후 다시 시도해 주세요.", "warn");
  } finally {
    state.recording = false;
    el.exportBtn.disabled = false;
    el.exportBtn.textContent = "WebM으로 내보내기";
  }
}

function setBrush(mode) {
  state.settings.brushMode = mode === "far" ? "far" : "near";
  updateOutputs();
  if (state.hasImage && state.mode !== "depth") setMode("depth");
}

function bindEvents() {
  el.pickBtn.addEventListener("click", () => el.fileInput.click());
  el.sampleBtn.addEventListener("click", startSample);
  el.fileInput.addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    loadImageFromFile(file);
    event.target.value = "";
  });

  el.dropZone.addEventListener("click", () => {
    if (!state.hasImage) el.fileInput.click();
  });
  el.dropZone.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && !state.hasImage) {
      event.preventDefault();
      el.fileInput.click();
    }
  });
  el.dropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    el.dropZone.classList.add("drag-over");
  });
  el.dropZone.addEventListener("dragleave", () => {
    el.dropZone.classList.remove("drag-over");
  });
  el.dropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    el.dropZone.classList.remove("drag-over");
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    loadImageFromFile(file);
  });

  el.canvas.addEventListener("pointerdown", onPointerDown);
  el.canvas.addEventListener("pointermove", onPointerMove);
  el.canvas.addEventListener("pointerup", onPointerUp);
  el.canvas.addEventListener("pointercancel", onPointerCancel);

  el.editToggle.addEventListener("click", () => {
    setMode(state.mode === "depth" ? "preview" : "depth");
  });
  el.autoDepthBtn.addEventListener("click", applyAutoDepth);
  el.clearDepthBtn.addEventListener("click", clearDepth);
  el.brushNear.addEventListener("click", () => setBrush("near"));
  el.brushFar.addEventListener("click", () => setBrush("far"));

  el.amplitude.addEventListener("input", () => {
    state.settings.amplitude = Math.round(clamp(Number(el.amplitude.value), 0, 60));
    updateOutputs();
    if (!state.playing) renderCurrent();
  });
  el.direction.addEventListener("input", () => {
    state.settings.direction = Math.round(clamp(Number(el.direction.value), 0, 359));
    updateOutputs();
    if (!state.playing) renderCurrent();
  });
  el.duration.addEventListener("input", () => {
    state.settings.duration = Math.round(clamp(Number(el.duration.value), 2, 10) * 10) / 10;
    if (state.playing) {
      state.startedAt = performance.now() - state.phase * state.settings.duration * 1000;
    }
    updateOutputs();
    if (!state.playing) renderCurrent();
  });
  el.brushSize.addEventListener("input", () => {
    state.settings.brushSize = Math.round(clamp(Number(el.brushSize.value), 8, 120));
    updateOutputs();
  });
  el.brushStrength.addEventListener("input", () => {
    state.settings.brushStrength = clamp(Number(el.brushStrength.value) / 100, 0.05, 1);
    updateOutputs();
  });

  el.playToggle.addEventListener("click", () => setPlaying(!state.playing));
  el.resetBtn.addEventListener("click", () => {
    state.settings = { ...DEFAULT_SETTINGS };
    syncSettingsUI();
    if (state.hasImage) renderCurrent();
    showStatus("모션 설정을 기본값으로 되돌렸습니다.", "ok");
  });
  el.tierBtn.addEventListener("click", () => {
    setTier(state.tier === "pro" ? "free" : "pro");
  });

  el.exportBtn.addEventListener("click", () => {
    exportVideo();
  });
  el.saveProjectBtn.addEventListener("click", saveProject);
  el.loadProjectBtn.addEventListener("click", () => {
    loadProject();
  });
  el.deleteProjectBtn.addEventListener("click", deleteProject);
  el.savePresetBtn.addEventListener("click", savePreset);
  el.presetName.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      savePreset();
    }
  });

  window.addEventListener("dragover", (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes("Files")) {
      event.preventDefault();
    }
  });
  window.addEventListener("drop", (event) => {
    if (!el.dropZone.contains(event.target)) event.preventDefault();
  });
}

function init() {
  try {
    state.tier = localStorage.getItem(STORE.tier) === "pro" ? "pro" : "free";
  } catch {
    state.tier = "free";
  }
  syncTierUI();
  syncSettingsUI();
  syncPlayUI();
  syncModeUI();
  loadPresets();
  bindEvents();
  startLoop();
}

init();
