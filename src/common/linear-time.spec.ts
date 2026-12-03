import { growthRatio, LINEAR_GROWTH_LIMIT } from './__mocks__/linear-time.js';

describe('growthRatio', () => {
  let sink = 0;
  afterAll(() => expect(sink).not.toBeNaN());

  it('stays under the limit for a linear loop', () => {
    const linear = (n: number) => {
      for (let i = 0; i < n; i++) sink = (sink + i * 7) % 1_000_003;
    };
    expect(growthRatio(linear, 1_000_000)).toBeLessThan(LINEAR_GROWTH_LIMIT());
  });

  it('exceeds the limit for a quadratic loop', () => {
    const quadratic = (n: number) => {
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) sink = (sink + (i ^ j)) % 1_000_003;
    };
    expect(growthRatio(quadratic, 400, { repeats: 3 })).toBeGreaterThan(
      LINEAR_GROWTH_LIMIT(),
    );
  });
});
