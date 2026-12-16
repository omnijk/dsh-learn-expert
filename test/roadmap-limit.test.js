import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProgressStore } from '../src/store/progress-store.js';
import { LearnerRegistry } from '../src/store/learner-registry.js';
import { createLearnTools } from '../src/tools/learn-tools.js';

function makeNodes(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    title: `节点 ${i}`,
    description: `第 ${i} 个知识点`,
  }));
}

test('initial roadmap is hard-capped at 10 nodes; later insertNode is still allowed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-learn-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new ProgressStore(dir);

  await assert.rejects(
    () => store.createRoadmap({ topic: '太大的一份计划', nodes: makeNodes(11) }),
    /initial roadmap supports at most 10 nodes \(got 11\)/,
  );
  // A rejected creation writes nothing.
  assert.deepEqual(await store.listRoadmaps(), []);

  const ten = await store.createRoadmap({ topic: '刚好十个', nodes: makeNodes(10) });
  assert.equal(ten.nodes.length, 10);
  assert.equal(ten.nodes[0].status, 'active');

  // Later, gap-driven insertNode is intentionally not capped by the initial limit.
  await store.updateRoadmap(ten.id, 'insertNode', {
    node: { id: 'n10', title: '后来发现的新盲区', description: '动态补充' },
    afterNodeId: 'n0',
  });
  const afterInsert = await store.getRoadmap(ten.id);
  assert.equal(afterInsert.nodes.length, 11);
  assert.ok(afterInsert.nodes.some((node) => node.id === 'n10'));
});

test('maxInitialNodes is configurable and reachable through the tool + registry', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-learn-limit-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const registry = new LearnerRegistry({ fallbackRoot: dir, maxInitialNodes: 3 });
  const tools = createLearnTools({ registry, masteryThreshold: 80 });
  const tool = tools.find((item) => item.name === 'ai_learn_create_roadmap');
  await assert.rejects(
    () => tool.execute({ topic: '小步课程', nodes: makeNodes(4) }, {}),
    /at most 3 nodes \(got 4\)/,
  );
  const ok = await tool.execute({ topic: '小步课程', nodes: makeNodes(3) }, {});
  assert.equal(ok.nodes.length, 3);
});
