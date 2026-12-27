/**
 * Lets the mouse move the content of a scrolling element. `onClick` is called
 * for a click next to the things in the scene.
 */
export function enableDragging(viewport, onClick) {
  let drag = null;
  viewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('.thing')) return;
    drag = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop, moved: false };
    viewport.setPointerCapture(event.pointerId);
  });
  viewport.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
    drag.moved ||= Math.hypot(dx, dy) > 4;
    viewport.scrollLeft = drag.left - dx;
    viewport.scrollTop = drag.top - dy;
  });
  viewport.addEventListener('pointerup', () => {
    if (drag && !drag.moved) onClick();
    drag = null;
  });
  viewport.addEventListener('pointercancel', () => (drag = null));
}

/**
 * Zooms with two fingers on a trackpad, or with Ctrl or Cmd and the mouse wheel.
 * A double click next to the things in the scene shows everything again.
 */
export function enableZooming(viewport, setZoom) {
  const pointOf = ({ clientX: x, clientY: y }) => ({ x, y });
  viewport.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return; // only scrolls
      event.preventDefault(); // the browser would zoom the whole page
      const pixels = event.deltaMode === 0 ? event.deltaY : event.deltaY * 30;
      setZoom(Math.exp(-Math.max(-40, Math.min(40, pixels)) / 100), pointOf(event));
    },
    { passive: false },
  );
  // Safari has its own events for this.
  let last = 1;
  viewport.addEventListener('gesturestart', (event) => {
    event.preventDefault();
    last = 1;
  });
  viewport.addEventListener('gesturechange', (event) => {
    event.preventDefault();
    setZoom(event.scale / last, pointOf(event));
    last = event.scale;
  });
  viewport.addEventListener('dblclick', (event) => {
    if (!event.target.closest('.thing')) setZoom(null);
  });
}
