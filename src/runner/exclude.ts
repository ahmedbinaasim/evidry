import picomatch from 'picomatch';

/**
 * Matches a repository path (with forward slashes) against the `exclude` setting. A pattern
 * without a slash matches a name in any folder. Case is ignored, which can only exclude more.
 */
export function excluder(patterns: readonly string[]): (path: string) => boolean {
  const options = { dot: true, nocase: true };
  const matchers = patterns.map((written) => {
    const pattern = written.replace(/^\.?\//, '').replace(/\/$/, '');
    const match = picomatch(pattern, options);
    return pattern.includes('/') ? match : (path: string) => match(path.slice(path.lastIndexOf('/') + 1));
  });
  return (path) => matchers.some((match) => match(path));
}
