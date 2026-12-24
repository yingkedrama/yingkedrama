export type Point = { x: number; y: number };
export function discoverySwipe(
  start: Point,
  end: Point,
  width: number,
  direction: 1 | -1 = 1,
) {
  const horizontal = (start.x - end.x) * direction;
  const vertical = Math.abs(start.y - end.y);
  return (
    start.x > 28 &&
    start.x < width - 28 &&
    horizontal >= 72 &&
    horizontal > vertical * 1.5
  );
}

export function playbackSwipe(start: Point, end: Point) {
  const horizontal = Math.abs(end.x - start.x);
  const vertical = start.y - end.y;
  if (Math.abs(vertical) <= 90 || Math.abs(vertical) <= horizontal * 1.5)
    return 0;
  return vertical > 0 ? 1 : -1;
}
