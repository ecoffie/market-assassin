import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NEW_VERSION_TEXT, versionCheck } from '../../app/admin/orbital/new-version.js';

describe('a tab open across a release offers a reload', () => {
  it('the first known build is remembered; a different later build is stale', () => {
    const a = versionCheck(null, 'aaa');
    expect(a).toEqual({ loaded: 'aaa', stale: false });
    expect(versionCheck(a.loaded, 'aaa').stale).toBe(false);
    expect(versionCheck(a.loaded, 'bbb')).toEqual({ loaded: 'aaa', stale: true });
  });
  it('an unknown build never triggers it, and does not erase what was loaded', () => {
    expect(versionCheck(null, null)).toEqual({ loaded: null, stale: false });
    expect(versionCheck('aaa', null)).toEqual({ loaded: 'aaa', stale: false });
    expect(versionCheck(null, null).loaded).toBeNull();
    expect(versionCheck(versionCheck(null, null).loaded, 'bbb')).toEqual({ loaded: 'bbb', stale: false }); // first known build after unknowns
  });
  it('the scene shows the offer and reloads only on click', () => {
    const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
    expect(src).toMatch(/import \{ versionCheck \} from '\.\/new-version\.js';/);
    expect(src).toMatch(/versionCheck\(loadedBuild, s\.build\)/);
    expect(src).toMatch(/id=\\"newVer\\" type=\\"button\\" hidden/);
    expect(src.match(/location\.reload\(\)/g)).toHaveLength(1);
    expect(src).toMatch(/nv\.onclick = \(\) => location\.reload\(\)/);
    expect(NEW_VERSION_TEXT).toBe('New version of Orbital · Reload');
  });
});
