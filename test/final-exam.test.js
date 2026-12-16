import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LearnerRegistry } from '../src/store/learner-registry.js';
import { createLearnTools } from '../src/tools/learn-tools.js';
import { finalExamSummary } from '../src/core/final-exam.js';

const FULL_SCORES = { accuracy: 90, depth: 90, transfer: 90, discrimination: 90 };

async function makeTutor(t, { nodes } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-learn-exam-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const registry = new LearnerRegistry({ fallbackRoot: dir, masteryThreshold: 80 });
  const tools = createLearnTools({ registry, masteryThreshold: 80 });
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const exec = {};
  const call = async (name, args = {}) => {
    const tool = byName.get(name);
    if (!tool) throw new Error(`no such tool: ${name}`);
    return tool.execute(args, exec);
  };
  const roadmap = await call('ai_learn_create_roadmap', {
    topic: '测验测试课',
    nodes: nodes ?? [
      { id: 'alpha', title: 'Alpha 概念', description: '理解 alpha' },
      { id: 'beta', title: 'Beta 概念', description: '应用 beta', prerequisites: ['alpha'] },
      { id: 'gamma', title: 'Gamma 概念', description: '迁移 gamma', prerequisites: ['beta'] },
    ],
  });
  const roadmapId = roadmap.id;
  const getRoadmap = async () => (await registry.stores(exec)).progressStore.getRoadmap(roadmapId);
  return { dir, registry, tools, byName, exec, call, roadmapId, getRoadmap };
}

async function completeAll(env) {
  for (let guard = 0; guard < 20; guard += 1) {
    const roadmap = await env.getRoadmap();
    if (roadmap.state === 'COMPLETED') return roadmap;
    const node = roadmap.nodes.find((n) => n.status === 'active');
    if (!node) throw new Error(`no active node: ${JSON.stringify(roadmap.nodes.map((n) => [n.id, n.status]))}`);
    await env.call('ai_learn_assess_mastery', {
      roadmapId: env.roadmapId,
      nodeId: node.id,
      scores: FULL_SCORES,
      rationale: `"I understand ${node.id}"`,
    });
  }
  throw new Error('could not complete the roadmap');
}

const question = (env, fields) => env.call('ai_learn_final_question', { roadmapId: env.roadmapId, ...fields });
const answer = (env, fields) => env.call('ai_learn_final_answer', { roadmapId: env.roadmapId, ...fields });
const offer = (env, accepted) => env.call('ai_learn_final_offer', { roadmapId: env.roadmapId, accepted });

test('before every node is mastered the final quiz cannot be offered or started', async (t) => {
  const env = await makeTutor(t);
  await assert.rejects(() => offer(env, true), /only available after every node is mastered/);
  await assert.rejects(
    () => question(env, { text: '第一题', nodeIds: ['alpha'], level: 1 }),
    /only available after every node is mastered/,
  );
  const roadmap = await env.getRoadmap();
  assert.equal(roadmap.finalExam, undefined);
});

test('consent is required: declined blocks every exam call, later explicit yes starts it', async (t) => {
  const env = await makeTutor(t);
  await completeAll(env);

  // Completed but never asked → no exam question may be registered.
  await assert.rejects(
    () => question(env, { text: '先斩后奏', nodeIds: ['alpha'], level: 1 }),
    /no final-quiz consent recorded/,
  );

  const declined = await offer(env, false);
  assert.equal(declined.status, 'declined');
  assert.match(declined.nextStep, /Do not quiz/);

  await assert.rejects(
    () => question(env, { text: '拒绝后还问', nodeIds: ['alpha'], level: 1 }),
    /declined the final quiz/,
  );
  // Idempotent refusal.
  assert.equal((await offer(env, false)).status, 'declined');

  // The learner later explicitly asks for the quiz: consent can be recorded now.
  const accepted = await offer(env, true);
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.progress.coveredNodes, 0);
  const q = await question(env, { text: 'alpha 的核心是什么？', nodeIds: ['alpha'], level: 1 });
  assert.equal(q.question.id, 'q1');
  assert.equal(q.progress.coveredNodes, 0, 'a question only counts as covered once it is answered');

  const stored = await env.getRoadmap();
  assert.equal(stored.finalExam.status, 'in_progress');
});

test('adaptive loop: one live question, correct answers force deeper follow-ups, wrong answers force reveal + reason', async (t) => {
  const env = await makeTutor(t, {
    nodes: [
      { id: 'alpha', title: 'Alpha 概念', description: '理解 alpha' },
      { id: 'beta', title: 'Beta 概念', description: '应用 beta', prerequisites: ['alpha'] },
    ],
  });
  await completeAll(env);
  await offer(env, true);

  // ---- level 1 correct → must go deeper on alpha -------------------------
  const q1 = await question(env, { text: 'alpha 是什么？', nodeIds: ['alpha'], level: 1 });
  assert.equal(q1.question.id, 'q1');
  assert.equal(q1.question.parentQuestionId, null);

  // One question at a time: can't register another while this one is open.
  await assert.rejects(
    () => question(env, { text: 'beta 是什么？', nodeIds: ['beta'], level: 1 }),
    /still unanswered/,
  );

  const a1 = await answer(env, { questionId: 'q1', answer: '它是……', correct: true });
  assert.equal(a1.correct, true);
  assert.equal(a1.nextStep, 'go-deeper');
  assert.equal(a1.nextLevel, 2);
  assert.equal(a1.progress.pendingDeepen.questionId, 'q1');
  assert.match(a1.requiredNext, /parentQuestionId="q1", level=2/);
  assert.deepEqual(a1.progress.uncoveredNodeIds, ['beta']);

  // Can't skip the deeper follow-up by moving to another node or reporting.
  await assert.rejects(
    () => question(env, { text: '换去考 beta', nodeIds: ['beta'], level: 1 }),
    /must ask a deeper follow-up/,
  );
  await assert.rejects(
    () => env.call('ai_learn_final_report', {
      roadmapId: env.roadmapId,
      summary: '太早了',
      nodes: [
        { nodeId: 'alpha', verdict: 'solid', evidence: '…' },
        { nodeId: 'beta', verdict: 'gap', evidence: '…' },
      ],
    }),
    /deeper follow-up|untested/,
  );

  // Same depth / shallower is not "deeper".
  await assert.rejects(
    () => question(env, { text: '再问一遍 alpha', nodeIds: ['alpha'], level: 1, parentQuestionId: 'q1' }),
    /must go deeper/,
  );
  await assert.rejects(
    () => question(env, { text: '换个节点也行吧', nodeIds: ['beta'], level: 2, parentQuestionId: 'q1' }),
    /must stay on at least one of the parent question's nodes/,
  );

  // ---- level 2 follow-up correct → deeper again --------------------------
  const q2 = await question(env, {
    text: '换一个新情境，预测 alpha 会怎样？',
    nodeIds: ['alpha'],
    level: 2,
    parentQuestionId: 'q1',
  });
  assert.equal(q2.question.id, 'q2');
  assert.equal(q2.question.parentQuestionId, 'q1');
  assert.equal(q2.progress.pendingDeepen, null, 'registering the follow-up resolves the pending deepening');

  const a2 = await answer(env, { questionId: 'q2', answer: '应该会……', correct: true });
  assert.equal(a2.nextStep, 'go-deeper');
  assert.equal(a2.nextLevel, 3);
  assert.equal(a2.progress.pendingDeepen.questionId, 'q2');

  // ---- level 3 correct → deepest, move on --------------------------------
  const q3 = await question(env, {
    text: '如果边界条件反过来，alpha 还成立吗？为什么？',
    nodeIds: ['alpha'],
    level: 3,
    parentQuestionId: 'q2',
  });
  const a3 = await answer(env, { questionId: q3.question.id, answer: '在……情况下不成立，因为……', correct: true });
  assert.equal(a3.nextStep, 'next-question-or-report');
  assert.equal(a3.nextLevel, null);
  assert.equal(a3.progress.pendingDeepen, null);
  assert.deepEqual(a3.progress.uncoveredNodeIds, ['beta']);

  // ---- wrong answer: requires cause + answer + reason, stored, no deepen --
  const q4 = await question(env, { text: 'beta 在这个场景下输出什么？', nodeIds: ['beta'], level: 1 });
  assert.equal(q4.question.id, 'q4');

  await assert.rejects(
    () => answer(env, { questionId: 'q4', answer: '输出 42', correct: false }),
    /cause is required/,
  );
  await assert.rejects(
    () => answer(env, { questionId: 'q4', answer: '输出 42', correct: false, cause: 'not-a-cause' }),
    /cause must be one of/,
  );
  await assert.rejects(
    () => answer(env, { questionId: 'q4', answer: '输出 42', correct: false, cause: 'concept-confusion' }),
    /correctAnswer/,
  );
  await assert.rejects(
    () =>
      answer(env, {
        questionId: 'q4',
        answer: '输出 42',
        correct: false,
        cause: 'concept-confusion',
        correctAnswer: '输出 7',
      }),
    /explanation/,
  );

  const a4 = await answer(env, {
    questionId: 'q4',
    answer: '输出 42',
    correct: false,
    cause: 'concept-confusion',
    correctAnswer: '输出 7',
    explanation: '把 alpha 的同步执行当成异步，忽略了 beta 的排序规则',
  });
  assert.equal(a4.correct, false);
  assert.equal(a4.nextStep, 'reveal-answer-and-reason');
  assert.equal(a4.nextLevel, null);
  assert.equal(a4.attempt.cause, 'concept-confusion');
  assert.equal(a4.attempt.correctAnswer, '输出 7');
  assert.match(a4.attempt.explanation, /同步执行/);
  assert.deepEqual(a4.mustTellLearner, { correctAnswer: '输出 7', explanation: a4.attempt.explanation });
  assert.match(a4.requiredNext, /NOW tell the learner/);
  assert.equal(a4.progress.pendingDeepen, null, 'a wrong answer does not trigger a deeper follow-up');
  assert.deepEqual(a4.progress.uncoveredNodeIds, []);

  // Misconception category is fed back into the learner profile.
  const { profileStore } = await env.registry.stores(env.exec);
  const profile = await profileStore.get();
  assert.equal(profile.errorPatterns['concept-confusion'], 1);

  // Can't deepen a failed question; can't answer the same question twice.
  await assert.rejects(
    () => question(env, { text: '再追问 beta', nodeIds: ['beta'], level: 2, parentQuestionId: 'q4' }),
    /answered incorrectly|do not deepen a failed question/,
  );
  await assert.rejects(
    () => answer(env, { questionId: 'q4', answer: '输出 7', correct: true }),
    /already been answered/,
  );
  await assert.rejects(
    () => question(env, { text: '不存在的题', nodeIds: ['alpha', 'beta'], level: 1, parentQuestionId: 'q4' }),
    /answered incorrectly|do not deepen a failed question/,
  );

  // ---- report ------------------------------------------------------------
  const roadmap = await env.getRoadmap();
  assert.equal(roadmap.finalExam.questions.length, 4);
  assert.equal(roadmap.finalExam.attempts.length, 4);

  // Missing one node's verdict is rejected.
  await assert.rejects(
    () => env.call('ai_learn_final_report', {
      roadmapId: env.roadmapId,
      summary: '整体不错',
      nodes: [{ nodeId: 'alpha', verdict: 'solid', evidence: '"换一个情境也会推"' }],
    }),
    /missing: beta/,
  );
  // "solid" needs at least one correct answer at level >= 2; beta only has a wrong answer.
  await assert.rejects(
    () => env.call('ai_learn_final_report', {
      roadmapId: env.roadmapId,
      summary: '整体不错',
      nodes: [
        { nodeId: 'alpha', verdict: 'solid', evidence: '"换一个情境也会推"' },
        { nodeId: 'beta', verdict: 'solid', evidence: '感觉会了' },
      ],
    }),
    /cannot be marked solid/,
  );

  const report = await env.call('ai_learn_final_report', {
    roadmapId: env.roadmapId,
    summary: 'alpha 真正掌握，能迁移到边界条件；beta 把同步当异步，还需要练。',
    nodes: [
      { nodeId: 'alpha', verdict: 'solid', evidence: '"即使在边界条件下，我也能说出为什么"' },
      { nodeId: 'beta', verdict: 'gap', evidence: '"输出 42" —— 把同步执行误当成异步' },
    ],
    strengths: ['能自己推导 alpha 在边界条件下的行为'],
    gaps: ['beta 的执行顺序还没掌握'],
    misconceptions: ['以为 alpha 是异步的，实际是同步执行'],
    nextSteps: ['重学 beta 节点：先用最小例子手算一遍执行顺序，隔天再做一道变式题'],
  });
  assert.equal(report.report.stats.totalNodes, 2);
  assert.equal(report.report.stats.solidNodes, 1);
  assert.equal(report.report.stats.partialNodes, 0);
  assert.equal(report.report.stats.gapNodes, 1);
  assert.equal(report.report.stats.questions, 4);
  assert.equal(report.report.stats.correct, 3);
  assert.deepEqual(report.report.nodes.map((n) => n.nodeId), ['alpha', 'beta']);
  assert.match(report.report.nodes[1].evidence, /输出 42/);
  assert.match(report.nextStep, /Present this knowledge report/);

  const done = await env.getRoadmap();
  assert.equal(done.finalExam.status, 'completed');
  assert.equal(done.finalExam.report.summary, report.report.summary);
  assert.equal(done.state, 'COMPLETED', 'the final quiz never demotes or unlocks course nodes by itself');
  assert.equal(done.finalExam.completedAt > 0, true);

  // Completed → no more questions / answers / second report for this attempt.
  await assert.rejects(
    () => question(env, { text: '再考一个', nodeIds: ['alpha'], level: 1 }),
    /already completed/,
  );
  await assert.rejects(
    () => env.call('ai_learn_final_report', {
      roadmapId: env.roadmapId,
      summary: '再来一次',
      nodes: [
        { nodeId: 'alpha', verdict: 'solid', evidence: '…' },
        { nodeId: 'beta', verdict: 'gap', evidence: '…' },
      ],
    }),
    /already been recorded/,
  );
  await assert.rejects(() => offer(env, false), /already started or finished/);

  // ---- explicit retake archives the previous report ----------------------
  const retake = await offer(env, true);
  assert.equal(retake.status, 'accepted');
  assert.equal(retake.attempt, 2);
  const afterRetake = await env.getRoadmap();
  assert.equal(afterRetake.finalExamHistory.length, 1);
  assert.equal(afterRetake.finalExamHistory[0].report.summary, report.report.summary);
  assert.equal(afterRetake.finalExam.questions.length, 0);
  assert.equal(afterRetake.finalExam.report, undefined);
});

test('solid verdict without a correct deeper answer is rejected even after some right + some wrong', async (t) => {
  const env = await makeTutor(t, {
    nodes: [
      { id: 'alpha', title: 'Alpha 概念', description: '理解 alpha' },
      { id: 'beta', title: 'Beta 概念', description: '应用 beta', prerequisites: ['alpha'] },
    ],
  });
  await completeAll(env);
  await offer(env, true);

  await question(env, { text: 'alpha 基础题', nodeIds: ['alpha'], level: 1 });
  await answer(env, { questionId: 'q1', answer: '基础解释', correct: true });
  await question(env, { text: 'alpha 加深题', nodeIds: ['alpha'], level: 2, parentQuestionId: 'q1' });
  await answer(env, {
    questionId: 'q2',
    answer: '猜错了',
    correct: false,
    cause: 'transfer-failure',
    correctAnswer: '正确推法',
    explanation: '没有考虑边界条件',
  });
  await question(env, { text: 'beta 题', nodeIds: ['beta'], level: 1 });
  await answer(env, {
    questionId: 'q3',
    answer: '不会',
    correct: false,
    cause: 'surface-memory',
    correctAnswer: 'beta 的答案',
    explanation: '只记住了名字，没有理解机制',
  });

  // alpha has a level-1 correct answer only; the level-2 answer was wrong.
  await assert.rejects(
    () => env.call('ai_learn_final_report', {
      roadmapId: env.roadmapId,
      summary: '需要继续练',
      nodes: [
        { nodeId: 'alpha', verdict: 'solid', evidence: '基础题答对了' },
        { nodeId: 'beta', verdict: 'gap', evidence: '不会' },
      ],
    }),
    /cannot be marked solid/,
  );
  const report = await env.call('ai_learn_final_report', {
    roadmapId: env.roadmapId,
    summary: 'alpha 只停留在表层，beta 还没掌握。',
    nodes: [
      { nodeId: 'alpha', verdict: 'partial', evidence: '基础题答对，但应用/迁移题没答出' },
      { nodeId: 'beta', verdict: 'gap', evidence: '"不会" —— 只记住了名词' },
    ],
    nextSteps: ['重学 beta', 'alpha 需要多练变式题'],
  });
  assert.equal(report.report.stats.partialNodes, 1);
  assert.equal(report.report.stats.gapNodes, 1);
});

test('report requires full coverage, valid node ids and non-empty evidence', async (t) => {
  const env = await makeTutor(t, {
    nodes: [
      { id: 'alpha', title: 'Alpha 概念', description: '理解 alpha' },
      { id: 'beta', title: 'Beta 概念', description: '应用 beta', prerequisites: ['alpha'] },
    ],
  });
  await completeAll(env);
  await offer(env, true);
  await question(env, { text: 'alpha 题', nodeIds: ['alpha'], level: 1 });
  await answer(env, {
    questionId: 'q1',
    answer: '不会',
    correct: false,
    cause: 'surface-memory',
    correctAnswer: 'a',
    explanation: '没有理解',
  });

  await assert.rejects(
    () => env.call('ai_learn_final_report', {
      roadmapId: env.roadmapId,
      summary: '还差 beta 没考',
      nodes: [
        { nodeId: 'alpha', verdict: 'gap', evidence: '答错' },
        { nodeId: 'beta', verdict: 'gap', evidence: '未考' },
      ],
    }),
    /untested nodes: beta/,
  );

  await question(env, { text: 'beta 题', nodeIds: ['beta'], level: 1 });
  await answer(env, {
    questionId: 'q2',
    answer: '不会',
    correct: false,
    cause: 'missing-prerequisite',
    correctAnswer: 'b',
    explanation: '前置 alpha 不牢',
  });

  const valid = {
    roadmapId: env.roadmapId,
    summary: '两个节点都还需要重学。',
    nodes: [
      { nodeId: 'alpha', verdict: 'gap', evidence: '答不会，没能解释定义' },
      { nodeId: 'beta', verdict: 'gap', evidence: '依赖 alpha，同样没答出' },
    ],
  };
  await assert.rejects(
    () => env.call('ai_learn_final_report', { ...valid, nodes: [{ nodeId: 'alpha', verdict: 'gap', evidence: 'x' }, { nodeId: 'nope', verdict: 'gap', evidence: 'x' }] }),
    /not a node of this roadmap/,
  );
  await assert.rejects(
    () => env.call('ai_learn_final_report', { ...valid, nodes: [{ nodeId: 'alpha', verdict: 'great', evidence: 'x' }, { nodeId: 'beta', verdict: 'gap', evidence: 'x' }] }),
    /verdict must be/,
  );
  await assert.rejects(
    () => env.call('ai_learn_final_report', { ...valid, nodes: [{ nodeId: 'alpha', verdict: 'gap', evidence: '   ' }, { nodeId: 'beta', verdict: 'gap', evidence: 'x' }] }),
    /evidence must be a non-empty string/,
  );
  await assert.rejects(
    () => env.call('ai_learn_final_report', {
      ...valid,
      nodes: [{ nodeId: 'alpha', verdict: 'gap', evidence: 'x' }, { nodeId: 'alpha', verdict: 'gap', evidence: 'y' }],
    }),
    /duplicate nodeId/,
  );
  await assert.rejects(
    () => env.call('ai_learn_final_report', {
      ...valid,
      nodes: [{ nodeId: 'alpha', verdict: 'gap', evidence: 'x' }],
    }),
    /missing: beta/,
  );
  await assert.rejects(
    () => env.call('ai_learn_final_report', { ...valid, summary: '  ' }),
    /summary must be a non-empty string/,
  );

  const ok = await env.call('ai_learn_final_report', valid);
  assert.equal(ok.report.stats.gapNodes, 2);
  assert.equal(ok.report.strengths.length, 0);
});

test('finalExamSummary gives the dashboard only the report projection, never raw answers', async (t) => {
  const env = await makeTutor(t, {
    nodes: [{ id: 'alpha', title: 'Alpha 概念', description: '理解 alpha' }],
  });
  await completeAll(env);
  assert.equal(finalExamSummary(undefined), null);
  await offer(env, true);
  await question(env, { text: 'alpha 综合题', nodeIds: ['alpha'], level: 3 });
  await answer(env, { questionId: 'q1', answer: '这是学习者的原话', correct: true });
  await env.call('ai_learn_final_report', {
    roadmapId: env.roadmapId,
    summary: 'alpha 掌握得很扎实。',
    nodes: [{ nodeId: 'alpha', verdict: 'solid', evidence: '"这是学习者的原话"' }],
  });
  const summary = finalExamSummary((await env.getRoadmap()).finalExam);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.report.summary, 'alpha 掌握得很扎实。');
  assert.equal(summary.questionCount, 1);
  assert.equal(summary.answeredCount, 1);
  assert.equal('questions' in summary, false);
  assert.equal('attempts' in summary, false);
});
