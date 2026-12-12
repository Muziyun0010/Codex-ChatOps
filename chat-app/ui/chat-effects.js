import { createGpuCausticPipeline, projectGpuCaustic } from "./caustic-gpu.js";
import { createInkFluidPipeline, drawInkFluid } from "./ink-fluid.js";

const COMPOSER_TRAIL_NODES = 4;
const COMPOSER_PULSE_COUNT = 7;
const COMPOSER_RESIZE_PULSE = COMPOSER_PULSE_COUNT - 1;
const COMPOSER_PULSE_DURATION = 1.05;

const composerFragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

// CSS pixels, centered on the card. Keep the uniforms within WebGL 1's 16-vector minimum.
uniform vec4 u_box;   // half size, corner radius, focus
uniform vec4 u_view;  // framebuffer-to-CSS scale, card center in canvas space
uniform vec4 u_state; // phase, light theme, pulse activity, trail activity
uniform vec4 u_prism; // pointer position, accumulated flow phase, strength
uniform vec4 u_trail[${COMPOSER_TRAIL_NODES}]; // swept rim point and tangent
uniform vec4 u_energy;
uniform vec4 u_pulses[${COMPOSER_PULSE_COUNT}]; // horizontal fraction, px above bottom, age, signed strength

float roundedBox(vec2 p, out vec2 normal) {
  vec2 q = abs(p) - u_box.xy + u_box.z;
  vec2 corner = max(q, 0.0);
  float cornerLength = length(corner);
  float blend = smoothstep(-5.0, 5.0, q.x - q.y);
  vec2 axis = vec2(blend, 1.0 - blend);
  // Blend across the join too, where the radial normal has no unique limit.
  vec2 direction = mix(axis, corner / max(0.001, cornerLength), smoothstep(0.0, 5.0, cornerLength));
  normal = normalize(direction) * (2.0 * step(vec2(0.0), p) - 1.0);
  return cornerLength + min(max(q.x, q.y), 0.0) - u_box.z;
}

float trailDensity(vec2 p, vec4 node, float energy, float order) {
  vec2 delta = p - node.xy;
  vec2 tangent = node.zw;
  vec2 profile = vec2(dot(delta, tangent) / (77.0 + 28.0 * order),
    dot(delta, vec2(-tangent.y, tangent.x)) / 15.0);
  float falloff = 1.0 / (1.0 + dot(profile, profile));
  return energy * falloff * falloff;
}

void main() {
  vec2 p = gl_FragCoord.xy * u_view.xy - u_view.zw;
  vec2 normal;
  float d = roundedBox(p, normal);
  if (d > 12.0) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float antialias = min(0.9, 0.54 * max(u_view.x, u_view.y));
  float rim = 1.0 - smoothstep(0.91 - antialias, 0.91 + antialias, abs(d + 0.91));
  float softRim = exp(-abs(d) * 0.42) * 0.22;
  float focus = u_box.w;
  float insideMask = 1.0 - smoothstep(-0.8, 0.8, d);
  vec3 rimBase = mix(vec3(0.62, 0.78, 0.94), vec3(0.18, 0.19, 0.18), u_state.y);
  float rimBaseAlpha = mix(0.20, 0.16, u_state.y);
  if (u_state.z == 0.0 && u_state.w == 0.0 && focus == 0.0 && u_prism.w == 0.0) {
    float idleSheen = insideMask * mix(0.055, 0.09, u_state.y);
    vec3 mistTint = mix(vec3(0.76, 0.88, 1.0), vec3(0.96, 0.95, 0.92), u_state.y);
    float baseRim = (rim * 0.65 + softRim * 0.45) * rimBaseAlpha;
    vec4 idleColor = vec4(mistTint * idleSheen, idleSheen);
    gl_FragColor = vec4(rimBase * baseRim, baseRim) + (1.0 - baseRim) * idleColor;
    return;
  }

  vec2 edge = p - normal * d;
  vec2 tangent = vec2(-normal.y, normal.x);
  float depth = max(0.0, -d);
  float waveHeight = 0.0;
  if (u_state.z > 0.0) {
    vec2 wavePoint = mix(edge, p, smoothstep(0.0, 18.0, depth));
    for (int i = 0; i < ${COMPOSER_PULSE_COUNT}; ++i) {
      vec4 pulse = u_pulses[i];
      if (pulse.w == 0.0) continue;
      bool slow = pulse.w < 0.0;
      vec2 origin = vec2((pulse.x * 2.0 - 1.0) * u_box.x, pulse.y - u_box.y);
      float reach = u_box.x + abs(origin.x);
      float progress = clamp(pulse.z / ${COMPOSER_PULSE_DURATION}, 0.0, 1.0);
      float radius = progress * (reach + 82.0);
      float signedBand = length(wavePoint - origin) - radius;
      float k = mix(0.072, 0.026, progress) * (slow ? 0.64 : 1.0);
      float width = mix(40.0, 128.0, progress) * (slow ? 1.45 : 1.0);
      float scaledBand = signedBand / width;
      float envelope = exp(-scaledBand * scaledBand);
      float fade = smoothstep(0.0, slow ? 0.14 : 0.085, pulse.z)
        * (1.0 - smoothstep(0.62, ${COMPOSER_PULSE_DURATION}, pulse.z));
      float packet = cos(signedBand * k) * envelope * fade * min(1.0, abs(pulse.w));
      waveHeight += packet;
    }
    waveHeight /= 1.0 + abs(waveHeight);
  }
  float waveCrest = max(0.0, waveHeight);
  float waveTrough = max(0.0, -waveHeight);

  float phase = u_state.x + u_prism.z + 0.78 * waveHeight;
  // Four coupled waves stretch and tilt together across the glass.
  float along = p.x * 0.013;
  float bend = sin(along - phase + p.y * 0.018);
  float fold = cos(along * 0.64 + phase * 0.75 + bend * 0.87);
  float sweep = sin(along * 0.78 + p.y * 0.031 - phase * 0.50 + fold * 1.18);
  float silk = sin(p.y * 0.044 + p.x * 0.003
    + 0.84 * bend + 0.42 * fold + phase * 0.25 + 0.38 * waveHeight);

  float trail = 0.0;
  if (u_state.w > 0.0) {
    vec2 warpedEdge = edge + tangent * (9.0 * bend + 5.0 * fold);
    for (int i = 0; i < ${COMPOSER_TRAIL_NODES}; ++i) {
      trail += trailDensity(warpedEdge, u_trail[i], u_energy[i], float(i) / 3.0);
    }
    trail = (1.0 - exp(-1.95 * trail)) * mix(0.92, 1.0, 0.5 + 0.5 * sweep);
  }

  vec3 cyan = vec3(108.0, 232.0, 255.0) / 255.0;
  vec3 blue = vec3(125.0, 211.0, 252.0) / 255.0;
  vec3 violet = vec3(167.0, 139.0, 250.0) / 255.0;
  vec3 magenta = vec3(240.0, 171.0, 252.0) / 255.0;
  vec3 ice = vec3(245.0, 250.0, 255.0) / 255.0;
  float dispersion = 0.5 + 0.28 * sweep + 0.22 * fold + 0.12 * waveHeight;
  vec3 spectrum = mix(cyan, blue, smoothstep(0.15, 0.50, dispersion));
  spectrum = mix(spectrum, violet, smoothstep(0.46, 0.84, dispersion));
  spectrum = mix(spectrum, magenta, 0.28 * smoothstep(0.78, 0.99, dispersion));
  spectrum = mix(spectrum, cyan, 0.24 * waveCrest);
  vec3 inkSpectrum = mix(vec3(0.12, 0.13, 0.13), vec3(0.13, 0.44, 0.48), smoothstep(0.15, 0.50, dispersion));
  inkSpectrum = mix(inkSpectrum, vec3(0.38, 0.37, 0.34), smoothstep(0.46, 0.84, dispersion));
  inkSpectrum = mix(inkSpectrum, vec3(0.78, 0.33, 0.18), 0.24 * smoothstep(0.78, 0.99, dispersion));
  inkSpectrum = mix(inkSpectrum, vec3(0.13, 0.44, 0.48), 0.20 * waveCrest);
  spectrum = mix(spectrum, inkSpectrum, u_state.y);

  float lobe = smoothstep(-0.66, 0.94, sweep * 0.74 + silk * 0.26);
  float aurora = max(focus * (0.12 + 0.73 * lobe), u_prism.w * (0.09 + 0.59 * lobe));
  float activity = 1.0 - (1.0 - aurora) * (1.0 - trail) * (1.0 - 0.25 * waveCrest);
  float crest = smoothstep(0.27, 0.80, activity);
  float rimAlpha = rim * min(1.0, mix(rimBaseAlpha, 0.98, activity) + 0.30 * crest);
  vec3 rimColor = mix(rimBase, spectrum, smoothstep(0.0, 0.31, activity));
  vec3 crestLight = mix(ice, vec3(0.96, 0.95, 0.92), u_state.y);
  vec3 crestPeak = mix(vec3(1.0), vec3(0.14, 0.15, 0.14), u_state.y);
  rimColor = mix(rimColor, mix(crestLight, crestPeak, crest), crest);

  float halo = exp(-max(0.0, d) * 0.23) * (1.0 - smoothstep(6.5, 12.0, d)) * smoothstep(-1.4, 0.1, d);
  float centerFade = 1.0 - smoothstep(u_box.y * 0.72, u_box.y, depth);
  float guided = trail * exp(-depth * 0.052) * centerFade;
  float ribbon = max(focus * 0.85, u_prism.w) * smoothstep(-0.55, 0.96, silk);
  float inside = smoothstep(4.5, 11.5, depth) * (1.0 - 0.23 * u_state.y);
  float troughShade = 1.0 - 0.24 * waveTrough;
  float innerAlpha = inside * min(0.18, (0.075 * guided + 0.16 * ribbon) * troughShade + 0.055 * waveCrest);
  float haloAlpha = activity * halo * 0.34;
  vec3 haloColor = mix(spectrum, mix(ice, vec3(0.22, 0.24, 0.24), u_state.y), 0.52 * crest + 0.12 * waveCrest);
  vec3 innerColor = mix(mix(vec3(0.12, 0.25, 0.43), vec3(0.22, 0.24, 0.23), u_state.y), spectrum, 0.36 + 0.12 * waveCrest);
  vec4 glow = vec4(haloColor * haloAlpha + innerColor * innerAlpha, haloAlpha + innerAlpha);
  if (inside > 0.0) {
    // Shift the reflected contour in the mirror plane, below the stationary surface rim.
    vec2 pDeep = p * 1.19 - u_prism.xy * vec2(10.0, 5.5) + vec2(bend, fold) * 3.2;
    pDeep += vec2(fold, -bend) * (5.0 * waveHeight);
    vec2 deepNormal;
    float deepDistance = roundedBox(pDeep, deepNormal);
    // Recess the reflection on short cards where scaling gives little vertical separation.
    float reflectedBand = 1.0 - smoothstep(0.0, 5.2, abs(deepDistance + 6.0));
    float mirrorAlpha = inside * mix(1.0, 0.55, u_state.y) * 0.095 * reflectedBand
      * max(0.55 * focus, activity) * mix(0.56, 1.0, lobe) * troughShade;
    vec3 mirrorColor = mix(
      mix(vec3(0.15, 0.29, 0.52), vec3(0.24, 0.25, 0.24), u_state.y),
      mix(vec3(0.33, 0.62, 0.73), vec3(0.16, 0.45, 0.49), u_state.y),
      lobe
    );

    // Sharpen existing tilted crests in the flat plane, with no edge-normal lighting.
    float glint = max(0.0, silk);
    glint *= glint;
    glint *= glint;
    glint *= glint;
    float glintEnvelope = 0.62 + 0.38 * smoothstep(-0.65, 0.85, 0.72 * sweep + 0.28 * fold);
    float glintAlpha = inside * mix(1.0, 0.65, u_state.y)
      * 0.078 * glint * glintEnvelope * max(activity, 0.62 * focus) * troughShade;
    vec4 mirror = vec4(mirrorColor * mirrorAlpha, mirrorAlpha);
    vec4 sheen = vec4(mix(ice, vec3(0.96, 0.95, 0.92), u_state.y) * glintAlpha, glintAlpha);
    glow = sheen + (1.0 - glintAlpha) * (mirror + (1.0 - mirrorAlpha) * glow);
    glow *= 0.24 / max(0.24, glow.a);
  }
  vec2 u = p / max(u_box.xy, vec2(1.0));
  float edgeDist = clamp(1.0 - max(length(u) * 0.80, max(abs(u.x), abs(u.y)) * 0.94), 0.0, 1.0);
  vec2 wp = p * 0.025;
  float plumeA = sin(wp.x * 1.15 - phase * 0.55 + cos(wp.y * 1.35 + phase * 0.42));
  float plumeB = cos(wp.y * 1.45 + phase * 0.48 - sin(wp.x * 0.95 - phase * 0.35));
  float plumeC = sin((wp.x + wp.y) * 0.85 + bend * 0.65 - fold * 0.55);
  float plume = (0.14 * plumeA + 0.11 * plumeB + 0.07 * plumeC) * (1.0 - focus * 0.72);
  float washFront = pow(focus, 0.78) * 2.02 - 0.14;
  float inkFront = pow(focus, 0.92) * 2.04 - 0.24;
  float washFill = insideMask
    * (1.0 - smoothstep(washFront - 0.48, washFront + 0.26, edgeDist + plume))
    * smoothstep(0.0, 0.10, focus);
  float coreFill = insideMask
    * (1.0 - smoothstep(inkFront - 0.42, inkFront + 0.22, edgeDist + plume * 1.15))
    * smoothstep(0.02, 0.16, focus);
  float bleedHalo = max(0.0, washFill - coreFill);
  float idleSheen = insideMask * mix(0.055, 0.09, u_state.y) * (1.0 - clamp(washFill * 0.85, 0.0, 1.0));
  vec3 mistTint = mix(vec3(0.76, 0.88, 1.0), vec3(0.96, 0.97, 0.98), u_state.y);
  vec3 washGround = mix(vec3(0.045, 0.082, 0.148), vec3(0.76, 0.78, 0.80), u_state.y);
  vec3 deepGround = mix(vec3(0.016, 0.022, 0.040), vec3(0.985, 0.988, 0.990), u_state.y);
  float washAlpha = bleedHalo * mix(0.62, 0.48, u_state.y);
  float coreAlpha = coreFill * mix(0.95, 0.94, u_state.y);
  vec4 inkLayer = vec4(
    deepGround * coreAlpha + washGround * washAlpha + mistTint * idleSheen,
    min(1.0, coreAlpha + washAlpha + idleSheen)
  );
  vec4 interior = glow + (1.0 - glow.a) * inkLayer;
  gl_FragColor = vec4(rimColor * rimAlpha, rimAlpha) + (1.0 - rimAlpha) * interior;
}
`;

function prepareFullscreenProgram(gl, fragmentSource, webgl2 = false) {
  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(message || "Shader compilation failed.");
    }
    return shader;
  }

  const vertex = compile(gl.VERTEX_SHADER, (webgl2 ? "#version 300 es\n" : "") + `
    ${webgl2 ? "in" : "attribute"} vec2 a_position;
    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
    }
  `);
  let fragment;
  let program;
  try {
    fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
    program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, "a_position");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const message = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(message || "Shader linking failed.");
    }
  } finally {
    gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
  }

  const vertices = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.useProgram(program);
  const position = gl.getAttribLocation(program, "a_position");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  return program;
}

function createComposerPipeline(gl) {
  const program = prepareFullscreenProgram(gl, composerFragment);
  return {
    box: gl.getUniformLocation(program, "u_box"),
    view: gl.getUniformLocation(program, "u_view"),
    state: gl.getUniformLocation(program, "u_state"),
    prism: gl.getUniformLocation(program, "u_prism"),
    trail: gl.getUniformLocation(program, "u_trail[0]"),
    energy: gl.getUniformLocation(program, "u_energy"),
    pulses: gl.getUniformLocation(program, "u_pulses[0]"),
    viewportLimit: gl.getParameter(gl.MAX_VIEWPORT_DIMS),
  };
}

export function attachComposerFluid(card, { panelCovered, onPanelReveal }) {
  const canvas = card.querySelector(".composer-fluid");
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false });
  if (!gl) return;

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const listeners = new AbortController();
  const signal = listeners.signal;
  const head = { x: 0, y: 0, vx: 0, vy: 0, energy: 0 };
  const trail = [head, ...Array.from({ length: COMPOSER_TRAIL_NODES - 1 },
    () => ({ x: 0, y: 0, energy: 0, age: 0 }))];
  const trailUniform = new Float32Array(COMPOSER_TRAIL_NODES * 4);
  const energies = new Float32Array(COMPOSER_TRAIL_NODES);
  const pulses = new Float32Array(COMPOSER_PULSE_COUNT * 4);
  const resizePulse = COMPOSER_RESIZE_PULSE * 4;

  let pipeline;
  let frame = 0;
  let previousFrame;
  let sizeDirty = true;
  let drawable = false;
  let box;
  let radius;
  let resolution;
  let time = 0;
  const pointerReach = 23;
  let pointerTarget;
  let pulseIndex = 0;
  let footerHeight;
  let focusTarget = Number(card.matches(":focus-within"));
  let focus = focusTarget;
  let prismX = 0;
  let prismY = 0;
  let flowOffset = 0;
  let hover = 0;
  let trailDistance = 0;
  let trailIndex = 1;

  function queueFrame() {
    if (!frame && !document.hidden && !panelCovered() && !signal.aborted && !gl.isContextLost()) {
      frame = requestAnimationFrame(render);
    }
  }

  function resize() {
    box = card.getBoundingClientRect();
    const view = canvas.getBoundingClientRect();
    if (!box.width || !box.height || !view.width || !view.height) return false;
    const scale = Math.min(1, window.devicePixelRatio || 1,
      pipeline.viewportLimit[0] / view.width, pipeline.viewportLimit[1] / view.height);
    const width = Math.max(1, Math.floor(view.width * scale));
    const height = Math.max(1, Math.floor(view.height * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const bufferWidth = gl.drawingBufferWidth;
    const bufferHeight = gl.drawingBufferHeight;
    if (!bufferWidth || !bufferHeight) return false;

    const scaleX = view.width / bufferWidth;
    const scaleY = view.height / bufferHeight;
    radius = Math.min(Number.parseFloat(getComputedStyle(card).borderTopLeftRadius), box.width / 2, box.height / 2);
    gl.viewport(0, 0, bufferWidth, bufferHeight);
    gl.uniform4f(pipeline.view, scaleX, scaleY, box.left - view.left + box.width * 0.5,
      view.bottom - box.bottom + box.height * 0.5);
    return true;
  }

  function pointerDistance(x, y) {
    const outsideX = Math.max(0, box.left - x, x - box.right);
    const outsideY = Math.max(0, box.top - y, y - box.bottom);
    return Math.hypot(outsideX, outsideY);
  }

  function advance(dt, targetX, targetY, pointerEnergy) {
    const previousX = head.x;
    const previousY = head.y;
    if (pointerEnergy > 0) {
      // Critical damping keeps both position and velocity continuous when the target jumps.
      const response = 18;
      const decay = Math.exp(-response * dt);
      const dx = head.x - targetX;
      const dy = head.y - targetY;
      const stepX = (head.vx + response * dx) * dt;
      const stepY = (head.vy + response * dy) * dt;
      head.x = targetX + (dx + stepX) * decay;
      head.y = targetY + (dy + stepY) * decay;
      head.vx = (head.vx - response * stepX) * decay;
      head.vy = (head.vy - response * stepY) * decay;
      head.energy += (pointerEnergy - head.energy) * (1 - decay);
    } else {
      const decay = Math.exp(-7 * dt);
      const travel = (1 - decay) / 7;
      head.x += head.vx * travel;
      head.y += head.vy * travel;
      head.vx *= decay;
      head.vy *= decay;
      head.energy *= Math.exp(-3.1 * dt);
    }

    const travel = Math.hypot(head.x - previousX, head.y - previousY);
    flowOffset = (flowOffset + 0.008 * travel) % (8 * Math.PI);
    const fade = Math.exp(-5.2 * dt);
    for (let i = 1; i < trail.length; i++) {
      trail[i].energy *= fade;
      trail[i].age += dt;
    }
    if (pointerEnergy > 0) {
      trailDistance += travel;
      const imprint = trail[trailIndex];
      if (trailDistance >= 34 && travel > 26 * dt && imprint.energy < 0.02) {
        imprint.x = previousX;
        imprint.y = previousY;
        imprint.energy = 0.62 * head.energy;
        imprint.age = 0;
        trailIndex = trailIndex + 1 < trail.length ? trailIndex + 1 : 1;
        trailDistance = 0;
      }
    } else {
      trailDistance = 0;
    }
  }

  // Project each node onto the rounded rim once per frame, in CSS pixels.
  function packTrailNode(node, index) {
    const qx = Math.abs(node.x) - box.width * 0.5 + radius;
    const qy = Math.abs(node.y) - box.height * 0.5 + radius;
    const cornerX = Math.max(0, qx);
    const cornerY = Math.max(0, qy);
    const corner = Math.hypot(cornerX, cornerY);
    // Match the shader's smoothstep and radial blend at the rounded-corner join.
    const axisT = Math.max(0, Math.min(1, (qx - qy + 5) / 10));
    const blend = axisT * axisT * (3 - 2 * axisT);
    const cornerT = Math.min(1, corner / 5);
    const radial = cornerT * cornerT * (3 - 2 * cornerT);
    const radialScale = radial / Math.max(0.001, corner);
    const dx = (1 - radial) * blend + radialScale * cornerX;
    const dy = (1 - radial) * (1 - blend) + radialScale * cornerY;
    const length = Math.hypot(dx, dy);
    const nx = (Math.sign(node.x) || 1) * dx / length;
    const ny = (Math.sign(node.y) || 1) * dy / length;
    const distance = corner + Math.min(Math.max(qx, qy), 0) - radius;
    const offset = index * 4;
    trailUniform[offset] = node.x - nx * distance;
    trailUniform[offset + 1] = node.y - ny * distance;
    trailUniform[offset + 2] = -ny;
    trailUniform[offset + 3] = nx;
  }

  function render(now) {
    frame = 0;
    if (document.hidden || panelCovered() || gl.isContextLost()) return;
    let animating = false;
    try {
      if (!pipeline) pipeline = createComposerPipeline(gl);
      if (sizeDirty) {
        watchResolution();
        canvas.hidden = false;
        drawable = resize();
        sizeDirty = false;
      }
      if (drawable) {
        const lastFrame = previousFrame ?? now;
        previousFrame = Math.max(now, previousFrame ?? now);
        const dt = motion.matches ? 0 : Math.min(0.04, (previousFrame - lastFrame) / 1000);
        time = (time + dt * 0.86) % (8 * Math.PI);
        const pointerEnergy = pointerTarget
          ? Math.max(0, 1 - pointerDistance(pointerTarget.x, pointerTarget.y) / pointerReach)
          : 0;
        const targetX = pointerTarget ? pointerTarget.x - box.left - box.width * 0.5 : 0;
        const targetY = pointerTarget ? box.bottom - pointerTarget.y - box.height * 0.5 : 0;
        const steps = Math.ceil(dt * 120);
        for (let i = 0; i < steps; i++) advance(dt / steps, targetX, targetY, pointerEnergy);
        const blend = motion.matches ? 1 : 1 - Math.exp(-8 * dt);
        const focusBlend = motion.matches ? 1 : 1 - Math.exp(-2.8 * dt);
        focus += (focusTarget - focus) * focusBlend;
        if (Math.abs(focusTarget - focus) < 0.002) focus = focusTarget;
        hover += (pointerEnergy - hover) * blend;
        if (Math.abs(pointerEnergy - hover) < 0.002) hover = pointerEnergy;
        const px = hover * Math.max(-1, Math.min(1, 2 * head.x / box.width));
        const py = hover * Math.max(-1, Math.min(1, 2 * head.y / box.height));
        prismX += (px - prismX) * blend;
        prismY += (py - prismY) * blend;
        let activeEnergy = 0;
        for (let i = 0; i < trail.length; i++) {
          const node = trail[i];
          const energy = node.energy * (i === 0 ? 1 : Math.min(1, node.age / 0.06));
          if (energy > 0.002) packTrailNode(trail[i], i);
          energies[i] = energy;
          activeEnergy = Math.max(activeEnergy, energy);
        }
        let pulseActive = false;
        for (let i = 2; i < pulses.length; i += 4) {
          if (pulses[i + 1] === 0) continue;
          pulses[i] += dt * (pulses[i + 1] < 0 ? 0.60 : 1);
          if (pulses[i] >= COMPOSER_PULSE_DURATION) pulses[i + 1] = 0;
          else pulseActive = true;
        }

        gl.uniform4f(pipeline.state, time, document.documentElement.dataset.theme === "light" ? 1 : 0,
          pulseActive ? 1 : 0, activeEnergy > 0.002 ? 1 : 0);
        gl.uniform4f(pipeline.box, box.width * 0.5, box.height * 0.5, radius, focus);
        gl.uniform4f(pipeline.prism, prismX, prismY, flowOffset, hover);
        if (activeEnergy > 0.002) {
          gl.uniform4fv(pipeline.trail, trailUniform);
          gl.uniform4fv(pipeline.energy, energies);
        }
        if (pulseActive) gl.uniform4fv(pipeline.pulses, pulses);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        animating = focusTarget || focus || pointerEnergy || hover || activeEnergy > 0.002 || pulseActive;
        if (!gl.isContextLost() && !card.hasAttribute("data-fluid")) card.setAttribute("data-fluid", "");
      }
    } catch (error) {
      listeners.abort();
      observer.disconnect();
      themeObserver.disconnect();
      showStaticBorder();
      console.warn("Composer fluid could not render.", error);
      return;
    }
    if (animating && !motion.matches) queueFrame();
    else previousFrame = undefined;
  }

  function scheduleResize() {
    sizeDirty = true;
    queueFrame();
  }

  function watchResolution() {
    const query = `(resolution: ${window.devicePixelRatio || 1}dppx)`;
    if (resolution?.media === query) return;
    resolution?.removeEventListener("change", scheduleResize);
    resolution = window.matchMedia(query);
    resolution.addEventListener("change", scheduleResize, { signal });
  }

  function resetInteraction() {
    cancelAnimationFrame(frame);
    frame = 0;
    previousFrame = undefined;
    pointerTarget = undefined;
    focusTarget = Number(card.matches(":focus-within"));
    focus = focusTarget;
    prismX = prismY = hover = 0;
    trailDistance = 0;
    trailIndex = 1;
    head.vx = head.vy = 0;
    for (const node of trail) {
      node.x = 0;
      node.y = 0;
      node.energy = 0;
    }
    pulses.fill(0);
    queueFrame();
  }

  function showStaticBorder() {
    canvas.hidden = true;
    card.removeAttribute("data-fluid");
  }

  function releasePointer() {
    pointerTarget = undefined;
  }

  const observer = new ResizeObserver(() => {
    const height = card.parentElement.getBoundingClientRect().height;
    if (footerHeight !== undefined && height !== footerHeight && !motion.matches && !pulses[resizePulse + 3]) {
      pulses.set([0.5, Math.max(0, (box?.height ?? card.clientHeight) - 6), 0, -0.58], resizePulse);
    }
    footerHeight = height;
    // Redraw the canvas at its new size before the animated layout is painted.
    sizeDirty = true;
    if (frame) cancelAnimationFrame(frame);
    render(performance.now());
  });
  observer.observe(card);
  observer.observe(card.parentElement);
  const themeObserver = new MutationObserver(queueFrame);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  window.addEventListener("pointermove", (event) => {
    if (document.hidden || panelCovered() || motion.matches || !event.isPrimary || event.pointerType === "touch" || gl.isContextLost()) return;
    if (sizeDirty || !drawable) return;
    const { clientX, clientY } = event;
    if (pointerDistance(clientX, clientY) >= pointerReach) {
      releasePointer();
      return;
    }
    pointerTarget = { x: clientX, y: clientY };
    queueFrame();
  }, { capture: true, passive: true, signal });
  window.addEventListener("pointerout", (event) => {
    if (!event.relatedTarget) releasePointer();
  }, { passive: true, signal });
  window.addEventListener("pointercancel", releasePointer, { passive: true, signal });
  window.addEventListener("blur", releasePointer, { signal });
  window.addEventListener("resize", scheduleResize, { signal });
  window.addEventListener("scroll", scheduleResize, { passive: true, signal });
  card.addEventListener("focusin", () => {
    focusTarget = 1;
    queueFrame();
  }, { signal });
  card.addEventListener("focusout", (event) => {
    focusTarget = Number(card.contains(event.relatedTarget));
    queueFrame();
  }, { signal });
  document.addEventListener("visibilitychange", resetInteraction, { signal });
  onPanelReveal(resetInteraction, { signal });
  motion.addEventListener("change", resetInteraction, { signal });
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    pipeline = undefined;
    showStaticBorder();
    resetInteraction();
  }, { signal });
  canvas.addEventListener("webglcontextrestored", scheduleResize, { signal });

  queueFrame();

  return (x, y, strength) => {
    if (document.hidden || motion.matches || signal.aborted) return;
    const last = ((pulseIndex + COMPOSER_RESIZE_PULSE - 1) % COMPOSER_RESIZE_PULSE) * 4;
    if (pulses[last + 3] > 0 && pulses[last + 2] < 0.09
      && Math.abs(x - pulses[last]) < 0.002 && Math.abs(y - pulses[last + 1]) < 0.35) {
      pulses[last + 3] = Math.max(pulses[last + 3], strength);
    } else {
      pulses.set([x, y, 0, strength], pulseIndex * 4);
      pulseIndex = (pulseIndex + 1) % COMPOSER_RESIZE_PULSE;
    }
    queueFrame();
  };
}

function traceRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(x, y, w, h, rad);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

const FLUID_PERIM_STEPS = 128; // power of two for repeating the rim texture in WebGL 1
const SURGE_LAUNCH_DURATION = 0.32;
const SURGE_EDGE_LAG = 0.42;
const oceanWaveSpeed = height => Math.max(270, Math.min(540, height * 0.90)) * 1.10;
const CAUSTIC_REFERENCE_WIDTH = 474;
const CAUSTIC_REFERENCE_HEIGHT = 356;
const CAUSTIC_SOFT_DEPTH = 288;
const CAUSTIC_SOFT_FRACTION = 0.68;
const CAUSTIC_SIDE_DEPTH = 35;
const CAUSTIC_RAY_STEP = 2;
const CAUSTIC_RAY_MARGIN = 18;
const CAUSTIC_FILTER_MARGIN = 2;
const CAUSTIC_POOL_DEPTH = 124;
const AIR_TO_WATER = 1 / 1.333;
// Horizontal components of the two downward unit directions in air.
const CAUSTIC_LIGHTS = [[0.40, -0.15], [-0.26, 0.34]];
const CAUSTIC_RIPPLES = [
  // Wave vector, amplitude in reference pixels and initial phase.
  [ 0.063,  0.029, 1.60, 0.79],
  [-0.041,  0.082, 1.25, 4.31],
  [ 0.019, -0.099, 1.10, 1.34],
  [-0.091, -0.052, 1.00, 2.67],
  [ 0.083, -0.106, 0.60, 5.72],
  [-0.137,  0.048, 0.42, 3.11],
  [ 0.125,  0.087, 0.40, 4.94],
];
const DOT_LAYERS = [
  { move: 0.50, page: 0.25, scale: 0.72, alpha: 0.24 },
  { move: 0.68, page: 0.50, scale: 0.82, alpha: 0.38 },
  { move: 0.84, page: 0.75, scale: 0.92, alpha: 0.58 },
  { move: 1.00, page: 1.00, scale: 1.00, alpha: 1.00 },
];

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function gridHash(col, row, seed) {
  let h = (Math.imul(col | 0, 374761393) + Math.imul(row | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Tight Gaussian bioluminescent plankton micro-halo sprite (strictly <= 4.6px half-width, zero polka-dot enlargement)
function createPlanktonHaloSprite(dark) {
  const size = 24;
  const c = typeof document !== "undefined" ? document.createElement?.("canvas") : null;
  const g = c?.getContext?.("2d");
  if (!g?.createImageData || !g?.putImageData) return null;
  c.width = size;
  c.height = size;
  const img = g.createImageData(size, size);
  const data = img.data;
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const ny = (y + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      const idx = (y * size + x) * 4;
      if (r >= 1) {
        data[idx + 3] = 0;
        continue;
      }
      const lum = Math.exp(-r * r * 6.4) * (1 - smoothstep(0.66, 1.0, r));
      data[idx] = dark ? 122 : 14;
      data[idx + 1] = dark ? 224 : 43;
      data[idx + 2] = dark ? 255 : 48;
      data[idx + 3] = Math.round(lum * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

const causticFragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec4 u_res;   // cssW, cssH, fbW, fbH
uniform vec4 u_meta;  // workEnergy, ray map depth, wakeClock, lightTheme
uniform sampler2D u_floorLight; // projected light in R/A, diffuse profiles in G/B

void main() {
  vec2 uv = gl_FragCoord.xy / max(u_res.zw, vec2(1.0));
  const float referenceHeight = ${CAUSTIC_REFERENCE_HEIGHT}.0;
  const float referenceWidth = ${CAUSTIC_REFERENCE_WIDTH}.0;
  // Use one scale in both axes so changing the panel aspect does not flatten the light.
  float panelHeight = u_res.y * (referenceWidth / max(1.0, u_res.x));
  float floorDistance = uv.y * panelHeight;
  float sideDistance = min(uv.x, 1.0 - uv.x) * referenceWidth;
  float sideScatter = 1.0 - smoothstep(0.0, 108.0, sideDistance);
  float softDepth = min(${CAUSTIC_SOFT_DEPTH}.0 + ${CAUSTIC_SIDE_DEPTH}.0 * sideScatter, panelHeight * (${CAUSTIC_SOFT_FRACTION} + 0.05 * sideScatter));
  float softFalloff = 1.0 - smoothstep(0.0, softDepth, floorDistance);
  float across = uv.x * 2.0 - 1.0;
  float wakeDelay = floorDistance / referenceHeight * 0.44 + across * across * 0.15;
  float reveal = smoothstep(wakeDelay, wakeDelay + 0.32, u_meta.z);
  float light = u_meta.x * reveal * (1.0 - 0.18 * across * across);
  float poolLight = light * softFalloff;
  if (poolLight < 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec4 floorLight = texture2D(u_floorLight, vec2(uv.x, floorDistance / u_meta.y));
  float first = floorLight.g * 1.35;
  float second = floorLight.b * 1.35;
  float pattern = mix(first, second, 0.45);
  vec2 flux = floorLight.ra / max(vec2(0.01), 1.0 - floorLight.ra);
  float irradiance = flux.x + flux.y;
  float focusedLight = irradiance / (1.0 + 0.88 * irradiance);
  float focus = smoothstep(0.12, 0.69, focusedLight);
  float fineDepth = min(252.0, panelHeight * 0.63);
  float brightFalloff = pow(1.0 - smoothstep(0.0, fineDepth, floorDistance), 0.82);

  float lightTheme = u_meta.w;
  if (lightTheme < 0.5) {
    float washAlpha = poolLight * (0.18 + 0.023 * sideScatter);
    float glowAlpha = poolLight * pattern * (0.20 + 0.023 * sideScatter);
    float coreAlpha = light * brightFalloff * focusedLight
      * (1.0 - 0.13 * sideScatter) * 0.66;

    // Nearby folds tint the scattered light; the strongest focus approaches white.
    float scatterHue = smoothstep(-0.34, 0.34, first - second);
    float washHue = 0.36 * softFalloff + 0.34 * scatterHue + 0.067 * sideScatter;
    vec3 washDark = mix(vec3(0.045, 0.28, 0.54), vec3(0.032, 0.46, 0.61), washHue);
    vec3 glowDark = mix(vec3(0.18, 0.50, 0.88), vec3(0.10, 0.77, 0.78), scatterHue);
    float tint = flux.y / max(0.001, irradiance);
    vec3 coreDark = mix(mix(vec3(0.44, 0.89, 0.93), vec3(0.54, 0.76, 0.99), tint), vec3(0.90, 0.98, 1.0), focus);
    vec4 diffuse = vec4(washDark * washAlpha + glowDark * glowAlpha, washAlpha + glowAlpha);
    gl_FragColor = vec4(coreDark * coreAlpha, coreAlpha) + diffuse * (1.0 - coreAlpha);
  } else {
    // Low-frequency ink body, independent of the fine projected light.
    float phase = u_meta.z * 0.42;
    vec2 q = vec2(uv.x * 5.2, floorDistance * 0.018);
    float bend = sin(q.y * 0.72 + phase * 0.60);
    float fold = sin(q.x + bend * 0.82 - phase) * cos(q.y + 0.54 * sin(q.x - phase * 0.53));
    float washBody = smoothstep(-0.82, 0.85, fold);
    float inkFalloff = pow(softFalloff, mix(1.55, 0.82, washBody));
    vec3 inkColor = mix(vec3(0.20, 0.235, 0.25), vec3(0.36, 0.385, 0.40),
      0.28 * washBody + 0.50 * (1.0 - softFalloff));
    float inkAlpha = light * inkFalloff * (0.36 + 0.13 * softFalloff
      + 0.10 * washBody + 0.025 * sideScatter);
    vec4 ink = vec4(inkColor * inkAlpha, inkAlpha);

    // Broad reflected light and its small, sharper focal peak share the
    // same moving ray field. A compact filter integrates nearby returns.
    vec2 sampleUV = vec2(uv.x, floorDistance / u_meta.y);
    vec2 reach = vec2(6.0 / referenceWidth, 6.0 / u_meta.y);
    vec2 broadFlux = floorLight.ra * 0.28;
    broadFlux += texture2D(u_floorLight, sampleUV + reach * vec2(-1.0,-1.0)).ra * 0.18;
    broadFlux += texture2D(u_floorLight, sampleUV + reach * vec2(1.0,-1.0)).ra * 0.18;
    broadFlux += texture2D(u_floorLight, sampleUV + reach * vec2(-1.0,1.0)).ra * 0.18;
    broadFlux += texture2D(u_floorLight, sampleUV + reach * vec2(1.0,1.0)).ra * 0.18;
    float broadReturn = 1.0 - exp(-2.8 * (broadFlux.x + broadFlux.y));
    float tint = flux.y / max(0.001, irradiance);
    float scatterHue = smoothstep(-0.34, 0.34, first - second);
    vec3 scatterLight = mix(vec3(0.91, 0.955, 0.98), vec3(0.995, 0.976, 0.94), scatterHue);
    vec3 coreLight = mix(mix(vec3(0.975, 0.99, 1.0), vec3(1.0, 0.985, 0.95), tint),
      vec3(1.0), focus);
    float scatterAlpha = poolLight * (0.32 * smoothstep(0.04, 0.72, pattern)
      + 0.48 * broadReturn);
    float coreAlpha = light * brightFalloff * focusedLight * 0.28;
    vec4 diffuse = vec4(scatterLight * scatterAlpha, scatterAlpha) + ink * (1.0 - scatterAlpha);
    gl_FragColor = vec4(coreLight * coreAlpha, coreAlpha) + diffuse * (1.0 - coreAlpha);
  }
}
`;

function createCausticPipeline(gl) {
  const program = prepareFullscreenProgram(gl, causticFragment);
  const texture = gl.createTexture();
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(program, "u_floorLight"), 0);
  return {
    program,
    texture,
    map: null,
    res: gl.getUniformLocation(program, "u_res"),
    meta: gl.getUniformLocation(program, "u_meta"),
    viewportLimit: gl.getParameter(gl.MAX_VIEWPORT_DIMS),
  };
}

function sampleCausticProfile(x, y, phase, out) {
  let px = x * 6.5;
  let py = y * 6.5;
  let diffuse = 0;
  let focus = 0;
  let strand = 0;
  for (let layer = 0; layer < 3; layer++) {
    const qx = px + 0.72 * Math.sin(py * 1.25 + phase * (0.90 + layer * 0.25));
    const qy = py + 0.72 * Math.cos(px * 1.15 - phase * (0.80 + layer * 0.22));
    const angleA = qx * 1.35 + qy * 0.85 + phase * 0.55;
    const angleB = qy * 1.40 - qx * 0.75 - phase * 0.45;
    const interference = Math.abs(Math.sin(angleA) + Math.cos(angleB));
    const ridge = Math.max(0, 1 - interference * 0.55);
    const soft = ridge ** 4.5;
    const broad = smoothstep(0.28, 0.94, ridge) / (1 + 1.35 * layer * layer);
    diffuse += 0.65 * soft + 0.35 * broad;
    focus += soft * soft * ridge;
    // Factor the interference to resolve each fold through its intersections.
    const along = Math.abs(Math.sin(0.5 * (angleA + angleB) + Math.PI / 4));
    const across = Math.abs(Math.cos(0.5 * (angleA - angleB) - Math.PI / 4));
    const distance = Math.min(along, across);
    const center = 1 - smoothstep(0.014, 0.13, distance);
    const shoulder = 1 - smoothstep(0.052, 0.205, distance);
    const line = (0.82 * center + 0.18 * shoulder) / (1 + 0.88 * layer ** 3);
    strand = Math.max(strand, line);
    px = px * 1.38 + 1.7;
    py = py * 1.38 - 2.1;
  }
  out.diffuse = Math.min(diffuse * 0.52, 1.35);
  out.irradiance = strand * (0.30 + 0.38 * smoothstep(0.18, 0.98, focus * 0.52));
}

function createCausticLightMap(rows, cpuWaves = true) {
  const cols = Math.ceil(CAUSTIC_REFERENCE_WIDTH / CAUSTIC_RAY_STEP);
  const stepX = CAUSTIC_REFERENCE_WIDTH / cols;
  const rayCols = cols + 2 * CAUSTIC_RAY_MARGIN;
  const rayRows = rows + 2 * CAUSTIC_RAY_MARGIN;
  const lights = CAUSTIC_LIGHTS.map(([x, y], i) => {
    const planar = x * x + y * y;
    const flatTravel = CAUSTIC_POOL_DEPTH * AIR_TO_WATER / Math.sqrt(1 - AIR_TO_WATER ** 2 * planar);
    return {
      x, y, z: -Math.sqrt(1 - planar),
      flatX: x * flatTravel, flatY: y * flatTravel,
      channel: i * 3,
      incident: new Float32Array(rayCols * rayRows),
    };
  });
  const pixels = new Uint8Array(cols * rows * 4);
  const [firstLight, secondLight] = lights;
  const first = { diffuse: 0, irradiance: 0 };
  const second = { diffuse: 0, irradiance: 0 };

  // Calibrate the incident light from the original still before tracing any rays.
  for (let row = 0; row < rayRows; row++) {
    const y = row - CAUSTIC_RAY_MARGIN;
    const ny = 1 - (y + 0.5) * CAUSTIC_RAY_STEP / CAUSTIC_REFERENCE_HEIGHT;
    for (let col = 0; col < rayCols; col++) {
      const x = col - CAUSTIC_RAY_MARGIN;
      const nx = (x + 0.5) * stepX / CAUSTIC_REFERENCE_HEIGHT;
      sampleCausticProfile(nx, ny, 2.19, first);
      sampleCausticProfile(nx * 1.45 + 0.31, ny * 1.45 - 0.19, -2.75, second);
      const ray = row * rayCols + col;
      firstLight.incident[ray] = first.irradiance * 0.58;
      secondLight.incident[ray] = second.irradiance * 0.52;
      if (x >= 0 && x < cols && y >= 0 && y < rows) {
        const i = (y * cols + x) * 4;
        pixels[i + 1] = Math.round(first.diffuse * 255 / 1.35);
        pixels[i + 2] = Math.round(second.diffuse * 255 / 1.35);
      }
    }
  }
  const waves = cpuWaves ? CAUSTIC_RIPPLES.map(([kx, ky, amplitude, phase]) => {
    const sine = new Float32Array(rayCols * rayRows);
    const cosine = new Float32Array(sine.length);
    for (let row = 0; row < rayRows; row++) {
      const rowPhase = (row + 0.5 - CAUSTIC_RAY_MARGIN) * CAUSTIC_RAY_STEP * ky + phase;
      for (let col = 0; col < rayCols; col++) {
        const angle = (col + 0.5 - CAUSTIC_RAY_MARGIN) * stepX * kx + rowPhase;
        const i = row * rayCols + col;
        sine[i] = Math.sin(angle);
        cosine[i] = Math.cos(angle);
      }
    }
    const frequency = 1.62 * Math.sqrt(Math.hypot(kx, ky) / 0.10);
    return { sine, cosine, kx, ky, x: -kx * amplitude, y: -ky * amplitude, frequency, sinWeight: 0, cosWeight: 0 };
  }) : [];
  return {
    rows, cols, stepX, rayCols, rayRows, waves, lights, pixels,
    hits: new Float32Array((cols + 2 * CAUSTIC_FILTER_MARGIN) * (rows + 2 * CAUSTIC_FILTER_MARGIN)),
  };
}

const edgeFluidFragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec4 u_res;   // cssW, cssH, fbW, fbH
uniform vec4 u_meta;  // workEnergy, time, fade, lightTheme
uniform sampler2D u_flow; // clockwise and counterclockwise energy in R and G

vec2 sampleRimFlow(float turn) {
  float center = turn + 0.5 / ${FLUID_PERIM_STEPS}.0;
  vec2 e0 = texture2D(u_flow, vec2(center - 0.0110, 0.5)).rg;
  vec2 e1 = texture2D(u_flow, vec2(center - 0.0055, 0.5)).rg;
  vec2 e2 = texture2D(u_flow, vec2(center,          0.5)).rg;
  vec2 e3 = texture2D(u_flow, vec2(center + 0.0055, 0.5)).rg;
  vec2 e4 = texture2D(u_flow, vec2(center + 0.0110, 0.5)).rg;
  return (e0 * 0.12 + e1 * 0.22 + e2 * 0.32 + e3 * 0.22 + e4 * 0.12) * 1.65;
}

void main() {
  vec2 uv = gl_FragCoord.xy / max(u_res.zw, vec2(1.0));
  vec2 css = vec2(uv.x * u_res.x, (1.0 - uv.y) * u_res.y);
  float W = max(u_res.x, 1.0);
  float H = max(u_res.y, 1.0);
  vec2 halfSize = vec2(W, H) * 0.5;
  vec2 p = css - halfSize;
  float cr = min(16.0, min(W, H) * 0.12);
  vec2 inset = halfSize - abs(p);
  vec2 q = vec2(cr) - inset;
  float sdf = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - cr;
  float dEdge = max(0.0, -sdf);
  if (dEdge > 26.0) {
    gl_FragColor = vec4(0.0);
    return;
  }

  // The perimeter starts at the top center. The corner coordinates follow the rounded bevel.
  float fromCorner = mix(-inset.x, inset.y, smoothstep(-cr, cr, inset.y - inset.x));
  float distance = p.y < 0.0 ? halfSize.x + fromCorner : halfSize.x + H - fromCorner;
  float turn = (p.x < 0.0 ? -distance : distance) / (2.0 * (W + H));
  vec2 currents = sampleRimFlow(turn);
  float total = currents.x + currents.y;
  float flow = total / (1.0 + 0.27 * total);
  float overlap = min(currents.x, currents.y);
  float meeting = overlap / (0.38 + overlap);
  float direction = (currents.x - currents.y) / (0.32 + total);
  float work = u_meta.x;
  float t = u_meta.y;
  float fade = u_meta.z;
  float dark = 1.0 - u_meta.w;
  float along = 6.2831853 * turn;

  float ambient = work * 0.032 * (0.63 + 0.37 * sin(t * 1.15 + 2.0 * along));
  float energy = clamp(flow + ambient, 0.0, 1.45);
  float phase = t * 0.72;
  float bend = sin(4.0 * along - phase + 0.7 * direction + dEdge * 0.042);
  float fold = cos(3.0 * along + phase * 0.75 + bend * 0.87);
  float sweep = sin(5.0 * along + dEdge * 0.055 - phase * 0.50 + fold * 1.18);
  float silk = sin(dEdge * 0.115 + 2.0 * along + 0.84 * bend + 0.42 * fold + phase * 0.25 + 0.45 * flow);

  vec3 cyan = vec3(108.0, 232.0, 255.0) / 255.0;
  vec3 blue = vec3(125.0, 211.0, 252.0) / 255.0;
  vec3 violet = vec3(167.0, 139.0, 250.0) / 255.0;
  vec3 magenta = vec3(240.0, 171.0, 252.0) / 255.0;
  vec3 ice = vec3(245.0, 250.0, 255.0) / 255.0;

  float dispersion = 0.5 + 0.28 * sweep + 0.22 * fold + 0.14 * flow;
  vec3 spectrum = mix(cyan, blue, smoothstep(0.15, 0.50, dispersion));
  spectrum = mix(spectrum, violet, smoothstep(0.46, 0.84, dispersion));
  spectrum = mix(spectrum, magenta, 0.24 * smoothstep(0.78, 0.99, dispersion));
  spectrum = mix(spectrum, cyan, 0.26 * clamp(flow, 0.0, 1.0));
  spectrum = mix(spectrum, ice, 0.16 * meeting);

  float lobe = smoothstep(-0.62, 0.92, sweep * 0.74 + silk * 0.26);
  float rim = exp(-dEdge / (1.05 + 0.95 * flow)) * flow * (0.28 + 0.72 * lobe) * 0.95;
  float guided = exp(-dEdge / (3.2 + 6.2 * energy + 3.5 * meeting)) * energy
    * (0.58 + 0.42 * smoothstep(-0.55, 0.96, silk)) * (0.34 + 0.13 * meeting);
  float glint = pow(max(0.0, silk), 6.0) * exp(-dEdge / 8.5) * energy * 0.22;

  vec3 rimTint = mix(spectrum, ice, 0.55 * lobe + 0.25 * clamp(flow, 0.0, 1.0));

  if (dark > 0.5) {
    vec3 light = (rimTint * rim + spectrum * guided + ice * glint) * fade;
    vec3 outRgb = clamp(light, 0.0, 1.0);
    float luma = max(outRgb.r, max(outRgb.g, outRgb.b));
    gl_FragColor = vec4(outRgb, clamp(luma * 0.86, 0.0, 1.0));
  } else {
    float lightMag = (rim * 0.72 + guided * 0.65 + glint * 0.55) * fade;
    vec3 lightCol = mix(vec3(0.14, 0.16, 0.18), vec3(0.20, 0.34, 0.37), 0.28 * smoothstep(0.38, 0.84, dispersion));
    float alpha = clamp(lightMag * 1.02, 0.0, 0.68);
    gl_FragColor = vec4(lightCol * alpha, alpha);
  }
}
`;

function createEdgeFluidPipeline(gl) {
  const program = prepareFullscreenProgram(gl, edgeFluidFragment);
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, FLUID_PERIM_STEPS, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
    new Uint8Array(FLUID_PERIM_STEPS * 4));
  gl.uniform1i(gl.getUniformLocation(program, "u_flow"), 0);
  return {
    program,
    texture,
    res: gl.getUniformLocation(program, "u_res"),
    meta: gl.getUniformLocation(program, "u_meta"),
    viewportLimit: gl.getParameter(gl.MAX_VIEWPORT_DIMS),
  };
}

export function attachThreadField(threadShell, threadDepth, threadField, thread, { panelCovered, onPanelReveal, motionPreference }, isWorking, edgeCanvas) {
  const ctx = threadField?.getContext?.("2d");
  if (!ctx || !threadShell || typeof ResizeObserver !== "function") return { disturbFromElement() {}, poke() {}, disconnect() {} };

  const edgeGl = isWorking && edgeCanvas?.getContext?.("webgl", {
    alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true,
  });
  let causticCanvas, causticGl, causticDark, causticGpu = false, causticUnavailable = false;
  const planktonHaloDark = createPlanktonHaloSprite(true);
  const planktonHaloLight = createPlanktonHaloSprite(false);
  const listeners = new AbortController();
  const { signal } = listeners;
  const ripples = [];
  const pendingRipples = [];

  let edgePipeline;
  let causticPipeline;
  const causticOptions = {
    alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true,
  };
  const causticConfig = {
    referenceWidth: CAUSTIC_REFERENCE_WIDTH, poolDepth: CAUSTIC_POOL_DEPTH,
    eta: AIR_TO_WATER, step: CAUSTIC_RAY_STEP, margin: CAUSTIC_FILTER_MARGIN,
    rayMargin: CAUSTIC_RAY_MARGIN, ripples: CAUSTIC_RIPPLES,
  };
  let fieldRect;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let frame;
  let lastTime;
  let wasWorking = false;
  let workEnergy = 0;
  let workClock = 0;
  let wakeClock = 0;
  let edgePainted = false;
  let pointerInside = false;
  let targetX = 0;
  let targetY = 0;
  let smoothX = 0;
  let smoothY = 0;
  let magnetStrength = 0;
  let pageAimX = 0;
  let pageAimY = 0;
  let pageShiftX = 0;
  let pageShiftY = 0;
  let pickerSurface;

  function setPickerSurface(element) {
    if (element === pickerSurface?.element) return;
    const lift = motionPreference?.matches ? 0 : element?.dataset.side === "below" ? -1 : 1;
    pickerSurface = element && { element, lift };
    if (element) poke();
  }

  function paintPickerSurface(dt, wave) {
    const { element, lift } = pickerSurface;
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height) {
      pickerSurface.lift = 0;
      return;
    }
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    // Project the field's fast pointer and slower parallax into the same local space.
    // Their separation bends the reflection as the pointer changes direction.
    const rx = Math.max(80, box.width * .52);
    const ry = Math.max(72, box.height * .58);
    const x = Math.tanh((smoothX + fieldRect.left - cx) / rx);
    const y = Math.tanh((smoothY + fieldRect.top - cy) / ry);
    const trailX = Math.tanh(((pageShiftX + 1) * window.innerWidth / 2 - cx) / rx);
    const trailY = Math.tanh(((pageShiftY + 1) * window.innerHeight / 2 - cy) / ry);
    let bend = magnetStrength * (x - trailX + .6 * (y - trailY));
    let rise = 0;
    if (wave) {
      sampleFluid(cx - fieldRect.left, cy - fieldRect.top, fSample);
      bend += wave * fSample.dhdx * 1.8;
      rise = wave * Math.tanh(fSample.h + fSample.dhdy);
    }
    const { style } = element;
    function shift(name, value) {
      const percent = value.toFixed(1) + "%";
      if (style.getPropertyValue(name) !== percent) style.setProperty(name, percent);
    }
    shift("--flow-x", 31 * x * magnetStrength);
    shift("--flow-y", 16 * y * magnetStrength + 12 * rise + 34 * lift);
    shift("--flow-bend", 23 * Math.tanh(bend) - 19 * lift);
    pickerSurface.lift = Math.abs(lift) < .003 ? 0 : lift * Math.exp(-dt * 5.8);
  }

  // Per-dot spring, bioluminescent excitation & scratch cache arrays
  let gridCols = 0;
  let gridRows = 0;
  let dotEnergy = new Float32Array(0);
  let dotOx = new Float32Array(0);
  let dotOy = new Float32Array(0);
  let dotVx = new Float32Array(0);
  let dotVy = new Float32Array(0);
  let cacheGx = new Float32Array(0);
  let cacheGy = new Float32Array(0);
  let cachePulse = new Float32Array(0);
  let cacheWake = new Float32Array(0);
  let cacheFade = new Float32Array(0);
  let maxDotState = 0;

  // The same wave grid drives the dots, floor refraction and wall impacts.
  let fCols = 0;
  let fRows = 0;
  let hCurr = null;
  let hVel = null;
  let hNext = null;
  let fluidEnergy = 0;
  const fSample = { h: 0, dhdx: 0, dhdy: 0, vel: 0 };
  const clockwiseFlow = isWorking ? new Float32Array(FLUID_PERIM_STEPS) : null;
  const counterclockwiseFlow = isWorking ? new Float32Array(FLUID_PERIM_STEPS) : null;
  const flowTmp = isWorking ? new Float32Array(FLUID_PERIM_STEPS) : null;
  const flowTexData = isWorking ? new Uint8Array(FLUID_PERIM_STEPS * 4) : null;
  let edgeEnergy = 0;
  let surgeActive = false;
  let surgeAge = 0;
  let surgeSeed = 0;
  let sinceSurge = 99;
  let bottomPool = 0;

  function isDark() {
    return document.documentElement.dataset.theme !== "light";
  }

  const covered = () => panelCovered(thread);

  // A resize changes the sampling lattice, not the water's state. Carry
  // both the displacement and its velocity into the new lattice.
  function resampleGrid(source, oldCols, oldRows, cols, rows) {
    const result = new Float32Array(cols * rows);
    if (!source || !oldCols || !oldRows) return result;
    for (let row = 0; row < rows; row++) {
      const y = row * (oldRows - 1) / Math.max(1, rows - 1);
      const y0 = Math.floor(y);
      const y1 = Math.min(oldRows - 1, y0 + 1);
      const fy = y - y0;
      for (let col = 0; col < cols; col++) {
        const x = col * (oldCols - 1) / Math.max(1, cols - 1);
        const x0 = Math.floor(x);
        const x1 = Math.min(oldCols - 1, x0 + 1);
        const fx = x - x0;
        const a = source[y0 * oldCols + x0] * (1 - fx) + source[y0 * oldCols + x1] * fx;
        const b = source[y1 * oldCols + x0] * (1 - fx) + source[y1 * oldCols + x1] * fx;
        result[row * cols + col] = a * (1 - fy) + b * fy;
      }
    }
    return result;
  }

  function ensureDotGrid() {
    if (!width || !height) return;
    const cols = Math.max(4, Math.ceil(width / 24) + 2);
    const rows = Math.max(4, Math.ceil(height / 24) + 2);
    if (cols === gridCols && rows === gridRows) return;
    dotEnergy = resampleGrid(dotEnergy, gridCols, gridRows, cols, rows);
    dotOx = resampleGrid(dotOx, gridCols, gridRows, cols, rows);
    dotOy = resampleGrid(dotOy, gridCols, gridRows, cols, rows);
    dotVx = resampleGrid(dotVx, gridCols, gridRows, cols, rows);
    dotVy = resampleGrid(dotVy, gridCols, gridRows, cols, rows);
    gridCols = cols;
    gridRows = rows;
    const n = cols * rows;
    cacheGx = new Float32Array(n);
    cacheGy = new Float32Array(n);
    cachePulse = new Float32Array(n);
    cacheWake = new Float32Array(n);
    cacheFade = new Float32Array(n);
  }

  function ensureFluidGrid() {
    if (!isWorking || !width || !height) return;
    const cols = Math.max(10, Math.min(40, Math.ceil(width / 22) + 2));
    const rows = Math.max(12, Math.min(56, Math.ceil(height / 22) + 2));
    if (cols === fCols && rows === fRows && hCurr) return;
    hCurr = resampleGrid(hCurr, fCols, fRows, cols, rows);
    hVel = resampleGrid(hVel, fCols, fRows, cols, rows);
    fCols = cols;
    fRows = rows;
    hNext = new Float32Array(cols * rows);
  }

  function resetFluid() {
    hCurr?.fill(0);
    hVel?.fill(0);
    hNext?.fill(0);
    clockwiseFlow?.fill(0);
    counterclockwiseFlow?.fill(0);
    flowTexData?.fill(0);
    dotEnergy.fill(0);
    dotOx.fill(0);
    dotOy.fill(0);
    dotVx.fill(0);
    dotVy.fill(0);
    maxDotState = 0;
    fluidEnergy = 0;
    edgeEnergy = 0;
    surgeActive = false;
    surgeAge = 0;
    sinceSurge = 99;
    bottomPool = 0;
  }

  function triggerOceanSurge() {
    surgeActive = true;
    surgeAge = 0;
    sinceSurge = 0;
    surgeSeed += 1.6180339;
  }

  function sampleFluid(x, y, out) {
    const u = Math.max(0, Math.min(1, x / Math.max(1, width))) * (fCols - 1);
    const v = Math.max(0, Math.min(1, y / Math.max(1, height))) * (fRows - 1);
    const c0 = Math.floor(u);
    const r0 = Math.floor(v);
    const c1 = Math.min(fCols - 1, c0 + 1);
    const r1 = Math.min(fRows - 1, r0 + 1);
    const tx = u - c0;
    const ty = v - r0;

    const i00 = r0 * fCols + c0;
    const i10 = r0 * fCols + c1;
    const i01 = r1 * fCols + c0;
    const i11 = r1 * fCols + c1;

    const w00 = (1 - tx) * (1 - ty);
    const w10 = tx * (1 - ty);
    const w01 = (1 - tx) * ty;
    const w11 = tx * ty;

    out.h = hCurr[i00] * w00 + hCurr[i10] * w10 + hCurr[i01] * w01 + hCurr[i11] * w11;
    out.vel = hVel[i00] * w00 + hVel[i10] * w10 + hVel[i01] * w01 + hVel[i11] * w11;

    const cL0 = c0 > 0 ? c0 - 1 : 1;
    const cR0 = c0 < fCols - 1 ? c0 + 1 : fCols - 2;
    const cL1 = c1 > 0 ? c1 - 1 : 1;
    const cR1 = c1 < fCols - 1 ? c1 + 1 : fCols - 2;
    const dhx00 = (hCurr[r0 * fCols + cR0] - hCurr[r0 * fCols + cL0]) * 0.5;
    const dhx10 = (hCurr[r0 * fCols + cR1] - hCurr[r0 * fCols + cL1]) * 0.5;
    const dhx01 = (hCurr[r1 * fCols + cR0] - hCurr[r1 * fCols + cL0]) * 0.5;
    const dhx11 = (hCurr[r1 * fCols + cR1] - hCurr[r1 * fCols + cL1]) * 0.5;
    out.dhdx = dhx00 * w00 + dhx10 * w10 + dhx01 * w01 + dhx11 * w11;

    const rU0 = r0 > 0 ? r0 - 1 : 1;
    const rD0 = r0 < fRows - 1 ? r0 + 1 : fRows - 2;
    const rU1 = r1 > 0 ? r1 - 1 : 1;
    const rD1 = r1 < fRows - 1 ? r1 + 1 : fRows - 2;
    const dhy00 = (hCurr[rD0 * fCols + c0] - hCurr[rU0 * fCols + c0]) * 0.5;
    const dhy10 = (hCurr[rD0 * fCols + c1] - hCurr[rU0 * fCols + c1]) * 0.5;
    const dhy01 = (hCurr[rD1 * fCols + c0] - hCurr[rU1 * fCols + c0]) * 0.5;
    const dhy11 = (hCurr[rD1 * fCols + c1] - hCurr[rU1 * fCols + c1]) * 0.5;
    out.dhdy = dhy00 * w00 + dhy10 * w10 + dhy01 * w01 + dhy11 * w11;
  }

  function wallImpact(edge, inside) {
    const rising = hVel[edge] - Math.max(0, hVel[inside]) * 0.6;
    return Math.max(0, hCurr[edge] - 0.025) * Math.max(0, Math.min(1, rising * 0.16));
  }

  function stepFluid(dt, working) {
    if (!isWorking) return;
    ensureFluidGrid();
    if (!hCurr) return;

    sinceSurge += dt;
    const returnArrived = sinceSurge >= 2.80 && bottomPool > 0.08;
    if (working && workEnergy > 0.10 && !surgeActive && (returnArrived || sinceSurge >= 3.80)) {
      triggerOceanSurge();
    }

    const steps = Math.max(1, Math.ceil(dt / 0.007));
    const subDt = dt / steps;
    const cols = fCols;
    const rows = fRows;
    const speed = oceanWaveSpeed(height);
    const horizontal = (speed / Math.max(8, width / (cols - 1))) ** 2;
    const vertical = (speed / Math.max(8, height / (rows - 1))) ** 2;
    const diagonalWeight = 0.20 * Math.min(horizontal, vertical);
    const horizontalWeight = horizontal - 2 * diagonalWeight;
    const verticalWeight = vertical - 2 * diagonalWeight;
    const launchDur = SURGE_LAUNCH_DURATION;
    const maxLag = SURGE_EDGE_LAG;
    const perimeterScale = FLUID_PERIM_STEPS / (2 * Math.max(1, width + height));
    const perimShift = Math.max(FLUID_PERIM_STEPS / 6, speed * 0.84 * perimeterScale) * subDt;
    const wholeShift = Math.floor(perimShift);
    const fractionalShift = perimShift - wholeShift;
    const flowDecay = Math.exp(-(working ? 0.82 : 3.4) * subDt);
    // Preserve attenuation over the original travel distance without
    // changing the wave grid, speed, source profile or reflection.
    const attenuation = Math.min(1, speed / Math.max(1, height) / 0.90);
    const damp = Math.exp(-(working ? 0.52 * attenuation : 4.5) * subDt);
    const heightDrain = Math.exp(-(working ? 0.16 * attenuation : 3.4) * subDt);
    const wallLoss = Math.exp(-1.1 * subDt);
    const launchEnergy = working ? Math.min(1, workEnergy * 1.8) : workEnergy;
    const rimGain = 16.0 * subDt * workEnergy;

    let peakField = 0;
    let peakEdge = 0;

    for (let step = 0; step < steps; step++) {
      if (surgeActive) {
        surgeAge += subDt;
        if (surgeAge > launchDur + maxLag + 0.05) {
          surgeActive = false;
        } else if (workEnergy > 0.05) {
          for (let col = 0; col < cols; col++) {
            const x = (col / (cols - 1)) * 2 - 1;
            const offset = Math.abs(x);
            const lag = maxLag * offset * (0.55 + 0.45 * offset);
            const localAge = surgeAge - lag;
            if (localAge < 0 || localAge > launchDur) continue;
            const u = localAge / launchDur;
            const swell = (0.91 + 0.13 * Math.sin(x * 3.1 + surgeSeed * 2.1)
              + 0.08 * Math.cos(x * 5.4 - surgeSeed * 1.3)) * (1.38 - 0.54 * offset * offset);
            const makerRow = rows - 2.4 - u * 2.6;
            const env = Math.sin(Math.PI * u) * swell * launchEnergy;
            for (let row = rows - 7; row < rows; row++) {
              const d = row - makerRow;
              const crest = Math.exp(-d * d * 0.78);
              const trail = d - 1.8;
              const trough = Math.exp(-trail * trail * 0.62);
              const idx = row * cols + col;
              hVel[idx] += (crest - 0.68 * trough) * env * 166.0 * subDt;
            }
          }
        }
      }

      // Mirror the neighbors at each wall so the wave reflects back into the grid.
      for (let row = 0; row < rows; row++) {
        const rUp = row > 0 ? row - 1 : 1;
        const rDn = row < rows - 1 ? row + 1 : rows - 2;
        const rowOff = row * cols;
        const upOff = rUp * cols;
        const dnOff = rDn * cols;
        const rowDamping = row === 0 || row === rows - 1 ? wallLoss : 1;

        for (let col = 0; col < cols; col++) {
          const cL = col > 0 ? col - 1 : 1;
          const cR = col < cols - 1 ? col + 1 : cols - 2;
          const idx = rowOff + col;
          const center = hCurr[idx];
          const horizontalNeighbors = hCurr[rowOff + cL] + hCurr[rowOff + cR];
          const verticalNeighbors = hCurr[upOff + col] + hCurr[dnOff + col];
          const diag = hCurr[upOff + cL] + hCurr[upOff + cR] + hCurr[dnOff + cL] + hCurr[dnOff + cR];
          const lap = horizontalWeight * (horizontalNeighbors - 2 * center)
            + verticalWeight * (verticalNeighbors - 2 * center) + diagonalWeight * (diag - 4 * center);
          const edgeDamping = rowDamping * (col === 0 || col === cols - 1 ? wallLoss : 1);
          let v = (hVel[idx] + (lap - 0.55 * center) * subDt) * damp * edgeDamping;
          let h = (center + v * subDt) * heightDrain * edgeDamping;
          if (!working && Math.abs(h) < 0.001 && Math.abs(v) < 0.01) { h = 0; v = 0; }
          if (h > 2.4) { h = 2.4; v *= 0.65; }
          else if (h < -2.0) { h = -2.0; v *= 0.65; }
          hVel[idx] = v;
          hNext[idx] = h;
          if (step === steps - 1) {
            const mag = Math.abs(h) + Math.abs(v) * 0.03;
            if (mag > peakField) peakField = mag;
          }
        }
      }

      const swap = hCurr;
      hCurr = hNext;
      hNext = swap;

      // Wall impacts launch both directions onto the same closed perimeter.
      if (clockwiseFlow && counterclockwiseFlow) {
        const midCol = (cols - 1) * 0.5;
        for (let col = 0; col < cols; col++) {
          const hit = wallImpact(col, cols + col);
          if (hit <= 0) continue;
          const offset = (col / (cols - 1) - 0.5) * width;
          const slot = (Math.round(offset * perimeterScale) + FLUID_PERIM_STEPS) % FLUID_PERIM_STEPS;
          const inject = hit * rimGain;
          if (col <= midCol) counterclockwiseFlow[slot] = Math.min(1.6, counterclockwiseFlow[slot] + inject);
          if (col >= midCol) clockwiseFlow[slot] = Math.min(1.6, clockwiseFlow[slot] + inject);
        }
        for (let row = 1; row < rows - 1; row++) {
          const rightSlot = Math.round((width * 0.5 + height * row / (rows - 1)) * perimeterScale);
          const leftSlot = (FLUID_PERIM_STEPS - rightSlot) % FLUID_PERIM_STEPS;
          const left = row * cols;
          const right = left + cols - 1;
          clockwiseFlow[rightSlot] = Math.min(1.6, clockwiseFlow[rightSlot] + wallImpact(right, right - 1) * rimGain);
          counterclockwiseFlow[leftSlot] = Math.min(1.6, counterclockwiseFlow[leftSlot] + wallImpact(left, left + 1) * rimGain);
        }

        const diffuse = 0.13;
        for (const flow of [clockwiseFlow, counterclockwiseFlow]) {
          const direction = flow === clockwiseFlow ? 1 : -1;
          const offset = direction * (wholeShift % FLUID_PERIM_STEPS);
          for (let i = 0; i < FLUID_PERIM_STEPS; i++) {
            const from = (i - offset + FLUID_PERIM_STEPS) % FLUID_PERIM_STEPS;
            const upstream = (from - direction + FLUID_PERIM_STEPS) % FLUID_PERIM_STEPS;
            flowTmp[i] = flow[from] * (1 - fractionalShift) + flow[upstream] * fractionalShift;
          }
          for (let i = 0; i < FLUID_PERIM_STEPS; i++) {
            const prev = flowTmp[(i - 1 + FLUID_PERIM_STEPS) % FLUID_PERIM_STEPS];
            const next = flowTmp[(i + 1) % FLUID_PERIM_STEPS];
            const v = (flowTmp[i] * (1 - diffuse) + (prev + next) * 0.5 * diffuse) * flowDecay;
            flow[i] = v < 0.002 ? 0 : v;
            if (step === steps - 1 && flow[i] > peakEdge) peakEdge = flow[i];
          }
        }
      }
    }

    fluidEnergy = peakField;
    edgeEnergy = peakEdge;
    const floorCenter = FLUID_PERIM_STEPS / 2;
    let rawBottom = 0;
    for (let i = floorCenter - 1; i <= floorCenter + 1; i++) {
      rawBottom += (clockwiseFlow[i] + counterclockwiseFlow[i]) * 0.30;
    }
    bottomPool += (Math.min(1.3, rawBottom) - bottomPool) * (1 - Math.exp(-dt * 12));
  }

  function resizeEffectCanvas(targetCanvas, targetGl, limit, maxDpr) {
    const scale = Math.min(maxDpr, window.devicePixelRatio || 1,
      limit[0] / Math.max(1, width), limit[1] / Math.max(1, height));
    const pw = Math.max(1, Math.round(width * scale));
    const ph = Math.max(1, Math.round(height * scale));
    if (targetCanvas.width !== pw) targetCanvas.width = pw;
    if (targetCanvas.height !== ph) targetCanvas.height = ph;
    targetGl.viewport(0, 0, targetGl.drawingBufferWidth, targetGl.drawingBufferHeight);
    return scale;
  }

  function clearEdge() {
    if (!edgePainted || !edgeGl || edgeGl.isContextLost?.()) return;
    edgeGl.clearColor(0, 0, 0, 0);
    edgeGl.clear(edgeGl.COLOR_BUFFER_BIT);
    edgePainted = false;
  }

  function drawEdges(dark, t) {
    if (!edgeGl || edgeGl.isContextLost?.() || !flowTexData) return;
    if (workEnergy <= 0.004 && edgeEnergy <= 0.008 && bottomPool <= 0.01) {
      clearEdge();
      return;
    }
    if (!edgePipeline) edgePipeline = createEdgeFluidPipeline(edgeGl);
    resizeEffectCanvas(edgeCanvas, edgeGl, edgePipeline.viewportLimit, 1.5);
    const fbW = edgeGl.drawingBufferWidth;
    const fbH = edgeGl.drawingBufferHeight;
    if (!fbW || !fbH) return;

    for (let i = 0; i < FLUID_PERIM_STEPS; i++) {
      const offset = i * 4;
      flowTexData[offset] = Math.round((clockwiseFlow[i] / 1.65) * 255);
      flowTexData[offset + 1] = Math.round((counterclockwiseFlow[i] / 1.65) * 255);
      flowTexData[offset + 3] = 255;
    }

    edgeGl.activeTexture(edgeGl.TEXTURE0);
    edgeGl.bindTexture(edgeGl.TEXTURE_2D, edgePipeline.texture);
    edgeGl.texSubImage2D(edgeGl.TEXTURE_2D, 0, 0, 0, FLUID_PERIM_STEPS, 1,
      edgeGl.RGBA, edgeGl.UNSIGNED_BYTE, flowTexData);

    const fade = Math.min(1, workEnergy * 1.15 + edgeEnergy * 0.72);
    edgeGl.uniform4f(edgePipeline.res, width, height, fbW, fbH);
    edgeGl.uniform4f(edgePipeline.meta, workEnergy, t, fade, dark ? 0 : 1);
    // The shader is identically transparent beyond its 26 CSS px rim.
    // Scissor the four non-overlapping strips instead of shading the panel.
    const rimX = Math.ceil(26 * fbW / width) + 1;
    const rimY = Math.ceil(26 * fbH / height) + 1;
    if (fbW > rimX * 2 && fbH > rimY * 2) {
      edgeGl.clearColor(0, 0, 0, 0);
      edgeGl.clear(edgeGl.COLOR_BUFFER_BIT);
      edgeGl.enable(edgeGl.SCISSOR_TEST);
      edgeGl.scissor(0, 0, fbW, rimY);
      edgeGl.drawArrays(edgeGl.TRIANGLES, 0, 3);
      edgeGl.scissor(0, fbH - rimY, fbW, rimY);
      edgeGl.drawArrays(edgeGl.TRIANGLES, 0, 3);
      edgeGl.scissor(0, rimY, rimX, fbH - rimY * 2);
      edgeGl.drawArrays(edgeGl.TRIANGLES, 0, 3);
      edgeGl.scissor(fbW - rimX, rimY, rimX, fbH - rimY * 2);
      edgeGl.drawArrays(edgeGl.TRIANGLES, 0, 3);
      edgeGl.disable(edgeGl.SCISSOR_TEST);
    } else {
      edgeGl.drawArrays(edgeGl.TRIANGLES, 0, 3);
    }
    edgePainted = true;
  }

  function projectCausticLight(map) {
    const { rows, cols, stepX, rayCols, rayRows, waves, lights, hits, pixels } = map;
    const margin = CAUSTIC_FILTER_MARGIN;
    const stride = cols + margin * 2;
    const lastRow = rows + margin * 2 - 2;
    const cssScale = width / CAUSTIC_REFERENCE_WIDTH;
    const heightScale = 17;
    const slopeScaleX = heightScale * (fCols - 1) / CAUSTIC_REFERENCE_WIDTH;
    const slopeScaleY = heightScale * (fRows - 1) * cssScale / height;
    const motion = smoothstep(0, 0.42, workClock);
    const eta = AIR_TO_WATER;
    for (const light of lights) {
      hits.fill(0);
      for (const wave of waves) {
        // Each incident direction passes through a different patch of the same surface.
        const phase = wave.frequency * workClock + wave.kx * light.flatX + wave.ky * light.flatY;
        wave.sinWeight = motion * Math.cos(phase);
        wave.cosWeight = -motion * Math.sin(phase);
      }

      for (let row = 0; row < rayRows; row++) {
        const y = row - CAUSTIC_RAY_MARGIN;
        const sampleY = height - ((y + 0.5) * CAUSTIC_RAY_STEP - light.flatY) * cssScale;
        for (let col = 0; col < rayCols; col++) {
          const ray = row * rayCols + col;
          const flux = light.incident[ray];
          if (flux === 0) continue;
          const x = col - CAUSTIC_RAY_MARGIN;
          sampleFluid(((x + 0.5) * stepX - light.flatX) * cssScale, sampleY, fSample);
          let slopeX = fSample.dhdx * slopeScaleX;
          let slopeY = -fSample.dhdy * slopeScaleY;
          for (const wave of waves) {
            const slope = wave.sinWeight * wave.sine[ray] + wave.cosWeight * wave.cosine[ray];
            slopeX += wave.x * slope;
            slopeY += wave.y * slope;
          }

          // Vector Snell refraction from this light direction onto the fixed floor plane.
          const normalZ = 1 / Math.sqrt(1 + slopeX * slopeX + slopeY * slopeY);
          const alignment = (light.z - light.x * slopeX - light.y * slopeY) * normalZ;
          const normalFactor = (-eta * alignment - Math.sqrt(1 - eta * eta * (1 - alignment * alignment))) * normalZ;
          const travel = -(CAUSTIC_POOL_DEPTH + fSample.h * heightScale) / (eta * light.z + normalFactor);
          const hitX = x + margin + (travel * (eta * light.x - slopeX * normalFactor) - light.flatX) / stepX;
          const hitY = y + margin + (travel * (eta * light.y - slopeY * normalFactor) - light.flatY) / CAUSTIC_RAY_STEP;
          const left = Math.floor(hitX);
          const bottom = Math.floor(hitY);
          if (left < 0 || left >= stride - 1 || bottom < 0 || bottom > lastRow) continue;

          const dx = hitX - left;
          const dy = hitY - bottom;
          const index = bottom * stride + left;
          hits[index] += flux * (1 - dx) * (1 - dy);
          hits[index + 1] += flux * dx * (1 - dy);
          hits[index + stride] += flux * (1 - dx) * dy;
          hits[index + stride + 1] += flux * dx * dy;
        }
      }

      // Resolve the finite light footprint and keep both projections for the floor shading.
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const i = (row + margin) * stride + col + margin;
          const near = hits[i - 1] + hits[i + 1] + hits[i - stride] + hits[i + stride];
          const focus = hits[i] * 0.84 + near * 0.04;
          pixels[(row * cols + col) * 4 + light.channel] = Math.round(255 * focus / (1 + focus));
        }
      }
    }
  }

  function releaseCaustic() {
    const old = causticGl;
    causticCanvas?.remove();
    causticCanvas = causticGl = causticPipeline = undefined;
    try { old?.getExtension("WEBGL_lose_context")?.loseContext(); } catch {}
  }

  function ensureCaustic(dark, forceCpu = false) {
    if (causticUnavailable || !isWorking) return;
    if (causticCanvas && causticGl?.isContextLost?.()) return;
    if (!causticCanvas) {
      for (const gpu of dark ? (forceCpu ? [false] : [true, false]) : [true]) {
        const canvas = document.createElement("canvas");
        const gl = canvas.getContext(gpu ? "webgl2" : "webgl", causticOptions);
        if (!gl) continue;
        let pipe;
        try {
          pipe = !dark ? createInkFluidPipeline(gl)
            : gpu ? createGpuCausticPipeline(gl, causticFragment, causticConfig) : createCausticPipeline(gl);
        } catch (error) { console.warn("Caustic pipeline unavailable.", error); }
        if (!pipe) {
          gl.getExtension("WEBGL_lose_context")?.loseContext();
          continue;
        }
        causticCanvas = canvas; causticGl = gl; causticGpu = gpu; causticPipeline = pipe;
        canvas.className = "thread-field thread-caustic";
        canvas.dataset.projection = dark ? (gpu ? "gpu" : "cpu") : "ink-fluid";
        canvas.setAttribute("aria-hidden", "true");
        canvas.style.display = "none";
        threadDepth.insertBefore(canvas, threadField);
        canvas.addEventListener("webglcontextlost", event => {
          event.preventDefault();
          if (canvas !== causticCanvas) return;
          causticPipeline = undefined;
          canvas.style.display = "none";
        }, { signal });
        canvas.addEventListener("webglcontextrestored", poke, { signal });
        break;
      }
      if (!causticCanvas) causticUnavailable = true;
    } else if (!causticPipeline && causticGl) {
      try {
        causticPipeline = !dark ? createInkFluidPipeline(causticGl) : causticGpu
          ? createGpuCausticPipeline(causticGl, causticFragment, causticConfig)
          : createCausticPipeline(causticGl);
      } catch {}
      if (!causticPipeline) {
        releaseCaustic();
        if (dark) ensureCaustic(dark, true);
        else causticUnavailable = true;
      }
    }
  }

  function hideCaustic() {
    if (causticCanvas && causticCanvas.style.display !== "none") causticCanvas.style.display = "none";
  }

  function drawCaustics(dark, dt, working) {
    if (causticDark !== dark) {
      releaseCaustic();
      causticUnavailable = false;
      causticDark = dark;
    }
    if (workEnergy <= 0.004) {
      hideCaustic();
      if (!dark && causticPipeline) causticPipeline.reset = true;
      return;
    }
    ensureCaustic(dark);

    if (!dark && causticGl && !causticGl.isContextLost?.() && causticPipeline) {
      try {
        resizeEffectCanvas(causticCanvas, causticGl, causticPipeline.viewportLimit, 1.5);
        // Ink is a transported material, not floor light: its domain is
        // the full panel, with no intermediate horizontal boundary.
        drawInkFluid(causticGl, causticPipeline, width, height, height, dt, workEnergy, working,
          hCurr, hVel, fCols, fRows, surgeActive ? surgeAge : sinceSurge,
          oceanWaveSpeed(height), SURGE_LAUNCH_DURATION, SURGE_EDGE_LAG);
        if (causticCanvas.style.display === "none") causticCanvas.style.display = "";
        return;
      } catch (error) {
        console.warn("Ink fluid unavailable.", error);
        releaseCaustic();
        causticUnavailable = true;
      }
    }

    if (dark && causticGl && !causticGl.isContextLost?.() && causticPipeline && hCurr && fCols > 1 && fRows > 1) {
      const { program, texture, res, meta, viewportLimit } = causticPipeline;
      resizeEffectCanvas(causticCanvas, causticGl, viewportLimit, 1.5);
      const fbW = causticGl.drawingBufferWidth;
      const fbH = causticGl.drawingBufferHeight;
      if (fbW > 0 && fbH > 0) {
        const panelDepth = height * CAUSTIC_REFERENCE_WIDTH / width;
        const visibleDepth = Math.min(CAUSTIC_SOFT_DEPTH + CAUSTIC_SIDE_DEPTH, panelDepth * (CAUSTIC_SOFT_FRACTION + 0.05));
        const rows = Math.ceil(visibleDepth / CAUSTIC_RAY_STEP);
        const resized = causticPipeline.map?.rows !== rows;
        if (resized) causticPipeline.map = createCausticLightMap(rows, !causticGpu);
        const map = causticPipeline.map;
        if (causticGpu) {
          try {
            projectGpuCaustic(causticGl, causticPipeline, map, hCurr, fCols, fRows, width, height, workClock);
            if (resized && causticGl.getError() !== causticGl.NO_ERROR) throw Error("GPU caustic projection failed");
          } catch (error) {
            console.warn("Falling back to CPU caustic projection.", error);
            releaseCaustic();
            ensureCaustic(dark, true);
            return drawCaustics(dark, dt, working);
          }
        } else {
          projectCausticLight(map);
        }

        const format = causticGl.RGBA;
        causticGl.useProgram(program);
        causticGl.activeTexture(causticGl.TEXTURE0);
        causticGl.bindTexture(causticGl.TEXTURE_2D, texture);
        if (!causticGpu && resized) {
          causticGl.texImage2D(causticGl.TEXTURE_2D, 0, format, map.cols, map.rows, 0,
            format, causticGl.UNSIGNED_BYTE, map.pixels);
        } else if (!causticGpu) {
          causticGl.texSubImage2D(causticGl.TEXTURE_2D, 0, 0, 0, map.cols, map.rows,
            format, causticGl.UNSIGNED_BYTE, map.pixels);
        }

        causticGl.viewport(0, 0, fbW, fbH);
        causticGl.clearColor(0, 0, 0, 0);
        causticGl.clear(causticGl.COLOR_BUFFER_BIT);
        causticGl.uniform4f(res, width, height, fbW, fbH);
        causticGl.uniform4f(meta, workEnergy, map.rows * CAUSTIC_RAY_STEP, wakeClock, dark ? 0 : 1);
        // Above this bound the original soft-depth mask is exactly zero.
        causticGl.enable(causticGl.SCISSOR_TEST);
        causticGl.scissor(0, 0, fbW, Math.min(fbH, Math.ceil(fbH * visibleDepth / panelDepth) + 1));
        causticGl.drawArrays(causticGl.TRIANGLES, 0, 3);
        causticGl.disable(causticGl.SCISSOR_TEST);
        if (causticCanvas.style.display === "none") causticCanvas.style.display = "";
        return;
      }
    }

    hideCaustic();
    if (ctx.createLinearGradient) {
      const glowDepth = Math.min(CAUSTIC_SOFT_DEPTH * width / CAUSTIC_REFERENCE_WIDTH, height * CAUSTIC_SOFT_FRACTION);
      const glowTop = height - glowDepth;
      const grad = ctx.createLinearGradient(0, glowTop, 0, height);
      const color = dark ? "16, 94, 148" : "78, 85, 89";
      const alpha = workEnergy * (dark ? 0.23 : 0.46);
      grad.addColorStop(0, `rgba(${color}, 0)`);
      grad.addColorStop(0.5, `rgba(${color}, ${(alpha * 0.43).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${color}, ${alpha.toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, glowTop, width, glowDepth);
    }
  }

  function resize() {
    fieldRect = threadDepth.getBoundingClientRect?.() || threadShell.getBoundingClientRect?.();
    width = fieldRect?.width || 0;
    height = fieldRect?.height || 0;
    if (!width || !height) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (threadField.width !== pixelWidth) threadField.width = pixelWidth;
    if (threadField.height !== pixelHeight) threadField.height = pixelHeight;
    ensureDotGrid();
    ensureFluidGrid();
    poke();
  }

  function poke() {
    if (frame || signal.aborted || covered() || document.hidden || motionPreference?.matches || !width || !height) return;
    frame = requestAnimationFrame(draw);
  }

  function stopFrame() {
    if (frame) cancelAnimationFrame(frame);
    frame = lastTime = undefined;
    pendingRipples.length = 0;
    clearEdge();
    hideCaustic();
  }

  function disturbFromElement(element, sender = "assistant", strength = 1) {
    if (covered() || motionPreference?.matches || document.hidden) return;
    pendingRipples.push({ element, sender, strength });
    if (pendingRipples.length > 4) pendingRipples.shift();
    poke();
  }

  function addRipple({ element, sender, strength }, now) {
    const target = element?.querySelector?.("p, .sticker") || element;
    const box = target?.getBoundingClientRect?.();
    const hw = box?.width ? box.width / 2 : 68;
    const hh = box?.height ? box.height / 2 : 19;
    const x = box?.width ? Math.max(20, Math.min(width - 20, box.left - fieldRect.left + hw))
      : width * (sender === "user" ? 0.72 : 0.30);
    const y = box?.height ? Math.max(20, Math.min(height - 20, box.top - fieldRect.top + hh)) : height - 130;
    const s = Math.max(0.22, Math.min(1.6, Number(strength) || 1));
    ripples.push({
      x, y,
      hw: Math.max(22, hw),
      hh: Math.max(16, hh),
      cr: Math.min(16, Math.max(10, Math.min(hw, hh) * 0.85)),
      birth: now,
      hue: sender === "user" ? "user" : "sw",
      strength: s,
      life: 0.90 + 0.50 * Math.min(1.35, s),
    });
    if (ripples.length > 4) ripples.shift();
  }

  function draw(now) {
    frame = undefined;
    if (covered() || document.hidden || motionPreference?.matches || !width || !height) {
      stopFrame();
      return;
    }
    const dt = lastTime === undefined ? 1 / 60 : Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    for (const ripple of pendingRipples) addRipple(ripple, now);
    pendingRipples.length = 0;

    const working = Boolean(isWorking?.());
    if (working && !wasWorking) {
      wakeClock = 0;
      sinceSurge = 99;
    }
    wasWorking = working;

    if (working) wakeClock += dt;

    if (working || workEnergy > 0 || fluidEnergy > 0.008 || edgeEnergy > 0.008 || maxDotState > 0.004) {
      const target = working ? 1 : 0;
      workEnergy += (target - workEnergy) * (1 - Math.exp(-dt / (working ? 0.24 : 0.34)));
      if (Math.abs(target - workEnergy) < 0.005) workEnergy = target;
      if (workEnergy > 0 || fluidEnergy > 0.008 || edgeEnergy > 0.008) {
        workClock += dt;
        stepFluid(dt, working);
      }
      if (!working && workEnergy === 0 && fluidEnergy <= 0.008 && edgeEnergy <= 0.008 && maxDotState <= 0.004) {
        resetFluid();
        workClock = wakeClock = 0;
      }
    }

    const damp = 1 - Math.exp(-dt * 12);
    smoothX += (targetX - smoothX) * damp;
    smoothY += (targetY - smoothY) * damp;
    const targetMag = pointerInside ? 1 : 0;
    magnetStrength += (targetMag - magnetStrength) * (1 - Math.exp(-dt * 9));
    const pageDamp = 1 - Math.exp(-dt * 7);
    pageShiftX += (pageAimX - pageShiftX) * pageDamp;
    pageShiftY += (pageAimY - pageShiftY) * pageDamp;

    const dark = isDark();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    for (let i = ripples.length - 1; i >= 0; i--) {
      if (now - ripples[i].birth > (ripples[i].life ?? 1.42) * 1000) ripples.splice(i, 1);
    }

    // Subtle expanding bubble-shaped contour rings
    for (const r of ripples) {
      const s = r.strength ?? 1;
      const life = r.life ?? 1.35;
      const age = (now - r.birth) / 1000;
      const expand = 4 + age * (165 + 32 * s);
      const fade = Math.max(0, 1 - age / life);
      const alpha = fade * fade * (dark ? 0.14 : 0.10) * s;
      if (alpha > 0.005) {
        const w = (r.hw + expand) * 2;
        const h = (r.hh + expand) * 2;
        traceRoundedRect(ctx, r.x - r.hw - expand, r.y - r.hh - expand, w, h, r.cr + expand * 0.55);
        ctx.strokeStyle = r.hue === "user"
          ? (dark ? `rgba(146, 178, 255, ${alpha.toFixed(3)})` : `rgba(26, 28, 26, ${alpha.toFixed(3)})`)
          : (dark ? `rgba(146, 224, 255, ${alpha.toFixed(3)})` : `rgba(31, 111, 122, ${alpha.toFixed(3)})`);
        ctx.lineWidth = 0.85 + 0.18 * s;
        ctx.stroke();
      }
    }

    const spacing = 24;
    const scrollTop = thread.scrollTop || 0;
    const scrollShift = (scrollTop * 0.22) % spacing;
    const worldRowBase = Math.floor((scrollTop * 0.22) / spacing);
    const deepSpacing = 72;
    const deepScrollShift = (scrollTop * 0.09) % deepSpacing;
    const magRadius = 128;
    const magRadius2 = magRadius * magRadius;
    const t = now * 0.001;
    const fluidActive = Math.max(workEnergy, Math.min(1, fluidEnergy * 1.1));
    const useFluid = fluidActive > 0.005 && Boolean(hCurr);
    if (pickerSurface) paintPickerSurface(dt, useFluid ? fluidActive : 0);

    // Projected light (dark) or transported pigment (light) beneath the dots.
    drawCaustics(dark, dt, working);

    if (dark) {
      // Deep abyssal sunken plane (0.09x scroll speed): quiet resting crosshairs dimly lit beneath waves
      ctx.strokeStyle = "rgba(170, 194, 232, 0.055)";
      ctx.lineWidth = 0.75;
      const deepShiftX = pageShiftX * -2.2;
      const deepShiftY = pageShiftY * -2.2;
      ctx.beginPath();
      for (let dy = -deepScrollShift + 36; dy < height + deepSpacing; dy += deepSpacing) {
        for (let dx = 36; dx < width + deepSpacing; dx += deepSpacing) {
          const cx = dx + deepShiftX;
          const cy = dy + deepShiftY;
          ctx.moveTo(cx - 2.4, cy);
          ctx.lineTo(cx + 2.4, cy);
          ctx.moveTo(cx, cy - 2.4);
          ctx.lineTo(cx, cy + 2.4);
        }
      }
      ctx.stroke();

      if (useFluid && workEnergy > 0.02) {
        for (let dy = -deepScrollShift + 36; dy < height + deepSpacing; dy += deepSpacing) {
          for (let dx = 36; dx < width + deepSpacing; dx += deepSpacing) {
            const cx = dx + deepShiftX;
            const cy = dy + deepShiftY;
            sampleFluid(cx, cy, fSample);
            if (fSample.h <= 0.08) continue;
            const subGlow = Math.min(1, (fSample.h - 0.08) * 1.1) * workEnergy;
            const subAlpha = Math.min(0.18, 0.055 + subGlow * 0.125);
            ctx.strokeStyle = `rgba(132, 212, 255, ${subAlpha.toFixed(3)})`;
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(cx - 5.5, cy);
            ctx.lineTo(cx + 5.5, cy);
            ctx.moveTo(cx, cy - 5.5);
            ctx.lineTo(cx, cy + 5.5);
            ctx.moveTo(cx + 9.5, cy - 9.5);
            ctx.lineTo(cx + 12.0, cy - 12.0);
            ctx.moveTo(cx - 9.5, cy + 9.5);
            ctx.lineTo(cx - 12.0, cy + 12.0);
            ctx.stroke();

            ctx.strokeStyle = `rgba(132, 212, 255, ${(subAlpha * 0.55).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(cx, cy, 12, -0.65, 0.85);
            ctx.stroke();
          }
        }
      }
    }

    // Far cosmic dust plane (0.04x scroll speed): deterministic sparse deep-space pinpoints
    if (dark) {
      const starStep = 96;
      const starShift = (scrollTop * 0.04) % starStep;
      const farX = pageShiftX * -3.6;
      const farY = pageShiftY * -3.6;
      for (let sy = -starShift; sy < height + starStep; sy += starStep) {
        for (let sx = 0; sx < width + starStep; sx += starStep) {
          const idx = Math.round((sx + 17) * 13 + (sy + starShift + 31) * 29);
          const jx = ((idx * 37) % 78) + 9;
          const jy = ((idx * 53) % 78) + 9;
          const sa = 0.08 + ((idx * 19) % 10) * 0.014;
          ctx.fillStyle = `rgba(196, 216, 250, ${sa.toFixed(3)})`;
          ctx.fillRect(sx + jx + farX, sy + jy + farY, 1.1, 1.1);
        }
      }
    }

    ensureDotGrid();
    const vpX = width * 0.5 + pageShiftX * width * 0.024;
    const vpY = height * 0.46 + pageShiftY * height * 0.024;
    const waveAttack = 1 - Math.exp(-20 * dt);
    const waveDecay = Math.exp(-(working ? 1.50 : 3.2) * dt);
    const springK = 108;
    const springDamp = 15.5;
    const trackSpring = working || workEnergy > 0 || fluidEnergy > 0.008 || maxDotState > 0.004;

    let pass2Count = 0;
    let nextMaxDotState = 0;

    // Pass 1: Original 4-layer recessed precision dot-matrix + subtle bioluminescent plankton wake/disturbance
    for (let r = 0, gy = -scrollShift + 12; gy < height + spacing; gy += spacing, r++) {
      const worldRow = worldRowBase + r;
      const travelGain = 1 + 0.60 * smoothstep(356, 730, height - gy);
      const waveResponse = fluidActive * travelGain;
      for (let c = 0, gx = 12; gx < width + spacing; gx += spacing, c++) {
        let staticOx = 0;
        let staticOy = 0;
        let magPull = 0;
        let rippleBoost = 0;
        let tintMix = 0;

        const breath = 0.5 + 0.5 * Math.sin(t * 0.85 + gx * 0.018 + gy * 0.014);

        if (magnetStrength > 0.01) {
          const dx = smoothX - gx;
          const dy = smoothY - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 < magRadius2) {
            const d = Math.sqrt(d2) || 0.001;
            const norm = 1 - d / magRadius;
            const pull = norm * norm * magnetStrength;
            staticOx += dx * pull * 0.11;
            staticOy += dy * pull * 0.11;
            magPull = pull;
            tintMix += pull * 0.28;
          }
        }

        for (const rip of ripples) {
          const s = rip.strength ?? 1;
          const life = rip.life ?? 1.38;
          const age = (now - rip.birth) / 1000;
          const front = 4 + age * (165 + 32 * s);
          const relX = gx - rip.x;
          const relY = gy - rip.y;
          const bx = rip.hw - rip.cr;
          const by = rip.hh - rip.cr;
          const qx = Math.abs(relX) - bx;
          const qy = Math.abs(relY) - by;
          const px = Math.max(qx, 0);
          const py = Math.max(qy, 0);
          const outDist = Math.hypot(px, py) + Math.min(Math.max(qx, qy), 0) - rip.cr;
          const delta = outDist - front;
          if (outDist > -8 && Math.abs(delta) < 62) {
            const env = Math.exp(-(delta * delta) / (2 * 22 * 22)) * Math.max(0, 1 - age / life) * s;
            const wave = Math.cos(delta * 0.115) * env;
            const push = wave * 3.1;
            let nx = 0;
            let ny = 0;
            if (px > 0 || py > 0) {
              const len = Math.hypot(px, py) || 1;
              nx = (relX >= 0 ? 1 : -1) * (px / len);
              ny = (relY >= 0 ? 1 : -1) * (py / len);
            } else if (qx > qy) {
              nx = relX >= 0 ? 1 : -1;
            } else {
              ny = relY >= 0 ? 1 : -1;
            }
            staticOx += nx * push;
            staticOy += ny * push;
            rippleBoost = Math.max(rippleBoost, env * 0.82);
            tintMix += (rip.hue === "user" ? -env : env) * 0.6;
          }
        }

        const rxNorm = (gx / (width || 1) - 0.5) * 2;
        const ryNorm = (gy / (height || 1) - 0.45) * 2;
        const radialFade = Math.max(0.46, 1 - (rxNorm * rxNorm * 0.28 + ryNorm * ryNorm * 0.24));

        const gi = r < gridRows && c < gridCols ? r * gridCols + c : -1;
        let fluidOx = 0;
        let fluidOy = 0;
        let planktonWake = 0;
        let planktonPulse = 0;
        let troughShade = 0;
        const depthGain = 0.020;

        if (trackSpring && gi >= 0) {
          const phaseOff = (gridHash(c, worldRow, 1) - 0.5) * 0.44;
          const freqScale = 0.96 + gridHash(c, worldRow, 2) * 0.08;

          let targetFluidOx = 0;
          let targetFluidOy = 0;
          let crestNow = 0;
          if (useFluid) {
            sampleFluid(gx, gy, fSample);
            const pushX = -fSample.dhdx * 25.0;
            const pushY = -fSample.dhdy * 23.0 - fSample.h * 6.8 - fSample.vel * 0.24;
            // Both themes share the same displacement response.
            // Retain the existing wave solver and springs.
            targetFluidOx = Math.max(-18, Math.min(18, pushX * waveResponse * 1.8));
            targetFluidOy = Math.max(-28, Math.min(28, pushY * waveResponse * 1.9));
            const shear = Math.hypot(fSample.dhdx, fSample.dhdy);
            const crest = Math.max(0, fSample.h) * 0.65 + shear * 1.25 + Math.abs(fSample.vel) * 0.027;
            crestNow = smoothstep(0.06, 1.12, crest * travelGain) * fluidActive;
            troughShade = smoothstep(0.06, 1.10, -fSample.h * travelGain) * fluidActive;
          }
          if (workEnergy > 0.004) {
            targetFluidOx += Math.sin(workClock * freqScale * 1.02 - gy * 0.004 + phaseOff) * 0.38 * workEnergy;
            targetFluidOy += Math.cos(workClock * freqScale * 0.90 + gx * 0.004 + phaseOff) * 0.34 * workEnergy;
          }

          const ax = (targetFluidOx - dotOx[gi]) * springK - dotVx[gi] * springDamp;
          const ay = (targetFluidOy - dotOy[gi]) * springK - dotVy[gi] * springDamp;
          dotVx[gi] += ax * dt;
          dotVy[gi] += ay * dt;
          dotOx[gi] += dotVx[gi] * dt;
          dotOy[gi] += dotVy[gi] * dt;
          if (!working && Math.abs(dotOx[gi]) < 0.02 && Math.abs(dotVx[gi]) < 0.1) { dotOx[gi] = 0; dotVx[gi] = 0; }
          if (!working && Math.abs(dotOy[gi]) < 0.02 && Math.abs(dotVy[gi]) < 0.1) { dotOy[gi] = 0; dotVy[gi] = 0; }
          fluidOx = dotOx[gi];
          fluidOy = dotOy[gi];

          const wakeDelay = (1 - Math.min(1, gy / Math.max(1, height))) * 0.50
            + Math.abs(gx / Math.max(1, width) - 0.5) * 0.20
            + gridHash(c, worldRow, 4) * 0.06;
          const wakeProgress = working ? smoothstep(wakeDelay, wakeDelay + 0.36, wakeClock) : workEnergy;
          const igniteLift = working ? Math.exp(-Math.pow((wakeClock - wakeDelay - 0.16) / 0.20, 2)) * 0.40 : 0;

          if (crestNow > dotEnergy[gi]) dotEnergy[gi] += (crestNow - dotEnergy[gi]) * waveAttack;
          else {
            dotEnergy[gi] *= waveDecay;
            if (dotEnergy[gi] < 0.002) dotEnergy[gi] = 0;
          }
          const glowEnv = dotEnergy[gi];

          const planktonTwinkle = 0.76 + 0.24 * Math.sin(
            workClock * (1.35 + gridHash(c, worldRow, 5) * 0.9) + gridHash(c, worldRow, 6) * 6.283
          );
          const sensitivity = 0.72 + 0.56 * gridHash(c, worldRow, 7);
          planktonWake = wakeProgress * workEnergy * planktonTwinkle;
          planktonPulse = Math.min(1, glowEnv * sensitivity + igniteLift * 0.65);

          const st = Math.max(Math.abs(fluidOx), Math.abs(fluidOy), glowEnv);
          if (st > nextMaxDotState) nextMaxDotState = st;
        }

        const radius = (1.42 + breath * 0.14) * (0.86 + radialFade * 0.14) + magPull * 2.75 + rippleBoost * 1.45;
        const baseAlpha = (dark ? 0.095 + breath * 0.02 : 0.08 + breath * 0.018) * radialFade;
        const restFront = Math.min(dark ? 0.34 : 0.26, baseAlpha + magPull * 0.16 + rippleBoost * 0.19);
        const recessedFront = Math.min(dark ? 0.38 : 0.60, restFront + planktonPulse * (dark ? 0.09 : 0.30));
        const activeFront = Math.min(
          dark ? 0.76 : 0.92,
          restFront + planktonWake * (dark ? 0.14 : 0.12) + planktonPulse * (dark ? 0.46 : 0.85)
        ) * (1 - (dark ? 0.23 : 0.38) * troughShade);
        const waveSize = 1 + (dark ? 0.13 : 0.65) * smoothstep(0.025, 0.72, planktonPulse);
        const dotFrontR = radius * waveSize + planktonWake * 0.16 + planktonPulse * (dark ? 0.54 : 0.82);

        const lit = Math.min(1, magPull * 0.4 + rippleBoost * 0.65);
        let baseR = dark ? 176 + lit * 30 : 26;
        let baseG = dark ? 194 + lit * 24 : 28;
        let baseB = dark ? 238 : 26;
        if (tintMix < -0.18) {
          baseR = dark ? 152 : 52;
          baseG = dark ? 180 : 54;
          baseB = dark ? 250 : 50;
        } else if (tintMix > 0.22 && dark) {
          baseR = 168 + lit * 34;
          baseG = 208 + lit * 26;
          baseB = 248;
        }
        const rgb = `${Math.round(baseR)}, ${Math.round(baseG)}, ${Math.round(baseB)}`;

        let frontRgb = rgb;
        const bioShift = Math.min(1, planktonWake * 0.35 + planktonPulse * 0.85);
        if (bioShift > 0.005) {
          const targetR = dark ? 228 : 8;
          const targetG = dark ? 250 : 24;
          const targetB = dark ? 255 : 28;
          frontRgb = `${Math.round(baseR + (targetR - baseR) * bioShift)}, ${Math.round(baseG + (targetG - baseG) * bioShift)}, ${Math.round(baseB + (targetB - baseB) * bioShift)}`;
        }

        for (let li = 0; li < DOT_LAYERS.length; li++) {
          const layer = DOT_LAYERS[li];
          const depth = 1 - layer.page;
          const persp = 1 - depth * depthGain;
          const fluidMove = layer.move * layer.move;
          const lx = vpX + (gx - vpX) * persp + staticOx * layer.move + fluidOx * fluidMove;
          const ly = vpY + (gy - vpY) * persp + depth * 1.45 + staticOy * layer.move + fluidOy * fluidMove;
          const isFront = li === DOT_LAYERS.length - 1;
          const la = (isFront ? activeFront : recessedFront) * layer.alpha;
          const lr = isFront ? dotFrontR : radius * layer.scale * waveSize;
          if (la > 0.004) {
            ctx.fillStyle = `rgba(${isFront ? frontRgb : rgb}, ${la.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(lx, ly, lr, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        if ((planktonPulse > 0.05 || planktonWake > 0.18) && pass2Count < cacheGx.length) {
          const k = pass2Count++;
          cacheGx[k] = gx + staticOx + fluidOx;
          cacheGy[k] = gy + staticOy + fluidOy;
          cachePulse[k] = planktonPulse;
          cacheWake[k] = planktonWake;
          cacheFade[k] = radialFade;
        }
      }
    }

    maxDotState = nextMaxDotState;

    // Pass 2: Delicate bioluminescent plankton micro-halo & crisp disturbed spark core (front layer only)
    if (pass2Count > 0) {
      const haloSprite = dark ? planktonHaloDark : planktonHaloLight;
      const canDrawSprites = Boolean(haloSprite && ctx.drawImage);
      ctx.globalCompositeOperation = dark ? "lighter" : "source-over";

      for (let k = 0; k < pass2Count; k++) {
        const lx = cacheGx[k];
        const ly = cacheGy[k];
        const pulse = cachePulse[k];
        const wake = cacheWake[k];
        const fade = cacheFade[k];

        const waveSize = 1 + (dark ? 0.13 : 0.65) * smoothstep(0.025, 0.72, pulse);
        const haloSize = dark ? 1 + 0.08 * smoothstep(0.025, 0.72, pulse) : waveSize;
        const haloHalf = Math.min(4.6, 2.1 + 0.85 * wake + 1.65 * pulse) * haloSize;
        const haloAlpha = Math.min(dark ? 0.48 : 0.42, (0.045 * wake + (dark ? 0.41 : 0.34) * pulse) * fade);
        if (haloAlpha > 0.01 && canDrawSprites) {
          ctx.globalAlpha = dark ? haloAlpha : haloAlpha * 1.08;
          ctx.drawImage(haloSprite, lx - haloHalf, ly - haloHalf, haloHalf * 2, haloHalf * 2);
        }

        if (pulse > 0.25) {
          const sparkAlpha = Math.min(0.65, (pulse - 0.25) * 0.85 * fade);
          if (sparkAlpha > 0.01) {
            const sparkR = (1.1 + 0.4 * Math.min(1, (pulse - 0.25) / 0.75)) * waveSize;
            ctx.globalAlpha = 1;
            ctx.fillStyle = dark ? `rgba(220, 248, 255, ${sparkAlpha.toFixed(3)})` : `rgba(10, 33, 38, ${sparkAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(lx, ly, sparkR, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }

    drawEdges(dark, t);

    const active = Math.hypot(targetX - smoothX, targetY - smoothY) > 0.25
      || pickerSurface?.lift
      || Math.abs(targetMag - magnetStrength) > 0.015
      || Math.abs(pageShiftX - pageAimX) + Math.abs(pageShiftY - pageAimY) > 0.005
      || ripples.length > 0
      || working
      || workEnergy > 0
      || fluidEnergy > 0.008
      || edgeEnergy > 0.008
      || maxDotState > 0.004;
    if (active) {
      poke();
    } else {
      lastTime = undefined;
    }
  }

  if (!motionPreference?.matches) threadDepth.dataset.field = "true";
  const ro = new ResizeObserver(resize);
  ro.observe(threadDepth);
  resize();

  window.addEventListener("pointermove", (event) => {
    if (covered() || !width || !height || document.hidden || motionPreference?.matches || event.pointerType === "touch") return;
    const vw = window.innerWidth || width || 1;
    const vh = window.innerHeight || height || 1;
    pageAimX = Math.max(-1, Math.min(1, (event.clientX / vw - 0.5) * 2));
    pageAimY = Math.max(-1, Math.min(1, (event.clientY / vh - 0.5) * 2));
    if (fieldRect?.width && fieldRect.height) {
      targetX = event.clientX - fieldRect.left;
      targetY = event.clientY - fieldRect.top;
      const inside = targetX >= 0 && targetX <= fieldRect.width && targetY >= 0 && targetY <= fieldRect.height;
      if (inside && !pointerInside) {
        smoothX = targetX;
        smoothY = targetY;
      }
      pointerInside = inside;
    }
    poke();
  }, { passive: true, signal });

  window.addEventListener("pointerleave", () => {
    pointerInside = false;
    pageAimX = 0;
    pageAimY = 0;
    poke();
  }, { signal });

  thread.addEventListener("scroll", poke, { passive: true, signal });
  onPanelReveal(poke, { signal });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopFrame();
    else poke();
  }, { signal });
  edgeCanvas?.addEventListener?.("webglcontextlost", (event) => {
    event.preventDefault();
    edgePipeline = undefined;
    edgePainted = false;
  }, { signal });
  edgeCanvas?.addEventListener?.("webglcontextrestored", poke, { signal });
  motionPreference?.addEventListener?.("change", () => {
    if (motionPreference.matches) {
      stopFrame();
      workEnergy = workClock = wakeClock = 0;
      wasWorking = false;
      resetFluid();
      delete threadDepth.dataset.field;
      ctx.clearRect(0, 0, threadField.width, threadField.height);
    } else {
      threadDepth.dataset.field = "true";
      poke();
    }
  }, { signal });

  return { disturbFromElement, poke, setPickerSurface, disconnect() {
    listeners.abort();
    ro.disconnect();
    stopFrame();
    resetFluid();
    threadField.width = threadField.height = 1;
    releaseCaustic();
  } };
}
export function attachCodexPearlRenderer(thread, messages, { panelCovered, onPanelReveal, motionPreference }) {
  if (!messages || !thread) return null;
  const contextOptions = {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
  };
  let glCanvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
  let gl = glCanvas?.getContext?.("webgl2", contextOptions);
  if (!gl) gl = glCanvas?.getContext?.("webgl", contextOptions);
  if (!gl && typeof glCanvas?.transferToImageBitmap === "function") {
    glCanvas = document.createElement("canvas");
    gl = glCanvas.getContext("webgl2", contextOptions) || glCanvas.getContext("webgl", contextOptions);
  }
  if (!gl) return null;
  const webgl2 = typeof gl.drawBuffers === "function";

  const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_size;
uniform float u_pad;
uniform vec4 u_radii;
uniform float u_seed;
uniform float u_dpr;
uniform float u_scrollY;
uniform vec2 u_select;
uniform vec3 u_tilt;
uniform vec2 u_tiltDir;
uniform float u_dark;
uniform vec2 u_camOffset;

float sdCapsule(vec2 p, vec2 b, vec4 radii) {
  float r = p.x >= 0.0
    ? (p.y < 0.0 ? radii.x : radii.y)
    : (p.y < 0.0 ? radii.w : radii.z);
  float cr = min(r, min(b.x, b.y) * 0.99);
  vec2 q = abs(p) - b + vec2(cr);
  vec2 qp = max(q, 0.0);
  // Matches CSS corner-shape: superellipse(1.12) -> exponent p = 2^1.12 = 2.1735
  float pe = 2.1735;
  float corner = pow(pow(qp.x, pe) + pow(qp.y, pe), 1.0 / pe);
  return corner + min(max(q.x, q.y), 0.0) - cr;
}

// True 3D Convex Polyhedron Slab Intersection (Kay-Kajiya half-space clipper)
// Models a real 3D laser-chamfered crystal moonstone slab with beveled walls & 40-deg carved bottom pavilion facets.
void clipPlane(vec3 ro, vec3 rd, vec3 n, float d, inout float tMin, inout float tMax, inout vec3 nMin, inout vec3 nMax) {
  float denom = dot(rd, n);
  float numer = d - dot(ro, n);
  if (abs(denom) < 1e-5) {
    if (numer < 0.0) { tMin = 1e9; tMax = -1e9; }
    return;
  }
  float t = numer / denom;
  if (denom < 0.0) {
    if (t > tMin) { tMin = t; nMin = n; }
  } else {
    if (t < tMax) { tMax = t; nMax = n; }
  }
}

void clipWallWithBevel(
  vec3 ro, vec3 rd, vec2 dir, float dist, float bw,
  inout float tMin, inout float tMax, inout vec3 nMin, inout vec3 nMax
) {
  float invSq2 = 0.70710678;
  clipPlane(ro, rd, vec3(dir, 0.0), dist, tMin, tMax, nMin, nMax);
  clipPlane(ro, rd, vec3(dir * invSq2, invSq2), (dist - bw) * invSq2, tMin, tMax, nMin, nMax);
}

float sdSciFiTablet(vec2 p, vec2 halfSize) {
  float minHalf = min(halfSize.x, halfSize.y);
  vec2 d45 = vec2(0.70710678, 0.70710678);
  float dist45 = (halfSize.x + halfSize.y) * 0.70710678;
  float chBR = clamp(minHalf * 0.65, 13.0, 16.0) * 0.70710678;
  float chTL = clamp(minHalf * 0.24,  5.0,  6.5) * 0.70710678;
  float chCorner = 2.2 * 0.70710678;
  vec2 qBox = abs(p) - halfSize;
  float dBox = length(max(qBox, 0.0)) + min(max(qBox.x, qBox.y), 0.0);
  float dCutBR =  p.x * d45.x + p.y * d45.y - (dist45 - chBR);
  float dCutTL = -p.x * d45.x - p.y * d45.y - (dist45 - chTL);
  float dCutTR =  p.x * d45.x - p.y * d45.y - (dist45 - chCorner);
  float dCutBL = -p.x * d45.x + p.y * d45.y - (dist45 - chCorner);
  return max(dBox, max(max(dCutBR, dCutTL), max(dCutTR, dCutBL)));
}

void intersectCrystal3D(
  vec3 ro, vec3 rd, vec2 halfSize, float depth,
  out float tEnter, out float tExit, out vec3 nEnter, out vec3 nExit
) {
  float bx = halfSize.x;
  float by = halfSize.y;
  float minHalf = min(bx, by);
  // Asymmetric luxury sci-fi crystal tablet: bold 45-deg BR signature, crisp 45-deg TL protecting text, razor TR/BL corners
  vec2 d45 = vec2(0.70710678, 0.70710678);
  float dist45 = (bx + by) * 0.70710678;
  float chBR = clamp(minHalf * 0.65, 13.0, 16.0) * 0.70710678;
  float chTL = clamp(minHalf * 0.24,  5.0,  6.5) * 0.70710678;
  float chCorner = 2.2 * 0.70710678;
  float bw = 0.95;
  float pavH = 2.6;

  tEnter = -1e9;
  tExit  =  1e9;
  nEnter = vec3(0.0, 0.0, 1.0);
  nExit  = vec3(0.0, 0.0, -1.0);

  // 1-2) Flush polished crystal front table (z = 0.0) & recessed back plane (z = -depth)
  clipPlane(ro, rd, vec3(0.0, 0.0,  1.0), 0.0,   tEnter, tExit, nEnter, nExit);
  clipPlane(ro, rd, vec3(0.0, 0.0, -1.0), depth, tEnter, tExit, nEnter, nExit);

  // 3-10) Strictly vertical laser-cut prism walls + delicate 45-deg diamond crown bevels
  clipWallWithBevel(ro, rd, vec2(-1.0,  0.0), bx, bw, tEnter, tExit, nEnter, nExit);
  clipWallWithBevel(ro, rd, vec2( 1.0,  0.0), bx, bw, tEnter, tExit, nEnter, nExit);
  clipWallWithBevel(ro, rd, vec2( 0.0, -1.0), by, bw, tEnter, tExit, nEnter, nExit);
  clipWallWithBevel(ro, rd, vec2( 0.0,  1.0), by, bw, tEnter, tExit, nEnter, nExit);

  clipWallWithBevel(ro, rd, vec2( d45.x,  d45.y), dist45 - chBR,     bw, tEnter, tExit, nEnter, nExit);
  clipWallWithBevel(ro, rd, vec2(-d45.x, -d45.y), dist45 - chTL,     bw, tEnter, tExit, nEnter, nExit);
  clipWallWithBevel(ro, rd, vec2( d45.x, -d45.y), dist45 - chCorner, bw, tEnter, tExit, nEnter, nExit);
  clipWallWithBevel(ro, rd, vec2(-d45.x,  d45.y), dist45 - chCorner, bw, tEnter, tExit, nEnter, nExit);

  // 11-13) Carved underside pavilion facets (bottom, right & BR cut refract moonstone fire upward)
  float backKeep = (depth - pavH) * 0.80;
  clipPlane(ro, rd, vec3(0.0, 0.60, -0.80), by * 0.60 + backKeep, tEnter, tExit, nEnter, nExit);
  clipPlane(ro, rd, vec3(0.60, 0.0, -0.80), bx * 0.60 + backKeep, tEnter, tExit, nEnter, nExit);
  clipPlane(ro, rd, vec3(d45.x * 0.60, d45.y * 0.60, -0.80), (dist45 - chBR) * 0.60 + backKeep, tEnter, tExit, nEnter, nExit);
}

mat3 rotXY(float rx, float ry) {
  float cx = cos(rx), sx = sin(rx);
  float cy = cos(ry), sy = sin(ry);
  mat3 mx = mat3(1.0, 0.0, 0.0,  0.0, cx, -sx,  0.0, sx, cx);
  mat3 my = mat3(cy, 0.0, sy,    0.0, 1.0, 0.0, -sy, 0.0, cy);
  return my * mx;
}

vec2 gradSDF(vec2 p, vec2 b, vec4 radii) {
  float e = 0.55;
  float dx = sdCapsule(p + vec2(e, 0.0), b, radii) - sdCapsule(p - vec2(e, 0.0), b, radii);
  float dy = sdCapsule(p + vec2(0.0, e), b, radii) - sdCapsule(p - vec2(0.0, e), b, radii);
  vec2 g = vec2(dx, dy);
  float len = length(g);
  return len > 1e-4 ? g / len : vec2(0.0, 1.0);
}

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

// Organic domain-warped nacre platelet thickness field (breaks concentric edge rings)
float nacreField(vec2 uv) {
  vec2 warp = vec2(
    vnoise(uv * 1.35 + vec2(1.7, 9.2)),
    vnoise(uv * 1.35 + vec2(8.3, 2.8))
  );
  float n1 = vnoise(uv * 1.55 + warp * 0.72);
  float n2 = vnoise(uv * 3.10 - warp * 0.45 + 4.1);
  return n1 * 0.68 + n2 * 0.32;
}

// Akoya milk-pearl: the original moving interference field, with reduced daylight chroma and absorption.
vec3 evalNacreFilm(float cosTheta1, float thicknessNm) {
  float filmIOR = 1.53;
  float sinT2 = max(0.0, (1.0 - cosTheta1 * cosTheta1) / (filmIOR * filmIOR));
  float cosT2 = sqrt(max(0.01, 1.0 - sinT2));
  float opd = 2.0 * filmIOR * thicknessNm * cosT2;

  vec3 lambda = vec3(618.0, 540.0, 456.0);
  vec3 phi = 6.2831853 * (opd / lambda) + 3.1415926;
  vec3 spec = 0.56 + 0.34 * cos(phi) + 0.10 * cos(phi * 2.0);
  spec.g = mix(spec.g, spec.r * 0.52 + spec.b * 0.48, 0.26);
  float luma = dot(spec, vec3(0.299, 0.587, 0.114));
  vec3 pastel = mix(vec3(luma), spec, 0.56);
  return clamp(mix(vec3(0.965, 0.952, 0.935), pastel * 1.10, 0.40), 0.0, 1.0);
}

// Preserve interference luminance and other pearly tones while reducing
// the broad violet cast of the resting daylight material.
vec3 quietNacre(vec3 film, float activity) {
  float luminance = dot(film, vec3(0.299, 0.587, 0.114));
  float violet = smoothstep(0.0, 0.055, film.b - film.g)
    * smoothstep(-0.025, 0.055, film.r - film.g);
  float settleChroma = mix(0.72, 0.18, violet);
  vec3 milk = vec3(luminance) + vec3(0.012, 0.003, -0.018);
  return mix(milk, film, mix(settleChroma, 1.0, activity));
}

// Authentic translucent rainbow moonstone optical palette:
// Luminous moon-blue, glacier-aqua & silver-pearl white mist with a delicate warm peach-gold & pale periwinkle flash
vec3 evalMoonstoneHue(float t) {
  t = fract(t);
  vec3 cBlue  = vec3(0.22, 0.74, 1.00);
  vec3 cAqua  = vec3(0.24, 0.98, 0.94);
  vec3 cMoon  = vec3(0.95, 0.98, 1.00);
  vec3 cPeach = vec3(1.00, 0.78, 0.68);
  vec3 cIris  = vec3(0.68, 0.62, 1.00);
  if (t < 0.28) return mix(cBlue,  cAqua,  smoothstep(0.00, 0.28, t));
  if (t < 0.50) return mix(cAqua,  cMoon,  smoothstep(0.28, 0.50, t));
  if (t < 0.68) return mix(cMoon,  cPeach, smoothstep(0.50, 0.68, t));
  if (t < 0.84) return mix(cPeach, cIris,  smoothstep(0.68, 0.84, t));
  return mix(cIris, cBlue, smoothstep(0.84, 1.00, t));
}

/* The selected material is invariant as its edge light rotates. Store the
   exact pre-selection optical values; the cheap resolve uses the same
   selection equations as the ordinary single-pass shader. */
void finishDarkPearl(vec2 p, float dApprox, float dropSh, vec3 finalCol,
    float bodyAlpha, vec3 reflLight, float coverage) {
#ifdef PEARL_MATERIAL_PASS
  gl_FragColor = vec4(finalCol, bodyAlpha);
  pearlAux = vec4(reflLight, coverage);
#else
  float selAmt = u_select.x;
    float selOuter = 0.0;
    vec3 selCol = vec3(0.0);
    float selPeak = 0.0;
    if (selAmt > 0.001) {
      float ang = atan(p.y, p.x) - u_select.y;
      float twin = 0.5 + 0.5 * cos(2.0 * ang);
      float sideMix = 0.5 + 0.5 * sin(ang);
      vec3 selDeep = mix(vec3(0.28, 0.62, 1.0), vec3(0.48, 0.52, 1.0), sideMix);
      vec3 selMid  = mix(vec3(0.56, 0.84, 1.0), vec3(0.76, 0.82, 1.0), sideMix);
      selPeak = pow(max(twin, 1e-4), 1.8);
      selCol = mix(selDeep, mix(selMid, vec3(0.96, 0.99, 1.0), selPeak * 0.78), 0.35 + 0.65 * twin);
      float haloFalloff = exp(-max(0.0, dApprox) * 0.25) * (0.42 + 0.40 * twin);
      float oe = max(0.0, dApprox - 0.15) / 1.15;
      float outerEdgeLine = exp(-oe * oe) * (0.52 + 0.44 * selPeak);
      selOuter = clamp((haloFalloff * 0.62 + outerEdgeLine * 0.72) * selAmt, 0.0, 0.95);
    }

    if (coverage < 0.01) {
      gl_FragColor = vec4(selCol * selOuter, selOuter + dropSh * (1.0 - selOuter));
      return;
    }

    if (selAmt > 0.001) {
      float selStroke = smoothstep(-2.2, -0.8, dApprox) * (1.0 - smoothstep(0.05, 0.85, dApprox));
      float selInnerBounce = exp(-max(0.0, -dApprox) / 6.0)
        * smoothstep(-12.0, -4.0, dApprox) * (0.18 + 0.18 * selPeak);
      vec3 selEdgeTone = mix(vec3(0.42, 0.76, 1.0), selCol, 0.55 + 0.45 * selPeak);
      finalCol = mix(finalCol, selEdgeTone, selInnerBounce * selAmt);
      finalCol = mix(finalCol, selEdgeTone, selStroke * (0.88 + 0.12 * selPeak) * selAmt);
      bodyAlpha = max(bodyAlpha, clamp((selStroke * 0.96 + selInnerBounce * 0.45) * selAmt, 0.0, 0.98));
    }

    vec3 bodyPremul = min(finalCol * bodyAlpha + reflLight, vec3(1.0));
    float outAlpha = clamp(bodyAlpha + dot(reflLight, vec3(0.26, 0.26, 0.26)), 0.14, 0.90);
    vec3 fgPremul = bodyPremul * coverage;
    float fgAlpha = outAlpha * coverage;
    // Selection light covers only the part of the pixel outside the glass silhouette.
    float haloAlpha = selOuter * (1.0 - coverage);
    float alpha = fgAlpha + haloAlpha;
    gl_FragColor = vec4(fgPremul + selCol * haloAlpha, alpha + dropSh * (1.0 - alpha));
#endif
}

void finishLightPearl(vec2 p, float d, vec3 finalCol, float insideAA,
    vec3 bloomPremul, float outerBloom) {
#ifdef PEARL_MATERIAL_PASS
  gl_FragColor = vec4(finalCol, insideAA);
  pearlAux = vec4(bloomPremul, outerBloom);
#else
  float selAmt = u_select.x;
  float selOuter = 0.0;
  vec3 selCol = vec3(0.0);
  float selPeak = 0.0;
  if (selAmt > 0.001) {
    float ang = atan(p.y, p.x) - u_select.y;
    float twin = 0.5 + 0.5 * cos(2.0 * ang);
    float sideMix = 0.5 + 0.5 * sin(ang);
    vec3 selDeep = mix(vec3(0.28, 0.62, 1.0), vec3(0.48, 0.52, 1.0), sideMix);
    vec3 selMid  = mix(vec3(0.56, 0.84, 1.0), vec3(0.76, 0.82, 1.0), sideMix);
    selPeak = pow(twin, 1.8);
    selCol = mix(selDeep, mix(selMid, vec3(0.96, 0.99, 1.0), selPeak * 0.78), 0.35 + 0.65 * twin);
    float haloFalloff = exp(-max(0.0, d) * 0.25) * (0.42 + 0.40 * twin);
    float oe = max(0.0, d - 0.15) / 1.15;
    float outerEdgeLine = exp(-oe * oe) * (0.52 + 0.44 * selPeak);
    selOuter = clamp((haloFalloff * 0.62 + outerEdgeLine * 0.72) * selAmt, 0.0, 0.95);
  }

  vec3 extPremul = bloomPremul + selCol * selOuter * (1.0 - outerBloom * 0.35);
  float extAlpha = clamp(outerBloom + selOuter - outerBloom * selOuter, 0.0, 1.0);

  if (d > 1.0) {
    gl_FragColor = vec4(extPremul, extAlpha);
    return;
  }

  if (selAmt > 0.001) {
    // Crisp luminous selection contour hugging the capsule perimeter + soft inward sapphire bounce
    float selStroke = smoothstep(-2.4, -0.85, d) * (1.0 - smoothstep(0.05, 0.85, d));
    float selInnerBounce = exp(-max(0.0, -d) / 6.0) * (0.14 + 0.14 * selPeak);
    vec3 selEdgeTone = mix(vec3(0.24, 0.58, 1.0), selCol, 0.55 + 0.45 * selPeak);
    finalCol = mix(finalCol, selEdgeTone, selInnerBounce * selAmt);
    finalCol = mix(finalCol, selEdgeTone, selStroke * (0.86 + 0.14 * selPeak) * selAmt);
  }

  vec3 premul = finalCol * insideAA + extPremul * (1.0 - insideAA);
  float alpha = insideAA + extAlpha * (1.0 - insideAA);
  gl_FragColor = vec4(premul, alpha);
#endif
}

#ifdef PEARL_COMPOSITE_PASS
uniform highp sampler2D u_pearlBase;
uniform highp sampler2D u_pearlAux;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 base = texelFetch(u_pearlBase, pixel, 0);
  vec4 aux = texelFetch(u_pearlAux, pixel, 0);
  vec2 totalSize = u_size + vec2(u_pad * 2.0);
  vec2 p = vec2(gl_FragCoord.x / u_dpr, totalSize.y - gl_FragCoord.y / u_dpr) - totalSize * 0.5;
  vec2 halfSize = u_size * 0.5;
  if (u_dark > 0.5) {
    float dFront = sdSciFiTablet(p, halfSize);
    float dShadow = sdSciFiTablet(p - vec2(0.0, 4.0), halfSize);
    float dropSh = exp(-max(0.0, dShadow) * 0.34) * smoothstep(9.5, 0.0, dShadow)
      * smoothstep(-0.6, 0.9, dFront) * 0.40;
    finishDarkPearl(p, dFront, dropSh, base.rgb, base.a, aux.rgb, aux.a);
  } else {
    finishLightPearl(p, sdCapsule(p, halfSize, u_radii), base.rgb, base.a, aux.rgb, aux.a);
  }
}
#else

void main() {
  vec2 totalSize = u_size + vec2(u_pad * 2.0);
  vec2 fragCss = vec2(gl_FragCoord.x / u_dpr, totalSize.y - gl_FragCoord.y / u_dpr);
  vec2 p = fragCss - totalSize * 0.5;
  vec2 halfSize = u_size * 0.5;

  bool darkMode = u_dark > 0.5;
  vec2 motionAngle = vec2(-u_tilt.y * 5.2, u_tilt.x * 5.2 + u_scrollY * 0.58);
  vec2 pNorm = p / max(halfSize, vec2(1.0));
  float selAmt = u_select.x;
  float press = u_tilt.z;

  if (darkMode) {
    // ── Dark Theme: Translucent Watery White-Mist Rainbow Moonstone Crystal (Calm 1.5% Dot-Matrix Perspective) ──
    float depth = 6.5;
    float camZ = 540.0;
    vec2 rawCam = u_camOffset + vec2(-sin(u_tilt.y) * 620.0, sin(u_tilt.x) * 620.0);
    vec2 maxCam = halfSize + vec2(320.0, 320.0);
    vec2 camXY = clamp(rawCam, -maxCam, maxCam);
    vec3 ro = vec3(camXY.x, camXY.y, camZ);
    vec3 rd = normalize(vec3(p.x - camXY.x, p.y - camXY.y, -camZ));

    float tIn, tOut;
    vec3 nIn, nOut;
    intersectCrystal3D(ro, rd, halfSize, depth, tIn, tOut, nIn, nOut);
    bool hit = tOut > tIn && tOut > 0.0;

    float coverage = hit ? 0.25 : 0.0;
    vec2 aaOff[3];
    aaOff[0] = vec2( 0.45, -0.35);
    aaOff[1] = vec2(-0.45,  0.35);
    aaOff[2] = vec2( 0.35,  0.45);
    for (int k = 0; k < 3; k++) {
      vec3 rdA = normalize(vec3((p.x + aaOff[k].x) - camXY.x, (p.y + aaOff[k].y) - camXY.y, -camZ));
      float tA0, tA1;
      vec3 nA0, nA1;
      intersectCrystal3D(ro, rdA, halfSize, depth, tA0, tA1, nA0, nA1);
      if (tA1 > tA0 && tA1 > 0.0) {
        coverage += 0.25;
        if (!hit) { tIn = tA0; tOut = tA1; nIn = nA0; nOut = nA1; hit = true; }
      }
    }

    // Exact 45-deg sci-fi tablet SDF reused for selection halo & soft grounded drop shadow
    float dFront = sdSciFiTablet(p, halfSize);
    float dApprox = dFront;
    float dShadow = sdSciFiTablet(p - vec2(0.0, 4.0), halfSize);
    float dropSh = exp(-max(0.0, dShadow) * 0.34) * smoothstep(9.5, 0.0, dShadow) * smoothstep(-0.6, 0.9, dFront) * 0.40;

    if (coverage < 0.01) {
      finishDarkPearl(p, dApprox, dropSh, vec3(0.0), 0.0, vec3(0.0), 0.0);
      return;
    }

    // ── Exact 3D Physical Entry & Internal Refraction ──
    vec3 pIn = ro + rd * max(tIn, 0.0);
    mat3 worldToStone = rotXY(u_tilt.x * 3.8, u_tilt.y * 3.8);
    vec3 V_opt  = normalize(worldToStone * (-rd));
    vec3 L_key  = normalize(worldToStone * normalize(vec3( 0.54, -0.58, 0.61)));
    vec3 L_cool = normalize(worldToStone * normalize(vec3(-0.56,  0.52, 0.64)));

    float NdotV = clamp(dot(nIn, V_opt), 0.0, 1.0);
    float fresnel = 0.044 + 0.956 * pow(max(1.0 - NdotV, 1e-4), 3.6);

    vec3 rayIn = refract(-V_opt, nIn, 1.0 / 1.535);
    float ti0, ti1;
    vec3 ni0, ni1;
    intersectCrystal3D(pIn + rayIn * 0.08, rayIn, halfSize, depth, ti0, ti1, ni0, ni1);
    float pathLen = clamp(ti1, 1.0, 46.0);
    vec3 pExit = pIn + rayIn * pathLen;
    vec3 nBack = ni1;

    // Classify 3D crystal zones & depth across side wall
    bool isFrontTable = nIn.z > 0.96;
    bool isCrownBevel = nIn.z > 0.35 && nIn.z <= 0.96;
    bool isSideWall   = nIn.z <= 0.35;
    bool hitInnerWall = abs(nBack.z) < 0.35;
    bool hitPavilion  = nBack.z <= -0.35 && nBack.z > -0.95;

    float zFrac = clamp(-pIn.z / depth, 0.0, 1.0);
    float frontRidge = exp(-zFrac * 8.5);
    float backCaustic = exp(-(1.0 - zFrac) * 6.5);
    float wallInterior = sin(zFrac * 3.1415926);

    // ── 1) High-Clarity Crystal Glass Base & Single Silky Moonstone Adularescence Veil ──
    float mistSilk = vnoise((pIn.xy * 0.5 + pExit.xy * 0.5) / 260.0 + vec2(u_seed * 0.9, u_seed * 0.5));
    float volumeDensity = 1.0 - exp(-pathLen * 0.055);
    float litGrad = smoothstep(-0.75, 0.95, dot(pNorm, vec2(0.55, -0.62)));

    float ndlKey  = clamp(dot(nIn, L_key), 0.0, 1.0);
    float ndlCool = clamp(dot(nIn, L_cool), 0.0, 1.0);
    vec3 H_key  = normalize(L_key + V_opt);
    vec3 H_cool = normalize(L_cool + V_opt);
    float ndhKey  = max(dot(nIn, H_key), 1e-4);
    float ndhCool = max(dot(nIn, H_cool), 1e-4);

    float bandCoord = dot(pNorm, vec2(0.72, -0.54)) - 0.10
      + u_tilt.y * 2.4 - u_tilt.x * 2.2
      + u_scrollY * 0.38 + dot(u_camOffset, vec2(0.0008, -0.0007));
    float adulVeil = exp(-bandCoord * bandCoord * 1.45) * (0.86 + 0.14 * mistSilk);
    float bodyCloudMask = clamp(adulVeil * (0.62 + 0.38 * pow(ndhKey, 1.5)), 0.0, 1.0);

    float interact = smoothstep(0.02, 0.62, length(u_tilt.xy) * 14.0 + press * 0.95);

    // Pure crystal-clear glass tint across rest & interaction (zero grey gradient smear, zero opaque box)
    vec3 clearGlass = mix(vec3(0.09, 0.13, 0.19), vec3(0.12, 0.20, 0.34), interact);
    vec3 col = clearGlass;

    float bevelLitGate = smoothstep(0.24, 0.84, ndlKey);
    float wallLitGate  = smoothstep(0.18, 0.80, ndlKey);

    // ── 2) Steady Thick-Glass Refraction at Rest; Smooth Hue Awakening on Interaction ──
    vec3 R_back = reflect(rayIn, -nBack);
    float backAlignKey  = max(dot(R_back, L_key), 1e-4);
    float backAlignCool = max(dot(R_back, L_cool), 1e-4);

    float cosStruct = clamp(dot(nIn, H_key) * 0.50 + dot(-rayIn, -nBack) * 0.50, 0.0, 1.0);
    float tiltPhaseShift = (u_tilt.y * 5.2 - u_tilt.x * 4.8) + u_scrollY * 0.42 + u_seed * 0.13 + dot(u_camOffset, vec2(0.0014, -0.0012));
    float facetOffset = isSideWall
      ? (dot(nIn.xy, vec2(0.52, -0.44)) + zFrac * 0.42)
      : (isCrownBevel ? (dot(nIn.xy, vec2(0.48, -0.46)) + 0.16) : (hitInnerWall ? 0.26 : (hitPavilion ? 0.38 : 0.0)));
    float structPhase = 0.06 + (1.0 - cosStruct) * 0.92 + dot(pNorm, vec2(0.16, -0.12)) + facetOffset + tiltPhaseShift;

    vec3 pureMoon  = vec3(0.90, 0.95, 1.00);
    vec3 rawMain   = evalMoonstoneHue(structPhase);
    vec3 rawDisp   = vec3(
      evalMoonstoneHue(structPhase - 0.055).r,
      rawMain.g,
      evalMoonstoneHue(structPhase + 0.055).b
    );
    vec3 sheenMain = mix(pureMoon, rawMain, interact);
    vec3 sheenDisp = mix(pureMoon, rawDisp, interact);
    vec3 depthDisp = mix(vec3(0.80, 0.88, 0.96), evalMoonstoneHue(structPhase + zFrac * 0.36), interact);
    vec3 innerTint = mix(vec3(0.74, 0.84, 0.96), sheenDisp, 0.10 + 0.78 * interact);

    // Internal refraction from receding inner wall & carved underside pavilion
    float pavilionLobe = (pow(backAlignKey, 3.4) * 0.78 + pow(backAlignCool, 3.2) * 0.56) * (hitPavilion ? 1.30 : 0.18);
    float innerWallLobe = (isFrontTable && hitInnerWall)
      ? (0.46 + 0.50 * pow(backAlignKey, 2.6) + 0.28 * clamp(dot(nBack, L_key), 0.0, 1.0))
      : 0.0;

    vec2 lightDir2D = normalize(vec2(0.74 - u_tilt.y * 3.5, -0.56 + u_tilt.x * 3.5));
    float edgeSpot = smoothstep(-0.35, 0.95, dot(pNorm, lightDir2D));

    if (isFrontTable) {
      float innerBounce = clamp((pavilionLobe * 0.26 + innerWallLobe * 0.32) * (0.72 + 0.28 * interact), 0.0, 0.50);
      col = mix(col, innerTint, innerBounce);
      float edgeInner = exp(-max(0.0, -dFront) / 1.3) * (0.20 + 0.80 * edgeSpot);
      col = mix(col, mix(vec3(0.82, 0.90, 0.98), sheenDisp, interact * 0.75), edgeInner * 0.36);
      vec3 veilTone = mix(sheenMain, vec3(0.92, 0.97, 1.00), 0.24);
      col = mix(col, veilTone, clamp(bodyCloudMask * 0.56 * interact, 0.0, 0.56));
    } else if (isCrownBevel) {
      vec3 bevelShadow = vec3(0.08, 0.12, 0.19);
      vec3 bevelLit    = mix(vec3(0.72, 0.82, 0.94), mix(sheenDisp, vec3(0.92, 0.97, 1.00), 0.45), interact);
      col = mix(bevelShadow, bevelLit, clamp(bevelLitGate * (0.30 + 0.70 * edgeSpot) + ndlCool * 0.08, 0.0, 1.0));
    } else {
      // Transparent thick crystal side wall: double-edge glass refraction at rest; chromatic dispersion on interact
      vec3 wallShadowBase     = vec3(0.06, 0.10, 0.16);
      vec3 wallLitBase        = mix(vec3(0.20, 0.28, 0.40), vec3(0.18, 0.42, 0.68), interact);
      vec3 wallTint           = mix(vec3(0.74, 0.84, 0.96), depthDisp, interact);
      vec3 wallShadowInterior = mix(wallShadowBase, wallTint, 0.18 * wallInterior + 0.44 * backCaustic);
      vec3 wallLitInterior    = mix(mix(wallLitBase, wallTint, 0.44 + 0.30 * interact), vec3(0.88, 0.95, 1.00), frontRidge * 0.26 * edgeSpot + backCaustic * 0.26);
      col = mix(wallShadowInterior, wallLitInterior, clamp(wallLitGate * (0.35 + 0.65 * edgeSpot) + ndlCool * 0.10, 0.0, 1.0));
    }

    // ── 3) Steady Physical Crystal Reflection & Caustic Highlights (Zero Brightness Flash) ──
    vec3 reflLight = vec3(0.0);
    if (isCrownBevel) {
      float bevelSpec = bevelLitGate * (0.04 + 0.34 * edgeSpot) * pow(ndhKey, 15.0);
      reflLight = mix(vec3(0.90, 0.95, 1.00), sheenDisp, interact) * bevelSpec;
    } else if (isSideWall) {
      float litEdgeSpike = wallLitGate * frontRidge * (0.06 + 0.28 * edgeSpot) * pow(ndhKey, 12.0);
      float litBackGlint = (0.05 + 0.14 * wallLitGate * edgeSpot) * backCaustic * (0.45 + 0.55 * fresnel);
      float wallSheet    = wallLitGate * wallInterior * edgeSpot * pow(ndhKey, 12.0) * 0.10;
      vec3 wallSpecTint  = mix(vec3(0.82, 0.91, 1.00), depthDisp, interact);
      reflLight = mix(vec3(0.90, 0.96, 1.00), sheenDisp, interact) * litEdgeSpike
        + wallSpecTint * litBackGlint
        + vec3(0.86, 0.94, 1.00) * wallSheet;
    } else {
      float frontSpec   = pow(ndhKey, 24.0) * (0.03 + 0.05 * litGrad * interact);
      float rimInner    = exp(-max(0.0, -dFront) / 1.35) * (0.03 + 0.09 * edgeSpot);
      float mistBloom   = bodyCloudMask * 0.10 * interact;
      float bounceBloom = (pavilionLobe * 0.06 + innerWallLobe * 0.07) * (0.75 + 0.55 * interact);
      reflLight = min(
        vec3(0.92, 0.97, 1.00) * (frontSpec + rimInner)
          + sheenMain * mistBloom
          + innerTint * bounceBloom,
        vec3(0.22)
      );
    }

    vec3 finalCol = min(col, vec3(0.99));

    // Steady clear-glass translucency across rest & interaction (no opacity flash)
    float bodyAlpha;
    if (isFrontTable) {
      bodyAlpha = clamp(
        0.14 + volumeDensity * 0.04
        + (hitInnerWall ? 0.05 : 0.0)
        + (hitPavilion ? 0.05 : 0.0)
        + fresnel * 0.04
        + bodyCloudMask * 0.04 * interact,
        0.14,
        0.28
      );
    } else if (isCrownBevel) {
      bodyAlpha = clamp(0.22 + bevelLitGate * (0.08 + 0.14 * edgeSpot) + fresnel * 0.06, 0.22, 0.44);
    } else {
      bodyAlpha = clamp(0.20 + 0.12 * wallLitGate * (0.4 + 0.6 * edgeSpot) + 0.08 * frontRidge + 0.08 * backCaustic + fresnel * 0.05, 0.20, 0.42);
    }

    finishDarkPearl(p, dApprox, dropSh, finalCol, bodyAlpha, reflLight, coverage);
    return;
  }

  // ── Light Theme: Akoya milk-pearl capsule (daylight colour and rim tuning) ──
  float d = sdCapsule(p, halfSize, u_radii);
  vec2 outN = gradSDF(p, halfSize, u_radii);

  float tiltMag = length(u_tiltDir);
  vec2 tiltAxis = tiltMag > 0.001 ? u_tiltDir / tiltMag : vec2(0.707, -0.707);
  float depth = clamp(tiltMag * 0.96 + press * 0.48, 0.0, 1.35);

  float edgeAlign = dot(outN, tiltAxis);
  float cornerFactor = clamp(2.0 * abs(outN.x * outN.y), 0.0, 1.0);

  // The faint exterior scatter is the tail of the pearl's internal rim
  // response, rather than a second bright outline around the capsule.
  float rimIncidence = smoothstep(-0.38, 0.98, edgeAlign);
  float rimDrive = pow(clamp(depth, 0.0, 1.25), 0.64);
  float outerCorner = 1.0 + 0.18 * cornerFactor * smoothstep(0.42, 0.98, edgeAlign);
  float outerBloom = exp(-max(0.0, d) * 0.85) * rimIncidence * outerCorner * rimDrive * 0.15;
  vec3 bloomCol = mix(vec3(0.93, 0.955, 0.985), vec3(1.0, 0.985, 0.955), smoothstep(0.35, 0.95, edgeAlign));

  if (d > 1.0) {
    finishLightPearl(p, d, vec3(0.0), 0.0, bloomCol * outerBloom, outerBloom);
    return;
  }

  float insideAA = 1.0 - smoothstep(-0.75, 0.45, d);
  float bevel = min(min(halfSize.x, halfSize.y), 22.0);
  float u = clamp(-d / bevel, 0.0, 1.0);
  float edgeRoll = pow(1.0 - u, 2.0);
  vec2 hullSlope = vec2(pNorm.x * 0.24, pNorm.y * 0.30) + outN * (edgeRoll * 0.58);

  // Fine matte-satin bead-blasted ceramic frost (non-oily)
  float frost1 = vnoise(fragCss * 1.15) - 0.5;
  float frost2 = vnoise(fragCss * 2.55 + vec2(17.3, 9.1)) - 0.5;
  float satinSilk = vnoise(vec2(fragCss.x * 0.35 + fragCss.y * 0.14, fragCss.y * 1.90)) - 0.5;
  float microGrain = frost1 * 0.55 + frost2 * 0.32 + satinSilk * 0.13;

  vec2 nXY = hullSlope + vec2(microGrain * 0.036, (frost2 - frost1) * 0.030);
  float nZ = sqrt(max(0.10, 1.0 - min(0.90, dot(nXY, nXY))));
  vec3 N = normalize(vec3(nXY, nZ));

  // Combine pointer 3D tilt + vertical scroll viewport parallax so structural color glides naturally with motion
  vec3 V = normalize(vec3(motionAngle.x, motionAngle.y, 1.0));
  float NdotV = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(1.0 - NdotV, 2.3);

  vec2 nacreUV = p / 90.0 + vec2(u_seed * 1.7, u_seed * 0.9);
  float nField = nacreField(nacreUV);
  float diagFlow = 0.5 + 0.5 * sin(dot(pNorm, vec2(1.45, -1.05)) + nField * 2.6 + u_seed + motionAngle.x * 1.25 - motionAngle.y * 1.15);

  // Dynamic optical path shift driven by motion (tilt, press, and scroll parallax)
  float filmShift = dot(N.xy, motionAngle) * 145.0 + length(motionAngle) * 68.0 + press * 55.0;
  float thicknessNm = 405.0 + 115.0 * nField + 45.0 * diagFlow + filmShift;

  vec3 L_warm = normalize(vec3(0.46 + motionAngle.x * 0.55, -0.48 + motionAngle.y * 0.55, 0.74));
  vec3 L_cool = normalize(vec3(-0.62 + motionAngle.x * 0.42, 0.46 + motionAngle.y * 0.42, 0.64));

  float wrapWarm = clamp((dot(N, L_warm) + 0.68) / 1.68, 0.0, 1.0);
  float wrapCool = clamp((dot(N, L_cool) + 0.55) / 1.55, 0.0, 1.0);

  vec3 coolAlabaster = vec3(0.86, 0.862, 0.88);
  vec3 milkCeramic   = vec3(0.938, 0.925, 0.908);
  vec3 warmMilkSSS   = vec3(0.99, 0.955, 0.93);

  vec3 col = mix(coolAlabaster, milkCeramic, 0.34 + 0.66 * wrapWarm);
  float dirThin = pow(1.0 - u, 1.35) * (0.35 + 0.65 * wrapWarm) + (1.0 - NdotV) * wrapWarm * 0.38;
  float sssPatch = clamp(dirThin * 0.58 + nField * wrapWarm * 0.20, 0.0, 1.0);
  col = mix(col, warmMilkSSS, sssPatch * 0.36);
  col = mix(col, vec3(0.909, 0.917, 0.932), pow(wrapCool, 1.6) * (0.15 + 0.15 * (1.0 - nField)));

  // Motion-reactive velvet satin iridescence veils across the capsule body (no concentric outline)
  vec3 H_warm = normalize(L_warm + V);
  vec3 H_cool = normalize(L_cool + V);
  float satinLobe1 = pow(max(dot(N, H_warm), 0.0), 4.4);
  float satinLobe2 = pow(max(dot(N, H_cool), 0.0), 3.9);

  vec3 irid1 = evalNacreFilm(clamp(dot(N, H_warm), 0.0, 1.0), thicknessNm);
  vec3 irid2 = evalNacreFilm(clamp(dot(N, H_cool), 0.0, 1.0), thicknessNm + 54.0);

  // Scroll parallax is present even when the bubble is stationary. Only
  // local tilt/press should awaken the original full interference chroma.
  float nacreActivity = smoothstep(0.025, 0.52, tiltMag + press * 0.65);
  irid1 = quietNacre(irid1, nacreActivity);
  irid2 = quietNacre(irid2, nacreActivity);

  float orientBoost = 0.96 + clamp(length(motionAngle) * 0.16 + press * 0.10, 0.0, 0.22);
  float nacreMask1 = satinLobe1 * (0.55 + 0.45 * diagFlow);
  float nacreMask2 = satinLobe2 * (0.50 + 0.50 * (1.0 - nField));
  float grazingOrient = fresnel * (0.24 + 0.42 * nField) * (0.45 + 0.55 * wrapWarm);

  col = mix(col, irid1, clamp(nacreMask1 * 0.42 * orientBoost, 0.0, 0.50));
  col = mix(col, irid2, clamp((nacreMask2 * 0.34 + grazingOrient * 0.38) * orientBoost, 0.0, 0.46));

  col += vec3(1.0, 0.99, 0.98) * (pow(max(dot(N, H_warm), 0.0), 14.0) * 0.095);
  col *= (1.0 + microGrain * 0.032);

  // Continuous shallow-to-deep pearl scattering. The narrow specular
  // shoulder shares its incident light and film colour with the broader
  // subsurface lobe. Saturating the available headroom instead of
  // adding and clipping white avoids a detached, flat-white rim.
  float innerD = max(0.0, -d);
  float rimW = 1.8 + 0.9 * clamp(depth, 0.0, 1.0)
    + 0.40 * cornerFactor * rimIncidence;
  float rimProfile = exp(-innerD / rimW);
  float backSSS = pow(1.0 - u, 1.65) * rimIncidence * rimDrive;
  float rimPeak = pow(clamp(edgeAlign, 0.0, 1.0), 2.75) * (0.36 + 0.24 * cornerFactor);
  float rimEnergy = rimDrive * (rimIncidence * 0.65 + rimPeak * 0.70);
  float restHairline = exp(-innerD / 1.10) * 0.12;
  vec3 rimCol = mix(mix(irid1, irid2, 0.35), bloomCol, 0.64 + 0.22 * rimIncidence);
  float scatter = (0.54 + 0.15 * press) * backSSS;
  float reflectance = rimProfile * rimEnergy * 0.60 + restHairline;
  vec3 body = min(col, vec3(1.0));
  vec3 finalCol = mix(body, max(body, rimCol), 1.0 - exp(-(scatter + reflectance)));

  finishLightPearl(p, d, finalCol, insideAA, bloomCol * outerBloom, outerBloom);
}
#endif
`;

  let program;
  let uniforms, materialPass, compositePass, materialBuffer;
  const uniformNames = ["size", "pad", "radii", "seed", "dpr", "scrollY", "select", "tilt", "tiltDir", "dark", "camOffset"];
  function shaderSource(pass) {
    if (!webgl2) return FRAG;
    const outputs = "layout(location=0) out highp vec4 pearlOut;\n"
      + (pass === "PEARL_MATERIAL_PASS" ? "layout(location=1) out highp vec4 pearlAux;\n" : "");
    return "#version 300 es\n" + (pass ? "#define " + pass + "\n" : "")
      + FRAG.replace("uniform vec2 u_size;", outputs + "uniform vec2 u_size;")
        .replaceAll("gl_FragColor", "pearlOut");
  }
  function makePass(pass) {
    const p = prepareFullscreenProgram(gl, shaderSource(pass), webgl2);
    return { program: p, uniforms: Object.fromEntries([...uniformNames, "pearlBase", "pearlAux"]
      .map(name => [name, gl.getUniformLocation(p, "u_" + name)])) };
  }
  function prepare() {
    const direct = makePass();
    program = direct.program;
    uniforms = direct.uniforms;
    materialPass = compositePass = materialBuffer = null;
    if (webgl2 && gl.getExtension("EXT_color_buffer_float")) {
      try {
        materialPass = makePass("PEARL_MATERIAL_PASS");
        compositePass = makePass("PEARL_COMPOSITE_PASS");
        materialBuffer = gl.createFramebuffer();
      } catch (error) {
        if (materialPass) gl.deleteProgram(materialPass.program);
        if (compositePass) gl.deleteProgram(compositePass.program);
        materialPass = compositePass = null;
        console.warn("Pearl material cache unavailable.", error);
      }
    }
  }
  prepare();

  const isDarkTheme = () => document.documentElement?.dataset?.theme !== "light";

  const PAD = 14;
  const SELECTOR = ".message.codex:not(.codex-notice) .bubble > p:not(.codex-reply), .codex-approval-head, .codex-approval-description, .codex-request:not(.codex-approval)";
  const entries = new Map();
  // Two RGBA16F textures per cached pixel, limited to selected, visible bubbles.
  const MATERIAL_BUDGET = 32 * 1024 * 1024;
  const SURFACE_BUDGET = 4 * 1024 * 1024; // pixels, not bytes
  let materialBytes = 0;
  let selectFrame = 0;
  let selectPhase = 0;

  function releaseMaterial(entry) {
    const m = entry.material;
    if (!m) return;
    gl.deleteTexture(m.base);
    gl.deleteTexture(m.aux);
    materialBytes -= m.bytes;
    entry.material = null;
  }

  function materialFor(entry, cw, ch) {
    if (!materialPass || !compositePass || !entry.selected) return null;
    if (entry.material?.w === cw && entry.material?.h === ch) return entry.material;
    releaseMaterial(entry);
    const bytes = cw * ch * 16;
    if (materialBytes + bytes > MATERIAL_BUDGET) return null;
    const texture = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, cw, ch, 0, gl.RGBA, gl.HALF_FLOAT, null);
      return t;
    };
    gl.activeTexture(gl.TEXTURE0);
    const base = texture(), aux = texture();
    gl.bindFramebuffer(gl.FRAMEBUFFER, materialBuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, base, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, aux, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, materialBuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteTexture(base);
      gl.deleteTexture(aux);
      return null;
    }
    materialBytes += bytes;
    return entry.material = { base, aux, w: cw, h: ch, bytes, key: "" };
  }

  function fitRenderSurface(w, h) {
    // Reallocating the default WebGL framebuffer for alternating bubble
    // sizes flushes queued GPU work. Reuse its capacity and crop the result.
    let sw = Math.max(glCanvas.width, w);
    let sh = Math.max(glCanvas.height, h);
    if (sw * sh > SURFACE_BUDGET) {
      sw = w; sh = h;
    }
    if (glCanvas.width !== sw) glCanvas.width = sw;
    if (glCanvas.height !== sh) glCanvas.height = sh;
  }

  function isTarget(el) {
    return el?.matches?.(SELECTOR) && !el.hidden;
  }

  function seedFor(el) {
    const text = el.textContent || "";
    let h = 2166136261;
    for (let i = 0; i < Math.min(text.length, 48); i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((Math.abs(h) % 97) + 1) * 0.37;
  }

  function radiiFor(el) {
    const cs = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
    if (cs) {
      const tr = parseFloat(cs.borderTopRightRadius);
      const br = parseFloat(cs.borderBottomRightRadius);
      const bl = parseFloat(cs.borderBottomLeftRadius);
      const tl = parseFloat(cs.borderTopLeftRadius);
      if ([tr, br, bl, tl].every(Number.isFinite) && (tr || br || bl || tl)) {
        return [tr, br, bl, tl];
      }
    }
    if (el.classList?.contains?.("codex-approval-description")) return [24, 24, 19, 19];
    if (el.closest?.(".message.compact")) return [24, 24, 19, 19];
    return [24, 24, 24, 9];
  }

  function scrollParallax(rect, threadRect) {
    const tr = threadRect ?? thread.getBoundingClientRect?.();
    if (!tr?.height || !rect?.height) return 0;
    const centerY = rect.top + rect.height * 0.5;
    const trCenterY = tr.top + tr.height * 0.5;
    return Math.max(-1.15, Math.min(1.15, (centerY - trCenterY) / (tr.height * 0.5)));
  }

  const resizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver((list) => {
      for (const item of list) {
        const entry = entries.get(item.target);
        if (entry) {
          entry.radii = null;
          entry.dirty = true;
          drawEntry(item.target, entry);
        }
      }
    })
    : null;

  function isSelected(el) {
    return el.closest?.(".message")?.dataset.selected === "true";
  }

  function ensureEntry(el) {
    let entry = entries.get(el);
    let canvas = el.querySelector?.(":scope > canvas.codex-pearl-canvas");
    if (!entry) {
      entry = { canvas: null, ctx: null, rx: 0, ry: 0, z: 0, lastScrollY: NaN, lastCamX: NaN, lastCamY: NaN, selected: isSelected(el), seed: seedFor(el), dirty: true, radii: null };
      entries.set(el, entry);
    }
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "codex-pearl-canvas";
      canvas.setAttribute("aria-hidden", "true");
      el.append(canvas);
    }
    if (entry.canvas !== canvas) {
      if (entry.canvas) resizeObserver?.unobserve(el);
      entry.canvas = canvas;
      entry.ctx = canvas.getContext?.("2d");
      entry.dirty = true;
      entry.radii = null;
      resizeObserver?.observe(el);
    }
    return entry;
  }

  function drawEntry(el, entry, threadRect, measuredRect) {
    if (!program || !entry?.ctx || document.hidden || panelCovered(thread) || !messages.contains(el)) return;
    const rect = measuredRect ?? el.getBoundingClientRect?.();
    const tr = threadRect ?? thread.getBoundingClientRect?.();
    if (!rect?.width || !rect.height || !tr?.height) return;
    if (rect.bottom < tr.top - 32 || rect.top > tr.bottom + 32) {
      releaseMaterial(entry);
      entry.dirty = true;
      return;
    }
    const w = el.offsetWidth || rect.width;
    const h = el.offsetHeight || rect.height;
    if (!w || !h) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.round((w + PAD * 2) * dpr));
    const ch = Math.max(1, Math.round((h + PAD * 2) * dpr));
    const scrollY = scrollParallax(rect, tr);
    const camX = tr.width ? (tr.left + tr.width * 0.5) - (rect.left + rect.width * 0.5) : 0;
    const camY = (tr.top + tr.height * 0.54) - (rect.top + rect.height * 0.5);
    const dark = isDarkTheme() ? 1.0 : 0.0;
    const radii = entry.radii ?? (entry.radii = radiiFor(el));
    // This key deliberately excludes the revolving selection phase.
    const key = [w,h,dpr,scrollY,camX,camY,dark,entry.rx,entry.ry,entry.z,entry.seed,...radii].join("|");
    const phase = entry.selected ? selectPhase : 0;
    const paintKey = key + "|" + Number(entry.selected) + "|" + phase;
    if (!entry.dirty && entry.paintKey === paintKey) return;
    if (!entry.selected) releaseMaterial(entry);

    fitRenderSurface(cw, ch);
    if (entry.canvas.width !== cw) entry.canvas.width = cw;
    if (entry.canvas.height !== ch) entry.canvas.height = ch;

    const rxRad = entry.rx * Math.PI / 180;
    const ryRad = entry.ry * Math.PI / 180;
    const press = Math.max(0, Math.min(1, entry.z / 6.2));
    function setUniforms(u) {
      gl.uniform2f(u.size, w, h);
      gl.uniform1f(u.pad, PAD);
      gl.uniform4f(u.radii, ...radii);
      gl.uniform1f(u.seed, entry.seed);
      gl.uniform1f(u.dpr, dpr);
      gl.uniform1f(u.scrollY, scrollY);
      gl.uniform2f(u.select, entry.selected ? 1.0 : 0.0, phase);
      gl.uniform3f(u.tilt, rxRad, ryRad, press);
      gl.uniform2f(u.tiltDir, entry.ry / 4.8, -entry.rx / 4.2);
      gl.uniform1f(u.dark, dark);
      gl.uniform2f(u.camOffset, camX, camY);
    }

    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0, 0, 0, 0);
    const material = materialFor(entry, cw, ch);
    if (material) {
      if (material.key !== key) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, materialBuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, material.base, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, material.aux, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        gl.useProgram(materialPass.program);
        setUniforms(materialPass.uniforms);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        material.key = key;
      }
      gl.useProgram(compositePass.program);
      setUniforms(compositePass.uniforms);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, material.base);
      gl.uniform1i(compositePass.uniforms.pearlBase, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, material.aux);
      gl.uniform1i(compositePass.uniforms.pearlAux, 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);
    } else {
      gl.useProgram(program);
      setUniforms(uniforms);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // The shader viewport begins at the framebuffer's bottom-left. Copy
    // just that rectangle, not the entire shared backing surface.
    entry.ctx.clearRect(0, 0, cw, ch);
    entry.ctx.drawImage(glCanvas, 0, glCanvas.height - ch, cw, ch, 0, 0, cw, ch);
    entry.lastScrollY = scrollY;
    entry.lastCamX = camX;
    entry.lastCamY = camY;
    entry.paintKey = paintKey;
    entry.dirty = false;
    if (el.dataset.pearlGl !== "true") el.dataset.pearlGl = "true";
  }

  function hasSelectedEntry() {
    for (const entry of entries.values()) {
      if (entry.selected) return true;
    }
    return false;
  }

  function stepSelection(now) {
    selectFrame = 0;
    if (document.hidden || panelCovered(thread) || motionPreference?.matches || !hasSelectedEntry()) return;
    selectPhase = ((now / 3800) * Math.PI * 2) % (Math.PI * 2);
    if (paintVisible(true)) selectFrame = requestAnimationFrame(stepSelection);
  }

  function ensureSelectionLoop() {
    if (!program || !hasSelectedEntry() || document.hidden || panelCovered(thread) || motionPreference?.matches) {
      if (selectFrame) {
        cancelAnimationFrame(selectFrame);
        selectFrame = 0;
      }
      return;
    }
    if (!selectFrame) selectFrame = requestAnimationFrame(stepSelection);
  }

  function mount(root) {
    for (const el of root.querySelectorAll(SELECTOR)) {
      const entry = ensureEntry(el);
      entry.radii = null;
      entry.dirty = true;
      if (!resizeObserver) drawEntry(el, entry);
    }
    ensureSelectionLoop();
  }

  function unmount(root) {
    for (const [el, entry] of entries) if (root === messages || root.contains(el)) {
      resizeObserver?.unobserve(el);
      releaseMaterial(entry);
      entries.delete(el);
    }
    if (!entries.size) glCanvas.width = glCanvas.height = 1;
    ensureSelectionLoop();
  }

  function selection() {
    for (const [el, entry] of entries) {
      const selected = isSelected(el);
      if (entry.selected === selected) continue;
      entry.selected = selected;
      entry.dirty = true;
      if (!selected) releaseMaterial(entry);
      drawEntry(el, entry);
    }
    ensureSelectionLoop();
  }

  function render(el, state) {
    if (!isTarget(el)) return;
    const entry = ensureEntry(el);
    entry.selected = isSelected(el);
    entry.rx = state?.rx ?? 0;
    entry.ry = state?.ry ?? 0;
    entry.z = state?.z ?? 0;
    drawEntry(el, entry);
  }

  function paintVisible(selectionOnly) {
    let selected = false;
    if (!entries.size || document.hidden || panelCovered(thread)) return;
    const tr = thread.getBoundingClientRect?.();
    if (!tr?.height) return;
    const topBound = tr.top - 32;
    const bottomBound = tr.bottom + 32;
    for (const [el, entry] of entries) {
      if (!messages.contains(el)) {
        resizeObserver?.unobserve?.(el);
        releaseMaterial(entry);
        entries.delete(el);
        continue;
      }
      if (selectionOnly && !entry.selected) continue;
      const rect = el.getBoundingClientRect?.();
      if (!rect?.height || rect.bottom < topBound || rect.top > bottomBound) {
        releaseMaterial(entry);
        entry.dirty = true;
        continue;
      }
      selected ||= entry.selected;
      const nextY = scrollParallax(rect, tr);
      const nextCamX = tr.width ? (tr.left + tr.width * 0.5) - (rect.left + rect.width * 0.5) : 0;
      const nextCamY = tr.height ? (tr.top + tr.height * 0.54) - (rect.top + rect.height * 0.5) : 0;
      if (entry.dirty || selectionOnly || Math.abs(nextY - entry.lastScrollY) > 0.004 || Math.abs(nextCamX - entry.lastCamX) > 0.5 || Math.abs(nextCamY - entry.lastCamY) > 0.5) {
        drawEntry(el, entry, tr, rect);
      }
    }
    return selected;
  }

  function syncScroll() {
    if (paintVisible(false)) ensureSelectionLoop();
  }

  function repaint() {
    for (const entry of entries.values()) {
      entry.dirty = true;
      entry.radii = null;
    }
    if (!document.hidden && !panelCovered(thread)) {
      paintVisible(false);
    } else {
      for (const entry of entries.values()) releaseMaterial(entry);
    }
    ensureSelectionLoop();
  }
  thread.addEventListener("scroll", syncScroll, { passive: true });
  glCanvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    program = null;
    materialBytes = 0;
    for (const entry of entries.values()) {
      entry.material = null;
      entry.dirty = true;
    }
    ensureSelectionLoop();
  });
  glCanvas.addEventListener("webglcontextrestored", () => { prepare(); repaint(); });
  onPanelReveal(repaint);
  document.addEventListener("visibilitychange", repaint);
  motionPreference?.addEventListener?.("change", ensureSelectionLoop);
  window.addEventListener("resize", repaint);
  const themeObserver = typeof MutationObserver === "function" && document.documentElement
    ? new MutationObserver(repaint)
    : null;
  themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return { mount, unmount, render, selection, syncScroll };
}
