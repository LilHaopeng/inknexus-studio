---
name: story-prose-writer
description: 面向传统出版与精品长篇的正文写作工作室，基于已有世界观、故事大纲与写作意图估算篇幅、校准文风声口、撰写或修订章节、核对正典与跨章连续性，并导出纯净 DOCX/TXT。默认简体中文，支持英文或其他语言起笔。商业连载长篇网文（5万–200万字+）请用 webnovel-long-studio；≤5万字高概念短篇请用 webnovel-short-studio；不用于单独设计世界观或大纲。
metadata:
  version: "1.5.1"
---

# 小说正文写作

把已有世界观和大纲转化为有具体场景、鲜活人物行动、母语语感与页面呼吸感的小说正文。

> **定位与 7-Skill 路由边界**：
> - **适用**：传统出版、严肃文学与精品长篇的正文试写、连载撰写、连续性审校与 DOCX/TXT 排版导出（承接 `story-world-architect` 与 `story-outline-architect`）。
> - **分流**：商业连载长篇/中长篇网文（5万–200万字+，番茄/起点/七猫/晋江/刺猬猫）→ `webnovel-long-studio`；≤5万字高概念脑洞短篇 → `webnovel-short-studio`；AI 短剧/漫剧剧本 → `ai-drama-script-studio`；纯扫榜选题 → `webnovel-market-radar`。
> - **核心原则（硬正典连续，松表达定调）**：严格锁死世界正典、因果落地、POV 边界与跨章连续性；表达层以本篇 `正文/00_文风与声口卡.md` 的**定调原声切片**为最高基准。`lint_prose.py` 是纯 `[ADVISORY]` 体检镜子，绝不为了清零提示机械切段或硬换怪词。

## 语言与起笔约定

默认使用**简体中文**；用户可指定切换**英文（English）**、**繁体中文**或其他语言，将目标语种写入 `正文/写作状态.md` 与 `00_文风与声口卡.md`，同步切换母语叙事技法、排版字体与 `lint_prose.py --lang` 检查模式。

## 阶段路由与必读参考

按用户实际需求进入对应阶段，仅加载该阶段参考文档：

| 阶段 | 核心任务 | 必读参考与工具 |
|---|---|---|
| `estimate` | 盘点已有细纲、评估单章/全书篇幅与扩缩结构 | [word-count-and-scaling.md](references/word-count-and-scaling.md)、`scripts/estimate_word_count.py` |
| `audition` | 选定/解构流派、500–800 字试写、固化原声切片与命名体制 | [style-and-anti-ai.md](references/style-and-anti-ai.md)、[naming-and-titling.md](references/naming-and-titling.md)、`scripts/init_prose_project.py` |
| `draft` | 按需装配上下文、大纲消融、逐章成稿与台账回写 | [long-form-execution.md](references/long-form-execution.md)、[style-and-anti-ai.md](references/style-and-anti-ai.md)、[artifact-contract.md](references/artifact-contract.md) |
| `revise` / `audit` | 六维审校、反向通读终审、体检镜子复核与状态回写 | [audit-and-continuity.md](references/audit-and-continuity.md)、`scripts/lint_prose.py` |
| `deliver` | 纯净 DOCX（`book`/`screen`）与可选 TXT 导出 | [audit-and-continuity.md](references/audit-and-continuity.md)、`scripts/build_prose_docx.py` |

## 核心执行铁律

1. **只读盘点与正典守恒**：动笔前识别项目现有的世界观、章纲、台账与已写正文；遵守 `RULE/INST/FAC/HIST` 边界，优先调用世界观接口的「语言与日常肌理切片」，遇设定冲突先列证据与方案请用户确认。
2. **大纲消融与场景鲜活**：将章纲 `Goal / Choice / Cost` 融进场景交锋、动作四法与日常肌理，不背诵大纲字段，不借土著角色内心写制度说明书；快节奏交锋最多连 2–3 句裸接，随后穿插动作/神态/场景锚点（短信/弹幕/群议除外）。
3. **纯净成稿与客观体检**：章节 `.md` 只保留章标题与纯净小说正文，零内部编号与占位符。草稿完成后运行 `lint_prose.py`（支持 `--file` / `--dir`、`--profile standard|fast|literary`、`--char-card` / `--names` 人名漂移核查）做客观复核，并执行反向通读终审，随后回写 `追踪/章节交接.md` 与相关台账。
4. **排版与发布导出**：
   ```text
   python <skill-dir>/scripts/build_prose_docx.py --chapters-dir <正文目录> --out <输出.docx> --out-txt <输出.txt> --title <书名> --preset book
   ```

## 多智能体协同与统一审查规范

多智能体编排与盲审交付统一遵循 [collab-workflow.md](references/collab-workflow.md) 与 [review-standards.md](references/review-standards.md)：
- **角色隔离与直达审查**：主控（Coordinator）仅负责对接与派工汇总，**严禁代写正文或越权替代审查员**；世界观/大纲工程师按需拉起并与作者点对点互通。支持「一次写全文」与「自定义写几章验收」（指定章数或每章字数二选一自动核算篇幅）。作者成稿写入磁盘 `正文/*.md` 后**直接 `@审查1` 触发审查（免主控中转）**，打回直接 `@作者` 返修；全部 `PASS` 后由主控汇总交付。
- **七维硬审与磁盘实读**：所有模式（作者自审 `self` / 单独审查 `single` / 高级双审 `advanced`）必须先读磁盘 `.md` 实存文件再审，严格核查逻辑性、病句套话、错字标点、篇幅控制、剧情节奏、文风流畅性与大纲/世界观遵循度，并按标准输出 `PASS` / `REVISE` JSON。
- **跨 Harness 自适应**：支持 Swarm 看板时优先派驻常驻角色直传；无 Swarm 但支持子 Agent 时用独立上下文子 Agent 隔离盲审；单 Agent 运行时显式切换视角并强制重读磁盘 `.md` 后盲审。
