/**
 * Pure helpers for the final (course-completion) quiz.
 *
 * The exam record lives on `roadmap.finalExam`, so it travels with the
 * roadmap file, exports and imports without a second storage layer. These
 * helpers only read/derive; all mutation happens in ProgressStore under its
 * write lock.
 *
 * Depth levels:
 *   1 — recall / basic understanding
 *   2 — application / reasoning on a new case
 *   3 — transfer / synthesis / edge cases
 */

export const FINAL_EXAM_LEVELS = [1, 2, 3];
export const FINAL_EXAM_VERDICTS = ['solid', 'partial', 'gap'];
export const FINAL_EXAM_STATUSES = ['accepted', 'in_progress', 'completed', 'declined'];

/**
 * One bucket per roadmap node, with every attempt from a question that covers
 * that node. `level` is copied from the question so callers can ask "did the
 * learner answer correctly at depth >= 2?" without another lookup.
 */
export function finalEvidenceByNode(roadmap, exam) {
  const questions = new Map((exam?.questions ?? []).map((q) => [q.id, q]));
  const byNode = new Map(
    (roadmap?.nodes ?? []).map((node) => [node.id, { nodeId: node.id, title: node.title, attempts: [] }]),
  );
  for (const attempt of exam?.attempts ?? []) {
    const question = questions.get(attempt.questionId);
    if (!question) continue;
    for (const nodeId of question.nodeIds ?? []) {
      const bucket = byNode.get(nodeId);
      if (!bucket) continue;
      bucket.attempts.push({ ...attempt, questionId: question.id, level: question.level });
    }
  }
  return byNode;
}

/**
 * Derived progress of the final quiz. Used both for tool results (so the
 * model knows what is still uncovered / pending) and for validation.
 */
export function finalExamProgress(roadmap, exam) {
  const byNode = finalEvidenceByNode(roadmap, exam);
  const perNode = [];
  for (const bucket of byNode.values()) {
    const correct = bucket.attempts.filter((a) => a.correct);
    perNode.push({
      nodeId: bucket.nodeId,
      title: bucket.title,
      covered: bucket.attempts.length > 0,
      correct: correct.length,
      wrong: bucket.attempts.length - correct.length,
      deepestCorrectLevel: correct.reduce((max, a) => Math.max(max, a.level), 0),
    });
  }
  const questions = exam?.questions ?? [];
  const attempts = exam?.attempts ?? [];
  const answered = new Set(attempts.map((a) => a.questionId));
  return {
    status: exam?.status ?? 'none',
    attempt: exam?.attempt ?? null,
    totalNodes: perNode.length,
    coveredNodes: perNode.filter((n) => n.covered).length,
    uncoveredNodeIds: perNode.filter((n) => !n.covered).map((n) => n.nodeId),
    questionCount: questions.length,
    answeredCount: attempts.length,
    correctCount: attempts.filter((a) => a.correct).length,
    unansweredQuestionIds: questions.filter((q) => !answered.has(q.id)).map((q) => q.id),
    pendingDeepen: exam?.pendingDeepen ?? null,
    perNode,
  };
}

/** Small projection shipped to the course dashboard (no raw Q/A dump). */
export function finalExamSummary(exam) {
  if (!exam) return null;
  return {
    status: exam.status,
    attempt: exam.attempt ?? 1,
    questionCount: exam.questions?.length ?? 0,
    answeredCount: exam.attempts?.length ?? 0,
    completedAt: exam.completedAt ?? null,
    report: exam.report ?? null,
  };
}
