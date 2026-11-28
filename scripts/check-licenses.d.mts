export function isAllowed(license: unknown): boolean;
export function disallowed(lockfile: {
  packages: Record<string, { license?: string; dev?: boolean }>;
}): string[];
