// The first page can mount before Android reports its window dimensions.
export function layoutViewportWidth(windowWidth: number) {
  return Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 375;
}

// Floor before native pixel rounding so the last column stays inside its container.
export function posterColumnWidth(
  windowWidth: number,
  horizontalInset = 40,
  gap = 10,
) {
  return Math.max(1, Math.floor((windowWidth - horizontalInset - gap * 2) / 3));
}

// Resolve heights in pixels for native layout. Only featured artwork is landscape.
export function posterHeight(width: number) {
  return Math.max(1, Math.round((width * 4) / 3));
}

export function featuredHeight(width: number) {
  return Math.max(1, Math.round((width * 3) / 4));
}
