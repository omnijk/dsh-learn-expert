import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';

function sampleEvents() {
  return [
    {
      seq: 0,
      type: 'user/message',
      surfaceOp: 'append',
      data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我想学多 Agent 协作' }] },
    },
    {
      seq: 1,
      type: 'assistant/message',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'HIDDEN_REASONING_MUST_NOT_APPEAR' },
            { type: 'text', text: '先摸底几个问题。' },
            {
              type: 'tool-call',
              id: 'call_ask',
              name: 'ask_user_question',
              arguments: JSON.stringify({
                questions: [{ id: 'd1', question: '你了解多少？', options: [{ label: '零基础' }, { label: '用过一些' }] }],
              }),
            },
          ],
        },
      },
    },
    {
      seq: 2,
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        message: {
          role: 'tool',
          toolCallId: 'call_ask',
          content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'd1', selected: ['零基础'] }] }) }],
        },
      },
    },
  ];
}

test('ai_learn_export({format:"md"}) and GET /record produce the Markdown learning record from the bound session', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-learn-record-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = sampleEvents();
  const registeredTools = [];
  const routes = [];
  const ctx = {
    tools: { register(tool, options) { registeredTools.push(tool); return () => {}; } },
    get(name) {
      if (name === 'webServer') return { register(spec) { routes.push(spec); return () => {}; } };
      if (name === 'skills') return { register() { return () => {}; } };
      if (name === 'sessions') return { get(id) { return id === 'session-test' ? { snapshotEvents: () => events } : undefined; } };
      return undefined;
    },
    on() { return () => {}; },
    effect(fn) { fn(); },
  };
  const dispose = apply(ctx, { dataDir: dir, reviewReminder: 'off' });
  try {
    const byName = new Map(registeredTools.map((tool) => [tool.name, tool]));
    const exec = { agent: { session: { id: 'session-test' } } };
    const roadmap = await byName.get('ai_learn_create_roadmap').execute(
      {
        topic: '多 Agent 协作',
        nodes: [
          { id: 'roles', title: '分工与契约', description: '理解 Role-based 分工与契约' },
          { id: 'orchestration', title: '编排模式', description: '理解图编排与收敛性', prerequisites: ['roles'] },
        ],
      },
      exec,
    );
    const roadmapId = roadmap.id;

    const exported = await byName.get('ai_learn_export').execute({ format: 'md', roadmapId }, exec);
    assert.equal(exported.roadmapId, roadmapId);
    assert.equal(exported.topic, '多 Agent 协作');
    assert.equal(exported.transcriptIncluded, true);
    assert.equal(exported.fileName.startsWith('learn-expert-多-Agent-协作-'), true);
    assert.equal(exported.fileName.endsWith('.md'), true);
    assert.equal(exported.path, join(dir, 'exports', exported.fileName));
    assert.ok(exported.bytes > 500);

    const markdown = await readFile(exported.path, 'utf8');
    assert.match(markdown, /^# 多 Agent 协作 学习记录\n\n> 导出时间: \d{4}-\d{2}-\d{2} \d{2}:\d{2} \| 学习进度: 0\/2 已掌握\n\n## 对话记录\n/);
    assert.match(markdown, /\*\*用户\*\*: 我想学多 Agent 协作/);
    assert.match(markdown, /\*\*助手\*\*: 先摸底几个问题。/);
    assert.match(markdown, /### 提问\n\n1\. 你了解多少？\n   - A\. 零基础\n   - B\. 用过一些\n\n\*\*用户\*\*: \[Quiz Response\] 你了解多少？: d1: 零基础/);
    // No ai_learn_create_roadmap tool call was injected into the synthetic event
    // log, so the record falls back to the structured final route table.
    assert.match(markdown, /## 学习路线\n\n\| 知识点 \| 状态 \| 描述 \|/);
    assert.match(markdown, /\| 分工与契约 \| active \|/);
    assert.match(markdown, /\| 编排模式 \| locked \|/);
    assert.equal(markdown.includes('HIDDEN_REASONING_MUST_NOT_APPEAR'), false);

    // The JSON backup path is still the default and untouched.
    const jsonBackup = await byName.get('ai_learn_export').execute({}, exec);
    assert.equal(jsonBackup.path.endsWith('.dsh-learn.json'), true);
    assert.equal(jsonBackup.learnerId, 'default');
    const bundle = JSON.parse(await readFile(jsonBackup.path, 'utf8'));
    assert.equal(bundle.format, 'dsh-learn/bundle');
    assert.equal(bundle.files.some((file) => file.path.endsWith(`${roadmapId}.json`)), true);

    // HTTP download endpoint: same Markdown, attachment headers.
    let status = 0;
    let headers = {};
    let body = '';
    const route = routes[0];
    const req = {
      method: 'GET',
      url: `/dsh-learn-expert/api/record?learnerId=default&roadmapId=${encodeURIComponent(roadmapId)}`,
      headers: {},
    };
    const res = {
      writeHead(code, hdrs) { status = code; headers = hdrs; },
      end(text) { body = String(text); },
    };
    await route.handler(req, res);
    assert.equal(status, 200);
    assert.equal(headers['content-type'], 'text/markdown; charset=utf-8');
    assert.match(headers['content-disposition'], /^attachment; filename=".*"; filename\*=UTF-8''/);
    assert.match(decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(headers['content-disposition'])[1]), /^learn-expert-多-Agent-协作-\d{4}-\d{2}-\d{2}\.md$/);
    assert.match(body, /^# 多 Agent 协作 学习记录/);
    assert.match(body, /\*\*用户\*\*: 我想学多 Agent 协作/);
    assert.match(body, /### 提问/);

    // Path validation remains in force on the new endpoint.
    let badStatus = 0;
    const badRes = { writeHead(code) { badStatus = code; }, end() {} };
    await route.handler(
      { method: 'GET', url: '/dsh-learn-expert/api/record?learnerId=default&roadmapId=..%2F..%2Fescape', headers: {} },
      badRes,
    );
    assert.equal(badStatus, 400);
  } finally {
    if (typeof dispose === 'function') dispose();
  }
});
