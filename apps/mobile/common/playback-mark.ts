// A playback session UUID is a lookup key, never the bearer token in the media URL.
export function traceLabel(session: string) {
  const hex = session.replace(/-/g, '').toUpperCase();
  return hex.slice(0, 16) + '\n' + hex.slice(16);
}

// Advance only on actual playback ticks. Stalls, seeks and background time do
// not consume an entire cycle or start a burst of overdue flashes.
export class PlaybackMark {
  private last = 0;
  private remaining = 1200 + Math.random() * 1800;
  private visible = false;

  tick(now: number) {
    if (this.last > 0)
      this.remaining -= Math.max(0, Math.min(500, now - this.last));
    this.last = now;
    if (this.remaining > 0) return undefined;
    this.visible = !this.visible;
    this.remaining = this.visible
      ? 1000 + Math.random() * 600
      : 9000 + Math.random() * 10000;
    return this.visible
      ? { x: 0.1 + Math.random() * 0.8, y: 0.2 + Math.random() * 0.5 }
      : null;
  }

  pause() {
    this.last = 0;
    if (this.visible) {
      this.visible = false;
      this.remaining = 1200 + Math.random() * 1800;
    }
  }
}
