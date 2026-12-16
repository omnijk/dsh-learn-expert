# dsh-learn-expert · 学习专家（AI 私教）

一个跑在 DeepSeek Harness 里的 1v1 AI 私教插件。说出想学什么，或丢进来一份资料（书、讲义、视频、代码仓库），它就开讲；像真人老师一样一节一节带你走，随时打断提问，直到你真懂。

## 它能做什么

- **备课与摸底**：给资料先读完再讲，没资料先调研；开讲前用几个问题（选项卡）摸清背景、基础与目标。
- **章节路线图**：根据摸底结果生成章节式学习路线图，已会的跳过，讲解中暴露新盲区会动态补节点。**初始路线图最多 10 个节点（建议 5–8 个）**，内容多时先合并成粗粒度章节再动态补充，避免一上来就被十几二十个节点吓退。
- **逐节教学**：每次回复 = 讲解一小段 + 一个问题（考验刚讲的内容，或顺势引入新知识点）；答错不直给答案，换角度重讲，掌握了才往下走。
- **节末确认**：一节讲完、确认无疑问后给出本节核心总结卡片，并在同一轮对话里自然衔接下一节。
- **易错点记录**：自动沉淀学习者反复出错与易混淆的知识点，后续讲解与出题针对性覆盖。
- **笔记与召回**：每节学完自动整理一页笔记（优先用学习者自己的话）；按遗忘曲线（SM-2）在合适时机叫你回来复习，以主动回忆为主。
- **分析面板（左侧边栏入口）**：掌握进度折线图、路线图结构图（DAG）、学习热力图、教学质量指标（每节点作答轮数、复习通过率）、多学习者切换与数据导出。
- **今日首页**：按时间问候 +「想弄懂点新东西？」输入入口 +「继续学习」卡片（当前课程的分段进度、正在学的章节、上次学习时间），一键回到课堂。
- **复盘面板**：跨课程汇总 SM-2 到期复习项；每个到期知识点支持**费曼复述**（用自己的话讲一遍，存为该节点的手记），也可一键跳回对应会话复习。
- **课堂（左侧边栏入口）**：课程列表总览——每门课程一张卡片（分段进度条、掌握/重学/复习计数），支持收藏、状态筛选（全部/收藏/在学/待复习/已学完/书房）、搜索；卡片悬停出现「随手问」（跳回该课程的教学会话）与「⋯」菜单（重命名 / 移动到分组 / 锁定 / 删除）。点开课程进入仪表盘：「学习旅程」按节点展示掌握状态（已掌握=绿色对号、当前节=序号、未解锁=锁），并可在每个节点下展开**笔记**（老师整理的结课笔记）、**导图**（该课程的知识结构图）、**手记**（你自己的随堂笔记，可保存）；「复习巩固」列出到期与即将到期的复习项。全部节点掌握时显示撒花庆祝横幅。
- **对话内庆祝卡片**：节点评分解锁时，工具卡片变成彩色渐变卡并撒花祝贺；课程全部掌握时撒花加倍。
- **结业测验（先征求同意）**：全部节点掌握后，先问你要不要来一场结业测验；明确同意才进行，拒绝就不测、也不再追问。同意后一题一问自适应出题，覆盖每个节点：**答对就往深问一层**（理解 → 应用 → 迁移/综合/边界），**答错就立刻告诉你正确答案和原因**（这是结业测验与平时苏格拉底式教学的刻意区别）。最后出一份**逐节点知识盘查报告**：每个节点标为扎实 / 半懂 / 没掌握，附你的原话证据，再给强项、漏洞、误解与纠正、下一步补法；报告保存在课程数据里，也会显示在课堂仪表盘和对话内的报告卡片上。
- **反向拷问技能 `grill-me` / `grill-with-docs`**：把 AI 变成采访者，反过来一次一个地拷问你脑子里的方案——每个问题都附推荐答案；事实由 AI 自己查，决策必须你拍板；达成共识前不动手。`grill-me` 纯对话、不写文件；`grill-with-docs` 边问边把已确认的术语和决策写进项目根目录的 `CONTEXT.md`。
- **导出学习记录（Markdown）**：把一门课导出成一份学习日记式的 `.md` 文件——标题与学习进度、**对话记录**（用户/助手原文、`### 提问` 与 `[Quiz Response]`、`### 学习路线` 表、`### 掌握度评估`）、学习笔记、结业测验知识报告，格式参考用户提供的 sitor 学习记录。课程详情页有「📄 导出学习记录」按钮、分析页也有入口；对话里说「导出学习记录」会调用 `ai_learn_export({format:'md'})` 存到 `<工作区>/dsh-learn/exports/learn-expert-<主题>-<YYYY-MM-DD>.md`。
- **插件详情页画像卡**：查看/编辑学习者画像（背景、强项、易错点计数、讲解与节奏偏好）。

## 使用方式

1. 安装并启用本 bundle（见下）。
2. 打开任意会话，对它说「我想学 ……」，或直接输入 `/learn-expert` 唤起教学技能。
3. 左侧边栏点「学习分析」图标查看学习面板。

### 反向拷问：grill-me / grill-with-docs（v1.3.0）

想不清楚方案、又怕 AI 顺着你说？反过来让它考你：

- 在任意会话里说「grill me」「拷问我」「帮我把这个想法问清楚」等，`grill-me` 会一次只问一个问题，每个问题都附上它的推荐答案，顺着决策树一路盘到你确认共识。它只做只读调研：事实（代码、仓库、版本、文档）自己查，目标/取舍/边界等决策全部留给你拍板；**共识前不写代码、不改文件**。拷问结束后给出对话内的共识摘要，不落文件。
- 说「用 grill-with-docs 帮我盘一下这个功能」：同一套拷问引擎，但会边问边维护项目根目录的 `CONTEXT.md`（术语表 + 已确认的决策 + 仍未定），适合正式功能/项目的需求与设计对齐。
- 两者都是内置技能，不需要另外安装；只在用户明确要求被拷问时触发，普通问答不会加载。

### 只在你需要的时候登场（v1.2.3）

启用插件不会给所有会话塞进私教提示词。只有当会话里出现明确的学习意图时，`ai_learn_*` 工具集才会出现在该会话的上下文中：

- 你说了「我想学 / 教我 / 带我学会 / 复习一下 / 私教」之类的话；
- 或者模型按需加载了 `learn-expert` 技能（技能正文里带有加载标记）；
- 或者复习到期的系统提醒把它叫回来。

一旦某个会话开启过教学，它就会在该会话内一直保持开启。修 bug、写脚本这类普通会话不会看到这 18 个工具，也不会有私教协议的开销。

## 安装（开发期）

在 DSH 会话中执行：

```
plugin_manager install_bundle → target: <本仓库目录绝对路径>
```

然后到「插件」页启用 `dsh-learn-expert`。安装后如同时启用了旧的 `@local/dsh-learn`，请停用旧 bundle（两者注册同名 `ai_learn_*` 工具与 `dsh-learn` 技能，会冲突）。

## 数据沉淀

学习数据按学习者沉淀在**当前工作区**的 `dsh-learn/` 目录（JSON + Markdown，可直接查看）：

```
<工作区>/dsh-learn/
├── learn-<learnerId>/{profile.json, review-queue.json, roadmaps/, diagnoses/, notes/}
└── exports/        # ai_learn_export 导出的 .md 学习记录 / .dsh-learn.json 备份包（可 ai_learn_import 迁移）
```

无工作区时回退到 `$DSH_HOME/dsh-learn`（可在 `cordis.patch.yml` 的 config.dataDir 覆盖）。

## 配置（cordis.patch.yml 的 config）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `dataDir` | `$DSH_HOME/dsh-learn` | 无工作区时的回退存储根 |
| `masteryThreshold` | `80` | 四维掌握度解锁阈值 |
| `masteryWeights` | 等权 | `{ accuracy, depth, transfer, discrimination }` |
| `reviewReminder` | `recent` | 到期复习提醒对象：`recent` / `all` / `off` |
| `maxInitialNodes` | `10` | 初始路线图节点数上限（`createRoadmap` 硬校验；后续 `insertNode` 不受限） |

## 健壮性与安全（v1.2.1）

一轮完整代码审查后的修复，全部有回归探针覆盖（`node .probe/verify.mjs`）：

| 问题 | 修法 |
| --- | --- |
| `/course/note`、`/course/delete` 用未校验的 `roadmapId`/`nodeId` 拼路径，`../..` 可删任意目录 | `src/store/paths.js`：`assertSafeId` + `safeJoin`（解析后必须落在根目录内），越界返回 400 |
| 插件 API 绕过 DSH 鉴权，任意网页可写本地数据 | 拒绝跨站 `Origin`/`sec-fetch-site`（403）；POST 必须 `application/json`（415）；请求体上限 1 MiB（413） |
| 冷启动时 `ctx.get('webServer')` 为空 → 路由根本不注册（面板全空） | 懒挂载 + 60s 内重试；同理 `workingDirectory` 改为每次调用惰性解析，不再冻结成 fallback 根 |
| 一个损坏的 JSON 让 `/analysis`、`/courses` 全部 500 | 读失败即把文件隔离为 `*.corrupt-<ts>` 并返回默认值；写入改为 tmp + fsync + rename 原子替换 |
| `passed: Boolean("false")` 把答错记成通过 | 严格布尔转换，非 `true/false` 直接报错 |
| 锁定节点也能被直接判"已掌握"、跳序解锁 | `applyMastery` 校验 locked/当前节点/前置；`advance` 按 `prerequisites` 选下一个可学节点 |
| 并发写同一文件互相覆盖 | 新增 `src/store/lock.js`：按数据目录串行化所有 read-modify-write |
| 复习项同名节点跨课程改错、字符串 `now` 让 SM-2 永不到期 | `reviewQueue.update` 要求 `roadmapId` 消歧；`toTimestamp` 统一数值化 |
| 导图白屏（`plan.topic` 缺失）、`activeNode` 字符串/对象混用、hooks 顺序崩溃 | 传完整 `course`、后端同时给 `activeNode` 对象与 `activeNodeTitle`、hooks 前置；新增 ErrorBoundary 兜住渲染异常 |
| 画像「擅长」输入被逗号吞掉、切学习者串数据、导出下载被取消 | 独立文本态 + `alive` 守卫 + 导出挂 DOM 后再 revoke |
| 热力图跨时区错列、星期标签写死中文 | 后端给 `date`/`weekday`，前端 i18n 标签 |
| 已掌握节点可被一次误评分静默降级；两次答错后课程永远卡在 `REMEDIATING` | `applyMastery` 拒绝重评已掌握节点（改走复习失败标记）；答对即把 `REMEDIATING` 拉回 `TEACHING` |
| 同一 slug 规则写了两份（学习者 id / 课程 id），改动易走样；60s 轮询在三个面板各抄一遍 | 新增 `src/store/slug.js` 统一规则；前端抽出 `useLoadPoll` |

## 全景导图布局（v1.2.2）

路线图不是自动排版的 DAG，而是一张**横向思维导图**：课程主题在左，概念节点按教学顺序自上而下排成一列。
早期版本用「字数 × 字号」估算文字宽度，导致三个可见故障——曲线从根节点一点扇出、横穿整片标题；根方框压在中间几行字上；行末状态圆点落进更长的副标题里。

现在布局有三条硬约束（写在 `client.js` 的 `DagChart` 注释里）：

1. 根节点与文字列之间是一段保留的 `GUTTER`，贝塞尔曲线的两个控制点都被限制在它内部，曲线水平离开根、水平进入标签；
2. 每行固定行高（标题 + 副标题两行），文字用 canvas `measureText` 按**真实字宽**测量后加省略号，既不越右缘也不会侵入相邻行；
3. 状态只由左侧圆环颜色表达，不再画行末圆点。

`.probe/render-dag.mjs` 会把真实的 `DagChart` 抽出来在浏览器里跑一遍（同样的 canvas 测量路径），输出几何审计：`maxTextRight ≤ viewBox 宽`、相邻行零重叠。

## 结业测验（v1.3.0）

全部节点掌握后，私教会先问「要不要来一场结业测验」，得到明确同意才继续；拒绝或不回答就不测验、不追问（工具层同样拒绝未同意的测验题）。同意后的流程：

| 阶段 | 行为 | 工具（模型用，不会暴露给学习者） |
| --- | --- | --- |
| 征得同意 | 用选项卡问是否测验；同意 / 拒绝如实记录 | `ai_learn_final_offer` |
| 出题 | 覆盖每个节点；一次只问一题；先登记再问；1=基础理解、2=应用推理、3=迁移/综合/边界 | `ai_learn_final_question` |
| 判分 | 答对且未到最深 → 下一题必须是对同一核心节点的更深 follow-up；答错 → 必须给出 `correctAnswer` 与 `explanation`，并马上讲给学习者；同题只记一次 | `ai_learn_final_answer` |
| 报告 | 每节点必须考到；`solid` 至少需要一次 level ≥ 2 的正确作答；逐节点 verdict + 原话证据 + 强项/漏洞/误解/补法 | `ai_learn_final_report` |

- 数据存在 `roadmap.finalExam`（随导出/导入自动迁移），包含 consent 状态、题目、作答、报告；再次明确要求可重考，旧报告归档在 `roadmap.finalExamHistory`。
- 学习者中途喊停就停，不催、不出不完整报告；数据保留，下次可继续。
- 回归测试：`npm test`（零依赖，Node 内置测试运行器）；见 `test/final-exam.test.js` 与 `test/skills.test.js`。

## 学习记录导出（v1.4.0）

- **入口**：
  - 课堂 → 点开任意课程 → 标题旁「📄 导出学习记录」；
  - 分析面板右上角「📄 导出学习记录」（导出当前选中/第一个课程）；
  - 对话里说「导出学习记录 / 导出 md / 给我一份学习笔记」→ 模型调用 `ai_learn_export({ format: 'md', roadmapId? })`，文件落到 `<工作区>/dsh-learn/exports/learn-expert-<主题>-<YYYY-MM-DD>.md`（也可传 `path` 指定位置）。
- **文件形态**（对应示例 `sitor-<主题>-<日期>.md`）：
  - `# <主题> 学习记录`
  - `> 导出时间: YYYY-MM-DD HH:mm | 学习进度: m/n 已掌握`
  - `## 对话记录`：只收真实用户消息和助手正文（过滤掉 system reminder、思考过程和工具调用噪音）；`ask_user_question` 渲染成 `### 提问` 编号题 + 选项 + `**用户**: [Quiz Response] ...`；`ai_learn_create_roadmap` / `update_roadmap` 渲染成 `### 学习路线` 表格；`ai_learn_assess_mastery` 渲染成 `### 掌握度评估 — <节点> (通过)` + 分数 + 总结；
  - `## 学习笔记`（如有保存的结课笔记）；
  - `## 结业测验 · 知识盘查`（如有结业测验）：总结、逐节点判定表、强项/漏洞/误解/补法、每题作答与错题正确答案、原因。
- **对话来源**：优先读取当前存活的会话事件；课程原会话已不在运行时，则通过 `sessionData`（或 `sessionPersistence`）读取持久化事件并按 surface 折叠还原。任何情况下读不到对话都会退化为结构化记录（路线表 + 掌握度评估 + 笔记 + 测验报告），不会导出失败。
- **接口**：`GET /dsh-learn-expert/api/record?learnerId=&roadmapId=&root=` 返回 `text/markdown` 附件（RFC 5987 中文文件名）；`root` 可选，默认按 learnerId 在所有已知根中查找。
- **节点上限**：`ai_learn_create_roadmap` / `ProgressStore.createRoadmap` 对初始路线图做硬校验，超过 10 个（默认）直接拒绝并提示先合并成粗章节；后续 `insertNode` 动态补充不受这个初始上限影响。`config.maxInitialNodes` 可调。
- **安全**：路径仍走 `requireId`/`safeJoin`，与现有 JSON 导出同样的同源检查；Markdown 内容只来自本地会话与学习数据。

## 结构

```
index.js                 Host 端：ai_learn_* 工具集、learn-expert 技能、/dsh-learn-expert/api、复习提醒
                         （含课堂接口：/courses、/course/meta、/course/note、/course/delete；课程元数据存 course-meta.json）
client.js                Web 端：侧边栏入口 + 课堂（课程列表/仪表盘）+ 分析面板 + 画像卡 + 对话内工具卡片
src/skills/tutor/        教学协议 SKILL.md + prompts/（tutor-system / diagnose / mastery-rubric / socratic / final-exam）
src/skills/grill/        反向拷问引擎 + grill-me / grill-with-docs 两个内置技能
src/tools/ src/store/    工具定义、学习者注册表、进度/复习/画像存储
src/core/                概念图、DAG 布局、SM-2、章节状态机、结业测验进度推导
src/learning-record.js   学习记录 Markdown 渲染（会话事件→消息、提问/路线/评估块、笔记、结业报告）
src/analysis.js          面板数据聚合
test/                    结业测验门禁/自适应/报告、学习记录渲染/导出、初始节点上限、技能注册等回归测试
```

License: MIT
