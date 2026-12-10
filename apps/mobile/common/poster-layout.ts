// Floor before native pixel rounding so the last column stays inside its container.
export function posterColumnWidth(
  windowWidth: number,
  horizontalInset = 40,
  gap = 10,
) {
  return Math.max(1, Math.floor((windowWidth - horizontalInset - gap * 2) / 3));
}
