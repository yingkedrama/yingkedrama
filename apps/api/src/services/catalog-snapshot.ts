const generations = { home: 0, categories: 0 };
type Name = keyof typeof generations;
export function invalidateCatalog(name: Name) {
  generations[name]++;
}

// Only the fixed public snapshots use this short-lived local read cache.
export function memoizeCatalog<T>(name: Name, load: () => Promise<T>) {
  let recent: { expires: number; generation: number; value: T } | undefined;
  let flight: { generation: number; pending: Promise<T> } | undefined;
  return () => {
    const generation = generations[name];
    if (
      recent &&
      recent.generation === generation &&
      recent.expires > Date.now()
    )
      return Promise.resolve(recent.value);
    if (flight?.generation === generation) return flight.pending;
    const pending = load()
      .then((value) => {
        if (generations[name] === generation)
          recent = {
            generation,
            value,
            expires: Date.now() + 2000 + Math.random() * 1000,
          };
        return value;
      })
      .finally(() => {
        if (flight?.pending === pending) flight = undefined;
      });
    flight = { generation, pending };
    return pending;
  };
}
