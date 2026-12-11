import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FeaturedCarouselController,
  carouselIntervalMs,
  carouselLiftMs,
  carouselSettleMs,
} from '../common/featured-carousel';
import type { CarouselState } from '../common/featured-carousel';

test('automatic rotation brings the rear card forward before advancing the selected dot and wraps', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const states: CarouselState[] = [];
  const carousel = new FeaturedCarouselController((state) =>
    states.push(state),
  );
  carousel.setItems(['first', 'second']);
  carousel.setActive(true);
  t.after(() => carousel.destroy());
  t.mock.timers.tick(carouselIntervalMs);
  assert.deepEqual(carousel.state, { current: 0, target: 1, phase: 'lift' });
  t.mock.timers.tick(carouselLiftMs);
  assert.deepEqual(carousel.state, { current: 0, target: 1, phase: 'settle' });
  t.mock.timers.tick(carouselSettleMs);
  assert.deepEqual(carousel.state, { current: 1, target: 1, phase: 'idle' });
  t.mock.timers.tick(carouselIntervalMs);
  t.mock.timers.tick(carouselLiftMs);
  t.mock.timers.tick(carouselSettleMs);
  assert.equal(carousel.state.current, 0);
  assert.deepEqual(
    states.slice(-3).map((state) => state.phase),
    ['lift', 'settle', 'idle'],
  );
});

test('a single card and an empty response never start a rotation', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const carousel = new FeaturedCarouselController(() => {});
  carousel.setActive(true);
  for (const ids of [[], ['only']]) {
    carousel.setItems(ids);
    assert.equal(carousel.step(1), false);
    t.mock.timers.tick(carouselIntervalMs * 3);
    assert.equal(carousel.state.phase, 'idle');
    assert.equal(carousel.state.current, 0);
  }
  carousel.destroy();
});

test('rapid gestures and dot clicks cannot overlap rotations or select missing cards', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const carousel = new FeaturedCarouselController(() => {});
  carousel.setItems(['a', 'b', 'c']);
  carousel.setActive(true);
  t.after(() => carousel.destroy());
  for (const index of [-1, 0, 3, 0.5, Number.NaN])
    assert.equal(carousel.select(index), false);
  assert.equal(carousel.select(2), true);
  assert.equal(carousel.step(1), false);
  assert.equal(carousel.select(1), false);
  t.mock.timers.tick(carouselLiftMs);
  assert.equal(carousel.select(1), false);
  t.mock.timers.tick(carouselSettleMs);
  assert.equal(carousel.state.current, 2);
  assert.equal(carousel.step(-1), true);
  t.mock.timers.tick(carouselLiftMs);
  t.mock.timers.tick(carouselSettleMs);
  assert.equal(carousel.state.current, 1);
});

test('hiding the page or opening a sheet settles either animation phase and stops its timers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const phase of ['lift', 'settle']) {
    const states: CarouselState[] = [];
    const carousel = new FeaturedCarouselController((state) =>
      states.push(state),
    );
    carousel.setItems(['a', 'b']);
    carousel.setActive(true);
    carousel.select(1);
    if (phase === 'settle') t.mock.timers.tick(carouselLiftMs);
    carousel.hold();
    carousel.setActive(false);
    assert.deepEqual(carousel.state, { current: 1, target: 1, phase: 'idle' });
    const count = states.length;
    t.mock.timers.tick(carouselIntervalMs * 2);
    assert.equal(states.length, count);
    assert.equal(carousel.select(0), false);
    carousel.setActive(true);
    t.mock.timers.tick(carouselIntervalMs);
    assert.equal(carousel.state.phase, 'lift');
    assert.equal(carousel.state.target, 0);
    carousel.destroy();
  }
});

test('touching a card pauses automatic rotation and release starts a fresh interval', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const carousel = new FeaturedCarouselController(() => {});
  carousel.setItems(['a', 'b']);
  carousel.setActive(true);
  t.after(() => carousel.destroy());
  t.mock.timers.tick(carouselIntervalMs - 100);
  carousel.hold();
  t.mock.timers.tick(carouselIntervalMs);
  assert.equal(carousel.state.phase, 'idle');
  carousel.release();
  t.mock.timers.tick(carouselIntervalMs - 1);
  assert.equal(carousel.state.phase, 'idle');
  t.mock.timers.tick(1);
  assert.equal(carousel.state.phase, 'lift');
});

test('refreshed banners preserve the current card by ID and cancel obsolete transitions', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const carousel = new FeaturedCarouselController(() => {});
  carousel.setItems(['a', 'b', 'c']);
  carousel.setActive(true);
  t.after(() => carousel.destroy());
  carousel.select(1);
  carousel.setItems(['c', 'a']);
  assert.deepEqual(carousel.state, { current: 1, target: 1, phase: 'idle' });
  t.mock.timers.tick(carouselLiftMs + carouselSettleMs);
  assert.equal(carousel.state.current, 1);
  carousel.setItems(['new']);
  assert.deepEqual(carousel.state, { current: 0, target: 0, phase: 'idle' });
});

test('unmount cancels both the automatic timer and unfinished animation callbacks', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let updates = 0;
  const carousel = new FeaturedCarouselController(() => {
    updates++;
  });
  carousel.setItems(['a', 'b']);
  carousel.setActive(true);
  carousel.select(1);
  carousel.destroy();
  const count = updates;
  t.mock.timers.tick(carouselIntervalMs * 3);
  assert.equal(updates, count);
  assert.equal(carousel.step(1), false);
});
