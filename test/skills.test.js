import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';

test('apply registers 18 tutor tools plus the learn-expert / grill-me / grill-with-docs skills', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-learn-skills-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const registeredTools = [];
  const registeredSkills = [];
  const routes = [];
  const ctx = {
    tools: {
      register(tool, options) {
        registeredTools.push({ tool, options });
        return () => {};
      },
    },
    get(name) {
      if (name === 'webServer') {
        return {
          register(spec) {
            routes.push(spec);
            return () => {};
          },
        };
      }
      if (name === 'skills') {
        return {
          register(skill) {
            registeredSkills.push(skill);
            return () => {};
          },
        };
      }
      return undefined;
    },
    on() {
      return () => {};
    },
    effect(fn) {
      fn();
    },
  };

  const dispose = apply(ctx, { dataDir: dir, reviewReminder: 'off' });
  try {
    const names = registeredTools.map(({ tool }) => tool.name);
    assert.equal(names.length, 18);
    for (const extra of ['ai_learn_final_offer', 'ai_learn_final_question', 'ai_learn_final_answer', 'ai_learn_final_report']) {
      assert.ok(names.includes(extra), `missing tool ${extra}`);
    }
    // Every tool is still gated on the tutor activation condition.
    assert.ok(registeredTools.every(({ options }) => typeof options?.when === 'function'));

    assert.deepEqual(registeredSkills.map((skill) => skill.name), ['learn-expert', 'grill-me', 'grill-with-docs']);
    const [learn, grillMe, grillWithDocs] = registeredSkills;

    // --- learn-expert: final exam is documented in the loaded skill body ---
    assert.match(learn.content, /### 9\. 结业测验/);
    assert.match(learn.content, /ask_user_question/);
    assert.match(learn.content, /ai_learn_final_offer/);
    assert.match(learn.content, /ai_learn_final_report/);
    assert.match(learn.content, /prompts\/final-exam\.md/);
    assert.match(learn.content, /先问/);
    assert.match(learn.content, /不进行任何测验题/);
    assert.match(learn.content, /正确答案/);
    assert.match(learn.content, /初始路线图最多 10 个节点/);
    assert.match(learn.content, /format: "md"/);
    assert.match(learn.content, /导出学习记录/);
    // Normal teaching follow-ups live at the end of the reply body, never in
    // ask_user_question popup cards.
    assert.match(learn.content, /提问方式（最高优先级）：教学追问写在回复正文最后，不用弹窗/);
    assert.match(learn.content, /正常教学中的一切提问[\s\S]*都必须写成纯文本，放在模型回复正文的最后。不要为这些问题调用 `ask_user_question` 弹窗选项卡/);
    assert.match(learn.content, /最后一段\/最后几行必须是问题本身/);
    assert.match(learn.content, /不要用 `ask_user_question` 弹窗发节末考核题/);
    assert.doesNotMatch(learn.content, /凡是答案可枚举的问题，一律用/);
    assert.doesNotMatch(learn.content, /探测答案可枚举时用选项卡收尾/);
    assert.doesNotMatch(learn.content, /答案可枚举的用选项卡，两题可在一次/);

    // Initial-roadmap cap and the Markdown export format are discoverable from
    // the tool schemas the model sees.
    const roadmapTool = registeredTools.find(({ tool }) => tool.name === 'ai_learn_create_roadmap').tool;
    assert.match(roadmapTool.description, /at most 10 nodes/);
    const exportTool = registeredTools.find(({ tool }) => tool.name === 'ai_learn_export').tool;
    assert.match(exportTool.description, /format="md"/);
    assert.deepEqual(Array.from(exportTool.parameters.properties.format.enum), ['json', 'md']);
    assert.equal(typeof exportTool.parameters.properties.roadmapId, 'object');
    const checkpointTool = registeredTools.find(({ tool }) => tool.name === 'ai_learn_checkpoint').tool;
    assert.match(checkpointTool.description, /AT THE VERY END/);
    assert.match(checkpointTool.description, /Do NOT use ask_user_question popup cards/);

    // --- shared grilling engine is present in both skills ---
    for (const skill of [grillMe, grillWithDocs]) {
      assert.equal(skill.source, 'bundled');
      assert.match(skill.whenToUse, /explicitly asks/);
      assert.match(skill.content, /一次只问一个问题/);
      assert.match(skill.content, /每个问题都必须附上\*\*你的推荐答案\*\*/);
      assert.match(skill.content, /事实自己去查/);
      assert.match(skill.content, /决策必须交给用户拍板/);
      assert.match(skill.content, /达成共识之前不许动手/);
      assert.match(skill.content, /只做只读调研/);
    }

    // --- grill-me: pure interview, no files ---
    assert.match(grillMe.content, /不创建、不修改任何文件/);
    assert.match(grillMe.content, /不写 CONTEXT\.md/);
    assert.doesNotMatch(grillMe.content, /维护 `CONTEXT\.md`/);
    assert.match(grillMe.content, /共识摘要/);

    // --- grill-with-docs: same engine + CONTEXT.md maintenance ---
    assert.match(grillWithDocs.content, /CONTEXT\.md/);
    assert.match(grillWithDocs.content, /边问边写，不要攒到最后/);
    assert.match(grillWithDocs.content, /只写已确认的内容/);
    assert.match(grillWithDocs.content, /直接开始实现/);

    // learn-expert's bundled prompt files are shipped alongside the skill.
    assert.ok(routes.length === 1);
  } finally {
    if (typeof dispose === 'function') dispose();
  }
});
