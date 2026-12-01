---
name: webnovel-long-studio
description: 专为 5 万–200 万字+ 商业连载长篇/中长篇网文（番茄、起点、七猫、晋江、刺猬猫）设计的一体化创作工作室，内化番茄官方 12 课反「文风呆板」与长篇防崩文体系。涵盖立项包装、一页轻世界观与防通胀升级卡、立体角色与冲突网、黄金三章原声定调、5–10 章滚动阶段细纲、四表防崩文写作、投稿前必查 A/B 双轨体检、每 10–20 万字阶段复盘“错题本”及纯净 DOCX/TXT 与建书清单导出。默认简体中文。不用于 ≤5 万字超短篇（用 webnovel-short-studio）、需产出书籍级读者设定集的传统出版长篇（用 story-world-architect / story-outline-architect / story-prose-writer）或短剧剧本（用 ai-drama-script-studio）。
metadata:
  version: "1.1.1"
---

# 商业连载长篇网文创作室

面向 **5 万–200 万字+ 商业连载长篇/中长篇网文**（番茄、起点、七猫、晋江、刺猬猫）的一体化创作工作流，内化番茄官方 12 课反「文风呆板」与防崩文体系。

## 套件边界

- **≤5 万字短篇 / 微短剧爽文** → `webnovel-short-studio`
- **传统出版 / 严肃文学 / 书籍级读者设定集长篇** → `story-world-architect` → `story-outline-architect` → `story-prose-writer`
- **AI 短剧 / 漫剧 / 沙雕短剧剧本** → `ai-drama-script-studio`
- **市场扫榜与选题调研** → `webnovel-market-radar`（直读其 `选题简报.md` / `扫榜报告.md`，只吸收情绪痛点与结构规律，**严禁直喂竞品原文或洗稿仿写**）

## 核心原则

- **轻世界重升级**：开书只立一页核心主舞台、3 条硬规则、2–3 组矛盾与防通胀升级卡（1 主 1 次底层能源、4–7 大阶质变、每阶输入—过程—输出与四重限制），主线跑顺再滚动扩图。
- **强人设稳标签**：主角先定优缺点与内在动机，守住核心人设底色；反派讲自洽逻辑、沉没成本与局部正确性；配角有独立目标与**不经主角的隐秘联系**。
- **阶段滚动细纲**：用 **5–10 章阶段细纲**替代 500 章假大纲（阶段大目标 → 3–9 小任务 → 逐章四要素 → 进下阶段前三问），新副本强制轮换核心冲突内核。
- **四表防崩文**：写前查、写后更四张活表；每 10–20 万字做一次「错题本」复盘，采取**前向自然填坑纠偏**，不回头大修导致卡文。
- **活人感与投稿零硬伤**：兼顾手机竖屏呼吸感、场景五感穿插、二次动作与生活体感；发稿前执行 **A 轨 `lint_long_webnovel.py` + B 轨人感审读与「反向通读」**。

## 灵活阶段路由

默认**简体中文**与全角双引号 `“”`（用户指定知乎盐言时切 `「」`）。按当前进度直切入口：

| 阶段 | 适用场景 | 核心动作 | 必读参考 |
|---|---|---|---|
| `setup` | 题材构思或上游选题简报 | 定平台体量、异构 3 风格书名、150–400 字商业简介、一页世界观与防通胀升级卡 | [world-and-progression.md](references/world-and-progression.md)、[naming-and-titling.md](references/naming-and-titling.md) |
| `cast` | 搭建核心角色群与关系 | 建主角三级卡与五步弧、8 项反派卡、8 项反工具人配角卡、四大冲突网与去 AI 味命名 | [characters-and-conflicts.md](references/characters-and-conflicts.md)、[naming-and-titling.md](references/naming-and-titling.md) |
| `golden3` | 开篇试写与声口定调 | 按黄金三章节奏写第 1–3 章，截取 200–300 字原声切片写入 `00` 卡，跑 `--golden3` 体检 | [pacing-and-anti-collapse.md](references/pacing-and-anti-collapse.md)、[prose-craft-and-precheck.md](references/prose-craft-and-precheck.md) |
| `stage` | 规划 5–10 章或新副本 | 五步法拆子任务并逐章钉死四要素，核对副本冲突轮换与下阶段三问 | [pacing-and-anti-collapse.md](references/pacing-and-anti-collapse.md)、[naming-and-titling.md](references/naming-and-titling.md) |
| `draft` | 正式连载单章/批量撰写 | 写前查四表对齐状态与原声切片；按场景三法、动作四法写纯净正文；写后 5 行更表 | [prose-craft-and-precheck.md](references/prose-craft-and-precheck.md)、[characters-and-conflicts.md](references/characters-and-conflicts.md) |
| `check` | 投稿前必查双轨体检 | 运行 `lint_long_webnovel.py`（配 `--char-card`）+ B 轨人感审读与「反向通读」精修 | [prose-craft-and-precheck.md](references/prose-craft-and-precheck.md)、[naming-and-titling.md](references/naming-and-titling.md) |
| `arc-review` | 每 10–20 万字防崩文复盘 | 3 问复盘 + 对照四表查战力/物价/人设/时间线/伏笔，写错题本并规划前向填坑 | [pacing-and-anti-collapse.md](references/pacing-and-anti-collapse.md)、[world-and-progression.md](references/world-and-progression.md) |
| `export` | 打包审稿包/首秀包/全卷 | 竖扫章名序号；运行 `export_long.py` 输出 DOCX/TXT；生成原词《投稿建书填表清单》 | [platform-submission-tags.md](references/platform-submission-tags.md)、[naming-and-titling.md](references/naming-and-titling.md) |

## 瘦身四表项目结构

```text
<项目根>/
├── 00_书名简介与世界观卡.md      # 书名/简介/原声切片/13项世界观/防通胀升级卡/补丁日志
├── 01_人物卡与冲突网.md          # 主角/8项反派/8项配角/四大冲突网/人名防漂移总表
├── 02_时间线与状态表.md          # 当前快照/关键时空状态节点/经济物价与物品账本
├── 03_伏笔与阶段复盘本.md        # 伏笔埋收追踪表/每10–20万字错题本前向填坑记录
├── 阶段细纲/第001-010章_开篇阶段.md
├── 正文/第001章_章名.md          # 仅含 `# 第N章 章名` 与纯净正文
└── 交付/                         # DOCX / TXT / 投稿建书清单
```

## 快速命令

1. **初始化项目**（非破坏性；`--target-words` 默认：番茄/七猫 `2200`，起点 `3200`，其余 `2800`）：
```text
python <skill-dir>/scripts/init_long_project.py --root <项目根> --title <书名> --platform <fanqie|qidian|qimao|jjwxc|ciweimao|general> --genre <题材> [--source-brief <选题简报>]
```
2. **投稿前必查镜子**（纯 `[ADVISORY]`，退出码恒 `0`；`--dir` 自动查黄金三章与章号连贯性）：
```text
python <skill-dir>/scripts/lint_long_webnovel.py --file <章节> --platform fanqie --char-card <项目根>/01_人物卡与冲突网.md [--golden3] [--names "林枫,苏婉"] [--target-words 2200] [--json]
```
3. **纯净导出**（单行独立成段，双扫标题与正文工程标记，`--range` 切签约/首秀包，不改 DOCX `Normal` 样式）：
```text
python <skill-dir>/scripts/export_long.py --chapters-dir <正文目录> --out-docx <交付>/<书名>.docx --out-txt <交付>/<书名>.txt --title <书名> --author <笔名> [--preset screen|book] [--range 1-10]
```

## 多智能体协同与统一审查规范

多智能体编排与盲审交付统一遵循 [collab-workflow.md](references/collab-workflow.md) 与 [review-standards.md](references/review-standards.md)：
- **角色隔离与直达审查**：主控（Coordinator）只负责规格对齐、四表派工与汇总交付，**严禁代写章节正文或越权替代审查员**；世界观/细纲工程师按需拉起并与作者点对点互通。支持「一次写全文（或整卷）」与「自定义写几章验收」（指定章数或每章字数二选一自动核算篇幅）。作者成稿落盘 `正文/*.md` 后**直接 `@审查1` 触发审查（免主控中转）**，打回直接 `@作者` 返修，全部 `PASS` 后由主控汇总交付。
- **七维硬审与磁盘实读**：作者自审（`self`）、单独审查（`single`）与高级双审（`advanced`）必须先读磁盘四表、`阶段细纲/*.md` 与 `正文/*.md`，严查战力/账本逻辑、病句套话、投稿级错字标点、篇幅控制、追读节奏、活人感文风与四表细纲遵循度，输出 `PASS` / `REVISE` JSON。
- **跨 Harness 自适应**：有 Swarm 看板时优先派驻角色并 `@角色名` 直传；无 Swarm 但支持子 Agent 时用独立上下文子 Agent 读写磁盘 `.md` 隔离盲审；单 Agent 模式下显式切换视角并在审前重读磁盘 `.md` 文件。
