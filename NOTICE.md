# Attribution / 出处声明

This project is derived from [`omnifj/dsh-learn`](https://github.com/omnifj/dsh-learn),
which does not ship a LICENSE file. All credit for the original design and
implementation goes to the upstream author.

本项目改编自 [`omnifj/dsh-learn`](https://github.com/omnifj/dsh-learn)（上游仓库未附带 LICENSE 文件），
原始设计与实现的全部 credit 归上游作者所有。

Changes in this fork / 本分支的改动：

- Renamed the bundle to `dsh-learn-expert` (package name, cordis patch id, API prefix, skill name `learn-expert`).
- Rewrote the tutor system prompt (`src/skills/tutor/prompts/tutor-system.md`) and `SKILL.md` from a distilled teaching workflow.
- Rewrote `README.md` / `docs/DETAIL.md` / locale metadata, replaced the icon.
- Data format kept compatible with upstream (`dsh-learn/bundle`), so existing learner data continues to work.
- Added two prompt-only reverse-interrogation skills, `grill-me` and `grill-with-docs`, inspired by Matt Pocock's series of the same names ([mattpocock/skills](https://github.com/mattpocock/skills)); their wording here was written for this project.

If you are the upstream author and have any concern about this publication,
please open an issue and it will be addressed promptly (including takedown).
若您是上游作者且对本发布有任何异议，请提 issue，我们会及时处理（包括下架）。
