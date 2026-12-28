import type { Playback } from './types';
export interface PlayerTransport {
  playback(id: string, deviceRequired?: boolean): Promise<Playback>;
  preparePlayback?(playback: Playback): Promise<Playback>;
  retryPlayback?(failure: unknown): boolean;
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
  authorizationMs: number;
};
// Independent of the native view: late authorizations and callbacks cannot replace a new episode.
export class PlaybackController {
  private generation = 0;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private renewingGeneration = 0;
  private leaseEnded = false;
  private preparing: Promise<void> = Promise.resolve();
  private hidden = false;
  active: ActivePlayback | null = null;
  constructor(
    private transport: PlayerTransport,
    private onLeaseEnd?: (generation: number, message: string) => void,
  ) {}
  async select(
    id: string,
    deviceRequired = false,
  ): Promise<ActivePlayback | null> {
    const generation = ++this.generation;
    void this.flush().catch(() => {});
    this.stopLease();
    this.release();
    this.active = null;
    this.leaseEnded = false;
    const authorizationStarted = Date.now();
    let authorization: Playback;
    try {
      authorization = await this.transport.playback(id, deviceRequired);
    } catch (failure) {
      if (this.disposed || this.hidden || generation !== this.generation)
        return null;
      if (!this.transport.retryPlayback?.(failure)) throw failure;
      // One bounded retry for a dropped authorization request at an episode boundary.
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
      if (this.disposed || this.hidden || generation !== this.generation)
        return null;
      authorization = await this.transport.playback(id, deviceRequired);
    }
    const authorizationMs = Math.max(
      0,
      Math.min(300000, Date.now() - authorizationStarted),
    );
    if (this.disposed || this.hidden || generation !== this.generation) {
      void this.transport
        .release?.(authorization.playbackSessionId)
        .catch(() => {});
      return null;
    }
    if (this.transport.preparePlayback) {
      const prepare = this.transport.preparePlayback;
      const pending = this.preparing.then(() => {
        if (this.disposed || this.hidden || generation !== this.generation)
          return null;
        return prepare(authorization);
      });
      this.preparing = pending.then(
        () => undefined,
        () => undefined,
      );
      let prepared: Playback | null;
      try {
        prepared = await pending;
      } catch (error) {
        void this.transport
          .release?.(authorization.playbackSessionId)
          .catch(() => {});
        if (this.disposed || this.hidden || generation !== this.generation)
          return null;
        throw error;
      }
      if (
        !prepared ||
        this.disposed ||
        this.hidden ||
        generation !== this.generation
      ) {
        void this.transport
          .release?.(authorization.playbackSessionId)
          .catch(() => {});
        return null;
      }
      authorization = prepared;
    }
    this.active = {
      generation,
      episodeId: id,
      authorization,
      sequence: 0,
      positionMs: authorization.positionMs,
      authorizationMs,
    };
    this.scheduleRenewal(this.active);
    return this.active;
  }
  private stopLease() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
  private release(a = this.active) {
    if (a)
      void this.transport
        .release?.(a.authorization.playbackSessionId)
        .catch(() => {});
  }
  private scheduleRenewal(a: ActivePlayback) {
    const remaining = Date.parse(a.authorization.expiresAt) - Date.now();
    this.scheduleLease(
      a.generation,
      Math.min(a.authorization.renewAfterSeconds * 1000, remaining - 5000),
    );
  }
  private scheduleLease(generation: number, delay: number) {
    if (!this.transport.renew || !this.current(generation)) return;
    this.stopLease();
    this.timer = setTimeout(
      () => void this.renewLease(generation),
      Math.max(1000, delay),
    );
  }
  private async renewLease(generation: number) {
    const a = this.active;
    if (
      !a ||
      !this.current(generation) ||
      !this.transport.renew ||
      this.renewingGeneration === generation
    )
      return;
    if (Date.parse(a.authorization.expiresAt) <= Date.now()) {
      this.endLease(generation);
      return;
    }
    this.renewingGeneration = generation;
    try {
      const lease = await this.transport.renew(
        a.authorization.playbackSessionId,
      );
      if (this.active !== a) return;
      const previousExpiry = a.authorization.expiresAt;
      a.authorization.expiresAt = lease.expiresAt;
      if (lease.expiresAt === previousExpiry)
        this.scheduleLease(
          generation,
          Date.parse(lease.expiresAt) - Date.now(),
        );
      else this.scheduleRenewal(a);
    } catch {
      if (!this.current(generation)) return;
      if (Date.parse(a.authorization.expiresAt) > Date.now() + 5000)
        this.scheduleLease(generation, 5000);
      else this.endLease(generation);
    } finally {
      if (this.renewingGeneration === generation) this.renewingGeneration = 0;
    }
  }
  private endLease(generation: number) {
    this.leaseEnded = true;
    this.release();
    this.onLeaseEnd?.(generation, '播放授权已结束，请重新播放');
  }
  current(generation: number) {
    return (
      !this.disposed &&
      !this.hidden &&
      !this.leaseEnded &&
      this.active?.generation === generation
    );
  }
  update(generation: number, positionMs: number) {
    if (Number.isFinite(positionMs) && this.current(generation) && this.active)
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
  interrupt(generation: number) {
    const active = this.active;
    if (!active || active.generation !== generation || this.leaseEnded)
      return false;
    this.stopLease();
    this.active = null;
    this.leaseEnded = true;
    ++this.generation;
    this.release(active);
    return true;
  }
  hide() {
    if (this.hidden || this.disposed) return;
    this.stopLease();
    this.hidden = true;
    ++this.generation;
    void this.flush().catch(() => {});
  }
  show() {
    this.hidden = false;
    const a = this.active;
    if (
      !a ||
      this.disposed ||
      this.leaseEnded ||
      !(Date.parse(a.authorization.expiresAt) > Date.now())
    )
      return null;
    this.scheduleRenewal(a);
    return a;
  }
  dispose() {
    if (this.disposed) return;
    this.stopLease();
    this.disposed = true;
    const a = this.active;
    if (a)
      void this.flush()
        .catch(() => {})
        .then(() => this.release(a));
    this.active = null;
  }
}
