export type Point = { x: number; y: number };
export function discoverySwipe(start: Point, end: Point, width: number) {
  const horizontal = start.x - end.x;
  const vertical = Math.abs(start.y - end.y);
  return (
    start.x > 28 &&
    start.x < width - 28 &&
    horizontal >= 72 &&
    horizontal > vertical * 1.5
  );
}
