import type { Banner } from './types';

export type FeaturedCard = Banner & {
  summary: string;
  meta: string;
};

export type CarouselState = {
  current: number;
  target: number;
  phase: 'idle' | 'lift' | 'settle';
};

export const carouselIntervalMs = 5000;
export const carouselLiftMs = 220;
export const carouselSettleMs = 320;

export class FeaturedCarouselController {
  state: CarouselState = { current: 0, target: 0, phase: 'idle' };
  private ids: string[] = [];
  private active = false;
  private held = false;
  private automatic: ReturnType<typeof setTimeout> | null = null;
  private animation: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly changed: (state: CarouselState) => void) {}

  setItems(ids: string[]) {
    if (this.ids.join(',') === ids.join(',')) return;
    const currentId = this.ids[this.state.current];
    this.clearTimers();
    this.ids = [...ids];
    const current = Math.max(
      0,
      ids.findIndex((id) => id === currentId),
    );
    this.update({ current, target: current, phase: 'idle' });
    this.schedule();
  }

  setActive(active: boolean) {
    if (active === this.active) return;
    this.active = active;
    this.clearTimers();
    if (!active) this.held = false;
    if (!active && this.state.phase !== 'idle') {
      this.update({
        current: this.state.target,
        target: this.state.target,
        phase: 'idle',
      });
    }
    this.schedule();
  }

  hold() {
    this.held = true;
    this.clearAutomatic();
  }

  release() {
    this.held = false;
    this.schedule();
  }

  select(target: number) {
    if (
      !this.active ||
      this.state.phase !== 'idle' ||
      !Number.isInteger(target) ||
      target < 0 ||
      target >= this.ids.length ||
      target === this.state.current
    )
      return false;
    this.clearAutomatic();
    this.update({ ...this.state, target, phase: 'lift' });
    this.animation = setTimeout(() => {
      this.update({ ...this.state, phase: 'settle' });
      this.animation = setTimeout(() => {
        this.animation = null;
        this.update({ current: target, target, phase: 'idle' });
        this.schedule();
      }, carouselSettleMs);
    }, carouselLiftMs);
    return true;
  }

  step(direction: 1 | -1) {
    if (this.ids.length < 2) return false;
    return this.select(
      (this.state.current + direction + this.ids.length) % this.ids.length,
    );
  }

  destroy() {
    this.active = false;
    this.clearTimers();
  }

  private update(state: CarouselState) {
    this.state = state;
    this.changed({ ...state });
  }

  private schedule() {
    this.clearAutomatic();
    if (
      this.active &&
      !this.held &&
      this.ids.length > 1 &&
      this.state.phase === 'idle'
    ) {
      this.automatic = setTimeout(() => {
        this.automatic = null;
        this.step(1);
      }, carouselIntervalMs);
    }
  }

  private clearAutomatic() {
    if (this.automatic !== null) clearTimeout(this.automatic);
    this.automatic = null;
  }

  private clearTimers() {
    this.clearAutomatic();
    if (this.animation !== null) clearTimeout(this.animation);
    this.animation = null;
  }
}
