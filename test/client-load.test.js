import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = join(here, '..', 'client.js');

test('client.js registers the final-report tool card and still loads with the v1.2.x registrations', () => {
  let definition = null;
  const window = { __ModuleLoader__: { load(def) { definition = def; } } };
  vm.runInNewContext(readFileSync(clientPath, 'utf8'), { window, console });
  assert.equal(definition.id, 'dsh-learn-expert');
  assert.equal(typeof definition.factory, 'function');

  class Component {
    constructor(props) { this.props = props; }
    setState() {}
  }
  const fakeReact = {
    Component,
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props, children }),
    useEffect() {},
    useMemo(fn) { return fn(); },
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
  };
  const mod = definition.factory((name) => {
    if (name === 'react') return fakeReact;
    throw new Error(`unexpected module: ${name}`);
  });
  assert.equal(Array.from(mod.inject).join(','), 'slots');

  const registrations = [];
  const slotCtx = {
    get(name) { return name === 'locale' ? null : undefined; },
    slots: {
      register(spec, component) {
        registrations.push({ spec, component });
        return `slot-${registrations.length}`;
      },
      inject(_name, fn) { return fn(); },
    },
  };
  mod.apply(slotCtx);
  const keys = registrations.map((r) => r.spec.key).filter(Boolean);
  assert.ok(keys.includes('ai_learn_final_report'));
  assert.ok(keys.includes('ai_learn_assess_mastery'));
});
