import { ERROR_CAUSE_ENUM, defineTool, requireString } from './define.js';

const nodeSpecSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', description: 'kebab-case node id, e.g. "fiber-linked-list"' },
    title: { type: 'string' },
    description: { type: 'string', description: 'what this node must teach' },
    prerequisites: { type: 'array', items: { type: 'string' }, description: 'ids of prerequisite nodes' },
  },
  required: ['id', 'title', 'description'],
};

const estimateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    nodeId: { type: 'string', description: 'concept id when known' },
    concept: { type: 'string', description: 'concept title when no id exists yet' },
    estimatedMastery: { type: 'number', description: '0-100 estimate from the diagnosis dialogue' },
    evidence: { type: 'string', description: "learner's own words that ground this estimate" },
  },
  required: ['estimatedMastery', 'evidence'],
};

/** Every learning tool accepts the learner whose workspace folder it operates on. */
const learnerParam = {
  learnerId: {
    type: 'string',
    description:
      'Learner id; data is persisted under <workspace>/dsh-learn/learn-<learnerId>/. Defaults to "default".',
  },
};

/**
 * The ai_learn_* tool set. The agent conducts the dialogue; these tools
 * persist and enforce the teaching loop's state: diagnosis, roadmap, mastery
 * gating, checkpoints, notes, SM-2 review, learner profile — one folder per
 * learner in the session workspace, plus export/import.
 *
 * @param {{ registry: import('../store/learner-registry.js').LearnerRegistry, masteryThreshold: number }} deps
 */
export function createLearnTools({ registry, masteryThreshold, exportRecord }) {
  const stores = (exec, args) => registry.stores(exec, args?.learnerId);
  // Slim roadmap projection for the conversation tool-view card (F1).
  const roadmapMeta = (_args, roadmap) => ({
    id: roadmap.id,
    topic: roadmap.topic,
    state: roadmap.state,
    currentNodeId: roadmap.currentNodeId,
    nodes: (roadmap.nodes ?? []).map((n) => ({ id: n.id, title: n.title, status: n.status })),
  });

  const diagnose = defineTool({
    name: 'ai_learn_diagnose',
    description:
      'Record the result of an interactive diagnosis you just conducted with the learner (3-5 probing questions, no recitation; prefer a single batched ask_user_question option-card call for enumerable answers, record the chosen option text as the answer). Persists the DiagnosisResult and returns it together with the learner profile. Ask the questions first; call this only after the learner answered.',
    parameters: {
      properties: {
        ...learnerParam,
        topic: { type: 'string' },
        materials: { type: 'array', items: { type: 'string' }, description: 'file paths or URLs the learner supplied' },
        questions: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: { question: { type: 'string' }, answer: { type: 'string' } },
            required: ['question', 'answer'],
          },
          description: 'the diagnosis questions you asked and the learner\u2019s verbatim answers (option-card answers: the chosen option text)',
        },
        estimates: { type: 'array', items: estimateSchema },
        suggestedStartNodeId: { type: 'string', description: 'concept the learner should start from' },
      },
      required: ['topic', 'questions', 'estimates'],
    },
    async execute(args, exec) {
      if (!Array.isArray(args.questions) || args.questions.length === 0) {
        throw new Error('questions must contain the asked questions and the learner\u2019s answers');
      }
      const { profileStore, progressStore } = await stores(exec, args);
      const diagnosis = await progressStore.saveDiagnosis({
        topic: requireString(args, 'topic'),
        materials: args.materials ?? [],
        questions: args.questions,
        estimates: args.estimates,
        suggestedStartNodeId: args.suggestedStartNodeId ?? null,
      });
      const profile = await profileStore.get();
      return { diagnosis, profile };
    },
  });

  const createRoadmap = defineTool({
    name: 'ai_learn_create_roadmap',
    description:
      'Break a topic into a DAG of concept nodes and create the learning roadmap. The INITIAL roadmap accepts at most 10 nodes (aim for 5-8): never overwhelm a beginner with a huge plan — merge related ideas into broader chapters now and add detail later with ai_learn_update_roadmap insertNode as gaps appear. Nodes with a diagnosis estimate at or above the mastery threshold start as mastered; the first unmastered node becomes active. Returns the persisted Roadmap.',
    parameters: {
      properties: {
        ...learnerParam,
        topic: { type: 'string' },
        materials: { type: 'array', items: { type: 'string' } },
        nodes: { type: 'array', items: nodeSpecSchema, description: 'concept nodes in intended teaching order; initial roadmap: at most 10 nodes (5-8 recommended)' },
        estimates: { type: 'array', items: estimateSchema, description: 'estimates from the preceding diagnosis' },
      },
      required: ['topic', 'nodes'],
    },
    async execute(args, exec) {
      const { progressStore, reviewQueue } = await stores(exec, args);
      const roadmap = await progressStore.createRoadmap({
        topic: requireString(args, 'topic'),
        materials: args.materials ?? [],
        nodes: args.nodes,
        estimates: args.estimates ?? [],
      });
      for (const node of roadmap.nodes) {
        if (node.status === 'mastered') await reviewQueue.ensure(node.id, roadmap.id);
      }
      return roadmap;
    },
    meta: roadmapMeta,
  });

  const updateRoadmap = defineTool({
    name: 'ai_learn_update_roadmap',
    description:
      'Dynamically adjust a roadmap: insertNode adds a concept node (e.g. a newly exposed gap) without creating dependency cycles; skipNode marks a node mastered and advances to the next.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        op: { type: 'string', enum: ['insertNode', 'skipNode'] },
        payload: {
          type: 'object',
          additionalProperties: false,
          properties: {
            node: nodeSpecSchema,
            afterNodeId: { type: 'string', description: 'insert position; defaults to right after the current node' },
            nodeId: { type: 'string', description: 'for skipNode' },
          },
        },
      },
      required: ['roadmapId', 'op', 'payload'],
    },
    async execute(args, exec) {
      const { progressStore } = await stores(exec, args);
      return progressStore.updateRoadmap(requireString(args, 'roadmapId'), args.op, args.payload ?? {});
    },
    meta: roadmapMeta,
  });

  const assessMastery = defineTool({
    name: 'ai_learn_assess_mastery',
    description:
      'Score a node on four dimensions (accuracy, depth, transfer, discrimination, each 0-100) from the dialogue. total >= 80 unlocks the next node; 60-79 keeps questioning; < 60 triggers re-teaching from another angle. The rationale MUST quote the learner\u2019s own words. When this was the last node (result.courseCompleted=true): congratulate, give the course summary, and THEN ask with ask_user_question whether the learner wants a final quiz; record the answer with ai_learn_final_offer — never start the quiz without explicit consent.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        nodeId: { type: 'string' },
        scores: {
          type: 'object',
          additionalProperties: false,
          properties: {
            accuracy: { type: 'number' },
            depth: { type: 'number' },
            transfer: { type: 'number' },
            discrimination: { type: 'number' },
          },
          required: ['accuracy', 'depth', 'transfer', 'discrimination'],
        },
        rationale: { type: 'string', description: 'per-dimension justification quoting the learner verbatim' },
      },
      required: ['roadmapId', 'nodeId', 'scores', 'rationale'],
    },
    async execute(args, exec) {
      const { profileStore, progressStore, reviewQueue } = await stores(exec, args);
      const result = await progressStore.applyMastery(
        requireString(args, 'roadmapId'),
        requireString(args, 'nodeId'),
        args.scores,
        requireString(args, 'rationale'),
      );
      if (result.action === 'unlock') {
        await reviewQueue.ensure(result.node.id, result.roadmap.id);
      }
      if (result.courseCompleted) {
        await profileStore.update({
          courseHistory: [{
            topic: result.roadmap.topic,
            masteredNodes: result.roadmap.nodes.map((n) => n.id),
            finishedAt: Date.now(),
          }],
        });
      }
      return {
        mastery: result.mastery,
        threshold: masteryThreshold,
        action: result.action,
        nodeStatus: result.node.status,
        nextNodeId: result.nextNodeId,
        courseCompleted: result.courseCompleted,
        ...(result.courseCompleted
          ? {
              finalExamConsentRequired: true,
              nextStep:
                'Course completed: celebrate and summarise. Then ask via ask_user_question whether the learner wants a final quiz; call ai_learn_final_offer with their answer. Do not ask any exam question before accepted=true.',
            }
          : {}),
      };
    },
  });

  const checkpoint = defineTool({
    name: 'ai_learn_checkpoint',
    description:
      'Store the checkpoint questions (1-2: one understanding, one transfer) you wrote for a finished node. Ask them next in your normal reply body AT THE VERY END as plain Markdown (number the questions; if answers are enumerable list the options A/B/C inline). Do NOT use ask_user_question popup cards for these teaching questions. Then collect answers with ai_learn_submit_answer.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        nodeId: { type: 'string' },
        questions: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              kind: { type: 'string', enum: ['understanding', 'transfer'] },
              text: { type: 'string' },
            },
            required: ['text'],
          },
        },
      },
      required: ['roadmapId', 'nodeId', 'questions'],
    },
    async execute(args, exec) {
      const { progressStore } = await stores(exec, args);
      const { questions } = await progressStore.saveCheckpoint(
        requireString(args, 'roadmapId'),
        requireString(args, 'nodeId'),
        args.questions,
      );
      return { questions };
    },
  });

  const submitAnswer = defineTool({
    name: 'ai_learn_submit_answer',
    description:
      'Judge one checkpoint answer and record the outcome. On failure, classify the error cause; two consecutive failures on a node set remediate=true (re-teach from another angle before retrying). Failed causes are counted into the learner profile.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        nodeId: { type: 'string' },
        questionId: { type: 'string' },
        answer: { type: 'string', description: 'the learner\u2019s verbatim answer' },
        passed: { type: 'boolean' },
        cause: { type: 'string', enum: ERROR_CAUSE_ENUM, description: 'required when passed=false' },
        feedback: { type: 'string', description: 'Socratic feedback direction, not the correct answer' },
      },
      required: ['roadmapId', 'nodeId', 'questionId', 'answer', 'passed'],
    },
    async execute(args, exec) {
      if (args.passed === false && !args.cause) {
        throw new Error(`cause is required when passed=false; one of ${ERROR_CAUSE_ENUM.join(', ')}`);
      }
      const { profileStore, progressStore } = await stores(exec, args);
      const result = await progressStore.recordAnswer(
        requireString(args, 'roadmapId'),
        requireString(args, 'nodeId'),
        {
          questionId: requireString(args, 'questionId'),
          answer: requireString(args, 'answer'),
          passed: args.passed,
          cause: args.cause,
          feedback: args.feedback,
        },
      );
      if (!result.passed && args.cause) await profileStore.recordErrorCause(args.cause);
      return result;
    },
    meta: (args, result) => ({
      passed: result.passed,
      cause: args.cause,
      feedback: args.feedback,
      consecutiveFails: result.consecutiveFails,
      remediate: result.remediate,
    }),
  });

  const genNotes = defineTool({
    name: 'ai_learn_gen_notes',
    description:
      'Write the structured note for a finished node to disk. learnerQuotes must contain at least one verbatim statement from the learner; prefer the learner\u2019s own phrasing for definitions. Returns the note path.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        nodeId: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string', description: 'markdown body: key reasoning, pitfalls, relation to neighbor concepts' },
        learnerQuotes: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['roadmapId', 'nodeId', 'content', 'learnerQuotes'],
    },
    async execute(args, exec) {
      const { progressStore } = await stores(exec, args);
      const { path } = await progressStore.writeNote(
        requireString(args, 'roadmapId'),
        requireString(args, 'nodeId'),
        { title: args.title, content: args.content, learnerQuotes: args.learnerQuotes },
      );
      return { notePath: path };
    },
  });

  const reviewDue = defineTool({
    name: 'ai_learn_review_due',
    description:
      'List review items whose SM-2 schedule is due. Check this at the start of a learning session; offer retrieval practice for due items before teaching new content.',
    parameters: {
      properties: {
        ...learnerParam,
        now: { type: 'number', description: 'timestamp ms; defaults to the current time' },
      },
    },
    async execute(args, exec) {
      const { progressStore, reviewQueue } = await stores(exec, args);
      const now = args.now ?? Date.now();
      const items = await reviewQueue.due(now);
      const enriched = [];
      for (const item of items) {
        let title = item.nodeId;
        let topic;
        try {
          const roadmap = await progressStore.findRoadmapByNode(item.nodeId, item.roadmapId);
          title = roadmap.nodes.find((n) => n.id === item.nodeId)?.title ?? title;
          topic = roadmap.topic;
        } catch { /* roadmap deleted; keep bare item */ }
        enriched.push({ ...item, title, topic });
      }
      return { now, count: enriched.length, items: enriched };
    },
    meta: (_args, result) => ({
      count: result.count,
      items: (result.items ?? []).map((i) => ({
        nodeId: i.nodeId, roadmapId: i.roadmapId, title: i.title, topic: i.topic,
      })),
    }),
  });

  const reviewUpdate = defineTool({
    name: 'ai_learn_review_update',
    description:
      'Update one review item\u2019s SM-2 schedule after retrieval practice. quality: 1-2 wrong, 3 correct but labored, 4-5 fluent. quality < 3 also marks the node needs-relearn in its roadmap.',
    parameters: {
      properties: {
        ...learnerParam,
        nodeId: { type: 'string' },
        roadmapId: { type: 'string', description: 'disambiguates nodes shared across roadmaps' },
        quality: { type: 'integer', minimum: 0, maximum: 5 },
        now: { type: 'number' },
      },
      required: ['nodeId', 'quality'],
    },
    async execute(args, exec) {
      const { progressStore, reviewQueue } = await stores(exec, args);
      const now = args.now ?? Date.now();
      const item = await reviewQueue.update(requireString(args, 'nodeId'), args.quality, {
        roadmapId: args.roadmapId,
        now,
      });
      let relearn = false;
      if (args.quality < 3) {
        const flagged = await progressStore.flagRelearn(item.nodeId, item.roadmapId);
        relearn = flagged.relearn;
      }
      return { item, relearn };
    },
  });

  const profileGet = defineTool({
    name: 'ai_learn_profile_get',
    description:
      'Read the persistent learner profile: background, strengths, error patterns, preferences, course history. Consult it before diagnosing a new topic.',
    parameters: { properties: { ...learnerParam } },
    async execute(args, exec) {
      const { profileStore, learnerId, dir } = await stores(exec, args);
      const profile = await profileStore.get();
      return { ...profile, learnerId, dir };
    },
  });

  const profileUpdate = defineTool({
    name: 'ai_learn_profile_update',
    description:
      'Update the learner profile. strengths are union-merged (pass strengthsMode="replace" to overwrite), errorPatterns counts are added, preferences shallow-merged, courseHistory appended. The learner may view, edit, or delete any of this data.',
    parameters: {
      properties: {
        ...learnerParam,
        background: { type: 'string' },
        strengths: { type: 'array', items: { type: 'string' } },
        strengthsMode: { type: 'string', enum: ['union', 'replace'] },
        errorPatterns: {
          type: 'object',
          additionalProperties: false,
          properties: Object.fromEntries(ERROR_CAUSE_ENUM.map((c) => [c, { type: 'number' }])),
        },
        preferences: {
          type: 'object',
          additionalProperties: false,
          properties: {
            style: { type: 'string', enum: ['example-first', 'principle-first'] },
            pace: { type: 'string', enum: ['fast', 'normal', 'slow'] },
          },
        },
        courseHistory: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              topic: { type: 'string' },
              masteredNodes: { type: 'array', items: { type: 'string' } },
              finishedAt: { type: 'number' },
            },
            required: ['topic', 'masteredNodes', 'finishedAt'],
          },
        },
      },
    },
    async execute(args, exec) {
      const { profileStore, learnerId } = await stores(exec, args);
      const { learnerId: _omit, ...patch } = args ?? {};
      const profile = await profileStore.update(patch);
      return { ...profile, learnerId };
    },
  });

  const learners = defineTool({
    name: 'ai_learn_learners',
    description:
      'List every learner folder in this workspace (learn-*) with progress stats: topics, mastered/total nodes, pending reviews. Use it to pick or confirm a learnerId before teaching.',
    parameters: { properties: {} },
    async execute(_args, exec) {
      return registry.listLearners(exec);
    },
  });

  const exportTool = defineTool({
    name: 'ai_learn_export',
    description:
      'Export one learner\u2019s data. format="json" (default): a portable JSON backup bundle (profile, roadmaps, diagnoses, review queue, notes) restored with ai_learn_import, saved under <workspace>/dsh-learn/exports/learn-<id>-<timestamp>.dsh-learn.json. ' +
      'format="md": a single human-readable Markdown learning record for ONE course (roadmapId; defaults to the learner\u2019s most recently updated course) — conversation transcript (user/assistant turns, quiz questions and answers, assessments), learning route table, saved notes and the final-quiz report, like a learning diary. Default target: <workspace>/dsh-learn/exports/learn-expert-<topic>-<YYYY-MM-DD>.md. ' +
      'Use format="md" when the learner asks to export their learning record / 学习记录 / 学习笔记 as Markdown; use json for backup, migration or sharing learning progress.',
    parameters: {
      properties: {
        ...learnerParam,
        format: { type: 'string', enum: ['json', 'md'], description: 'json = portable backup bundle (default); md = readable Markdown learning record for one course' },
        roadmapId: { type: 'string', description: 'for format="md": the course to export; defaults to the most recently updated roadmap' },
        path: { type: 'string', description: 'optional absolute output path (for md use a path ending in .md); defaults to the exports folder' },
      },
    },
    async execute(args, exec) {
      const format = args?.format ?? 'json';
      if (format === 'md') {
        if (typeof exportRecord !== 'function') {
          throw new Error('Markdown learning-record export is unavailable in this context');
        }
        return exportRecord(args, exec);
      }
      if (format !== 'json') throw new Error('format must be "json" or "md"');
      return registry.exportLearner(exec, args?.learnerId, args?.path);
    },
  });

  const importTool = defineTool({
    name: 'ai_learn_import',
    description:
      'Import a bundle produced by ai_learn_export into this workspace. Restores the bundle\u2019s learner id unless learnerId renames it. Fails when the target learner already has data unless overwrite=true (same-path files are replaced, other files kept).',
    parameters: {
      properties: {
        path: { type: 'string', description: 'path of the .dsh-learn.json bundle to import' },
        learnerId: { type: 'string', description: 'rename the learner on import; defaults to the bundle\u2019s id' },
        overwrite: { type: 'boolean', description: 'allow merging over an existing learner folder' },
      },
      required: ['path'],
    },
    async execute(args, exec) {
      return registry.importLearner(exec, {
        path: requireString(args, 'path'),
        learnerId: args.learnerId,
        overwrite: args.overwrite === true,
      });
    },
  });

  // ---- final quiz (only after every node is mastered) ---------------------

  const finalOffer = defineTool({
    name: 'ai_learn_final_offer',
    description:
      'Record the learner\u2019s answer to the final-quiz consent question. Call ONLY after every node is mastered AND you have explicitly asked the learner whether they want a final quiz (use ask_user_question with agree / decline options) and received their answer. accepted=true only on a clear yes: starts the final quiz. accepted=false on no / skip / decline: the final quiz is skipped — never ask any final-exam question afterwards. If the learner later explicitly asks for a retake, accepted=true archives the completed report and starts a new attempt.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        accepted: { type: 'boolean', description: 'true only when the learner explicitly agreed to the final quiz; false when they declined or skipped' },
      },
      required: ['roadmapId', 'accepted'],
    },
    async execute(args, exec) {
      const { progressStore } = await stores(exec, args);
      const result = await progressStore.recordFinalConsent(
        requireString(args, 'roadmapId'),
        args.accepted,
      );
      const exam = result.finalExam;
      return {
        roadmapId: result.roadmap.id,
        status: exam.status,
        attempt: exam.attempt,
        progress: result.progress,
        ...(exam.status === 'accepted'
          ? { nextStep: 'Consent recorded. Start the adaptive final quiz: register the first question with ai_learn_final_question, then ask it.' }
          : exam.status === 'declined'
            ? { nextStep: 'The learner declined the final quiz. Do not quiz them and do not mention it again; close the course warmly.' }
            : {}),
      };
    },
  });

  const finalQuestion = defineTool({
    name: 'ai_learn_final_question',
    description:
      'Register the next final-exam question BEFORE asking it. Only valid after ai_learn_final_offer accepted=true. Ask one question at a time (the exam is adaptive: no new question until the previous one is answered). nodeIds lists every roadmap node this question assesses; level 1=recall/basic understanding, 2=application/reasoning, 3=transfer/synthesis/edge case. Cover yet-uncovered nodes. AFTER ANY CORRECT ANSWER at level 1 or 2 you MUST ask a deeper follow-up on that same question: pass parentQuestionId=<that question id> and level=result.nextLevel; the store rejects anything else. Never pass parentQuestionId for a question answered incorrectly.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        text: { type: 'string', description: 'the complete question text, scenario-based and unambiguous' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: 'roadmap node ids this question assesses (at least one)' },
        level: { type: 'integer', minimum: 1, maximum: 3, description: '1=recall/understanding, 2=application/reasoning, 3=transfer/synthesis/edge case' },
        parentQuestionId: { type: 'string', description: 'REQUIRED when the previous answer was correct and level < 3: the id of the question being deepened. Omit for a new topic question.' },
      },
      required: ['roadmapId', 'text', 'nodeIds', 'level'],
    },
    async execute(args, exec) {
      const { progressStore } = await stores(exec, args);
      const result = await progressStore.addFinalQuestion(requireString(args, 'roadmapId'), {
        text: args.text,
        nodeIds: args.nodeIds,
        level: args.level,
        parentQuestionId: args.parentQuestionId,
      });
      return {
        question: result.question,
        progress: result.progress,
        nextStep: 'Ask this question now (one question only) and wait for the learner\u2019s answer.',
      };
    },
  });

  const finalAnswer = defineTool({
    name: 'ai_learn_final_answer',
    description:
      'Judge and record the learner\u2019s answer to a final-exam question. correct=true: when level < 3 the result nextStep is "go-deeper" — immediately ask a deeper follow-up (ai_learn_final_question with parentQuestionId and level=nextLevel) before any other question. correct=false: UNLIKE normal tutoring you MUST immediately tell the learner the correct answer and the reason; therefore correctAnswer and explanation are REQUIRED (plus cause), and the result echoes them under mustTellLearner. Ask a different question instead of re-answering the same one. Use ask_user_question for enumerable answers, plain text for open explanations.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        questionId: { type: 'string' },
        answer: { type: 'string', description: 'the learner\u2019s answer verbatim (record "不知道" / silence as such)' },
        correct: { type: 'boolean', description: 'true only when fully correct; partial understanding counts as false' },
        cause: { type: 'string', enum: ERROR_CAUSE_ENUM, description: 'required when correct=false: the misconception category' },
        correctAnswer: { type: 'string', description: 'required when correct=false: the standard answer you will tell the learner' },
        explanation: { type: 'string', description: 'required when correct=false: WHY the learner is wrong and the underlying mechanism — the reason you will tell the learner' },
      },
      required: ['roadmapId', 'questionId', 'answer', 'correct'],
    },
    async execute(args, exec) {
      const { profileStore, progressStore } = await stores(exec, args);
      const saysFalse = args.correct === false || args.correct === 'false';
      if (saysFalse) {
        if (!args.cause) {
          throw new Error(`cause is required when correct=false; one of ${ERROR_CAUSE_ENUM.join(', ')}`);
        }
        if (!ERROR_CAUSE_ENUM.includes(args.cause)) {
          throw new Error(`cause must be one of ${ERROR_CAUSE_ENUM.join(', ')}`);
        }
      }
      const result = await progressStore.recordFinalAnswer(requireString(args, 'roadmapId'), {
        questionId: requireString(args, 'questionId'),
        answer: args.answer,
        correct: args.correct,
        cause: args.cause,
        correctAnswer: args.correctAnswer,
        explanation: args.explanation,
      });
      const attempt = result.attempt;
      if (!attempt.correct) await profileStore.recordErrorCause(attempt.cause);
      return {
        questionId: result.question.id,
        level: result.question.level,
        nodeIds: result.question.nodeIds,
        correct: attempt.correct,
        attempt: {
          answer: attempt.answer,
          correct: attempt.correct,
          ...(attempt.cause ? { cause: attempt.cause } : {}),
          ...(attempt.correctAnswer ? { correctAnswer: attempt.correctAnswer } : {}),
          ...(attempt.explanation ? { explanation: attempt.explanation } : {}),
        },
        nextStep: result.nextStep,
        nextLevel: result.nextLevel,
        progress: result.progress,
        ...(attempt.correct
          ? result.nextStep === 'go-deeper'
            ? {
                requiredNext:
                  `The learner got it right (level ${result.question.level}). NOW ask a deeper follow-up with ai_learn_final_question: ` +
                  `parentQuestionId="${result.question.id}", level=${result.nextLevel}. Do not move to another node yet.`,
              }
            : {
                nextAction:
                  'Level 3 answered correctly — the deepest level reached. Ask the next question for an uncovered node, or if every node is covered call ai_learn_final_report.',
              }
          : {
              mustTellLearner: {
                correctAnswer: attempt.correctAnswer,
                explanation: attempt.explanation,
              },
              requiredNext:
                'NOW tell the learner the correct answer AND the reason their answer was wrong/misconceived (do not withhold it or reply with another question). Then move on to an uncovered node.',
            }),
      };
    },
    meta: (_args, result) => ({
      correct: result.correct,
      answer: result.attempt.answer,
      cause: result.attempt.cause ?? null,
      correctAnswer: result.attempt.correctAnswer ?? null,
      explanation: result.attempt.explanation ?? null,
      nextStep: result.nextStep,
      nextLevel: result.nextLevel,
    }),
  });

  const finalReport = defineTool({
    name: 'ai_learn_final_report',
    description:
      'Finish the final quiz and persist the per-node knowledge report. Call only after every roadmap node has been tested, every correct answer below level 3 got its deeper follow-up, and you have already told the learner the answer and reason for every wrong answer. Give every roadmap node a verdict: solid (needs at least one correct answer at level >= 2), partial, or gap; evidence should quote the learner\u2019s own words / specific performance. Fill strengths, gaps, misconceptions and concrete nextSteps. Afterwards present the report warmly in the learner\u2019s language so they see exactly what they know, what is shaky, and why.',
    parameters: {
      properties: {
        ...learnerParam,
        roadmapId: { type: 'string' },
        summary: { type: 'string', description: '2–4 sentence overall judgment of what the learner truly knows' },
        nodes: {
          type: 'array',
          description: 'one entry per roadmap node (every node must appear once, in any order)',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              nodeId: { type: 'string' },
              verdict: { type: 'string', enum: ['solid', 'partial', 'gap'], description: 'solid=truly mastered with correct deeper evidence; partial=surface/partial; gap=not mastered' },
              evidence: { type: 'string', description: 'what the learner said or did that proves this verdict — quote their words where possible' },
            },
            required: ['nodeId', 'verdict', 'evidence'],
          },
        },
        strengths: { type: 'array', items: { type: 'string' }, description: 'specific things the learner really owns' },
        gaps: { type: 'array', items: { type: 'string' }, description: 'weak / missing knowledge points' },
        misconceptions: { type: 'array', items: { type: 'string' }, description: 'actual misconceptions the learner showed, with the correction' },
        nextSteps: { type: 'array', items: { type: 'string' }, description: 'concrete remedies / what to review or practise next' },
      },
      required: ['roadmapId', 'summary', 'nodes'],
    },
    async execute(args, exec) {
      const { progressStore } = await stores(exec, args);
      const result = await progressStore.recordFinalReport(requireString(args, 'roadmapId'), {
        summary: args.summary,
        nodes: args.nodes,
        strengths: args.strengths,
        gaps: args.gaps,
        misconceptions: args.misconceptions,
        nextSteps: args.nextSteps,
      });
      return {
        report: result.report,
        nextStep:
          'Present this knowledge report to the learner now: overall verdict, each node as solid / partial / gap with evidence, strengths, gaps, misconceptions (with the right answer and why), and concrete next steps. Be encouraging and specific; do not expose tool names or level numbers.',
      };
    },
  });

  return [
    diagnose,
    createRoadmap,
    updateRoadmap,
    assessMastery,
    checkpoint,
    submitAnswer,
    genNotes,
    reviewDue,
    reviewUpdate,
    profileGet,
    profileUpdate,
    learners,
    exportTool,
    importTool,
    finalOffer,
    finalQuestion,
    finalAnswer,
    finalReport,
  ];
}
