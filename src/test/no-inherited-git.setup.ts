/**
 * Vitest setup: no test starts while the environment names a git repository.
 *
 * Git exports GIT_DIR to a hook, and it beats both `cwd` and `git -C`. A test that builds a throwaway repository then
 * writes to the REAL one: twice under `git push` (last 2026-12-22) that left junk commits, `core.bare=true` and hooks
 * turned off. `.githooks/pre-push` clears these variables; this refuses the run if any other caller did not.
 */
const NAMES_A_REPOSITORY = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR'];

const inherited = NAMES_A_REPOSITORY.filter((k) => process.env[k] !== undefined);
if (inherited.length) {
  throw new Error(`Refusing to run tests: ${inherited.join(', ')} is set, so a test's git commands would write to that repository. Run: env ${inherited.map((k) => `-u ${k}`).join(' ')} <command>`);
}
