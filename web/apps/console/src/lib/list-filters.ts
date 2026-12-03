/**
 * A query whose named filters are lists: what the list operations take,
 * each such filter matching any of its values.
 */
export type WithListFilters<T, K extends keyof T> = Omit<T, K> & {
  [P in K]?: Array<Exclude<T[P], undefined>>;
};

/**
 * The query with each named filter's value sent as a list of one. The
 * list operations take several values for these filters, while the
 * console's screens filter by one value at a time; a filter left unset
 * stays absent, so the request asks for no narrowing by it.
 */
export function withListFilters<T extends object, K extends keyof T>(
  query: T,
  names: readonly K[],
): WithListFilters<T, K> {
  const out: Partial<Record<keyof T, unknown>> = { ...query };
  for (const name of names) {
    delete out[name];
    const value = query[name];
    if (value !== undefined) out[name] = [value];
  }
  return out as WithListFilters<T, K>;
}
