import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';

test('/courses exposes the persisted final-exam report but not the raw Q/A transcript', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-learn-api-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const routes = [];
  const ctx = {
    tools: { register() { return () => {}; } },
    get(name) {
      if (name === 'webServer') {
        return { register(spec) { routes.push(spec); return () => {}; } };
      }
      if (name === 'skills') return { register() { return () => {}; } };
      return undefined;
    },
    on() { return () => {}; },
    effect(fn) { fn(); },
  };
  const dispose = apply(ctx, { dataDir: dir, reviewReminder: 'off' });
  try {
    assert.equal(routes.length, 1);
    const learnerDir = join(dir, 'learn-alice');
    await mkdir(join(learnerDir, 'roadmaps'), { recursive: true });
    const report = {
      createdAt: 10,
      summary: 'alpha 真正掌握。',
      nodes: [{ nodeId: 'alpha', verdict: 'solid', evidence: '“即使换一个情境也会推”' }],
      strengths: ['能迁移'], gaps: [], misconceptions: [], nextSteps: ['继续做变式题'],
      stats: { totalNodes: 1, solidNodes: 1, partialNodes: 0, gapNodes: 0, questions: 2, answers: 2, correct: 2 },
    };
    const roadmap = {
      id: 'alpha-course',
      topic: 'Alpha 课',
      state: 'COMPLETED',
      createdAt: 1,
      updatedAt: 11,
      currentNodeId: null,
      nodes: [{
        id: 'alpha', title: 'Alpha 概念', description: 'desc', prerequisites: [], status: 'mastered',
        mastery: { accuracy: 90, depth: 90, transfer: 90, discrimination: 90, total: 90, rationale: '"我懂"', assessedAt: 9 },
      }],
      finalExam: {
        attempt: 1,
        status: 'completed',
        consentedAt: 2,
        startedAt: 3,
        completedAt: 10,
        questions: [{ id: 'q1', text: '原始题目不应出现在 dashboard 投影里', nodeIds: ['alpha'], level: 2, parentQuestionId: null, createdAt: 3 }],
        attempts: [{ questionId: 'q1', answer: '学习者的原始作答', correct: true, at: 4 }],
        pendingDeepen: null,
        report,
      },
    };
    await writeFile(join(learnerDir, 'roadmaps', 'alpha-course.json'), JSON.stringify(roadmap), 'utf8');

    let status = 0;
    let body = '';
    const req = { method: 'GET', url: '/dsh-learn-expert/api/courses', headers: {} };
    const res = { writeHead(code) { status = code; }, end(text) { body = String(text); } };
    await routes[0].handler(req, res);
    assert.equal(status, 200);
    const payload = JSON.parse(body);
    assert.equal(payload.courses.length, 1);
    const course = payload.courses[0];
    assert.equal(course.finalExam.status, 'completed');
    assert.equal(course.finalExam.report.summary, report.summary);
    assert.equal(course.finalExam.questionCount, 1);
    assert.equal(course.finalExam.answeredCount, 1);
    assert.equal('questions' in course.finalExam, false);
    assert.equal('attempts' in course.finalExam, false);
    assert.equal(JSON.stringify(course).includes('学习者的原始作答'), false);
  } finally {
    if (typeof dispose === 'function') dispose();
  }
});
