export function historyPageSize(port) {
  return Math.min(80, Math.max(16, Math.ceil((port.clientHeight || window.innerHeight || 600) / 36) * 2));
}
// Keep one lightweight position per loaded message. Its measured height survives removal
// of the message body, so both navigation and native scroll anchoring still address the row.
function viewportAnchor(port, list, fallback = null) {
  const children = list.children, top = port.getBoundingClientRect().top;
  let lo = 0, hi = children.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (children[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  return children[lo] ?? fallback;
}

export function capturePrependAnchor(port, list, first, wheel, alignBody = false) {
  if (!first) return;
  const row = viewportAnchor(port, list, first);
  const body = alignBody && row.querySelector(".row-body");
  const reference = body && body.getBoundingClientRect().height ? body : row;
  const top = reference.getBoundingClientRect().top, oldScrollTop = port.scrollTop;
  return () => restoreScrollAnchor(port, reference, top, oldScrollTop, wheel);
}

function restoreScrollAnchor(port, row, top, oldScrollTop, wheel) {
  const delta = row.getBoundingClientRect().top - top;
  // Measuring layout can itself apply Chromium's native scroll anchoring.
  if (Math.abs(delta) > .25) port.scrollTop = port.scrollTop + delta;
  wheel?.shift?.(port.scrollTop - oldScrollTop);
}

export function historyWindow(port, list, mount, park, wheel, isJumping) {
  if (typeof IntersectionObserver !== "function" || !document.createDocumentFragment) return;
  const arrivals = new WeakMap();
  let focused;
  function show(row) {
    if (!row.dataset.parked) return;
    delete row.dataset.parked;
    row.style.height = "";
    mount(row, performance.now() < arrivals.get(row));
    arrivals.delete(row);
  }
  let columns = 24;
  const size = new ResizeObserver(([entry]) => {
    if (entry.contentRect?.width) columns = Math.max(12, Math.floor(entry.contentRect.width / 16));
  });
  size.observe(port);
  const observer = new IntersectionObserver(records => {
    if (!port.clientHeight) return;
    const oldScrollTop = port.scrollTop;
    const atBottom = oldScrollTop + port.clientHeight >= port.scrollHeight - 2;
    const changes = [];
    const latest = new Map(records.map(({ target, isIntersecting }) => [target, isIntersecting]));
    for (const [row, isIntersecting] of latest) {
      if (row.parentNode !== list || isIntersecting !== Boolean(row.dataset.parked)) continue;
      if (!isIntersecting && row.contains(document.activeElement)) {
        focused = row;
        continue;
      }
      changes.push([row, isIntersecting, isIntersecting ? 0 : row.getBoundingClientRect().height]);
    }
    if (!changes.length) return;
    const anchor = atBottom ? null : viewportAnchor(port, list);
    const y = anchor?.getBoundingClientRect().top;
    for (const [row, entering, height] of changes) {
      if (entering) {
        show(row);
      } else {
        row.style.height = height + "px";
        row.dataset.parked = "true";
        park(row);
      }
    }
    if (isJumping?.()) return;
    if (anchor) restoreScrollAnchor(port, anchor, y, oldScrollTop, wheel());
    else if (atBottom) {
      port.scrollTop = Math.max(0, port.scrollHeight - port.clientHeight);
      wheel()?.shift?.(port.scrollTop - oldScrollTop);
    }
  }, { root: port, rootMargin: "600px 0px" });
  list.addEventListener("focusout", () => {
    if (focused?.parentNode === list) {
      observer.unobserve(focused);
      observer.observe(focused);
    }
    focused = undefined;
  });
  return {
    mount: show,
    observe(row, text = "", animated = false) {
      let lines = 0;
      for (const line of (text || "").split("\n")) lines += Math.max(1, Math.ceil(line.length / columns));
      row.style.height = (24 + 22 * lines) + "px";
      row.dataset.parked = "true";
      if (animated) arrivals.set(row, performance.now() + 350);
      observer.observe(row);
    },
    unobserve: row => observer.unobserve(row),
    reset() { focused = undefined; observer.disconnect(); },
  };
}

export function attachSmoothWheelScroll(container, layers, syncPosition, hasEarlier, preload, { panelCovered, motionPreference }) {
  if (!container) return { cancel() {} };
  let frame;
  let lastTime = 0;
  let currentTop = 0;
  let velocity = 0;
  let overscroll = 0;
  let overVel = 0;
  let pull = 0;
  let releaseAt = 0;
  const maxPull = 96;
  const wheelIdleDelay = 200;
  const scrollDamping = 7.6;

  function maxScroll() {
    return Math.max(0, (container.scrollHeight || 0) - (container.clientHeight || 0));
  }

  function applyOverscroll(value) {
    const transform = value ? `translate3d(0, ${value.toFixed(2)}px, 0)` : "";
    if (layers[0].style.transform === transform) return;
    const willChange = value ? "transform" : "";
    for (const { style } of layers) {
      if (style.willChange !== willChange) style.willChange = willChange;
      style.transform = transform;
    }
    syncPosition();
  }

  function pullBy(distance, now) {
    const limit = Math.sign(distance) * maxPull;
    const held = now < releaseAt ? pull : overscroll;
    const start = held * limit > 0 ? held : 0;
    // Each wheel turn closes a fraction of the remaining gap to the limit.
    const fraction = -Math.expm1(-Math.abs(distance) / 240);
    pull = start + (limit - start) * fraction;
    releaseAt = now + wheelIdleDelay;
  }

  function cancel() {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
    velocity = 0;
    overscroll = 0;
    overVel = 0;
    pull = 0;
    releaseAt = 0;
    lastTime = 0;
    applyOverscroll(0);
  }

  function step(now) {
    frame = undefined;
    if (document.hidden || panelCovered(container) || motionPreference?.matches) {
      cancel();
      return;
    }
    const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 1 / 60;
    lastTime = now;

    if (Math.abs(velocity) > 0.1) {
      const actualTop = container.scrollTop;
      if (Math.abs(actualTop - currentTop) > 1) currentTop = actualTop;
      const decay = Math.exp(-scrollDamping * dt);
      const nextTop = currentTop + velocity * (1 - decay) / scrollDamping;
      velocity *= decay;
      currentTop = Math.max(0, Math.min(maxScroll(), nextTop));
      const overflow = nextTop - currentTop;
      if (overflow) {
        if (overflow < 0 && hasEarlier()) {
          // Resume the outstanding wheel motion when prepending restores room above the anchor.
          container.scrollTop = currentTop;
          syncPosition();
          velocity = Math.max(-4400, velocity + overflow * scrollDamping);
          lastTime = 0;
          Promise.resolve().then(preload);
          return;
        }
        const remaining = overflow * velocity > 0 ? velocity / scrollDamping : 0;
        pullBy(-(overflow + remaining), now);
        velocity = 0;
      }
      container.scrollTop = currentTop;
      syncPosition();
    }

    if (now >= releaseAt) pull = 0;
    if (pull || overscroll || overVel) {
      // A critically damped spring follows the held pull and settles back at zero.
      const rate = pull ? 30 : 19;
      const offset = overscroll - pull;
      const decay = Math.exp(-rate * dt);
      const motion = (overVel + rate * offset) * dt;
      overscroll = pull + (offset + motion) * decay;
      overVel = (overVel - rate * motion) * decay;
      if (!pull && Math.abs(overscroll) < 0.12 && Math.abs(overVel) < 2) {
        overscroll = 0;
        overVel = 0;
      }
      applyOverscroll(overscroll);
    }

    if (Math.abs(velocity) < 6 && !pull && overscroll === 0 && overVel === 0) {
      velocity = 0;
      lastTime = 0;
      return;
    }
    frame = requestAnimationFrame(step);
  }

  container.addEventListener("wheel", (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || motionPreference?.matches) return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const max = maxScroll();

    let delta = event.deltaY;
    if (event.deltaMode === 1) delta *= 24;
    else if (event.deltaMode === 2) delta *= Math.max(200, container.clientHeight * 0.85);
    if (!delta) return;

    const pushingTop = container.scrollTop <= 0.5 && delta < 0;
    const pushingBottom = container.scrollTop >= max - 0.5 && delta > 0;
    const pushingBoundary = pushingTop || pushingBottom || max <= 0;

    // Leave mid-list precision trackpad micro-deltas native; always cushion boundaries elastically
    if (!pushingBoundary && event.deltaMode === 0 && Math.abs(delta) < 28 && !frame) return;

    event.preventDefault();
    if (!frame) {
      currentTop = container.scrollTop;
      lastTime = 0;
    }

    if (pushingBoundary && !(pushingTop && hasEarlier())) {
      currentTop = container.scrollTop;
      velocity = 0;
      pullBy(-delta, performance.now());
    } else {
      releaseAt = 0;
      if (velocity * delta < 0) velocity *= 0.25;
      velocity = Math.max(-4400, Math.min(4400, velocity + delta * 8.5));
    }
    if (!frame) frame = requestAnimationFrame(step);
  }, { passive: false });

  container.addEventListener("pointerdown", cancel, { passive: true });
  container.addEventListener("touchstart", cancel, { passive: true });
  container.addEventListener("keydown", (event) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) cancel();
  });
  motionPreference?.addEventListener?.("change", () => { if (motionPreference.matches) cancel(); });

  return { cancel, shift(delta) {
    currentTop += delta;
    if (!frame && velocity < 0 && delta > 0 && container.scrollTop > 0) frame = requestAnimationFrame(step);
  } };
}
