// Where the small windows are: plain geometry in CSS pixels, no DOM.
export const RATIO = 16 / 9;
export const MIN_W = 200;
const GAP = 12;
const EDGE = 8;

/** The window inside the page: its size within the limits, its place fully visible. */
export function fit({ x, y, w }, view) {
  const maxW = Math.max(MIN_W, Math.min(view.width - 2 * EDGE, (view.height - 2 * EDGE) * RATIO));
  w = Math.min(maxW, Math.max(MIN_W, w));
  const h = w / RATIO;
  return { x: Math.min(view.width - w - EDGE, Math.max(EDGE, x)), y: Math.min(view.height - h - EDGE, Math.max(EDGE, y)), w };
}

/** The first free place for a new window: from the bottom right corner of `area` (the site's player) to the left, then
 * a row up. `taken` are the windows that are there. */
export function freePlace(taken, area, view, w = 320) {
  const h = w / RATIO, hit = r => taken.some(t => r.x < t.x + t.w + GAP / 2 && t.x < r.x + w + GAP / 2 && r.y < t.y + t.w / RATIO + GAP / 2 && t.y < r.y + h + GAP / 2);
  const right = Math.min(view.width, area.x + area.width) - EDGE, bottom = Math.min(view.height, area.y + area.height) - EDGE;
  for (let y = bottom - h; y > EDGE; y -= h + GAP) for (let x = right - w; x >= Math.max(EDGE, area.x); x -= w + GAP) if (!hit({ x, y })) return fit({ x, y, w }, view);
  return fit({ x: right - w - taken.length * 24, y: bottom - h - taken.length * 24, w }, view);
}

/** The window after its corner was dragged by (dx, dy); `corner` is 'nw', 'ne', 'sw' or 'se' and the opposite one stays. */
export function resize(start, corner, dx, dy, view) {
  const sx = corner.includes('e') ? 1 : -1, sy = corner.includes('s') ? 1 : -1;
  const right = start.x + start.w, bottom = start.y + start.w / RATIO;
  const room = Math.min(corner.includes('e') ? view.width - EDGE - start.x : right - EDGE, (corner.includes('s') ? view.height - EDGE - start.y : bottom - EDGE) * RATIO);
  const grow = (dx * sx + dy * sy * RATIO) / 2;
  const w = Math.max(MIN_W, Math.min(room, start.w + grow));
  return { x: corner.includes('e') ? start.x : right - w, y: corner.includes('s') ? start.y : bottom - w / RATIO, w };
}
