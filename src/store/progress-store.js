import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  allMastered,
  assertInsertable,
  findNode,
  firstUnmastered,
  topoSort,
  validateNodeSpecs,
} from '../core/concept-graph.js';
import { transition } from '../core/state-machine.js';
import { finalEvidenceByNode, finalExamProgress } from '../core/final-exam.js';
import { readJson, writeJson } from './json-file.js';
import { withLock } from './lock.js';
import { assertSafeId } from './paths.js';
import { slug } from './slug.js';

function slugify(text) {
  return slug(text, 'course');
}

/**
 * Strict boolean coercion for `passed`.
 *
 * Root cause of "a failed answer recorded as passed": `Boolean(passed)` maps
 * every non-empty string to true, so a model that sent the string "false"
 * advanced the course. Accept real booleans and the two obvious string forms;
 * reject anything else instead of guessing.
 */
function toBoolean(value, field = 'value') {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true') return true;
    if (text === 'false') return false;
  }
  throw new Error(`${field} must be a boolean (got ${JSON.stringify(value)})`);
}

function toPassed(value) {
  return toBoolean(value, 'passed');
}

function requireNonEmptyText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function optionalText(value, label) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function textList(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be an array of strings`);
  return value.map((item, i) => requireNonEmptyText(item, `${label}[${i}]`));
}

/**
 * Roadmap / Diagnosis / notes persistence (plan §4.1–§4.3):
 *   <dataDir>/roadmaps/{roadmapId}.json
 *   <dataDir>/diagnoses/{id}.json
 *   <dataDir>/notes/{roadmapId}/{nodeId}.md
 */
export class ProgressStore {
  constructor(dataDir, { masteryThreshold = 80, masteryWeights, maxInitialNodes = 10 } = {}) {
    this.dataDir = dataDir;
    this.roadmapsDir = join(dataDir, 'roadmaps');
    this.diagnosesDir = join(dataDir, 'diagnoses');
    this.notesDir = join(dataDir, 'notes');
    this.masteryThreshold = masteryThreshold;
    this.masteryWeights = masteryWeights ?? { accuracy: 1, depth: 1, transfer: 1, discrimination: 1 };
    // An initial roadmap must stay small enough not to intimidate the learner.
    // Detail is added later, per exposed gap, through insertNode (not capped).
    this.maxInitialNodes =
      Number.isFinite(maxInitialNodes) && maxInitialNodes >= 1 ? Math.floor(maxInitialNodes) : 10;
  }

  roadmapPath(id) {
    return join(this.roadmapsDir, `${assertSafeId(id, 'roadmapId')}.json`);
  }

  /** Run `fn` holding the per-data-dir write lock (read-modify-write safety). */
  mutate(fn) {
    return withLock(this.dataDir, fn);
  }

  async getRoadmap(id) {
    const roadmap = await readJson(this.roadmapPath(id), null);
    if (!roadmap) throw new Error(`roadmap "${id}" not found`);
    return roadmap;
  }

  async saveRoadmap(roadmap) {
    const next = { ...roadmap, updatedAt: Date.now() };
    await writeJson(this.roadmapPath(roadmap.id), next);
    return next;
  }

  /** Every stored roadmap, newest first. */
  async listRoadmaps() {
    const { readdir } = await import('node:fs/promises');
    let files = [];
    try {
      files = await readdir(this.roadmapsDir);
    } catch {
      return [];
    }
    const roadmaps = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const roadmap = await readJson(join(this.roadmapsDir, file), null);
      if (roadmap) roadmaps.push(roadmap);
    }
    return roadmaps.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Locate the roadmap that contains `nodeId` (optionally narrowed by roadmapId). */
  async findRoadmapByNode(nodeId, roadmapId) {
    if (roadmapId) {
      const roadmap = await this.getRoadmap(roadmapId);
      findNode(roadmap, nodeId);
      return roadmap;
    }
    for (const roadmap of await this.listRoadmaps()) {
      if (roadmap.nodes.some((n) => n.id === nodeId)) return roadmap;
    }
    throw new Error(`no roadmap contains node "${nodeId}"`);
  }

  /**
   * Mark a mastered node as needing re-teaching after a failed review.
   *
   * Runs under the write lock: the review path used to read the roadmap, mutate
   * it and save it back outside any lock, so a concurrent write could be lost.
   */
  async flagRelearn(nodeId, roadmapId) {
    return this.mutate(async () => {
      const roadmap = await this.findRoadmapByNode(nodeId, roadmapId);
      const node = findNode(roadmap, nodeId);
      if (node.status !== 'mastered') return { roadmap, node, relearn: false };
      node.status = 'needs-relearn';
      roadmap.currentNodeId = node.id;
      if (roadmap.state === 'COMPLETED') roadmap.state = 'TEACHING';
      const saved = await this.saveRoadmap(roadmap);
      return { roadmap: saved, node, relearn: true };
    });
  }

  // ---- diagnosis -------------------------------------------------------

  async saveDiagnosis(diagnosis) {
    const id = `${slugify(diagnosis.topic)}-${Date.now().toString(36)}`;
    const record = { id, createdAt: Date.now(), ...diagnosis };
    await writeJson(join(this.diagnosesDir, `${id}.json`), record);
    return record;
  }

  async listDiagnoses() {
    const { readdir } = await import('node:fs/promises');
    let files = [];
    try {
      files = await readdir(this.diagnosesDir);
    } catch {
      return [];
    }
    const diagnoses = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const record = await readJson(join(this.diagnosesDir, file), null);
      if (record) diagnoses.push(record);
    }
    return diagnoses.sort((a, b) => b.createdAt - a.createdAt);
  }

  // ---- roadmap lifecycle ----------------------------------------------

  /**
   * Create a roadmap from node specs. `estimates` (from the diagnosis) mark
   * nodes with estimatedMastery >= threshold as already mastered; the first
   * remaining node becomes active and everything after it locked.
   */
  async createRoadmap({ topic, materials = [], nodes, estimates = [], threshold }) {
    validateNodeSpecs(nodes);
    if (nodes.length > this.maxInitialNodes) {
      throw new Error(
        `initial roadmap supports at most ${this.maxInitialNodes} nodes (got ${nodes.length}); ` +
          'merge related ideas into broader chapters and add detail later with insertNode',
      );
    }
    const sorted = topoSort(nodes);
    const cutoff = threshold ?? this.masteryThreshold;

    const estimateOf = new Map();
    for (const est of estimates) {
      const key = (est.nodeId ?? est.concept ?? '').toLowerCase();
      if (key) estimateOf.set(key, est);
    }

    const built = sorted.map((spec) => {
      const estimate =
        estimateOf.get(spec.id.toLowerCase()) ?? estimateOf.get(spec.title.toLowerCase());
      const mastered = estimate && Number(estimate.estimatedMastery) >= cutoff;
      return {
        id: spec.id,
        title: spec.title,
        description: spec.description,
        prerequisites: spec.prerequisites ?? [],
        status: mastered ? 'mastered' : 'locked',
        ...(mastered
          ? {
              skippedByDiagnosis: true,
              mastery: {
                accuracy: null,
                depth: null,
                transfer: null,
                discrimination: null,
                total: estimate.estimatedMastery,
                rationale: `diagnosis estimate: ${estimate.evidence ?? 'learner demonstrated prior knowledge'}`,
                assessedAt: Date.now(),
              },
            }
          : {}),
      };
    });

    const roadmap = {
      id: `${slugify(topic)}-${randomUUID().slice(0, 8)}`,
      topic,
      sourceMaterial: materials,
      state: 'ROADMAP_READY',
      nodes: built,
      currentNodeId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const first = roadmap.nodes.find((n) => n.status !== 'mastered');
    if (first) {
      first.status = 'active';
      roadmap.currentNodeId = first.id;
    } else {
      roadmap.state = 'COMPLETED';
    }
    return this.saveRoadmap(roadmap);
  }

  /** insertNode / skipNode (plan M2 dynamic adjustment). */
  async updateRoadmap(roadmapId, op, payload = {}) {
    return this.mutate(async () => {
    const roadmap = await this.getRoadmap(roadmapId);
    if (op === 'insertNode') {
      const spec = payload.node;
      if (!spec) throw new Error('payload.node is required for insertNode');
      assertInsertable(
        roadmap.nodes.map((n) => ({ ...n })),
        spec,
      );
      const node = {
        id: spec.id,
        title: spec.title,
        description: spec.description,
        prerequisites: spec.prerequisites ?? [],
        status: 'locked',
      };
      const afterId = payload.afterNodeId;
      if (afterId !== undefined) {
        const index = roadmap.nodes.findIndex((n) => n.id === afterId);
        if (index < 0) throw new Error(`afterNodeId "${afterId}" not found in roadmap "${roadmapId}"`);
        roadmap.nodes.splice(index + 1, 0, node);
      } else {
        const currentIndex = roadmap.nodes.findIndex((n) => n.id === roadmap.currentNodeId);
        roadmap.nodes.splice(currentIndex >= 0 ? currentIndex + 1 : roadmap.nodes.length, 0, node);
      }
      // If nothing is active (e.g. the learner stalled between nodes), open the
      // next locked node whose prerequisites are mastered. needs-relearn nodes
      // are left to the tutor flow (re-teach, then re-assess mastery).
      if (!roadmap.nodes.some((n) => n.status === 'active') && !allMastered(roadmap)) {
        const target = roadmap.nodes.find(
          (n) => n.status === 'locked' && n.prerequisites.every((p) => this.isMastered(roadmap, p)),
        );
        if (target) {
          target.status = 'active';
          roadmap.currentNodeId = target.id;
        }
      }
    } else if (op === 'skipNode') {
      const node = findNode(roadmap, payload.nodeId);
      node.status = 'mastered';
      node.skippedByRequest = true;
      this.advance(roadmap, node.id);
    } else {
      throw new Error(`unknown roadmap op "${op}"; expected "insertNode" or "skipNode"`);
    }
    return this.saveRoadmap(roadmap);
    });
  }

  isMastered(roadmap, nodeId) {
    return roadmap.nodes.find((n) => n.id === nodeId)?.status === 'mastered';
  }

  /**
   * Next node to teach after `nodeId` completed.
   *
   * Root cause of the "unlock order breaks after insertNode/skipNode" bug:
   * `advance()` used the array position (`nextNode`/`firstUnmastered`), so any
   * edit that changed the array order — or a roadmap whose declared
   * prerequisites differ from alphabetical order — activated a node the learner
   * was not ready for. Selection is now driven by `prerequisites`, with array
   * order only as the tie-breaker.
   */
  nextReadyNode(roadmap, nodeId) {
    const ready = (roadmap.nodes ?? []).filter((n) => {
      if (!n || n.id === nodeId) return false;
      if (n.status === 'mastered' || n.status === 'active') return false;
      return (n.prerequisites ?? []).every((p) => this.isMastered(roadmap, p));
    });
    if (ready.length === 0) return null;
    const successor = ready.find((n) => (n.prerequisites ?? []).includes(nodeId));
    return successor ?? ready.find((n) => n.status === 'locked') ?? ready[0];
  }

  /** After `nodeId` completes: activate the next ready node, or complete. */
  advance(roadmap, nodeId) {
    if (roadmap.currentNodeId === nodeId) {
      const target = this.nextReadyNode(roadmap, nodeId) ?? firstUnmastered(roadmap);
      if (target && target.status !== 'mastered') {
        if (target.status === 'locked') target.status = 'active';
        roadmap.currentNodeId = target.id;
      } else {
        roadmap.currentNodeId = null;
      }
    }
    if (allMastered(roadmap)) {
      roadmap.state = 'COMPLETED';
      roadmap.currentNodeId = null;
    }
  }

  // ---- mastery ----------------------------------------------------------

  weightedTotal(scores) {
    const w = this.masteryWeights;
    const sum = w.accuracy + w.depth + w.transfer + w.discrimination;
    return Math.round(
      (scores.accuracy * w.accuracy +
        scores.depth * w.depth +
        scores.transfer * w.transfer +
        scores.discrimination * w.discrimination) /
        sum,
    );
  }

  /**
   * Record a four-dimension MasteryScore on a node.
   * Returns { roadmap, node, mastery, action, nextNodeId, courseCompleted }
   * where action is "unlock" | "question" | "remediate" (plan M4 thresholds).
   */
  async applyMastery(roadmapId, nodeId, scores, rationale) {
    for (const dim of ['accuracy', 'depth', 'transfer', 'discrimination']) {
      const value = scores?.[dim];
      if (typeof value !== 'number' || value < 0 || value > 100) {
        throw new Error(`scores.${dim} must be a number in 0..100`);
      }
    }
    if (typeof rationale !== 'string' || !rationale.trim()) {
      throw new Error('rationale is required and must quote the learner\u2019s own words');
    }
    return this.mutate(async () => {
    const roadmap = await this.getRoadmap(roadmapId);
    const node = findNode(roadmap, nodeId);
    // Root cause of "a locked node can be marked mastered": the store trusted
    // the caller's node id and never checked where the learner actually is, so
    // a model that passed the wrong node advanced the course out of order.
    // Assess only the node being taught, or one that was already mastered.
    if (node.status === 'locked') {
      throw new Error(`node "${nodeId}" is still locked; teach it before assessing mastery`);
    }
    // A mastered node could be re-scored at any time and silently downgraded by
    // a stray call. Re-teaching is signalled explicitly by a failed review
    // (flagRelearn) which moves the node to needs-relearn first.
    if (node.status === 'mastered') {
      throw new Error(
        `node "${nodeId}" is already mastered; record a failed review to send it back to relearning`,
      );
    }
    if (node.status !== 'mastered' && roadmap.currentNodeId && roadmap.currentNodeId !== nodeId) {
      throw new Error(
        `node "${nodeId}" is not the current node ("${roadmap.currentNodeId}"); ` +
        'assess the node the learner is on, or skipNode it first',
      );
    }
    const unmet = (node.prerequisites ?? []).filter((p) => !this.isMastered(roadmap, p));
    if (unmet.length > 0 && (scores.accuracy + scores.depth + scores.transfer + scores.discrimination) / 4 >= this.masteryThreshold) {
      throw new Error(
        `node "${nodeId}" cannot be mastered before its prerequisites: ${unmet.join(', ')}`,
      );
    }
    const mastery = {
      accuracy: scores.accuracy,
      depth: scores.depth,
      transfer: scores.transfer,
      discrimination: scores.discrimination,
      total: this.weightedTotal(scores),
      rationale,
      assessedAt: Date.now(),
    };
    node.mastery = mastery;

    let action;
    if (mastery.total >= this.masteryThreshold) {
      node.status = 'mastered';
      this.advance(roadmap, nodeId);
      action = 'unlock';
      if (roadmap.state !== 'COMPLETED') roadmap.state = 'TEACHING';
    } else if (mastery.total < 60) {
      node.status = 'active';
      roadmap.currentNodeId = nodeId;
      roadmap.state = 'REMEDIATING';
      action = 'remediate';
    } else {
      node.status = 'active';
      roadmap.currentNodeId = nodeId;
      roadmap.state = 'QUESTIONING';
      action = 'question';
    }
    await this.saveRoadmap(roadmap);
    return {
      roadmap,
      node,
      mastery,
      action,
      nextNodeId: roadmap.currentNodeId,
      courseCompleted: roadmap.state === 'COMPLETED',
    };
    });
  }

  // ---- checkpoint --------------------------------------------------------

  async saveCheckpoint(roadmapId, nodeId, questions) {
    if (!Array.isArray(questions) || questions.length === 0) {
      throw new Error('questions must be a non-empty array');
    }
    return this.mutate(async () => {
    const roadmap = await this.getRoadmap(roadmapId);
    const node = findNode(roadmap, nodeId);
    const stamped = questions.map((q, i) => {
      if (typeof q?.text !== 'string' || !q.text.trim()) {
        throw new Error(`questions[${i}].text is required`);
      }
      return {
        id: q.id ?? `${nodeId}-q${(node.checkpoint?.questions.length ?? 0) + i + 1}`,
        kind: q.kind === 'transfer' ? 'transfer' : 'understanding',
        text: q.text,
      };
    });
    node.checkpoint = { createdAt: Date.now(), questions: stamped, attempts: node.checkpoint?.attempts ?? [] };
    if (roadmap.state === 'TEACHING' || roadmap.state === 'QUESTIONING') {
      roadmap.state = transition(roadmap.state, 'CHECKPOINT');
    }
    await this.saveRoadmap(roadmap);
    return { roadmap, questions: stamped };
    });
  }

  /**
   * Record one checkpoint answer. Returns { roadmap, passed, consecutiveFails, remediate }.
   * Two consecutive failures on the same node request re-teaching (plan M5).
   */
  async recordAnswer(roadmapId, nodeId, { questionId, answer, passed, cause, feedback }) {
    const ok = toPassed(passed);
    return this.mutate(async () => {
    const roadmap = await this.getRoadmap(roadmapId);
    const node = findNode(roadmap, nodeId);
    if (!node.checkpoint) throw new Error(`node "${nodeId}" has no checkpoint yet; call ai_learn_checkpoint first`);
    if (!node.checkpoint.questions.some((q) => q.id === questionId)) {
      throw new Error(`node "${nodeId}" checkpoint has no question "${questionId}"`);
    }
    node.checkpoint.attempts.push({
      questionId,
      answer,
      passed: ok,
      cause: ok ? undefined : cause,
      feedback,
      at: Date.now(),
    });

    let consecutiveFails = 0;
    for (let i = node.checkpoint.attempts.length - 1; i >= 0; i -= 1) {
      if (node.checkpoint.attempts[i].passed) break;
      consecutiveFails += 1;
    }
    const remediate = consecutiveFails >= 2;
    if (remediate) {
      roadmap.state = 'REMEDIATING';
    } else if (!ok) {
      roadmap.state = 'QUESTIONING';
    } else if (roadmap.state === 'REMEDIATING') {
      // A correct answer ends the re-teach loop; without this the course stayed
      // in REMEDIATING forever after two failures, even once the learner got it.
      roadmap.state = 'TEACHING';
    } else if (roadmap.state === 'CHECKPOINT' || roadmap.state === 'QUESTIONING') {
      roadmap.state = 'TEACHING';
    }
    await this.saveRoadmap(roadmap);
    return { roadmap, passed: ok, consecutiveFails, remediate };
    });
  }

  // ---- final exam ---------------------------------------------------------
  //
  // Only after every node is mastered. The learner must first be asked and
  // explicitly agree (`recordFinalConsent(accepted=true)`); a refusal blocks
  // every exam-question call. The quiz is adaptive: a correct answer below
  // level 3 creates `pendingDeepen`, and the next registered question must be a
  // deeper follow-up on that exact question. A wrong answer must carry the
  // correct answer + explanation (the tutor reveals both immediately).
  //
  // Record shape on roadmap.finalExam:
  //   { status, attempt, consentedAt, startedAt?, completedAt?, declinedAt?,
  //     questions: [{ id, text, nodeIds, level, parentQuestionId, createdAt }],
  //     attempts: [{ questionId, answer, correct, cause?, correctAnswer?, explanation?, at }],
  //     pendingDeepen: null | { questionId, level, nextLevel, nodeIds },
  //     report?: { summary, nodes, strengths, gaps, misconceptions, nextSteps, stats } }

  async recordFinalConsent(roadmapId, accepted) {
    const ok = toBoolean(accepted, 'accepted');
    return this.mutate(async () => {
      const roadmap = await this.getRoadmap(roadmapId);
      if (!allMastered(roadmap)) {
        throw new Error('the final quiz is only available after every node is mastered');
      }
      const current = roadmap.finalExam;

      if (ok) {
        // Already consented / in progress: idempotent, keep the collected data.
        if (current?.status === 'accepted' || current?.status === 'in_progress') {
          return { roadmap, finalExam: current, progress: finalExamProgress(roadmap, current) };
        }
        // A retake is explicit: archive the previous completed report first.
        if (current?.status === 'completed') {
          roadmap.finalExamHistory = [...(roadmap.finalExamHistory ?? []), current];
        }
        const history = roadmap.finalExamHistory ?? [];
        const maxAttempt = Math.max(
          0,
          current && current.status !== 'declined' ? current.attempt ?? 0 : 0,
          ...history.map((exam) => exam.attempt ?? 0),
        );
        const exam = {
          attempt: maxAttempt + 1,
          status: 'accepted',
          consentedAt: Date.now(),
          questions: [],
          attempts: [],
          pendingDeepen: null,
        };
        roadmap.finalExam = exam;
        await this.saveRoadmap(roadmap);
        return { roadmap, finalExam: exam, progress: finalExamProgress(roadmap, exam) };
      }

      if (current?.status === 'in_progress' || current?.status === 'completed') {
        throw new Error(
          'the final quiz has already started or finished; do not record a refusal over it — simply stop if the learner wants to pause',
        );
      }
      // declined / never asked / consented-but-no-question-yet: record refusal.
      const exam = {
        attempt: current?.attempt ?? 1,
        status: 'declined',
        declinedAt: Date.now(),
        questions: [],
        attempts: [],
        pendingDeepen: null,
      };
      roadmap.finalExam = exam;
      await this.saveRoadmap(roadmap);
      return { roadmap, finalExam: exam, progress: finalExamProgress(roadmap, exam) };
    });
  }

  async addFinalQuestion(roadmapId, { text, nodeIds, level, parentQuestionId } = {}) {
    return this.mutate(async () => {
      const roadmap = await this.getRoadmap(roadmapId);
      if (!allMastered(roadmap)) {
        throw new Error('the final quiz is only available after every node is mastered');
      }
      const exam = roadmap.finalExam;
      if (!exam) {
        throw new Error(
          'no final-quiz consent recorded yet; ask the learner and call ai_learn_final_offer before any final-exam question',
        );
      }
      if (exam.status === 'declined') {
        throw new Error('the learner declined the final quiz; do not ask any final-exam question');
      }
      if (exam.status === 'completed') {
        throw new Error(
          'the final quiz is already completed; only start a new attempt if the learner explicitly asks for a retake',
        );
      }
      if (exam.status !== 'accepted' && exam.status !== 'in_progress') {
        throw new Error(`the final quiz is in an unknown status "${exam.status}"`);
      }

      const questionText = requireNonEmptyText(text, 'text');
      if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
        throw new Error('nodeIds must be a non-empty array of roadmap node ids covered by this question');
      }
      const ids = [...new Set(nodeIds)];
      for (const nodeId of ids) {
        if (!roadmap.nodes.some((node) => node.id === nodeId)) {
          throw new Error(`nodeIds contains unknown node "${nodeId}"`);
        }
      }
      if (!Number.isInteger(level) || level < 1 || level > 3) {
        throw new Error('level must be an integer from 1 to 3 (1=recall/understanding, 2=application, 3=transfer/synthesis)');
      }

      // One live question at a time: the exam is adaptive, so the next
      // question depends on the learner's answer to this one.
      const answered = new Set(exam.attempts.map((attempt) => attempt.questionId));
      const open = exam.questions.find((question) => !answered.has(question.id));
      if (open) {
        throw new Error(
          `question "${open.id}" is still unanswered; wait for the learner's answer before registering another final-exam question`,
        );
      }

      const pending = exam.pendingDeepen;
      if (pending) {
        if (parentQuestionId !== pending.questionId) {
          throw new Error(
            `the learner answered question "${pending.questionId}" correctly; you must ask a deeper follow-up on it first ` +
              `(parentQuestionId="${pending.questionId}", level ${pending.nextLevel}) before moving on`,
          );
        }
        if (level <= pending.level) {
          throw new Error(
            `a follow-up to "${pending.questionId}" must go deeper: level must be greater than ${pending.level}`,
          );
        }
      }

      let parent = null;
      if (parentQuestionId !== undefined && parentQuestionId !== null && parentQuestionId !== '') {
        parent = exam.questions.find((question) => question.id === parentQuestionId);
        if (!parent) {
          throw new Error(`parentQuestionId "${parentQuestionId}" is not a question of this final quiz`);
        }
        const parentAttempt = [...exam.attempts].reverse().find((attempt) => attempt.questionId === parentQuestionId);
        if (!parentAttempt) {
          throw new Error(
            `question "${parentQuestionId}" has not been answered yet; wait for the learner's answer before asking a follow-up`,
          );
        }
        if (!parentAttempt.correct) {
          throw new Error(
            `question "${parentQuestionId}" was answered incorrectly; do not deepen a failed question — tell the learner the correct answer and reason, then move on`,
          );
        }
        if (level <= parent.level) {
          throw new Error(
            `a follow-up must go deeper: level must be greater than the parent's level ${parent.level}`,
          );
        }
        if (!ids.some((id) => parent.nodeIds.includes(id))) {
          throw new Error(
            `a deeper follow-up must stay on at least one of the parent question's nodes (${parent.nodeIds.join(', ')})`,
          );
        }
      }

      let number = exam.questions.length + 1;
      let id = `q${number}`;
      while (exam.questions.some((question) => question.id === id)) {
        number += 1;
        id = `q${number}`;
      }
      const question = {
        id,
        text: questionText,
        nodeIds: ids,
        level,
        parentQuestionId: parent?.id ?? null,
        createdAt: Date.now(),
      };
      exam.questions.push(question);
      exam.status = 'in_progress';
      if (!exam.startedAt) exam.startedAt = Date.now();
      exam.pendingDeepen = null;
      await this.saveRoadmap(roadmap);
      return { roadmap, finalExam: exam, question, progress: finalExamProgress(roadmap, exam) };
    });
  }

  async recordFinalAnswer(roadmapId, { questionId, answer, correct, cause, correctAnswer, explanation } = {}) {
    const ok = toBoolean(correct, 'correct');
    return this.mutate(async () => {
      const roadmap = await this.getRoadmap(roadmapId);
      if (!allMastered(roadmap)) {
        throw new Error('the final quiz is only available after every node is mastered');
      }
      const exam = roadmap.finalExam;
      if (!exam || exam.status === 'declined') {
        throw new Error('there is no active final quiz for this roadmap');
      }
      if (exam.status === 'completed') {
        throw new Error('the final quiz is already completed; only a new attempt can record more answers');
      }
      if (exam.status !== 'accepted' && exam.status !== 'in_progress') {
        throw new Error(`the final quiz is in an unknown status "${exam.status}"`);
      }
      const qid = requireNonEmptyText(questionId, 'questionId');
      const question = exam.questions.find((item) => item.id === qid);
      if (!question) throw new Error(`the final quiz has no question "${qid}"`);
      if (exam.attempts.some((attempt) => attempt.questionId === qid)) {
        throw new Error(
          `question "${qid}" has already been answered; ask a new follow-up question instead of re-answering it`,
        );
      }
      if (typeof answer !== 'string' || !answer.trim()) {
        throw new Error('answer must contain the learner\u2019s answer (for silence or "I don\u2019t know", record those words)');
      }

      const attempt = { questionId: qid, answer, correct: ok, at: Date.now() };
      if (!ok) {
        if (typeof cause !== 'string' || !cause.trim()) {
          throw new Error('cause is required when correct=false; classify the misconception');
        }
        let correctText;
        let explanationText;
        try {
          correctText = requireNonEmptyText(correctAnswer, 'correctAnswer');
          explanationText = requireNonEmptyText(explanation, 'explanation');
        } catch (error) {
          throw new Error(
            `when correct=false you must tell the learner the answer and the reason: ${error.message}`,
          );
        }
        attempt.cause = cause.trim();
        attempt.correctAnswer = correctText;
        attempt.explanation = explanationText;
      } else {
        const optionalAnswer = optionalText(correctAnswer, 'correctAnswer');
        const optionalExplanation = optionalText(explanation, 'explanation');
        if (optionalAnswer) attempt.correctAnswer = optionalAnswer;
        if (optionalExplanation) attempt.explanation = optionalExplanation;
      }
      exam.attempts.push(attempt);

      if (ok && question.level < 3) {
        // The tutor owes the learner a deeper question before moving on.
        exam.pendingDeepen = {
          questionId: question.id,
          level: question.level,
          nextLevel: question.level + 1,
          nodeIds: [...question.nodeIds],
        };
      } else if (exam.pendingDeepen?.questionId === question.id) {
        exam.pendingDeepen = null;
      }
      await this.saveRoadmap(roadmap);

      const nextStep = ok
        ? question.level < 3
          ? 'go-deeper'
          : 'next-question-or-report'
        : 'reveal-answer-and-reason';
      return {
        roadmap,
        finalExam: exam,
        question: {
          id: question.id,
          text: question.text,
          nodeIds: question.nodeIds,
          level: question.level,
          parentQuestionId: question.parentQuestionId,
        },
        attempt,
        nextStep,
        nextLevel: ok && question.level < 3 ? question.level + 1 : null,
        progress: finalExamProgress(roadmap, exam),
      };
    });
  }

  async recordFinalReport(roadmapId, input = {}) {
    const { summary, nodes, strengths, gaps, misconceptions, nextSteps } = input;
    return this.mutate(async () => {
      const roadmap = await this.getRoadmap(roadmapId);
      if (!allMastered(roadmap)) {
        throw new Error('the final quiz is only available after every node is mastered');
      }
      const exam = roadmap.finalExam;
      if (!exam || exam.status === 'declined') throw new Error('there is no active final quiz for this roadmap');
      if (exam.status === 'completed') {
        throw new Error('the final report has already been recorded for this attempt');
      }
      if (exam.status !== 'accepted' && exam.status !== 'in_progress') {
        throw new Error(`the final quiz is in an unknown status "${exam.status}"`);
      }
      if ((exam.questions?.length ?? 0) === 0) {
        throw new Error('cannot write the final report before any final-exam question has been asked');
      }
      if (exam.pendingDeepen) {
        throw new Error(
          `the learner answered question "${exam.pendingDeepen.questionId}" correctly; ask the deeper follow-up ` +
            `(level ${exam.pendingDeepen.nextLevel}) before finishing the final quiz`,
        );
      }
      const progress = finalExamProgress(roadmap, exam);
      if (progress.unansweredQuestionIds.length > 0) {
        throw new Error(`question(s) ${progress.unansweredQuestionIds.join(', ')} are still unanswered; wait for the answer`);
      }
      if (progress.uncoveredNodeIds.length > 0) {
        throw new Error(
          `every node must be tested before the final report; untested nodes: ${progress.uncoveredNodeIds.join(', ')}`,
        );
      }
      const summaryText = requireNonEmptyText(summary, 'summary');
      if (!Array.isArray(nodes) || nodes.length === 0) {
        throw new Error('nodes must list a verdict for every roadmap node');
      }
      const evidence = finalEvidenceByNode(roadmap, exam);
      const seen = new Set();
      const normalized = new Map();
      for (let i = 0; i < nodes.length; i += 1) {
        const entry = nodes[i];
        if (!entry || typeof entry !== 'object') throw new Error(`nodes[${i}] must be an object`);
        const nodeId = requireNonEmptyText(entry.nodeId, `nodes[${i}].nodeId`);
        if (seen.has(nodeId)) throw new Error(`nodes contains duplicate nodeId "${nodeId}"`);
        seen.add(nodeId);
        const bucket = evidence.get(nodeId);
        if (!bucket) throw new Error(`nodes[${i}].nodeId "${nodeId}" is not a node of this roadmap`);
        if (!['solid', 'partial', 'gap'].includes(entry.verdict)) {
          throw new Error(`nodes[${i}].verdict must be "solid", "partial" or "gap"`);
        }
        const evidenceText = requireNonEmptyText(entry.evidence, `nodes[${i}].evidence`);
        if (entry.verdict === 'solid') {
          const deepest = bucket.attempts
            .filter((attempt) => attempt.correct)
            .reduce((max, attempt) => Math.max(max, attempt.level), 0);
          if (deepest < 2) {
            throw new Error(
              `node "${nodeId}" cannot be marked solid without a correct deeper answer (level >= 2); ` +
                'mark it partial/gap or ask a deeper follow-up first',
            );
          }
        }
        normalized.set(nodeId, { nodeId, verdict: entry.verdict, evidence: evidenceText });
      }
      const missing = roadmap.nodes.filter((node) => !seen.has(node.id)).map((node) => node.id);
      if (missing.length > 0) {
        throw new Error(`the final report must give a verdict for every node; missing: ${missing.join(', ')}`);
      }

      const ordered = roadmap.nodes.map((node) => normalized.get(node.id));
      const report = {
        createdAt: Date.now(),
        summary: summaryText,
        nodes: ordered,
        strengths: textList(strengths, 'strengths'),
        gaps: textList(gaps, 'gaps'),
        misconceptions: textList(misconceptions, 'misconceptions'),
        nextSteps: textList(nextSteps, 'nextSteps'),
        stats: {
          totalNodes: roadmap.nodes.length,
          solidNodes: ordered.filter((node) => node.verdict === 'solid').length,
          partialNodes: ordered.filter((node) => node.verdict === 'partial').length,
          gapNodes: ordered.filter((node) => node.verdict === 'gap').length,
          questions: exam.questions.length,
          answers: exam.attempts.length,
          correct: exam.attempts.filter((attempt) => attempt.correct).length,
        },
      };
      exam.report = report;
      exam.status = 'completed';
      exam.completedAt = Date.now();
      exam.pendingDeepen = null;
      await this.saveRoadmap(roadmap);
      return { roadmap, finalExam: exam, report };
    });
  }

  // ---- notes --------------------------------------------------------------

  /**
   * Write notes/<roadmapId>/<nodeId>.md. learnerQuotes (>=1) guarantees the
   * note carries the learner's own phrasing (plan M6 acceptance).
   */
  async writeNote(roadmapId, nodeId, { title, content, learnerQuotes }) {
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('content is required');
    }
    if (!Array.isArray(learnerQuotes) || learnerQuotes.length === 0 || learnerQuotes.some((q) => typeof q !== 'string' || !q.trim())) {
      throw new Error('learnerQuotes must contain at least one non-empty quote from the learner');
    }
    assertSafeId(roadmapId, 'roadmapId');
    assertSafeId(nodeId, 'nodeId');
    return this.mutate(async () => {
    const roadmap = await this.getRoadmap(roadmapId);
    const node = findNode(roadmap, nodeId);
    const dir = join(this.notesDir, roadmapId);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${nodeId}.md`);
    const doc = [
      `# ${title ?? node.title}`,
      '',
      `> roadmap: ${roadmap.topic} (${roadmapId}) ｜ node: ${nodeId} ｜ updated: ${new Date().toISOString()}`,
      '',
      '## 学习者自己的表述',
      ...learnerQuotes.map((q) => `> ${q}`),
      '',
      '## 笔记',
      content.trim(),
      '',
    ].join('\n');
    // Atomic write: a half-written note is worse than no note (the 课堂 panel
    // treats a non-empty file as "has note" and shows truncated content).
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, doc, 'utf8');
    await rename(tmp, path);
    // Store the path relative to the learner folder: absolute paths leaked the
    // machine's directory layout into exported bundles and broke after a move.
    node.notePath = join('notes', roadmapId, `${nodeId}.md`);
    await this.saveRoadmap(roadmap);
    return { path, node };
    });
  }
}
