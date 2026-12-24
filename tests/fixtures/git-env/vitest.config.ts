// The unit suite's own config, pointed at the one careless test beside it.
import base from '../../../vitest.config';

const careless = { ...base, test: { ...base.test, include: ['tests/fixtures/git-env/writes-with-inherited-git.ts'], exclude: [] } };

export default careless;
