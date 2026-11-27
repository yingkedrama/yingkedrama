import type { Playback } from './types';
export interface PlayerTransport {
  playback(id: string): Promise<Playback>;
  renew?(session: string): Promise<{ expiresAt: string }>;
  release?(session: string): Promise<unknown>;
  progress(
    session: string,
    sequence: number,
    position: number,
  ): Promise<unknown>;
}
export type ActivePlayback = {
  generation: number;
  episodeId: string;
  authorization: Playback;
  sequence: number;
  positionMs: number;
};
// Independent of the native view: late authorizations and callbacks cannot replace a new episode.
export class PlaybackController {
  private generation = 0;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  leaseError: string | null = null;
  private hidden = false;
  active: ActivePlayback | null = null;
  constructor(
    private transport: PlayerTransport,
    private onLeaseEnd?: (generation: number, message: string) => void,
  ) {}
  async select(id: string): Promise<ActivePlayback | null> {
    const generation = ++this.generation;
    void this.flush().catch(() => {});
    this.stopLease();
    this.release();
    this.active = null;
    this.leaseError = null;
    const authorization = await this.transport.playback(id);
    if (this.disposed || this.hidden || generation !== this.generation) {
      void this.transport
        .release?.(authorization.playbackSessionId)
        .catch(() => {});
      return null;
    }
    this.active = {
      generation,
      episodeId: id,
      authorization,
      sequence: 0,
      positionMs: authorization.positionMs,
    };
    this.scheduleLease(generation, authorization.renewAfterSeconds * 1000);
    return this.active;
  }
  private stopLease() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
  private release() {
    if (this.active)
      void this.transport
        .release?.(this.active.authorization.playbackSessionId)
        .catch(() => {});
  }
  private scheduleLease(generation: number, delay: number) {
    if (!this.transport.renew) return;
    this.timer = setTimeout(
      () => void this.renewLease(generation),
      Math.max(1000, delay),
    );
  }
  private async renewLease(generation: number) {
    const a = this.active;
    if (!a || !this.current(generation) || !this.transport.renew) return;
    try {
      const lease = await this.transport.renew(
        a.authorization.playbackSessionId,
      );
      if (!this.current(generation)) return;
      a.authorization.expiresAt = lease.expiresAt;
      this.scheduleLease(generation, a.authorization.renewAfterSeconds * 1000);
    } catch {
      if (!this.current(generation)) return;
      if (Date.parse(a.authorization.expiresAt) > Date.now() + 5000)
        this.scheduleLease(generation, 5000);
      else {
        this.leaseError = '播放授权已结束，请重新播放';
        this.release();
        this.onLeaseEnd?.(generation, this.leaseError);
      }
    }
  }
  current(generation: number) {
    return (
      !this.disposed && !this.hidden && this.active?.generation === generation
    );
  }
  update(generation: number, positionMs: number) {
    if (this.current(generation) && this.active)
      this.active.positionMs = Math.max(0, Math.round(positionMs));
  }
  async flush() {
    const a = this.active;
    if (a)
      await this.transport.progress(
        a.authorization.playbackSessionId,
        ++a.sequence,
        a.positionMs,
      );
  }
  hide() {
    this.stopLease();
    this.release();
    this.hidden = true;
    ++this.generation;
    void this.flush().catch(() => {});
  }
  show() {
    this.hidden = false;
  }
  dispose() {
    this.hide();
    this.disposed = true;
    this.active = null;
  }
}
