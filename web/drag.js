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
