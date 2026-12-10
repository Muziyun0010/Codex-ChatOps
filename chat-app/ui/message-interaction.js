// A point on the existing cubic and its outward normal, in the panel's viewBox.
function arcContact(start, end, t) {
  const mix = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const first = [start[0] + start[2], start[1] + start[3]];
  const last = [end[0] - end[2], end[1] - end[3]];
  const middle = mix(first, last);
  const from = mix(mix(start, first), middle);
  const to = mix(middle, mix(last, end));
  const [x, y] = mix(from, to);
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  return { x, y, nx: dy / length, ny: -dx / length };
}

function bendArcKnot([x, y, dx, dy], { x: edgeX, y: edgeY, nx, ny }, depth) {
  // Stretch a broad part of the existing surface along its normal. The inner side stays anchored.
  const weight = Math.max(0, 1 + ((x - edgeX) * nx + (y - edgeY) * ny) / depth);
  const lift = 3;
  const offset = lift * weight * weight;
  // Transform the tangent with the same field so the curve bends continuously through each knot.
  const slope = 2 * lift * weight * (dx * nx + dy * ny) / depth;
  return [x + nx * offset, y + ny * offset, dx + nx * slope, dy + ny * slope];
}

function messageArcOutline(knots) {
  let path = `M ${knots[0][0]} ${knots[0][1]}`;
  for (let i = 0; i < knots.length; i++) {
    const j = (i + 1) % knots.length;
    const [x, y, dx, dy] = knots[i];
    const [endX, endY, endDx, endDy] = knots[j];
    // Reflect each handle at its knot so both segments share the same tangent.
    path += " C " + [x + dx, y + dy, endX - endDx, endY - endDy, endX, endY]
      .map(value => +value.toFixed(3)).join(" ");
  }
  return `path("${path} Z")`;
}

export function shapeMessageTools(entries) {
  // Read all the bubble geometry before writing styles for a batch of rows.
  const measurements = [];
  for (const { target: bubble } of entries) {
    const content = bubble.parentNode;
    const delivery = bubble.querySelector(":scope > .codex-delivery");
    const hasImage = Boolean(bubble.querySelector(":scope > .message-image"));
    const candidate = bubble.querySelector(":scope > p");
    const visibleP = candidate && !candidate.hidden && candidate.offsetHeight > 0 && candidate.offsetWidth > 0 ? candidate : null;
    const primary = (delivery || hasImage || bubble.querySelector(":scope > .codex-reply")) ? visibleP : null;
    const height = primary?.offsetHeight || (delivery ? Math.max(24, bubble.offsetHeight - delivery.offsetHeight) : bubble.offsetHeight);
    const topOffset = primary ? bubble.offsetTop + primary.offsetTop : bubble.offsetTop;
    let offsetX = 0;
    const anchor = primary || (!bubble.querySelector(":scope > .codex-request") ? visibleP : null);
    if (anchor && content?.offsetWidth) {
      const isUser = Boolean(content.closest?.(".message.user"));
      if (isUser) {
        offsetX = Math.max(0, bubble.offsetLeft + anchor.offsetLeft);
      } else {
        const failure = bubble.querySelector(":scope > .codex-failure");
        const primaryRight = bubble.offsetLeft + anchor.offsetLeft + anchor.offsetWidth;
        const rightEdge = failure ? Math.max(primaryRight, bubble.offsetLeft + failure.offsetLeft + failure.offsetWidth) : primaryRight;
        offsetX = Math.max(0, content.offsetWidth - rightEdge);
      }
    }
    const tools = content?.lastElementChild;
    if (tools && height) measurements.push({ tools, height, centerY: topOffset + height / 2, offsetX });
  }
  for (const { tools, height, centerY, offsetX } of measurements) {
    const arcHeight = Math.max(64, Math.min(116, Math.round(height * 0.82)));
    const viewBox = `0 0 44 ${arcHeight}`;
    const svg = tools.children[3].querySelector("svg");
    tools.style.setProperty("--arc-center-y", `${centerY}px`);
    tools.style.setProperty("--arc-offset-x", `${offsetX}px`);
    if (!svg || svg.getAttribute("viewBox") === viewBox) continue;
    svg.setAttribute("viewBox", viewBox);

    const center = arcHeight / 2;
    const ry = center - 2;
    const xCap = 17.2;
    const xOuter = 39.2;
    const rx = xOuter - xCap;
    const sinA = 0.669;
    const cosA = 0.743;
    const shoulderOffset = ry * sinA;
    const shoulderX = xCap + rx * cosA;
    const xInnerEnd = 6.8;
    const xInnerMid = 9.0;
    // Smooth full outer ellipse arc + wide rounded crescent tips at every bubble height.
    const knots = [
      [xCap, 2, rx * 0.30, 0],
      [shoulderX, center - shoulderOffset, rx * sinA * 0.285, ry * cosA * 0.285],
      [xOuter, center, 0, ry * 0.285],
      [shoulderX, center + shoulderOffset, -rx * sinA * 0.285, ry * cosA * 0.285],
      [xCap, arcHeight - 2, -rx * 0.30, 0],
      [xInnerEnd, center + shoulderOffset, 0, -ry * 0.22],
      [xInnerMid, center, 0, -ry * 0.26],
      [xInnerEnd, center - shoulderOffset, 0, -ry * 0.22],
    ];
    const top = arcContact(knots[0], knots[1], 2 / 3);
    const contacts = [top, { x: xOuter, y: center, nx: 1, ny: 0 },
      { ...top, y: arcHeight - top.y, ny: -top.ny }];
    const px = value => +value.toFixed(3) + "px";
    const endInset = 11;
    tools.style.setProperty("--arc-height", `${arcHeight}px`);
    tools.style.setProperty("--tool-hit-height", px(Math.min(26, center - (top.y - top.ny * endInset))));
    tools.style.setProperty("--arc-rest", messageArcOutline(knots));
    for (const [index, edge] of contacts.entries()) {
      const depth = (edge.x - xCap) * edge.nx + (edge.y - center) * edge.ny;
      const bend = knot => bendArcKnot(knot, edge, depth);
      const inset = index === 1 ? (xOuter - xInnerMid) / 2 : endInset;
      const x = edge.x - edge.nx * inset, y = edge.y - edge.ny * inset;
      const [iconX, iconY] = bend([x, y, 0, 0]);
      const icon = tools.children[index];
      icon.style.setProperty("--tool-center", px(x));
      icon.style.setProperty("--tool-target-y", px(y));
      icon.style.setProperty("--tool-follow-x", px(iconX - x));
      icon.style.setProperty("--tool-follow-y", px(iconY - y));
      tools.style.setProperty(["--arc-top", "--arc-middle", "--arc-bottom"][index], messageArcOutline(knots.map(bend)));
    }
  }
}

export function attachBubbleFoilInspect(messages, codexPearl, field, selectRow, closeMenu, { panelCovered, motionPreference }) {
  const moving = new Map();
  const poseProperties = ["--buoy-z", "--buoy-rx", "--buoy-ry", "--rim-x", "--rim-y", "--rim-dx", "--rim-dy", "--rim-dx2", "--rim-dy2"];
  const foilProperties = ["--foil-x", "--foil-y", "--foil-angle"];
  const rippleProperties = ["--press-x", "--press-y", "--buoy-ripple-r", "--buoy-ripple-alpha"];
  const sinkDepth = 6.2;
  let hover = null;
  let press = null;
  let hold;
  let suppressClick;
  let frame = 0;
  let lastTime = 0;
  let pointerFrame = 0, pointerEvent;

  function cancelPointer() {
    if (pointerFrame) cancelAnimationFrame(pointerFrame);
    pointerFrame = 0;
    pointerEvent = undefined;
  }

  function clearProperties(el, names) {
    for (const name of names) {
      if (el.style?.removeProperty) el.style.removeProperty(name);
      else el.style?.setProperty(name, "");
    }
  }

  function clearPose(el) {
    delete el.dataset.buoy;
    clearProperties(el, poseProperties);
    codexPearl?.render?.(el, { rx: 0, ry: 0, z: 0 });
  }

  function resetBubble(el) {
    delete el.dataset.foil;
    clearPose(el);
    clearProperties(el, foilProperties);
    clearProperties(el, rippleProperties);
  }

  function resetMotion() {
    cancelPointer();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const bubbles = new Set(moving.keys());
    if (hover) bubbles.add(hover.el);
    if (press) bubbles.add(press.el);
    for (const el of bubbles) resetBubble(el);
    moving.clear();
    hover = null;
    press = null;
  }

  function writePose(el, state) {
    el.dataset.buoy = "true";
    el.style.setProperty("--buoy-z", state.z.toFixed(3));
    el.style.setProperty("--buoy-rx", state.rx.toFixed(3) + "deg");
    el.style.setProperty("--buoy-ry", state.ry.toFixed(3) + "deg");
    const rimX = Math.max(66, Math.min(99, 90 - state.ry * 2.8));
    const rimY = Math.max(2, Math.min(34, 12 + state.rx * 2.6));
    const dx = -3.6 - state.ry * 0.24;
    const dy = 3.0 - state.rx * 0.22;
    el.style.setProperty("--rim-x", rimX.toFixed(1) + "%");
    el.style.setProperty("--rim-y", rimY.toFixed(1) + "%");
    el.style.setProperty("--rim-dx", dx.toFixed(2) + "px");
    el.style.setProperty("--rim-dy", dy.toFixed(2) + "px");
    el.style.setProperty("--rim-dx2", (dx * 1.45).toFixed(2) + "px");
    el.style.setProperty("--rim-dy2", (dy * 1.4).toFixed(2) + "px");
    codexPearl?.render?.(el, state);
  }

  function wake(el) {
    let state = moving.get(el);
    if (!state) {
      // A settled hover or hold keeps its rendered pose without a running simulation.
      const read = name => parseFloat(el.style.getPropertyValue?.(name) ?? el.style[name]) || 0;
      const held = press?.el === el ? press : null;
      const initRx = read("--buoy-rx");
      const initRy = read("--buoy-ry");
      state = {
        z: read("--buoy-z"),
        hrx: held ? (hover?.el === el ? hover.targetRx : 0) : initRx,
        hry: held ? (hover?.el === el ? hover.targetRy : 0) : initRy,
        wrx: held ? initRx - (hover?.el === el ? hover.targetRx : 0) : 0,
        wry: held ? initRy - (hover?.el === el ? hover.targetRy : 0) : 0,
        vz: 0, vrx: 0, vry: 0, released: false, unloading: false,
        rippleR: read("--buoy-ripple-r"), rippleA: read("--buoy-ripple-alpha"),
      };
      moving.set(el, state);
    }
    if (!frame) {
      lastTime = performance.now();
      frame = requestAnimationFrame(step);
    }
    return state;
  }

  function step(now) {
    frame = 0;
    if (document.hidden || panelCovered()) { reset(); return; }
    const dt = Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    for (const [el, state] of moving) {
      if (!messages.contains(el)) {
        resetBubble(el);
        moving.delete(el);
        if (hover?.el === el) hover = null;
        if (press?.el === el) press = null;
        continue;
      }

      const held = press?.el === el ? press : null;
      const hovered = hover?.el === el ? hover : null;
      const hoverTargetRx = hovered?.targetRx ?? 0;
      const hoverTargetRy = hovered?.targetRy ?? 0;

      // Dry hover tracks the pointer quickly and relaxes more slowly on exit.
      const hoverFollow = 1 - Math.exp(-dt * (hovered ? 24 : 9.5));
      state.hrx += (hoverTargetRx - state.hrx) * hoverFollow;
      state.hry += (hoverTargetRy - state.hry) * hoverFollow;

      // 2) Hydrostatic water displacement & angular slosh: ONLY excited when pressing into water
      const holdTime = held ? Math.max(0, (now - held.start) / 1000) : 0;
      const load = !held ? 0 : holdTime >= .7 ? 1 : 1 - .38 * Math.exp(-holdTime / .13);
      const targetZ = sinkDepth * load;
      const targetWrx = -(held?.ny ?? 0) * 3.4 * load;
      const targetWry = (held?.nx ?? 0) * 4.2 * load;
      const waterActive = Boolean(held || state.released || Math.abs(state.z) > .001 || Math.abs(state.wrx) > .001 || Math.abs(state.wry) > .001 || Math.abs(state.vz) > .01 || Math.abs(state.vrx) > .01 || Math.abs(state.vry) > .01);

      if (waterActive) {
        const coupling = state.released ? 14 : 0;
        const dampingZ = state.released ? 5.2 : state.unloading ? 32 : 20;
        const dampingX = state.released ? 2.6 : state.unloading ? 32 : 20;
        const dampingY = state.released ? 2.9 : state.unloading ? 32 : 19;
        const h = dt / 2;
        for (let i = 0; i < 2; i++) {
          const dx = state.wrx - targetWrx;
          const dy = state.wry - targetWry;
          state.vz += (-118 * (state.z - targetZ) - dampingZ * state.vz) * h;
          state.vrx += (-136 * dx - dampingX * state.vrx - coupling * dy) * h;
          state.vry += (-116 * dy - dampingY * state.vry - coupling * dx) * h;
          state.z += state.vz * h;
          state.wrx += state.vrx * h;
          state.wry += state.vry * h;
        }
      }

      if (held || state.rippleA > 0) {
        const depth = Math.max(0, Math.min(1, state.z / sinkDepth));
        state.rippleR = held ? 26 + depth * 56 : state.rippleR + dt * 135;
        state.rippleA = held ? .18 + depth * .40 : Math.max(0, state.rippleA - dt * 1.15);
        el.style.setProperty("--buoy-ripple-r", state.rippleR.toFixed(1) + "px");
        el.style.setProperty("--buoy-ripple-alpha", state.rippleA.toFixed(3));
      }

      const waterSettled = (held ? holdTime >= .7 : state.rippleA === 0)
        && Math.abs(state.z - targetZ) < .015 && Math.abs(state.vz) < .10
        && Math.abs(state.wrx - targetWrx) < .018 && Math.abs(state.vrx) < .15
        && Math.abs(state.wry - targetWry) < .018 && Math.abs(state.vry) < .15;
      if (waterSettled && !held) {
        state.released = false;
        state.z = 0; state.vz = 0;
        state.wrx = 0; state.vrx = 0;
        state.wry = 0; state.vry = 0;
      }

      const hoverSettled = Math.abs(state.hrx - hoverTargetRx) < .018 && Math.abs(state.hry - hoverTargetRy) < .018;
      if (!waterSettled || !hoverSettled) {
        writePose(el, { z: state.z, rx: state.hrx + state.wrx, ry: state.hry + state.wry });
        continue;
      }

      if (held || hovered) writePose(el, { z: targetZ, rx: hoverTargetRx + targetWrx, ry: hoverTargetRy + targetWry });
      else clearPose(el);
      if (!held) clearProperties(el, rippleProperties);
      if (!hovered) clearProperties(el, foilProperties);
      moving.delete(el);
    }

    if (moving.size) frame = requestAnimationFrame(step);
  }

  function pointOnBubble(el, event) {
    const box = el?.getBoundingClientRect?.();
    if (!box?.width || !box.height) return null;
    const u = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    const v = Math.max(0, Math.min(1, (event.clientY - box.top) / box.height));
    return { u, v, nx: u * 2 - 1, ny: v * 2 - 1 };
  }

  function setPressPoint(point) {
    press.nx = point.nx;
    press.ny = point.ny;
    press.el.style.setProperty("--press-x", (point.u * 100).toFixed(1) + "%");
    press.el.style.setProperty("--press-y", (point.v * 100).toFixed(1) + "%");
  }

  function leaveHover() {
    if (!hover) return;
    const { el } = hover;
    hover = null;
    delete el.dataset.foil;
    wake(el);
  }

  function disturbPress(el, depth) {
    const draft = Math.max(0, Math.min(1, depth / sinkDepth));
    const row = el.closest?.(".message");
    field?.disturbFromElement(el, row?.dataset.sender, .26 + draft * 1.12);
  }

  function endPress(event, released) {
    if (!press || event.pointerId !== press.pointerId) return;
    if (pointerFrame && pointerEvent?.pointerId === event.pointerId) {
      cancelAnimationFrame(pointerFrame);
      movePointer();
    }
    const { el, nx, ny, start, selectedOnHold } = press;
    const state = wake(el);
    press = null;
    if (selectedOnHold) {
      state.released = false;
      state.unloading = true;
      state.vz = state.vrx = state.vry = 0;
      return;
    }
    state.released = true;
    if (released) {
      // A slight diagonal recoil also gives centered taps an angular ripple.
      const slosh = 2.4 + 3.8 * (state.z / sinkDepth);
      state.vrx += slosh * (.70 + .30 * nx);
      state.vry += slosh * (.62 - .32 * ny);
      if (messages.dataset.selecting === "true" || performance.now() - start > 35) {
        disturbPress(el, state.z);
      }
    }
  }

  function cancelHold() {
    clearTimeout(hold?.timer);
    hold = undefined;
  }

  function reset() {
    cancelHold();
    suppressClick = undefined;
    resetMotion();
  }

  function isRowControl(target) {
    return target?.closest?.(".message-tools, .mini-avatar, .message-status-action, .diff-card, input, textarea, select, [contenteditable='true']");
  }

  window.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.isPrimary === false) return;
    cancelHold();
    suppressClick = undefined;
    // A new primary press also recovers from a missed release in the host.
    if (press) endPress({ pointerId: press.pointerId }, false);
  }, { capture: true, passive: true });
  messages.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.isPrimary === false) return;
    const row = event.target?.closest?.(".message");
    if (row?.parentNode !== messages || isRowControl(event.target)) return;
    cancelHold();
    const gesture = { row, x: event.clientX, y: event.clientY, pointerId: event.pointerId, touch: event.pointerType === "touch" };
    if (messages.dataset.selecting === "true") {
      suppressClick = gesture;
      selectRow(row);
    } else {
      hold = gesture;
      hold.timer = setTimeout(() => {
        if (hold !== gesture) return;
        cancelHold();
        if (row.parentNode !== messages) return;
        closeMenu();
        suppressClick = gesture;
        messages.dataset.selecting = "true";
        selectRow(row);
        if (press?.pointerId === gesture.pointerId) {
          press.selectedOnHold = true;
          disturbPress(press.el, wake(press.el).z);
        } else {
          disturbPress(row.querySelector(".bubble") ?? row, 0);
        }
        leaveHover();
      }, 460);
    }

    if (motionPreference?.matches || press) return;
    const el = event.target?.closest?.(".bubble p, .codex-approval-head, .codex-approval-description, .codex-request:not(.codex-approval)")
      ?? event.target?.closest?.(".bubble")?.querySelector("p");
    const point = pointOnBubble(el, event);
    if (!point) return;
    press = { el, pointerId: event.pointerId, start: performance.now() };
    setPressPoint(point);
    const state = wake(el);
    state.released = false;
    state.unloading = false;
    state.rippleR = 20;
    state.rippleA = .10;
    // A tap can end before the first frame, so give contact a small impulse.
    state.vz += 4;
    state.vrx -= point.ny * 2;
    state.vry += point.nx * 2.2;
  }, { passive: true });

  window.addEventListener("pointermove", event => {
    if (hold && event.pointerId === hold.pointerId && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) >= (hold.touch ? 14 : 9)) {
      cancelHold();
    }
  }, { capture: true, passive: true });
  window.addEventListener("pointerup", event => {
    if (event.pointerId === hold?.pointerId) cancelHold();
    endPress(event, true);
  }, { capture: true, passive: true });
  window.addEventListener("pointercancel", event => {
    if (event.pointerId === hold?.pointerId) cancelHold();
    if (event.pointerId === suppressClick?.pointerId) suppressClick = undefined;
    endPress(event, false);
  }, { capture: true, passive: true });
  messages.addEventListener("dragstart", cancelHold);
  messages.addEventListener("click", event => {
    const row = event.target?.closest?.(".message");
    const suppressed = suppressClick && (event.pointerId === suppressClick.pointerId
      || (event.pointerId == null && event.detail !== 0 && suppressClick.row === row));
    if (!suppressed && (row?.parentNode !== messages || !messages.dataset.selecting || isRowControl(event.target))) return;
    if (suppressed) suppressClick = undefined;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!suppressed && !event.detail) selectRow(row);
  }, true);
  messages.addEventListener("contextmenu", event => {
    if (event.target?.closest?.(".diff-card") || (!hold?.touch && !suppressClick?.touch && !messages.dataset.selecting)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener("blur", reset);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) reset();
  });
  motionPreference?.addEventListener?.("change", () => { if (motionPreference.matches) resetMotion(); });

  function movePointer() {
    pointerFrame = 0;
    const event = pointerEvent;
    pointerEvent = undefined;
    if (!event || !messages.contains(event.target)) return;
    if (motionPreference?.matches || event.isPrimary === false) return;
    if (messages.dataset.selecting) {
      if (press && press.pointerId === event.pointerId) {
        const point = pointOnBubble(press.el, event);
        if (point) setPressPoint(point);
      }
      return;
    }
    const el = event.target?.closest?.(".bubble p, .codex-approval-head, .codex-approval-description, .codex-request:not(.codex-approval)");
    const point = pointOnBubble(el, event);
    const touching = event.pointerType === "touch";
    if (!touching && (!point || hover?.el !== el)) leaveHover();
    if (!point) return;

    const holding = press?.el === el && press.pointerId === event.pointerId;
    if (holding) setPressPoint(point);
    if (!touching) {
      const { u, v, nx, ny } = point;
      hover = { el, targetRx: -ny * 4.2, targetRy: nx * 4.8 };
      el.dataset.foil = "true";
      el.style.setProperty("--foil-x", (u * 100).toFixed(1) + "%");
      el.style.setProperty("--foil-y", (v * 100).toFixed(1) + "%");
      el.style.setProperty("--foil-angle", (118 + nx * 36 - ny * 22).toFixed(1) + "deg");
    }
    if (holding || !touching) wake(el);
  }

  messages.addEventListener("pointermove", event => {
    pointerEvent = event;
    if (!pointerFrame) pointerFrame = requestAnimationFrame(movePointer);
  }, { passive: true });

  messages.addEventListener("pointerleave", event => {
    cancelPointer();
    if (event.pointerType !== "touch") leaveHover();
  }, { passive: true });
}
