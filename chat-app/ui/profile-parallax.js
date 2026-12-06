export function attachProfileParallax(profileDialog, profileFields, profilePersona, chooseProfileAvatar, motion) {
  const plane = profileDialog.querySelector(".profile-plane");
  const layers = Array.from(profileDialog.querySelectorAll(".profile-layer"));
  const rail = Array.from(profileDialog.querySelectorAll(".profile-rail button"));
  const mirror = profileDialog.querySelector(".profile-return");
  const opticSvgs = Array.from(profileDialog.querySelectorAll(".profile-optics"));
  for (const svg of opticSvgs.slice(1)) {
    for (const shape of opticSvgs[0].children) {
      if (shape.localName !== "defs") svg.append(shape.cloneNode(true));
    }
  }
  const contents = layers.map(layer => layer.querySelector(".profile-content"));
  let width = 0, height = 0, radius = 0, cx = 0, cy = 0;
  let x = 0, y = 0, targetX = 0, targetY = 0;
  let avatarX = 0, avatarY = 0, avatarTargetX = 0, avatarTargetY = 0;
  let position = 0, target = 0, velocity = 0;
  let frame, last, bounds, unfold;
  let wheelSum = 0, wheelTime = -Infinity, stepTime = -Infinity;
  const wrap = value => (value % layers.length + layers.length) % layers.length;

  // All faces fill the untransformed plane. The shared clip and the SVG
  // strokes use the same layout pixels, including fractional sizes.
  function arcX(atY, inset = 0) {
    return cx - Math.sqrt(Math.max(0, (radius + inset) ** 2 - (atY - cy) ** 2));
  }

  function measure(rect = plane?.getBoundingClientRect?.()) {
    if (!(rect?.width > 2 && rect.height > 2) || (rect.width === width && rect.height === height)) return;
    width = rect.width;
    height = rect.height;
    const span = height - 1;
    const skew = Math.min(9, width * .025);
    const chord = Math.hypot(span, skew);
    const cut = Math.min(chord * .15, width * .13);
    radius = chord ** 2 / (8 * cut) + cut / 2;
    cx = width - .5 - skew / 2 + (radius - cut) * span / chord;
    cy = height / 2 + (radius - cut) * skew / chord;

    function lens(inset) {
      const left = inset + .5, top = inset + .5, bottom = height - top;
      const bevel = Math.max(0, Math.min(16, span * .09) - inset * (2 - Math.SQRT2));
      const r = radius + inset;
      return `M ${left + bevel} ${top} H ${arcX(top, inset)} A ${r} ${r} 0 0 0 ${arcX(bottom, inset)} ${bottom} H ${left} V ${top + bevel} Z`;
    }
    const outer = lens(0);
    const inset = Math.min(9.5, width * .045, height * .045);
    const near = lens(inset);
    const far = lens(2 * inset);
    plane.style.setProperty("--lens-cut", (width - cx + radius) + "px");
    for (const svg of opticSvgs) {
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      for (const path of svg.querySelectorAll("path:not(.opt-echo-1, .opt-echo-2)")) {
        path.setAttribute("d", outer);
      }
      svg.querySelector(".opt-echo-1")?.setAttribute("d", near);
      svg.querySelector(".opt-echo-2")?.setAttribute("d", far);
    }
    paint();
  }

  function pose(layer, axis, step, depth, transmission = 1) {
    layer.style.setProperty("--dx", (axis * step).toFixed(2) + "px");
    layer.style.setProperty("--dy", (axis * (2 + y * 1.4)).toFixed(2) + "px");
    layer.style.setProperty("--dz", (-axis * (12 + depth * 8)).toFixed(2) + "px");
    layer.style.setProperty("--transmission", transmission.toFixed(4));
  }

  function paint() {
    if (!layers.length) return;
    const mag = Math.hypot(x, y);
    const step = Math.min(20, Math.max(15, width * .040)) + mag * Math.min(14, width * .024);
    const travel = Math.min(164, width * .40) / step;
    const back = layers.length - 1;
    let returning = false;

    layers.forEach((layer, index) => {
      const offset = wrap(index - position);
      const exiting = offset > back;
      const progress = exiting ? layers.length - offset : 0;
      const axis = exiting ? -progress * travel : offset;
      const fade = 1 - progress;
      pose(layer, axis, step, mag, fade);
      layer.style.zIndex = String(exiting ? 5 : 4 - Math.floor(offset));
      // Keep mid-stack page softly visible through frosted glass while fading cleanly to 0 at the mirror seam
      const ink = exiting ? fade * fade : Math.max(0, 1 - offset / back) ** 1.25;
      layer.style.setProperty("--content-alpha", ink.toFixed(4));
      layer.style.setProperty("--content-filter", offset && !exiting ? `blur(${(offset * 1.05).toFixed(2)}px)` : "none");
      if (exiting && mirror) {
        returning = true;
        pose(mirror, back + (1 - progress) * travel, step, mag, progress);
        mirror.style.zIndex = "1";
      }
    });
    if (mirror) mirror.hidden = !returning;
  }

  function writePointer() {
    profileDialog.style.setProperty("--profile-x", x.toFixed(4));
    profileDialog.style.setProperty("--profile-y", y.toFixed(4));
    profileDialog.style.setProperty("--profile-mag", Math.hypot(x, y).toFixed(4));
  }

  function writeAvatarPointer() {
    chooseProfileAvatar.style.setProperty("--avatar-hx", avatarX.toFixed(4));
    chooseProfileAvatar.style.setProperty("--avatar-hy", avatarY.toFixed(4));
  }

  function stopFrame() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = last = bounds = undefined;
  }

  function settle() {
    stopFrame();
    const resetPointer = !profileDialog.open || !motion?.matches || x || y;
    x = y = targetX = targetY = velocity = 0;
    avatarX = avatarY = avatarTargetX = avatarTargetY = 0;
    position = target;
    if (resetPointer) {
      writePointer();
      writeAvatarPointer();
    }
    paint();
  }

  function draw(now) {
    frame = undefined;
    if (!profileDialog.open || motion?.matches || document.hidden) { settle(); return; }
    const dt = last === undefined ? 1 / 60 : Math.max(0, Math.min((now - last) / 1000, .05));
    last = now;
    const previousX = x, previousY = y, previousPosition = position;
    const oldAvatarX = avatarX, oldAvatarY = avatarY;
    const closing = profileDialog.hasAttribute("data-closing");
    const avatarFollow = 1 - Math.exp(-(closing ? 20 : 12) * dt);
    avatarX += (avatarTargetX - avatarX) * avatarFollow;
    avatarY += (avatarTargetY - avatarY) * avatarFollow;
    if (Math.abs(avatarTargetX - avatarX) + Math.abs(avatarTargetY - avatarY) < .001) {
      avatarX = avatarTargetX;
      avatarY = avatarTargetY;
    }
    if (oldAvatarX !== avatarX || oldAvatarY !== avatarY) writeAvatarPointer();
    const avatarMoving = avatarX !== avatarTargetX || avatarY !== avatarTargetY;
    if (closing) {
      if (avatarMoving) frame = requestAnimationFrame(draw);
      return;
    }
    const follow = 1 - Math.exp(-9 * dt);
    x += (targetX - x) * follow;
    y += (targetY - y) * follow;
    // Exact critically damped spring. Retargeting preserves position and velocity.
    const distance = position - target;
    const speed = velocity + 18 * distance;
    const decay = Math.exp(-18 * dt);
    position = target + (distance + speed * dt) * decay;
    velocity = (velocity - 18 * speed * dt) * decay;
    if (Math.abs(position - target) + Math.abs(velocity) < .002) {
      position = target;
      velocity = 0;
    }
    if (Math.abs(targetX - x) + Math.abs(targetY - y) < .001) { x = targetX; y = targetY; }
    if (x !== previousX || y !== previousY) writePointer();
    if (x !== previousX || y !== previousY || position !== previousPosition) paint();
    if (position !== target || x !== targetX || y !== targetY || avatarMoving) frame = requestAnimationFrame(draw);
    else last = undefined;
  }

  function schedule() {
    if (frame === undefined && !profileDialog.hasAttribute("data-closing")) frame = requestAnimationFrame(draw);
  }

  function select(next, instant = false) {
    if (!layers.length) return;
    target = next;
    const current = wrap(target);
    if (contents.some((content, index) => index !== current && content.contains(document.activeElement))) {
      rail[current]?.focus({ preventScroll: true });
    }
    layers.forEach((layer, index) => {
      contents[index].inert = index !== current;
      layer.toggleAttribute("data-current", index === current);
      if (index === current) rail[index]?.setAttribute("aria-current", "page");
      else rail[index]?.removeAttribute("aria-current");
    });
    if (instant || motion?.matches) {
      position = target;
      velocity = 0;
      paint();
    } else schedule();
  }

  function jump(index) {
    if (profileFields.disabled || profileDialog.hasAttribute("data-closing")) return;
    let diff = index - wrap(target);
    if (Math.abs(diff) > layers.length / 2) diff -= Math.sign(diff) * layers.length;
    if (diff) select(target + diff);
  }
  rail.forEach((button, index) => button.addEventListener("click", () => jump(index)));
  layers.forEach((layer, index) => layer.addEventListener("click", () => jump(index)));
  profileDialog.addEventListener("wheel", event => {
    if (!layers.length || !event.deltaY || event.ctrlKey || profileFields.disabled || profileDialog.hasAttribute("data-closing")) return;
    if (event.target === profilePersona && profilePersona.scrollHeight > profilePersona.clientHeight) return;
    const content = event.target.closest?.(".profile-content");
    if (content && content.scrollHeight > content.clientHeight + 1 &&
        (event.deltaY < 0 ? content.scrollTop > 0 : content.scrollTop + content.clientHeight < content.scrollHeight - 1)) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
    const now = event.timeStamp;
    if (now - wheelTime > 160 || Math.sign(delta) !== Math.sign(wheelSum)) wheelSum = 0;
    wheelTime = now;
    wheelSum += delta;
    if (Math.abs(wheelSum) >= 36 && now - stepTime >= 150) {
      select(target + Math.sign(wheelSum));
      wheelSum = 0;
      stepTime = now;
    }
  }, { passive: false });

  profileDialog.addEventListener("pointermove", event => {
    if (motion?.matches || !profileDialog.open || profileDialog.hasAttribute("data-closing") || event.pointerType === "touch") return;
    bounds ??= profileDialog.getBoundingClientRect?.();
    if (!bounds?.width || !bounds.height) return;
    targetX = Math.max(-1, Math.min(1, 2 * (event.clientX - bounds.left) / bounds.width - 1));
    targetY = Math.max(-1, Math.min(1, 2 * (event.clientY - bounds.top) / bounds.height - 1));
    schedule();
  }, { passive: true });
  profileDialog.addEventListener("pointerleave", () => {
    targetX = targetY = 0;
    if (!motion?.matches && (x || y)) schedule();
  });

  function trackAvatar(event) {
    if (motion?.matches || !profileDialog.open || profileDialog.hasAttribute("data-closing") || event.pointerType === "touch") return;
    const box = chooseProfileAvatar.getBoundingClientRect();
    if (!box?.width || !box.height) return;
    avatarTargetX = Math.max(-1, Math.min(1, 2 * (event.clientX - box.left) / box.width - 1));
    avatarTargetY = Math.max(-1, Math.min(1, 2 * (event.clientY - box.top) / box.height - 1));
    schedule();
  }
  function leaveAvatar() {
    avatarTargetX = avatarTargetY = 0;
    if (avatarX || avatarY) schedule();
  }
  chooseProfileAvatar.addEventListener("pointerenter", trackAvatar, { passive: true });
  chooseProfileAvatar.addEventListener("pointermove", trackAvatar, { passive: true });
  chooseProfileAvatar.addEventListener("pointerleave", leaveAvatar);
  chooseProfileAvatar.addEventListener("pointercancel", leaveAvatar);
  profileDialog.addEventListener("pointerleave", leaveAvatar);

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(entries => {
      for (const entry of entries ?? []) {
        if (!entry?.target) continue;
        if (entry.target === plane) measure(entry.contentRect);
        if (entry.target === profileDialog) {
          const size = entry.borderBoxSize?.[0] ?? entry.contentRect;
          if (bounds && size && ((size.inlineSize ?? size.width) !== bounds.width ||
              (size.blockSize ?? size.height) !== bounds.height)) bounds = undefined;
        }
      }
    });
    observer.observe?.(profileDialog);
    if (plane) observer.observe?.(plane);
  }
  window.addEventListener("resize", () => { bounds = undefined; if (profileDialog.open) measure(); });
  window.addEventListener("blur", () => {
    if (profileDialog.open && !profileDialog.hasAttribute("data-closing")) settle();
  });
  function finishMotion() {
    if (!profileDialog.open) return;
    if (!profileDialog.hasAttribute("data-closing")) settle();
    unfold?.finish?.();
  }
  motion?.addEventListener?.("change", finishMotion);
  document.addEventListener("visibilitychange", () => { if (document.hidden) finishMotion(); });
  profileDialog.addEventListener("close", () => {
    if (profileDialog.open) return;
    unfold?.cancel?.();
    unfold = undefined;
    profileDialog.removeAttribute("data-closing");
    profileFields.inert = false;
    select(0, true);
    settle();
  });

  function fold(from, to, duration) {
    unfold?.cancel?.();
    unfold = undefined;
    if (motion?.matches || document.hidden || !layers.length || from === to) return;
    unfold = profileDialog.animate?.([
      { "--profile-unfold": String(from) }, { "--profile-unfold": String(to) }
    ], { duration, easing: "cubic-bezier(.22,.78,.18,1)", fill: "both" });
    return unfold;
  }

  return {
    open() {
      profileDialog.removeAttribute("data-closing");
      profileFields.inert = false;
      wheelSum = 0;
      wheelTime = stepTime = -Infinity;
      select(0, true);
      settle();
      measure();
      fold(0, 1, 420);
    },
    async close() {
      if (profileDialog.hasAttribute("data-closing")) return;
      profileDialog.setAttribute("data-closing", "");
      profileFields.inert = true;
      // Keep the lens pose during the fold while the local avatar pose returns to center.
      stopFrame();
      avatarTargetX = avatarTargetY = 0;
      if (avatarX || avatarY) frame = requestAnimationFrame(draw);
      const spread = unfold ? Number.parseFloat(getComputedStyle(profileDialog).getPropertyValue("--profile-unfold")) : 1;
      const exit = fold(Number.isFinite(spread) ? spread : 1, 0, 260);
      if (exit?.finished) await exit.finished.catch(() => {});
      if (profileDialog.open && profileDialog.hasAttribute("data-closing") && unfold === exit) profileDialog.close();
    },
    showIdentity() { select(0, true); }
  };
}
