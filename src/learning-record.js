import { basename, extname } from 'node:path';

/**
 * Human-readable learning-record exporter (one Markdown file per course).
 *
 * The reference layout is a "learning diary":
 *
 *   # <topic> 学习记录
 *   > 导出时间: ... | 学习进度: m/n 已掌握
 *   ## 对话记录           (real user/assistant turns + quiz cards + route + assessments)
 *   ## 学习笔记           (saved tutor notes, when present)
 *   ## 结业测验 · 知识盘查 (final quiz report, when present)
 *
 * Pure rendering helpers live here so they can be unit-tested without DSH.
 * Reading a live/persisted session lives in index.js.
 */

function pad2(value) {
  return String(value).padStart(2, '0');
}

export function formatLocalDateTime(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatLocalDate(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Make a topic safe for a Windows/macOS/Linux filename (Chinese is kept). */
export function sanitizeFilePart(value) {
  let text = String(value ?? '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80)
    .replace(/[-.]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(text)) text = `${text}-course`;
  return text || 'course';
}

/** `learn-expert-<topic>-<YYYY-MM-DD>.md` (mirrors the reference sitor-<topic>-<date>.md). */
export function defaultRecordFileName(topic, now = Date.now()) {
  return `learn-expert-${sanitizeFilePart(topic)}-${formatLocalDate(now)}.md`;
}

/** HTTP Content-Disposition value that safely carries a Chinese filename. */
export function contentDisposition(filename) {
  const name = basename(String(filename ?? 'learning-record.md'));
  const ascii = name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function cell(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim() || '—';
}

function asText(content) {
  if (typeof content === 'string') return content.replace(/\r\n?/g, '\n').trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .replace(/\r\n?/g, '\n')
    .trim();
}

function parseJson(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function indentContinuation(text, indent = '   ') {
  return String(text ?? '').replace(/\r?\n/g, `\n${indent}`);
}

const CAUSE_LABELS = {
  'concept-confusion': '概念混淆',
  'missing-prerequisite': '前置知识缺失',
  'surface-memory': '只记住了表层',
  'transfer-failure': '不会迁移',
  'expression-unclear': '表达不清',
};

const VERDICT_LABELS = { solid: '扎实', partial: '半懂', gap: '没掌握' };
const NODE_STATUS_LABELS = {
  mastered: '已掌握',
  active: '学习中',
  locked: '未解锁',
  'needs-relearn': '待重学',
};

/* -------------------------------------------------------------------------- */
/* Session events → model-visible messages                                     */
/* -------------------------------------------------------------------------- */

function messageFromEvent(event) {
  if (!event) return null;
  switch (event.type) {
    case 'user/message':
      return event.data && typeof event.data === 'object' ? event.data : null;
    case 'assistant/message':
      return event.data?.message ?? null;
    case 'tool/result':
      return event.data?.message ?? null;
    case 'developer/message':
      return event.data?.message ?? null;
    case 'system/message':
      return event.data?.message ?? null;
    default:
      return null;
  }
}

/**
 * Derive the current surface messages from a session event log.
 *
 * `Session.deriveMessages()` does this for live sessions; the same fold is
 * needed when the course's session is no longer live and we read its stored
 * events. We only need the surface events (user/assistant/tool), and we honour
 * `surfaceOp: { op: 'replace', startSeq, endSeq }` (compaction / rewrite).
 */
export function messagesFromSessionEvents(events) {
  const bySeq = new Map();
  for (const event of events ?? []) {
    if (event && typeof event === 'object' && typeof event.seq === 'number') bySeq.set(event.seq, event);
  }
  const sorted = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const nodes = [];
  const surfaceTypes = new Set([
    'user/message',
    'assistant/message',
    'tool/result',
    'developer/message',
    'system/message',
  ]);
  for (const event of sorted) {
    if (!surfaceTypes.has(event.type)) continue;
    const op = event.surfaceOp;
    if (op && typeof op === 'object' && op.op === 'replace') {
      const start = nodes.indexOf(op.startSeq);
      const end = nodes.indexOf(op.endSeq);
      if (start >= 0 && end >= start) nodes.splice(start, end - start + 1, event.seq);
      else nodes.push(event.seq);
    } else if (op === 'append' || op === undefined) {
      nodes.push(event.seq);
    }
  }
  return nodes.map((seq) => messageFromEvent(bySeq.get(seq))).filter(Boolean);
}

/* -------------------------------------------------------------------------- */
/* Transcript rendering                                                        */
/* -------------------------------------------------------------------------- */

function renderAskUser(args, result) {
  const questions = Array.isArray(args?.questions) ? args.questions : [];
  if (questions.length === 0) return '';
  const lines = [];
  questions.forEach((question, index) => {
    const text = indentContinuation(String(question?.question ?? '').trim());
    let line = `${index + 1}. ${text}`;
    if (Array.isArray(question?.options) && question.options.length > 0) {
      question.options.forEach((option, optionIndex) => {
        const label = String(option?.label ?? '').trim();
        const description = String(option?.description ?? '').trim();
        line += `\n   - ${String.fromCharCode(65 + optionIndex)}. ${label}${description ? ` — ${description}` : ''}`;
      });
    }
    lines.push(line);
  });

  const answers = Array.isArray(result?.answers) ? result.answers : null;
  if (!answers) {
    return `### 提问\n\n${lines.join('\n\n')}\n\n**用户**: （未回答）`;
  }
  const parts = questions.map((question, index) => {
    const id = String(question?.id ?? `q${index + 1}`);
    const answer =
      answers.find((item) => item && item.id === id) ??
      (answers[index] && (answers[index].id === undefined || answers[index].id === id) ? answers[index] : null);
    if (!answer) return `${id}: （未回答）`;
    const selected = Array.isArray(answer.selected) ? answer.selected.map(String) : [];
    const custom = typeof answer.custom === 'string' ? answer.custom.trim() : '';
    const values = [...selected];
    if (custom) values.push(custom);
    return `${id}: ${values.length ? values.join('；') : '（未回答）'}`;
  });
  const questionSummary = questions
    .map((question) => String(question?.question ?? '').replace(/\s+/g, ' ').trim())
    .join(' / ');
  return `### 提问\n\n${lines.join('\n\n')}\n\n**用户**: [Quiz Response] ${questionSummary}: ${parts.join(' | ')}`;
}

function renderRoadmapTable(nodes, heading) {
  if (!Array.isArray(nodes) || nodes.length === 0) return '';
  const rows = nodes.map(
    (node) => `| ${cell(node?.title ?? node?.id)} | ${cell(node?.status ?? '—')} | ${cell(node?.description ?? '')} |`,
  );
  return `${heading}\n\n| 知识点 | 状态 | 描述 |\n|---|---|---|\n${rows.join('\n')}`;
}

function renderAssessment(args, result, nodeTitles) {
  const scores = result?.mastery ?? args?.scores;
  if (!scores || typeof scores !== 'object') return '';
  const title = nodeTitles.get(args?.nodeId) ?? args?.nodeId ?? '知识点';
  const action = result?.action;
  const label =
    action === 'unlock' || result?.nodeStatus === 'mastered'
      ? '通过'
      : action === 'remediate'
        ? '需要重讲'
        : action === 'question'
          ? '继续追问'
          : '评估';
  const dims = ['accuracy', 'depth', 'transfer', 'discrimination'].map((dim) =>
    typeof scores[dim] === 'number' ? scores[dim] : '—',
  );
  const total =
    typeof result?.mastery?.total === 'number'
      ? result.mastery.total
      : typeof args?.scores?.total === 'number'
        ? args.scores.total
        : Math.round(
            ['accuracy', 'depth', 'transfer', 'discrimination'].reduce(
              (sum, dim) => sum + (typeof scores[dim] === 'number' ? scores[dim] : 0),
              0,
            ) / 4,
          );
  const rationale = typeof args?.rationale === 'string' ? args.rationale.trim() : '';
  return [
    `### 掌握度评估 — ${title} (${label})`,
    `- 掌握度: ${total}/100（准确性 ${dims[0]} · 深度 ${dims[1]} · 迁移 ${dims[2]} · 辨别 ${dims[3]}）`,
    ...(rationale ? [`- 总结: ${rationale}`] : []),
  ].join('\n');
}

function toolCallId(block) {
  return block?.id ?? block?.toolCallId ?? block?.callId ?? '';
}

function renderToolCall(block, resultMessage, nodeTitles) {
  const name = block?.name;
  if (typeof name !== 'string') return '';
  if (!/^(ask_user_question|ai_learn_create_roadmap|ai_learn_update_roadmap|ai_learn_assess_mastery)$/.test(name)) {
    return '';
  }
  const args = parseJson(block?.arguments) ?? {};
  if (!resultMessage || resultMessage.isError) return '';
  const result = parseJson(asText(resultMessage.content));

  if (name === 'ask_user_question') return renderAskUser(args, result);
  if (name === 'ai_learn_create_roadmap') {
    const nodes = Array.isArray(result?.nodes) ? result.nodes : args?.nodes;
    return renderRoadmapTable(nodes, '### 学习路线');
  }
  if (name === 'ai_learn_update_roadmap') {
    return renderRoadmapTable(
      result?.nodes,
      args?.op === 'insertNode' ? '### 学习路线更新 · 新增知识点' : '### 学习路线更新 · 跳过知识点',
    );
  }
  if (name === 'ai_learn_assess_mastery') return renderAssessment(args, result, nodeTitles);
  return '';
}

/**
 * Render the conversation as the reference-style Markdown:
 * - only real user messages (`source.kind === 'user'`) and assistant text blocks
 * - reasoning blocks and tool/system chatter are not shown
 * - ask_user_question becomes a `### 提问` block plus a `[Quiz Response]` line
 * - create_roadmap/update_roadmap become `### 学习路线` tables
 * - assess_mastery becomes `### 掌握度评估 — <node> (通过)`
 */
export function renderTranscript(messages, roadmap) {
  const nodeTitles = new Map((roadmap?.nodes ?? []).map((node) => [node.id, node.title]));
  const resultsById = new Map();
  for (const message of messages ?? []) {
    if (message?.role === 'tool' && message.toolCallId) resultsById.set(message.toolCallId, message);
  }

  const blocks = [];
  for (const message of messages ?? []) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'user') {
      const kind = message.source?.kind;
      if (kind !== undefined && kind !== 'user') continue;
      const text = asText(message.content);
      if (text) blocks.push(`**用户**: ${text}`);
      continue;
    }
    if (message.role !== 'assistant') continue;
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text') {
        const text = typeof block.text === 'string' ? block.text.trim() : '';
        if (text) blocks.push(`**助手**: ${text}`);
      } else if (block.type === 'tool-call') {
        const rendered = renderToolCall(block, resultsById.get(toolCallId(block)), nodeTitles);
        if (rendered) blocks.push(rendered);
      }
    }
  }
  return blocks.join('\n\n');
}

/* -------------------------------------------------------------------------- */
/* Structured fallbacks + notes + final report                                */
/* -------------------------------------------------------------------------- */

function renderRoadmapFallback(roadmap) {
  const nodes = (roadmap?.nodes ?? []).map((node) => ({ ...node }));
  return renderRoadmapTable(nodes, '## 学习路线');
}

function renderMasteryFallback(roadmap) {
  const nodes = (roadmap?.nodes ?? []).filter((node) => node.mastery);
  if (nodes.length === 0) return '';
  const parts = ['## 掌握度评估', ''];
  for (const node of nodes) {
    const m = node.mastery;
    const status = NODE_STATUS_LABELS[node.status] ?? node.status;
    parts.push(`### ${node.title} (${status})`, '');
    if (typeof m.total === 'number') {
      parts.push(
        `- 掌握度: ${m.total}/100（准确性 ${m.accuracy ?? '—'} · 深度 ${m.depth ?? '—'} · 迁移 ${m.transfer ?? '—'} · 辨别 ${m.discrimination ?? '—'}）`,
      );
    }
    if (typeof m.rationale === 'string' && m.rationale.trim()) parts.push(`- 总结: ${m.rationale.trim()}`);
    parts.push('');
  }
  return parts.join('\n').trimEnd();
}

function demoteHeadings(markdown, extraLevels) {
  return String(markdown ?? '').replace(/^(#{1,6})\s+(.*)$/gm, (_match, hashes, title) =>
    `${'#'.repeat(Math.min(6, hashes.length + extraLevels))} ${title}`,
  );
}

function cleanNoteBody(content) {
  return String(content ?? '')
    .replace(/^#\s+.*\r?\n+/, '')
    .replace(/^>\s*roadmap:.*\r?\n+/m, '')
    .trim();
}

function renderNotes(notes) {
  const usable = (notes ?? []).filter((note) => typeof note?.content === 'string' && note.content.trim());
  if (usable.length === 0) return '';
  const parts = ['## 学习笔记', ''];
  for (const note of usable) {
    parts.push(`### ${note.title ?? note.nodeId ?? ''}`.trim(), '');
    const body = cleanNoteBody(note.content);
    parts.push(body ? demoteHeadings(body, 2) : '（暂无笔记内容）', '');
  }
  return parts.join('\n').trimEnd();
}

function renderFinalExam(roadmap) {
  const exam = roadmap?.finalExam;
  if (!exam) return '';
  const nodeTitles = new Map((roadmap?.nodes ?? []).map((node) => [node.id, node.title]));
  if (exam.status === 'declined') {
    return ['## 结业测验', '', '> 学习者选择不参加结业测验。'].join('\n');
  }
  if (exam.status !== 'completed' || !exam.report) {
    const answered = (exam.attempts ?? []).length;
    const asked = (exam.questions ?? []).length;
    return ['## 结业测验', '', `> 结业测验进行中：已出 ${asked} 题，已作答 ${answered} 题。`].join('\n');
  }

  const report = exam.report;
  const parts = ['## 结业测验 · 知识盘查', '', `> ${String(report.summary ?? '').trim()}`, ''];
  const stats = report.stats ?? {};
  if (typeof stats.solidNodes === 'number') {
    parts.push(`**扎实 ${stats.solidNodes} · 半懂 ${stats.partialNodes ?? 0} · 没掌握 ${stats.gapNodes ?? 0}**`, '');
  }
  parts.push('| 知识点 | 判定 | 依据 |', '|---|---|---|');
  for (const item of report.nodes ?? []) {
    parts.push(
      `| ${cell(nodeTitles.get(item.nodeId) ?? item.nodeId)} | ${cell(VERDICT_LABELS[item.verdict] ?? item.verdict)} | ${cell(item.evidence)} |`,
    );
  }
  const listSections = [
    ['真正掌握的', 'strengths'],
    ['还没掌握的', 'gaps'],
    ['误解与纠正', 'misconceptions'],
    ['接下来怎么补', 'nextSteps'],
  ];
  for (const [label, key] of listSections) {
    const items = Array.isArray(report[key]) ? report[key].filter((item) => typeof item === 'string' && item.trim()) : [];
    if (items.length === 0) continue;
    parts.push('', `### ${label}`, '');
    for (const item of items) parts.push(`- ${item.trim()}`);
  }

  const attempts = new Map((exam.attempts ?? []).map((attempt) => [attempt.questionId, attempt]));
  const questions = exam.questions ?? [];
  if (questions.length > 0) {
    parts.push('', '### 答题明细', '');
    questions.forEach((question, index) => {
      const titles = (question.nodeIds ?? []).map((id) => nodeTitles.get(id) ?? id).join('、');
      parts.push(`${index + 1}. **${titles}** — ${String(question.text ?? '').trim()}`);
      const attempt = attempts.get(question.id);
      if (!attempt) {
        parts.push('   - （未作答）');
        return;
      }
      parts.push(`   - 学习者回答：${indentContinuation(attempt.answer, '     ')}`);
      parts.push(`   - 结果：${attempt.correct ? '✓ 正确' : '✗ 未掌握'}`);
      if (attempt.correctAnswer) {
        parts.push(`   - 正确答案：${indentContinuation(attempt.correctAnswer, '     ')}`);
      }
      if (attempt.explanation) {
        parts.push(`   - 原因：${indentContinuation(attempt.explanation, '     ')}`);
      }
      if (!attempt.correct && attempt.cause) {
        parts.push(`   - 错因：${CAUSE_LABELS[attempt.cause] ?? attempt.cause}`);
      }
    });
  }
  return parts.join('\n');
}

/**
 * Render one course's complete learning record Markdown.
 *
 * @param {object} input
 * @param {object} input.roadmap persisted roadmap (nodes, mastery, checkpoints, finalExam)
 * @param {string} [input.learnerId]
 * @param {object[]} [input.messages] session messages (live deriveMessages or messagesFromSessionEvents)
 * @param {{nodeId?:string,title?:string,content:string}[]} [input.notes] saved tutor notes
 * @param {number} [input.exportedAt]
 */
export function renderLearningRecord({
  roadmap,
  learnerId,
  messages = [],
  notes = [],
  exportedAt = Date.now(),
}) {
  if (!roadmap || typeof roadmap !== 'object') throw new Error('renderLearningRecord requires a roadmap');
  const nodes = Array.isArray(roadmap.nodes) ? roadmap.nodes : [];
  const mastered = nodes.filter((node) => node.status === 'mastered').length;
  const learnerPart = learnerId && learnerId !== 'default' ? ` | 学习者: ${learnerId}` : '';
  const lines = [
    `# ${roadmap.topic ?? '未命名课程'} 学习记录`,
    '',
    `> 导出时间: ${formatLocalDateTime(exportedAt)} | 学习进度: ${mastered}/${nodes.length} 已掌握${learnerPart}`,
    '',
    '## 对话记录',
    '',
  ];

  const transcript = renderTranscript(messages, roadmap);
  if (transcript.trim()) lines.push(transcript.trim());
  else lines.push('> 暂无可用的对话记录（原会话不存在或尚未绑定）。');
  lines.push('');

  // If a session predates the learning tools or was imported without its
  // conversation, still provide the structured route + assessment results.
  if (!transcript.includes('### 学习路线')) {
    lines.push(renderRoadmapFallback(roadmap), '');
  }
  if (!transcript.includes('### 掌握度评估')) {
    const mastery = renderMasteryFallback(roadmap);
    if (mastery) lines.push(mastery, '');
  }

  const notesSection = renderNotes(notes);
  if (notesSection) lines.push(notesSection, '');

  const examSection = renderFinalExam(roadmap);
  if (examSection) lines.push(examSection, '');

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/** Small helper for callers that have a user-supplied path. */
export function hasMarkdownExtension(path) {
  return extname(String(path ?? '')).toLowerCase() === '.md';
}
