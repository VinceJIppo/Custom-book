/**
 * A small stand-in for React's hooks, enough to run a client component's effects in a test without
 * a browser (there is no DOM here): `render` calls the component like React would, drawing it again
 * while it sets state during the draw, then runs the effects whose dependencies changed (after the
 * cleanup of their last run). State set later (in an effect or a click) shows on the next render.
 * Use it from a vi.mock("react") that returns `{ ...realReact, ...harness.hooks }`.
 */
type Effect = () => void | (() => void);

export function makeHookHarness() {
  const slots: unknown[] = [];
  const effects: Array<{ deps?: readonly unknown[]; cleanup?: void | (() => void) }> = [];
  let pending: Array<{ k: number; fn: Effect; deps?: readonly unknown[] }> = [];
  let slot = 0;
  let effect = 0;
  let drawing = false;
  let redraw = false;

  const hooks = {
    useState<T>(init: T | (() => T)) {
      const k = slot++;
      if (!(k in slots)) slots[k] = typeof init === "function" ? (init as () => T)() : init;
      const set = (v: T | ((prev: T) => T)) => {
        const next = typeof v === "function" ? (v as (prev: T) => T)(slots[k] as T) : v;
        if (Object.is(next, slots[k])) return;
        slots[k] = next;
        if (drawing) redraw = true;
      };
      return [slots[k] as T, set] as const;
    },
    useRef<T>(init: T) {
      const k = slot++;
      if (!(k in slots)) slots[k] = { current: init };
      return slots[k] as { current: T };
    },
    useEffect(fn: Effect, deps?: readonly unknown[]) {
      const k = effect++;
      const last = effects[k];
      if (!last || !deps || !last.deps || deps.length !== last.deps.length || deps.some((d, j) => !Object.is(d, last.deps![j]))) pending.push({ k, fn, deps });
    },
    useTransition() {
      return [false, (fn: () => void) => fn()] as const;
    },
  };

  function render<P>(component: (props: P) => unknown, props: P): unknown {
    let out: unknown;
    let tries = 0;
    do {
      if (++tries > 25) throw new Error("The component keeps setting state while it draws");
      redraw = false;
      slot = 0;
      effect = 0;
      pending = [];
      drawing = true;
      try {
        out = component(props);
      } finally {
        drawing = false;
      }
    } while (redraw);
    for (const p of pending) {
      const last = effects[p.k]?.cleanup;
      if (typeof last === "function") last();
      effects[p.k] = { deps: p.deps, cleanup: p.fn() };
    }
    return out;
  }

  /** Runs every effect's cleanup, as an unmount does. */
  function unmount() {
    for (const e of effects) if (typeof e?.cleanup === "function") e.cleanup();
    effects.length = 0;
  }

  return { hooks, render, unmount };
}
