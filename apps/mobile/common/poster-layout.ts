// The first page can mount before Android reports its window dimensions.
export function layoutViewportWidth(windowWidth: number) {
  return Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 375;
}

// Android can report a rounded viewport (e.g. 412dp for 1080px at 420dpi).
// Group first, then let flex divide the actual row width, including the last row.
export function gridRows<T>(items: readonly T[], columns: number) {
  const count = Number.isFinite(columns) ? Math.max(1, Math.floor(columns)) : 1;
  const rows: { offset: number; items: T[]; empty: number }[] = [];
  for (let offset = 0; offset < items.length; offset += count) {
    const row = items.slice(offset, offset + count);
    rows.push({ offset, items: row, empty: count - row.length });
  }
  return rows;
}

export function catalogColumns(width: number, tablet: boolean) {
  if (tablet) return width >= 1024 ? 6 : 4;
  return width >= 768 ? 4 : width >= 600 ? 3 : 2;
}

export function discoverHeroHeight(width: number, height: number) {
  const content = Math.max(1, layoutViewportWidth(width) - 32);
  const scaled = Math.max(1, Math.round((content * 212) / 361));
  if (height <= 0 || width <= height) return scaled;
  // Reserve the status area, header, top inset, bottom tabs and safe area.
  const available = height - (40 + 56 + 10 + 72 + 34);
  return Math.min(
    scaled,
    Math.max(96, Math.min(available, Math.round(height * 0.4))),
  );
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
