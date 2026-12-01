// Vitest is linked into the copy, so Node would look for its coverage package next to the
// user's own install. This looks for that one package among Evidry's tools instead.
let from;

export function initialize(tools) {
  from = tools;
}

export function resolve(specifier, context, next) {
  const coverage = specifier === '@vitest/coverage-v8' || specifier.startsWith('@vitest/coverage-v8/');
  return next(specifier, coverage && from ? { ...context, parentURL: from } : context);
}
