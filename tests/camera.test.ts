import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { CameraController, quatFromDirection } from '../src/viewport/camera';

const elevation = (c: CameraController) => (Math.asin(c.viewDir().z) * 180) / Math.PI;

describe('camera orbit', () => {
  it('never gets stuck below the horizon and never crosses a pole', () => {
    const c = new CameraController();
    c.setSize(800, 600);
    // looking from below
    c.quat.copy(quatFromDirection(new Vector3(1, -1, -3)));
    c.update();
    const e0 = elevation(c);
    expect(e0).toBeLessThan(-60);
    // drag down = reveal the top = eye goes up
    for (let i = 0; i < 40; i++) c.orbit(0, 10);
    expect(elevation(c)).toBeGreaterThan(e0 + 60);
    // keep dragging: clamps just below the north pole
    for (let i = 0; i < 200; i++) c.orbit(3, 10);
    expect(elevation(c)).toBeGreaterThan(85);
    expect(elevation(c)).toBeLessThanOrEqual(90);
    // and back down past the horizon to the south pole
    for (let i = 0; i < 400; i++) c.orbit(-2, -10);
    expect(elevation(c)).toBeLessThan(-85);
    // from the south pole it comes back up
    for (let i = 0; i < 30; i++) c.orbit(0, 10);
    expect(elevation(c)).toBeGreaterThan(-75);
  });

  it('starting exactly at the top view can orbit away', () => {
    const c = new CameraController();
    c.setSize(800, 600);
    c.quat.copy(quatFromDirection(new Vector3(0, 0, 1)));
    c.update();
    for (let i = 0; i < 20; i++) c.orbit(0, -10);
    expect(elevation(c)).toBeLessThan(70);
  });
});
