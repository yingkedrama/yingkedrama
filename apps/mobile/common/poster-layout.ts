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

// A landscape phone has very little vertical space for the two-pane player.
export function tabletLayout(width: number, height: number) {
  return width >= 768 && height >= 540;
}

export function gridWidth(
  width: number,
  columns: number,
  inset: number,
  gap: number,
) {
  return Math.max(
    1,
    Math.floor(
      (layoutViewportWidth(width) - inset - (columns - 1) * gap) / columns,
    ),
  );
}

// The tablet preview leaves an extra gutter after its last column.
export function detailEpisodeLayout(width: number, tablet: boolean) {
  const columns = tablet ? (width >= 1000 ? 12 : 8) : 5;
  const tileWidth = gridWidth(
    width,
    columns,
    tablet ? 148 : 40,
    tablet ? 18 : 9,
  );
  return { columns, tileWidth };
}
