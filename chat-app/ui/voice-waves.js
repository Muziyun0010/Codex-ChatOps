const VOICE_BAND_COUNT = 24;
const VOICE_NOISE_FLOOR = .012;

function sampleVoiceLevels(voiceAnalysis, { smooth, peaks, holds, bands }, dt) {
  let voiced = false;
  if (voiceAnalysis && !voiceAnalysis.signal.aborted) {
    const { analyser, time, spectrum } = voiceAnalysis;
    analyser.getByteTimeDomainData(time);
    let squares = 0;
    for (const byte of time) squares += ((byte - 128) / 128) ** 2;
    voiced = squares > time.length * VOICE_NOISE_FLOOR ** 2;
    if (voiced) analyser.getByteFrequencyData(spectrum);
  }
  if (!voiced && !bands.some(Boolean)) return false;
  const attack = 1 - Math.exp(-32 * dt);
  const release = 1 - Math.exp(-13 * dt);
  for (let i = 0; i < bands.length; i++) {
    let target = 0;
    if (voiced) {
      const { edges, spectrum } = voiceAnalysis;
      const start = edges[i], end = edges[i + 1];
      let squares = 0;
      for (let bin = Math.floor(start); bin < end; bin++) {
        const overlap = Math.min(end, bin + 1) - Math.max(start, bin);
        squares += overlap * (spectrum[Math.max(1, bin)] / 255) ** 2;
      }
      target = Math.sqrt(squares / (end - start));
    }
    smooth[i] += (target - smooth[i]) * (target > smooth[i] ? attack : release);
    if (!voiced && smooth[i] < .001) smooth[i] = 0;
    if (smooth[i] >= peaks[i]) {
      peaks[i] = smooth[i];
      holds[i] = .06;
    } else {
      holds[i] -= dt;
      if (holds[i] <= 0) peaks[i] = Math.max(smooth[i], peaks[i] - 2.8 * dt);
    }
    bands[i] = .75 * smooth[i] + .25 * peaks[i];
  }
  return voiced;
}

// Overlapping windows in the analyser's 24 log-spaced bands (80–4000 Hz).
// Finer strands travel faster, reach farther, and pull into sharper crystalline spires.
const VOICE_WAVE_LAYERS = [
  { width: 1.15, from: 0,  to: 8,  lobes: 3, phase: .53, speed: -.078, inset: 5.2, breath: 2.5, gain: 20, sharp: 1.48, alpha: .84, glow: 8, dark: "#cbe9ff", light: "#0e7490" },
  { width: .85,  from: 5,  to: 12, lobes: 4, phase: .22, speed:  .112, inset: 6.5, breath: 3.1, gain: 22, sharp: 1.72, alpha: .75, glow: 7, dark: "#7ec8ff", light: "#2563eb" },
  { width: .62,  from: 9,  to: 16, lobes: 5, phase: .70, speed: -.148, inset: 7.8, breath: 3.7, gain: 24, sharp: 2.02, alpha: .68, glow: 6, dark: "#b8d8ff", light: "#4f46e5" },
  { width: .44,  from: 13, to: 20, lobes: 6, phase: .36, speed:  .182, inset: 9.4, breath: 4.3, gain: 26, sharp: 2.35, alpha: .61, glow: 6, dark: "#e6c8a2", light: "#b45309" },
  { width: .30,  from: 17, to: 24, lobes: 7, phase: .92, speed: -.215, inset: 11,  breath: 4.7, gain: 28, sharp: 2.75, alpha: .54, glow: 5, dark: "#eef7ff", light: "#6d28d9" },
];
const VOICE_WAVE_MAX_INSET = Math.max(...VOICE_WAVE_LAYERS.map(layer => layer.inset + layer.breath));
const VOICE_WAVE_REACH = Math.max(...VOICE_WAVE_LAYERS.map(layer => layer.gain + layer.glow * 2 + layer.width));
const VOICE_RING_VERTICES = 96;
const VOICE_CORNER_NORMALS = [[0, -1], [1, 0], [0, 1], [-1, 0]];

function fitVoiceRadii(radii, width, height) {
  const [tr, br, bl, tl] = radii;
  const scale = Math.min(1, width / (tl[0] + tr[0]), width / (bl[0] + br[0]),
    height / (tl[1] + bl[1]), height / (tr[1] + br[1]));
  return radii.map(([x, y]) => [x * scale, y * scale]);
}

function measureVoiceBubble(bubble, rect) {
  const css = getComputedStyle(bubble);
  const width = parseFloat(css.width) || rect.width;
  const height = parseFloat(css.height) || rect.height;
  const radius = (value, size, actual) => (parseFloat(value) || 0) * actual / (value.endsWith("%") ? 100 : size);
  const radii = [css.borderTopRightRadius, css.borderBottomRightRadius, css.borderBottomLeftRadius, css.borderTopLeftRadius]
    .map(value => {
      const [x, y = x] = (value || "0").split(/\s+/);
      return [radius(x, width, rect.width), radius(y, height, rect.height)];
    });
  const shape = css.cornerShape?.match(/^superellipse\(([^)]+)\)$/);
  const fitted = fitVoiceRadii(radii, rect.width, rect.height);
  const exponent = shape ? 2 ** Number(shape[1]) : 2;
  const shortSide = Math.min(rect.width, rect.height);
  const inwardLimit = Math.min(9, shortSide * .35,
    ...fitted.map(([x, y]) => .8 * Math.min(x, y) ** 2 / (Math.max(x, y) || 1) / Math.max(1, exponent - 1)));
  return { rect, radii: fitted, exponent, inwardLimit, insetScale: Math.min(1, shortSide * .39 / VOICE_WAVE_MAX_INSET) };
}

function buildVoiceContour({ rect, radii, exponent }) {
  const { width, height } = rect;
  const corners = radii.map(([rx, ry], i) => ({
    rx, ry, cx: i < 2 ? width - rx : rx, cy: i === 1 || i === 2 ? height - ry : ry,
  }));
  const path = [];
  function vertex(x, y, nx, ny) {
    const prev = path.at(-1);
    const distance = prev ? prev.distance + Math.hypot(x - prev.x, y - prev.y) : 0;
    path.push({ x, y, nx, ny, distance });
  }

  for (let i = 0; i < corners.length; i++) {
    const { rx, ry, cx, cy } = corners[i];
    const previous = corners[(i + 3) % 4];
    const [nx, ny] = VOICE_CORNER_NORMALS[i];
    // Close in the middle of the top edge, with the same tangent on both sides.
    if (i === 0) vertex((previous.cx + cx) / 2, 0, nx, ny);
    else vertex(previous.cx + nx * previous.rx, previous.cy + ny * previous.ry, nx, ny);
    vertex(cx + nx * rx, cy + ny * ry, nx, ny);
    for (let j = 1; j < 16; j++) {
      const angle = (i - 1 + j / 16) * Math.PI / 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const u = Math.sign(cos) * Math.abs(cos) ** (2 / exponent);
      const v = Math.sign(sin) * Math.abs(sin) ** (2 / exponent);
      // The superellipse gradient is perpendicular to the tangent.
      const gx = Math.sign(u) * Math.abs(u) ** (exponent - 1) / (rx || 1);
      const gy = Math.sign(v) * Math.abs(v) ** (exponent - 1) / (ry || 1);
      const length = Math.hypot(gx, gy);
      vertex(cx + rx * u, cy + ry * v, gx / length, gy / length);
    }
  }
  const first = path[0];
  vertex(corners[3].cx, 0, first.nx, first.ny);
  vertex(first.x, first.y, first.nx, first.ny);
  const perimeter = path.at(-1).distance;
  let segment = 0;
  return Array.from({ length: VOICE_RING_VERTICES }, (_, i) => {
    const distance = i * perimeter / VOICE_RING_VERTICES;
    while (path[segment + 1].distance <= distance) segment++;
    const a = path[segment], b = path[segment + 1];
    const t = (distance - a.distance) / (b.distance - a.distance);
    const nx = a.nx + (b.nx - a.nx) * t, ny = a.ny + (b.ny - a.ny) * t;
    const length = Math.hypot(nx, ny);
    return { u: distance / perimeter, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
      nx: nx / length, ny: ny / length };
  });
}

function traceVoiceRing(ctx, bubble, left, top, layer, synthesis, elapsed, amplitude) {
  const { rect } = bubble;
  const contour = bubble.contour ??= buildVoiceContour(bubble);
  const centerX = rect.width / 2;
  const centerY = rect.height / 2;
  const inset = synthesis * layer.inset * bubble.insetScale;
  const restScaleX = 1 - inset / centerX;
  const restScaleY = 1 - inset / centerY;
  const inwardLimit = bubble.inwardLimit * Math.min(restScaleX, restScaleY);
  const travel = layer.phase + elapsed * layer.speed;
  const turn = 2 * Math.PI;
  const breath = synthesis * layer.breath * bubble.insetScale;
  // The two directions enter from opposite sides of the contour.
  const swellPhase = layer.speed > 0 ? .04 : .53;
  const swellCenter = swellPhase + elapsed * layer.speed * .85 + .045 * Math.sin(turn * layer.phase + elapsed * .72);

  for (const p of contour) {
    const angle = turn * (p.u - travel);
    const swell = .5 + .5 * Math.cos(turn * (p.u - swellCenter));
    const envelope = .06 + .94 * swell ** 3;
    const carrier = angle * layer.lobes;
    const raw = .82 * Math.cos(carrier) + .18 * Math.cos(2 * carrier + .45);
    const wave = raw > 0 ? raw ** layer.sharp : -((-raw) ** (1 + (layer.sharp - 1) * .28));
    let offset = wave * (amplitude * envelope + breath * (.55 + .45 * envelope));
    if (offset < 0) offset = inwardLimit ? inwardLimit * Math.tanh(offset / inwardLimit) : 0;
    p.drawX = rect.left - left + centerX + (p.x - centerX) * restScaleX + p.nx * offset;
    p.drawY = rect.top - top + centerY + (p.y - centerY) * restScaleY + p.ny * offset;
  }

  // Periodic Catmull–Rom tangents, including the join from vertex 95 back to 0.
  const n = contour.length;
  ctx.beginPath();
  ctx.moveTo(contour[0].drawX, contour[0].drawY);
  for (let i = 0; i < n; i++) {
    const prev = contour[(i + n - 1) % n], a = contour[i];
    const b = contour[(i + 1) % n], next = contour[(i + 2) % n];
    ctx.bezierCurveTo(
      a.drawX + (b.drawX - prev.drawX) / 6, a.drawY + (b.drawY - prev.drawY) / 6,
      b.drawX - (next.drawX - a.drawX) / 6, b.drawY - (next.drawY - a.drawY) / 6,
      b.drawX, b.drawY);
  }
  ctx.closePath();
  ctx.stroke();
}

export function attachVoiceWaves(canvas, thread, messages, { panelCovered, onPanelReveal, motionPreference }) {
  const ctx = canvas?.getContext?.("2d");
  if (!ctx) return;
  let voiceAnalysis;
  function setAnalyser(analyser, sampleRate, signal) {
    if (!analyser) { voiceAnalysis = undefined; return; }
    const binHz = sampleRate / analyser.fftSize;
    const highHz = Math.min(4000, (analyser.frequencyBinCount - 1) * binHz);
    voiceAnalysis = {
      analyser, signal,
      time: new Uint8Array(analyser.fftSize),
      spectrum: new Uint8Array(analyser.frequencyBinCount),
      // In these coordinates FFT bin k occupies [k, k + 1), centered on k * binHz.
      edges: Array.from({ length: VOICE_BAND_COUNT + 1 }, (_, i) =>
        .5 + 80 * (highHz / 80) ** (i / VOICE_BAND_COUNT) / binHz),
    };
  }
  const header = document.querySelector("header");
  const footer = document.querySelector("footer");
  const levels = {
    smooth: new Float32Array(VOICE_BAND_COUNT), peaks: new Float32Array(VOICE_BAND_COUNT),
    holds: new Float32Array(VOICE_BAND_COUNT), bands: new Float32Array(VOICE_BAND_COUNT),
  };
  const waves = new Map();
  const visibility = typeof IntersectionObserver === "function" ? new IntersectionObserver(records => {
    for (const { target, isIntersecting } of records) {
      const wave = waves.get(target);
      if (wave) { wave.offscreen = !isIntersecting; wave.silent = false; }
    }
    schedule();
  }, { root: thread, rootMargin: "160px" }) : null;
  let activeWave;
  let frame;
  let lastTime;

  function clearLevels() {
    for (const values of Object.values(levels)) values.fill(0);
  }

  function resetWave(wave) {
    wave.synthesis = Number(wave.state === "synthesizing");
    wave.opacity = wave.audio = wave.elapsed = 0;
    wave.amplitudes = VOICE_WAVE_LAYERS.map(() => 0);
    wave.silent = false;
  }

  function clear() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = lastTime = undefined;
    visibility?.disconnect?.();
    waves.clear();
    clearLevels();
    if (activeWave) {
      resetWave(activeWave);
      waves.set(activeWave.bubble, activeWave);
      visibility?.observe(activeWave.bubble);
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.hidden = true;
  }

  function schedule() {
    if (frame === undefined && waves.size
      && !document.hidden && !panelCovered() && !motionPreference?.matches) frame = requestAnimationFrame(draw);
  }

  function paintWaves(drawable) {
    const viewport = thread.getBoundingClientRect();
    if (viewport?.width && viewport.height) {
      const left = viewport.left;
      const top = Math.max(viewport.top, header?.getBoundingClientRect()?.bottom ?? viewport.top);
      const bottom = Math.min(viewport.bottom, footer?.getBoundingClientRect()?.top ?? viewport.bottom);
      if (bottom > top) {
        const visible = [];
        for (const wave of drawable) {
          const rect = wave.bubble.getBoundingClientRect();
          wave.lastTop = rect?.top;
          if (rect?.width && rect.height && rect.bottom + VOICE_WAVE_REACH > top && rect.top - VOICE_WAVE_REACH < bottom
            && rect.right + VOICE_WAVE_REACH > left && rect.left - VOICE_WAVE_REACH < viewport.right) {
            const compact = wave.bubble.closest?.(".message")?.classList?.contains?.("compact");
            let shape = wave.shape;
            if (!shape || shape.rect.width !== rect.width || shape.rect.height !== rect.height || wave.compact !== compact) {
              shape = wave.shape = measureVoiceBubble(wave.bubble, rect);
              wave.compact = compact;
            }
            shape.rect = rect;
            visible.push({ wave, bubble: shape });
          }
        }
        if (!visible.length) { canvas.hidden = true; return; }
        const height = bottom - top;
        const dpr = window.devicePixelRatio || 1;
        const widthPx = Math.max(1, Math.round(viewport.width * dpr));
        const heightPx = Math.max(1, Math.round(height * dpr));
        if (canvas.width !== widthPx) canvas.width = widthPx;
        if (canvas.height !== heightPx) canvas.height = heightPx;
        // Showing the wave establishes its scrolling containing block before measuring it.
        canvas.hidden = false;
        const origin = canvas.parentNode?.getBoundingClientRect();
        const bounds = { left: left - (origin?.left ?? 0), top: top - (origin?.top ?? 0), width: viewport.width, height };
        for (const [key, value] of Object.entries(bounds)) {
          const px = `${value}px`;
          if (canvas.style[key] !== px) canvas.style[key] = px;
        }
        ctx.setTransform(widthPx / viewport.width, 0, 0, heightPx / height, 0, 0);
        ctx.clearRect(0, 0, viewport.width, height);
        ctx.lineJoin = "round";
        const dark = document.documentElement.dataset.theme === "dark";
        for (const { bubble, wave } of visible) {
          const { state, opacity, synthesis, speakingAmount, elapsed, amplitudes } = wave;
          // Soft inner atmospheric glow radiating inward from the bubble edge during voice activity
          if (ctx.save && ctx.clip) {
            const contour = bubble.contour ??= buildVoiceContour(bubble);
            const ox = bubble.rect.left - left, oy = bubble.rect.top - top;
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(ox + contour[0].x, oy + contour[0].y);
            for (let i = 1; i < contour.length; i++) ctx.lineTo(ox + contour[i].x, oy + contour[i].y);
            ctx.closePath();
            ctx.clip();
            // Cast ONLY a pure Gaussian-blurred inner shadow (stroke shifted offscreen so zero hard ribbon ever shows!)
            ctx.lineWidth = 3;
            ctx.strokeStyle = dark ? "#bce8ff" : "#3b82f6";
            ctx.shadowColor = dark ? "rgba(174, 226, 255, .92)" : "rgba(59, 130, 246, .48)";
            ctx.shadowBlur = 24;
            ctx.shadowOffsetX = -10000;
            ctx.translate(10000, 0);
            ctx.globalAlpha = opacity * (state ? (.34 + .18 * synthesis + .28 * speakingAmount) : (.46 * opacity));
            ctx.stroke();
            ctx.restore();
          }
          const extinguish = state ? 1 : Math.max(.08, opacity ** .82);
          if (dark) ctx.globalCompositeOperation = "lighter";
          for (const [index, layer] of VOICE_WAVE_LAYERS.entries()) {
            ctx.lineWidth = layer.width * extinguish;
            const stroke = dark ? layer.dark : layer.light;
            ctx.strokeStyle = stroke;
            ctx.shadowColor = layer.glow ? stroke : "transparent";
            ctx.shadowBlur = layer.glow * (state ? (.78 + .18 * synthesis + .46 * speakingAmount) : (.92 * opacity));
            ctx.globalAlpha = opacity * layer.alpha * (state ? (.66 + .22 * synthesis + .34 * speakingAmount) : (.88 * opacity));
            traceVoiceRing(ctx, bubble, left, top, layer, synthesis, elapsed, amplitudes[index]);
          }
          ctx.globalCompositeOperation = "source-over";
          ctx.shadowBlur = 0;
        }
      } else {
        canvas.hidden = true;
      }
    } else {
      canvas.hidden = true;
    }
  }

  function syncPosition() {
    if (!waves.size || document.hidden || panelCovered() || motionPreference?.matches) return;
    const drawable = [];
    for (const wave of waves.values()) {
      if (wave.offscreen) continue;
      drawable.push(wave);
    }
    // Reuse this frame's audio samples and repaint at the new DOM positions immediately.
    if (drawable.length) paintWaves(drawable);
    else canvas.hidden = true;
  }

  function draw(now) {
    frame = undefined;
    if (document.hidden || motionPreference?.matches) return clear();
    if (panelCovered()) return;
    const dt = lastTime === undefined ? 1 / 60 : Math.min(.05, (now - lastTime) / 1000);
    lastTime = now;
    const damp = (value, target, speed) => Math.abs(value - target) < .001 ? target
      : value + (target - value) * (1 - Math.exp(-dt * speed));
    const voiced = activeWave && !activeWave.offscreen ? sampleVoiceLevels(voiceAnalysis, levels, dt) : false;
    const { bands } = levels;
    const drawable = [];
    let needsPaint = false;
    for (const [bubble, wave] of waves) {
      const { state } = wave;
      if (wave.offscreen) {
        if (!state) { visibility?.unobserve(bubble); waves.delete(bubble); }
        needsPaint = true;
        continue;
      }
      const previousOpacity = wave.opacity;
      wave.opacity = damp(wave.opacity, Number(Boolean(state)), state ? 17 : 5.0);
      if (!messages.contains(bubble) || (!state && !wave.opacity)) {
        visibility?.unobserve(bubble);
        waves.delete(bubble);
        if (wave === activeWave) activeWave = undefined;
        needsPaint = true;
        continue;
      }
      wave.synthesis = damp(wave.synthesis, Number(state === "synthesizing"), 14);
      const speaking = Boolean(state && voiced);
      wave.audio = damp(wave.audio, Number(speaking), speaking ? 26 : (state ? 20 : 46));
      wave.speakingAmount = wave.audio * (1 - wave.synthesis) ** 2;
      if (wave.synthesis || wave.audio) wave.elapsed += dt * (1 - .62 * wave.synthesis);
      const silent = state === "speaking" && !wave.synthesis && !wave.audio;
      const moved = silent && wave.silent && wave.lastTop !== undefined && Math.abs((bubble.getBoundingClientRect?.()?.top ?? wave.lastTop) - wave.lastTop) > 0.25;
      const settled = silent && wave.silent && !moved && wave.opacity === previousOpacity;
      wave.silent = silent;
      // Paints clear the whole canvas, so keep settled waves in the frame too.
      drawable.push(wave);
      if (settled) continue;
      needsPaint = true;
      for (const [index, { from, to, gain }] of VOICE_WAVE_LAYERS.entries()) {
        let power = 0;
        if (state) for (let i = from; i < to; i++) power += bands[i] ** 2;
        wave.amplitudes[index] = state ? wave.speakingAmount * gain * Math.sqrt(power / (to - from))
          : damp(wave.amplitudes[index], 0, 46);
      }
    }
    if (!waves.size) return clear();
    if (!drawable.length) { canvas.hidden = true; lastTime = undefined; return; }
    if (needsPaint) paintWaves(drawable);
    schedule();
  }

  function update(bubble, state) {
    if (activeWave?.bubble !== bubble) {
      if (activeWave) {
        activeWave.state = undefined;
        if (!activeWave.opacity) { visibility?.unobserve(activeWave.bubble); waves.delete(activeWave.bubble); }
      }
      activeWave = undefined;
      clearLevels();
      if (bubble) {
        activeWave = { bubble, state };
        resetWave(activeWave);
        waves.set(bubble, activeWave);
        visibility?.observe(bubble);
      }
    } else if (activeWave) {
      activeWave.state = state;
    }
    schedule();
  }

  document.addEventListener("visibilitychange", () => { if (document.hidden) clear(); else schedule(); });
  motionPreference?.addEventListener?.("change", () => { if (motionPreference.matches) clear(); else schedule(); });
  onPanelReveal(schedule);
  thread.addEventListener("scroll", syncPosition, { passive: true });
  return { update, syncPosition, setAnalyser };
}
