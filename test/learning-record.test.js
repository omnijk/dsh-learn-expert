import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contentDisposition,
  defaultRecordFileName,
  formatLocalDateTime,
  messagesFromSessionEvents,
  renderLearningRecord,
  renderTranscript,
  sanitizeFilePart,
} from '../src/learning-record.js';

const ROADMAP = {
  id: 'agents-abc',
  topic: '多 Agent 协作架构与简历实战优化',
  nodes: [
    {
      id: 'roles',
      title: '分工与契约',
      description: '理解多 Agent 协作中“分工”与“契约”的本质。',
      status: 'mastered',
      mastery: { accuracy: 90, depth: 88, transfer: 82, discrimination: 86, total: 87, rationale: '学员能自己解释分工契约' },
    },
    {
      id: 'orchestration',
      title: '编排模式',
      description: '学习顺序执行、并联协作与循环迭代的编排逻辑。',
      status: 'mastered',
      mastery: { accuracy: 62, depth: 58, transfer: 55, discrimination: 60, total: 59, rationale: '把两种通信模式混为一谈' },
    },
  ],
  finalExam: {
    attempt: 1,
    status: 'completed',
    questions: [
      { id: 'q1', text: '如果 Reviewer 没有自己的 System Prompt，会怎样？', nodeIds: ['roles'], level: 2 },
      { id: 'q2', text: '消息传递和状态共享的区别是什么？', nodeIds: ['orchestration'], level: 1 },
    ],
    attempts: [
      { questionId: 'q1', answer: '它会退化成复读机，找问题不聚焦', correct: true, at: 1 },
      {
        questionId: 'q2',
        answer: '好像差不多',
        correct: false,
        cause: 'concept-confusion',
        correctAnswer: '消息传递像接力，状态共享像 Redux 的全局状态',
        explanation: '没有抓住是否有单一共享状态这一点',
        at: 2,
      },
    ],
    report: {
      summary: '分工与契约真正掌握，编排模式还需要补。',
      nodes: [
        { nodeId: 'roles', verdict: 'solid', evidence: '能自己说出“没有角色定义会退化成复读机”' },
        { nodeId: 'orchestration', verdict: 'gap', evidence: '"好像差不多"——把两种通信模式混为一谈' },
      ],
      strengths: ['角色隔离的必要性'],
      gaps: ['消息传递 vs 状态共享'],
      misconceptions: ['以为两种通信模式差不多'],
      nextSteps: ['重学编排模式：先画共享状态与消息传递的数据流图'],
      stats: { totalNodes: 2, solidNodes: 1, partialNodes: 0, gapNodes: 1, questions: 2, answers: 2, correct: 1 },
    },
  },
};

function sampleMessages() {
  const routeNodes = ROADMAP.nodes.map((node, index) => ({
    ...node,
    status: index === 0 ? 'active' : 'locked',
    mastery: undefined,
  }));
  return [
    { role: 'system', content: [{ type: 'text', text: 'SYSTEM_PROMPT_SHOULD_NOT_APPEAR' }] },
    { role: 'developer', content: [{ type: 'text', text: 'DEVELOPER_SHOULD_NOT_APPEAR' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '快速教我多 Agent 协作，并出题帮我吃透。' }] },
    {
      role: 'user',
      source: { kind: 'skill-catalog' },
      content: [{ type: 'text', text: '<system-reminder>SECRET_SKILL_CATALOG</system-reminder>' }],
    },
    { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'TIME_REMINDER_SHOULD_NOT_APPEAR' }] },
    { role: 'user', source: { kind: 'user-approval' }, content: [{ type: 'text', text: 'APPROVAL_SHOULD_NOT_APPEAR' }] },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'PRIVATE_REASONING_SHOULD_NOT_APPEAR' },
        { type: 'text', text: '先摸底几个问题，了解你的起点。👇' },
        {
          type: 'tool-call',
          id: 'call_ask1',
          name: 'ask_user_question',
          arguments: JSON.stringify({
            questions: [
              {
                id: 'd1',
                question: '你用过哪些多 Agent 编排方式？',
                options: [
                  { label: 'LangGraph', description: '图编排' },
                  { label: '完全没用过', description: '从零开始' },
                ],
              },
              { id: 'd2', question: '你更想先弄懂哪一部分？', options: [{ label: '分工与契约' }, { label: '编排模式' }] },
            ],
          }),
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_ask1',
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            answers: [
              { id: 'd1', selected: ['LangGraph'], custom: '也用过 CrewAI' },
              { id: 'd2', selected: ['分工与契约'] },
            ],
          }),
        },
      ],
    },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: '好的，我为你规划了这条学习路线。' },
        {
          type: 'tool-call',
          id: 'call_route',
          name: 'ai_learn_create_roadmap',
          arguments: JSON.stringify({ topic: ROADMAP.topic, nodes: routeNodes }),
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_route',
      content: [{ type: 'text', text: JSON.stringify({ id: ROADMAP.id, topic: ROADMAP.topic, nodes: routeNodes }) }],
    },
    { role: 'assistant', content: [{ type: 'text', text: '我们先讲分工与契约。\n\n**核心逻辑：** 每个 Agent 有独立的 System Prompt。' }] },
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          id: 'call_master',
          name: 'ai_learn_assess_mastery',
          arguments: JSON.stringify({
            roadmapId: ROADMAP.id,
            nodeId: 'roles',
            scores: { accuracy: 90, depth: 88, transfer: 82, discrimination: 86 },
            rationale: '学员能自己解释分工契约',
          }),
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_master',
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            mastery: { accuracy: 90, depth: 88, transfer: 82, discrimination: 86, total: 87 },
            action: 'unlock',
            nodeStatus: 'mastered',
          }),
        },
      ],
    },
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', id: 'call_pwsh', name: 'pwsh', arguments: JSON.stringify({ command: 'echo TOOL_OUTPUT_SHOULD_NOT_APPEAR' }) },
      ],
    },
    { role: 'tool', toolCallId: 'call_pwsh', content: [{ type: 'text', text: 'TOOL_OUTPUT_SHOULD_NOT_APPEAR' }] },
    { role: 'assistant', content: [{ type: 'text', text: '恭喜，你已经掌握了分工与契约。' }] },
  ];
}

test('renderTranscript produces the reference-style diary blocks and strips internal chatter', () => {
  const md = renderTranscript(sampleMessages(), ROADMAP);
  assert.match(md, /\*\*用户\*\*: 快速教我多 Agent 协作，并出题帮我吃透。/);
  assert.match(md, /\*\*助手\*\*: 先摸底几个问题，了解你的起点。👇/);
  assert.match(md, /### 提问\n\n1\. 你用过哪些多 Agent 编排方式？\n   - A\. LangGraph — 图编排\n   - B\. 完全没用过 — 从零开始/);
  assert.match(md, /2\. 你更想先弄懂哪一部分？\n   - A\. 分工与契约\n   - B\. 编排模式/);
  assert.match(md, /\*\*用户\*\*: \[Quiz Response\] 你用过哪些多 Agent 编排方式？ \/ 你更想先弄懂哪一部分？: d1: LangGraph；也用过 CrewAI \| d2: 分工与契约/);
  assert.match(md, /### 学习路线\n\n\| 知识点 \| 状态 \| 描述 \|\n\|---\|---\|---\|/);
  assert.match(md, /\| 分工与契约 \| active \| 理解多 Agent 协作中“分工”与“契约”的本质。 \|/);
  assert.match(md, /\| 编排模式 \| locked \| 学习顺序执行、并联协作与循环迭代的编排逻辑。 \|/);
  assert.match(md, /### 掌握度评估 — 分工与契约 \(通过\)\n- 掌握度: 87\/100（准确性 90 · 深度 88 · 迁移 82 · 辨别 86）\n- 总结: 学员能自己解释分工契约/);
  assert.match(md, /\*\*助手\*\*: 恭喜，你已经掌握了分工与契约。/);

  for (const leaked of [
    'SYSTEM_PROMPT_SHOULD_NOT_APPEAR',
    'DEVELOPER_SHOULD_NOT_APPEAR',
    'SECRET_SKILL_CATALOG',
    'TIME_REMINDER_SHOULD_NOT_APPEAR',
    'APPROVAL_SHOULD_NOT_APPEAR',
    'PRIVATE_REASONING_SHOULD_NOT_APPEAR',
    'TOOL_OUTPUT_SHOULD_NOT_APPEAR',
  ]) {
    assert.equal(md.includes(leaked), false, `transcript leaked ${leaked}`);
  }
});

test('renderLearningRecord renders the complete Markdown study record', () => {
  const exportedAt = new Date(2026, 11, 16, 12, 31).getTime();
  const notes = [
    {
      nodeId: 'roles',
      title: '分工与契约',
      content: [
        '# 分工与契约',
        '',
        '> roadmap: 多 Agent 协作架构与简历实战优化 (agents-abc) ｜ node: roles ｜ updated: 2026-12-16T04:00:00.000Z',
        '',
        '## 学习者自己的表述',
        '> 每个 Agent 有自己擅长的领域，它们之间需要契约。',
        '',
        '## 笔记',
        '**Role-based 隔离**：System Prompt 决定视角；Input/Output Schema 决定沟通格式。',
      ].join('\n'),
    },
  ];
  const md = renderLearningRecord({
    roadmap: ROADMAP,
    learnerId: 'default',
    messages: sampleMessages(),
    notes,
    exportedAt,
  });

  assert.equal(
    md.startsWith('# 多 Agent 协作架构与简历实战优化 学习记录\n\n> 导出时间: 2026-12-16 12:31 | 学习进度: 2/2 已掌握\n\n## 对话记录\n\n'),
    true,
  );
  assert.match(md, /## 对话记录/);
  assert.match(md, /\*\*用户\*\*: 快速教我多 Agent 协作/);
  assert.match(md, /### 学习路线/);
  assert.match(md, /### 掌握度评估 — 分工与契约 \(通过\)/);
  // No duplicate fallback sections when the transcript already has them.
  assert.equal(/^## 学习路线$/m.test(md), false);
  assert.equal(/^## 掌握度评估$/m.test(md), false);

  // Saved notes are demoted under their node heading and stripped of internal metadata.
  assert.match(md, /## 学习笔记\n\n### 分工与契约\n\n#### 学习者自己的表述/);
  assert.match(md, /学员能自己解释分工契约/);
  assert.equal(md.includes('> roadmap:'), false);

  // Final quiz knowledge report.
  assert.match(md, /## 结业测验 · 知识盘查\n\n> 分工与契约真正掌握，编排模式还需要补。\n\n\*\*扎实 1 · 半懂 0 · 没掌握 1\*\*/);
  assert.match(md, /\| 分工与契约 \| 扎实 \| 能自己说出/);
  assert.match(md, /\| 编排模式 \| 没掌握 \| "好像差不多"/);
  assert.match(md, /### 真正掌握的\n\n- 角色隔离的必要性/);
  assert.match(md, /### 还没掌握的\n\n- 消息传递 vs 状态共享/);
  assert.match(md, /### 误解与纠正\n\n- 以为两种通信模式差不多/);
  assert.match(md, /### 接下来怎么补\n\n- 重学编排模式/);
  assert.match(md, /### 答题明细/);
  assert.match(md, /1\. \*\*分工与契约\*\* — 如果 Reviewer 没有自己的 System Prompt，会怎样？\n   - 学习者回答：它会退化成复读机，找问题不聚焦\n   - 结果：✓ 正确/);
  assert.match(md, /2\. \*\*编排模式\*\* — 消息传递和状态共享的区别是什么？\n   - 学习者回答：好像差不多\n   - 结果：✗ 未掌握\n   - 正确答案：消息传递像接力，状态共享像 Redux 的全局状态\n   - 原因：没有抓住是否有单一共享状态这一点\n   - 错因：概念混淆/);
  assert.equal(md.endsWith('\n'), true);
});

test('renderLearningRecord falls back to structured route + assessments + notes when no transcript exists', () => {
  const md = renderLearningRecord({ roadmap: ROADMAP, exportedAt: 1, notes: [] });
  assert.match(md, /> 暂无可用的对话记录/);
  assert.match(md, /## 学习路线\n\n\| 知识点 \| 状态 \| 描述 \|/);
  assert.match(md, /## 掌握度评估\n\n### 分工与契约 \(已掌握\)/);
  assert.match(md, /- 掌握度: 59\/100（准确性 62 · 深度 58 · 迁移 55 · 辨别 60）/);
  assert.match(md, /## 结业测验 · 知识盘查/);
});

test('messagesFromSessionEvents derives the current surface and honours replace ops', () => {
  const events = [
    { seq: 0, type: 'system/message', surfaceOp: 'append', data: { message: { role: 'system', content: [{ type: 'text', text: 'sys' }] } } },
    { seq: 1, type: 'user/message', surfaceOp: 'append', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'old user' }] } },
    { seq: 2, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'old assistant' }] } } },
    { seq: 3, type: 'tool/call', data: { callId: 'c1', name: 'x', arguments: '{}' } },
    { seq: 4, type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'result' }] } } },
    { seq: 5, type: 'turn/start', data: { turn: 1 } },
    {
      seq: 6,
      type: 'user/message',
      surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 },
      data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'compacted user' }] },
    },
  ];
  const messages = messagesFromSessionEvents(events);
  assert.deepEqual(messages.map((m) => m.role), ['system', 'user', 'tool']);
  assert.equal(messages[1].content[0].text, 'compacted user');
  assert.equal(JSON.stringify(messages).includes('old user'), false);
  assert.equal(JSON.stringify(messages).includes('old assistant'), false);
  // Non-surface events are ignored; seq order is restored even for shuffled input.
  assert.deepEqual(messagesFromSessionEvents([...events].reverse()).map((m) => m.role), ['system', 'user', 'tool']);
});

test('record filenames and HTTP disposition handle Chinese topics safely', () => {
  const now = new Date(2026, 11, 16, 9, 5).getTime();
  assert.equal(formatLocalDateTime(now), '2026-12-16 09:05');
  assert.equal(sanitizeFilePart('多 Agent / 协作: 实战?'), '多-Agent-协作-实战');
  assert.equal(sanitizeFilePart('   '), 'course');
  assert.equal(sanitizeFilePart('CON'), 'CON-course');
  assert.equal(defaultRecordFileName('多 Agent / 协作: 实战?', now), 'learn-expert-多-Agent-协作-实战-2026-12-16.md');
  const disposition = contentDisposition('learn-expert-多 Agent-学习记录-2026-12-16.md');
  assert.match(disposition, /^attachment; filename="learn-expert-_ Agent-____-2026-12-16\.md"; filename\*=UTF-8''/);
  assert.equal(disposition.includes('多'), false, 'raw header value must stay ASCII');
  const encoded = /filename\*=UTF-8''(.+)$/.exec(disposition);
  assert.equal(decodeURIComponent(encoded[1]), 'learn-expert-多 Agent-学习记录-2026-12-16.md');
});
