/**
 * For "stays fast on hostile input" tests: how much longer `run` takes when
 * its input grows `factor` times, measured in the same process a moment
 * apart. A linear algorithm gives about `factor`, a quadratic one `factor`
 * squared.
 *
 * A fixed wall-clock limit fails on a slow or overloaded machine (the macOS
 * CI runner took 4 s for what takes 17 ms on Linux) and passes a quadratic
 * algorithm on a fast one. A ratio compares the code with itself on the
 * same machine at the same moment, so it holds on both. Each size runs
 * `repeats` times, alternating, and the fastest run of each counts, so a
 * pause (GC, a busy neighbour) that hits a single run does not count.
 *
 * Choose `size` so the small input takes a millisecond or more; below that,
 * timer resolution and fixed costs dominate.
 */
export function growthRatio(
  run: (size: number) => void,
  size: number,
  { factor = 8, repeats = 5 }: { factor?: number; repeats?: number } = {},
): number {
  run(size); // warm up: compile the code before measuring it
  let small = Infinity;
  let large = Infinity;
  for (let i = 0; i < repeats; i++) {
    small = Math.min(
      small,
      timed(() => run(size)),
    );
    large = Math.min(
      large,
      timed(() => run(size * factor)),
    );
  }
  return large / Math.max(small, 0.001);
}

/**
 * The bound a linear algorithm stays under, `factor` times three: room for
 * cache and GC effects on the bigger input, still far below the `factor`
 * squared of a quadratic one (24 against 64 for the default 8).
 */
export const LINEAR_GROWTH_LIMIT = (factor = 8): number => factor * 3;

function timed(fn: () => void): number {
  const started = performance.now();
  fn();
  return performance.now() - started;
}
