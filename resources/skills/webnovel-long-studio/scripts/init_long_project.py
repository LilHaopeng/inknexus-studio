#!/usr/bin/env python3
"""Initialize a lean 4-table commercial serialized long-form webnovel workspace."""

from __future__ import annotations

import argparse
import json
import sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from datetime import date
from pathlib import Path
from typing import Any


PLATFORM_DEFAULTS: dict[str, dict[str, Any]] = {
    "fanqie": {
        "label": "番茄小说（长篇连载）",
        "target_words": 2200,
        "quote_style": "“”（全角双引号）",
        "milestones": "1万字试读 → 2万字签约审稿 → 3万字首秀 → 10万字验证期",
    },
    "qidian": {
        "label": "起点中文网",
        "target_words": 3200,
        "quote_style": "“”（全角双引号）",
        "milestones": "1–2万字签约 → 试水推 → 三江/强推 → 20–30万字上架",
    },
    "qimao": {
        "label": "七猫免费小说（长篇连载）",
        "target_words": 2200,
        "quote_style": "“”（全角双引号）",
        "milestones": "书名≤18字 / 简介≤500字；2–3万字签约 → 存稿推流",
    },
    "jjwxc": {
        "label": "晋江文学城",
        "target_words": 2800,
        "quote_style": "“”（全角双引号）",
        "milestones": "3万字申榜/编推 → 入V节点（清晰标注视角与排雷）",
    },
    "ciweimao": {
        "label": "刺猬猫",
        "target_words": 2800,
        "quote_style": "“”（全角双引号）",
        "milestones": "2–3万字签约 → 推荐轮播 → 10–15万字上架",
    },
    "general": {
        "label": "通用商业连载长篇",
        "target_words": 2800,
        "quote_style": "“”（全角双引号）",
        "milestones": "黄金三章留存 → 2万字阶段收束 → 每10–20万字复盘防崩文",
    },
}


def build_world_card(
    title: str,
    platform: str,
    genre: str,
    target_words: int,
    source_brief: str,
) -> str:
    p = PLATFORM_DEFAULTS[platform]
    today = date.today().isoformat()
    brief_line = (
        f"- **上游市场雷达 / 选题简报**：`{source_brief}`（防洗稿铁律：只吸收情绪痛点与结构规律，世界规则、升级代价与人物关系必须独立重写）"
        if source_brief
        else "- **上游市场雷达 / 选题简报**：无（独立原创构思）"
    )
    return f"""# 《{title}》书名简介、世界观与升级体系卡

> 表 1 / 4（写前查、写后更；涉及战力、物价、硬规则或打补丁时同步更新）

## 一、项目与商业包装

- **作品名（当前定稿）**：《{title}》
- **跨型谱备选书名（3 风格）**：
  1. 质感短名（型 1–3）：[待填]
  2. 反差悬念（型 4）：[待填]
  3. 卖点直给（型 5）：[待填]
- **目标平台**：{p["label"]}（`{platform}`）
- **核心题材**：{genre}
- **单章参考字数**：约 {target_words} 字/章
- **对话引号规范**：{p["quote_style"]}
- **章节命名体制**：[待选：体制 A 极简词眼 / 体制 B 单元序号 / 体制 C 4–8 字轻短语 / 体制 D 卷标精简]
- **关键连载里程碑**：{p["milestones"]}
- **建档日期**：{today}
{brief_line}

### 商业简介（150–400 字；标签+困局/金手指前置+期待感）

> 【标签1+标签2+核心人设/属性】
> [待填：2–3 句抛开篇困局与金手指/底牌，2–3 句立核心爽点与大局悬念，1 句钩子收尾]

### 单书原声切片（黄金三章定调后截取 200–300 字原文贴入，每阶段开写前重读对齐）

> [待试写确认后填入]

---

## 二、一页基础世界观卡（13 项核心，先立主舞台再滚动扩图）

1. **世界类型**：[待填]
2. **一句话概括**：[待填]
3. **时空背景 & 当前局势**：时代背景 / 当前状态 / 眼下最大危机
4. **世界运转逻辑（2–4 项）**：[待填]
5. **人群分层**：上层 / 中层 / 底层 / 边缘但关键的人
6. **普通人的生存方式**：靠什么活 / 最怕失去什么 / 改变命运路径
7. **核心规则（3 条硬律 + 违规代价）**：
   - 规则 1：[待填]
   - 规则 2：[待填]
   - 规则 3：[待填]
8. **核心矛盾（2–3 组）**：[待填]
9. **关键势力及关系**：[待填]
10. **核心主舞台**：地点：[待填] ｜ 表面上：[待填] ｜ 实际上：[待填]
11. **特殊系统（无超凡填无）**：力量来源 / 等级划分 / 代价限制
12. **主角与世界**：出身层 / 阶段目标 / 世界如何阻碍 / 世界如何逼其变强
13. **故事推进靠什么**：[待填，如：身份跃迁 + 资源争夺 + 局势演变]

---

## 三、防通胀升级体系卡（无超凡体系可映射为职级/资产/权位阶梯）

- **底层能源（1 主 + 1 次，忌多源堆砌）**：主来源 `[待填]` + 次调节 `[待填]`
- **阶梯拆解（4–7 大阶，大阶质变，每大阶可分前中后 3 小阶）**：

| 大阶名称 | 核心质变 | 输入（资源/前置条件） | 过程与失败后果 | 输出（新增能力/寿元/社会特权） |
|---|---|---|---|---|
| 一阶：[待填] | [待填] | [待填] | [待填] | [待填] |
| 二阶：[待填] | [待填] | [待填] | [待填] | [待填] |
| 三阶：[待填] | [待填] | [待填] | [待填] | [待填] |
| 四阶：[待填] | [待填] | [待填] | [待填] | [待填] |
| 五阶：[待填] | [待填] | [待填] | [待填] | [待填] |

- **四重限制**：资源限制 / 承载上限 / 规则限制 / 社会限制
- **主角例外 / 金手指四要素**：
  - 例外来源（必填）：[待填]
  - 例外优势（必填）：[待填]
  - 例外代价（与边界至少填一）：[待填]
  - 例外边界（短板与生效范围）：[待填]
  - 能否复制：[待填]
- **越阶战红线**：仅偶发，须提前铺垫环境克制/信息差/高昂代价。
- **基础经济与物价锚点**：[待填，如：普通人家月用度 / 关键丹药或资产单价]

---

## 四、规则变更与合理「打补丁」日志

| 生效章节 | 变更/补丁项 | 剧情合理依据（发现新产地/进入高层圈子/上界揭示等） | 全文统一口径 |
|---|---|---|---|
| — | 开书初版设定锁定 | — | — |
"""


def build_cast_card(title: str) -> str:
    return f"""# 《{title}》人物卡与冲突关系网

> 表 2 / 4（开篇前 20 章控核心人数 4–7 人；新人物出场带三要素标签；动笔前查对齐人设，禁降智与工具人）

## 一、主角卡（三级优先级 + 底色稳定 + 五步成长）

- **姓名**：[待填]
- **一句话标签（核心人设稳定底色，不轻易毁标）**：[待填]
- **【第一优先级】性格优缺点（2–3 个 + 具体行为表现）**：[待填]
- **【第一优先级】内在动机**：最想得到 `[待填]` ｜ 最怕失去 `[待填]`
- **【第二优先级】基本信息与关键过往**：年龄 / 身份职业 / 1 处外貌记忆点 / 解释性格的关键经历
- **【第二优先级】生活体感与说话风格**：疲惫或高压时的小毛病 / 口吻特征
- **【第三优先级（随写补充）】五步成长弧**：
  1. 起点最大短板：[待填]
  2. 心理病根：[待填]
  3. 逼改变的事件：[待填]
  4. 变化节点（嘴硬→打脸→动摇→挣扎→真改）：[待填]
  5. 终点验证场景（与起点相似却做出完全不同选择）：[待填]

---

## 二、主要反派卡（8 项立体化，拒绝无脑针对主角）

### 反派 1：[待填]
- **身份定位**：[待填]
- **真正想实现的目标**：[待填]
- **道德支点（为何认为自己对）**：[待填]
- **不能停手的原因（沉没成本）**：[待填]
- **与主角的核心对立**：[待填]
- **欣赏与忌惮主角的地方**：[待填]
- **局部正确性**：[待填]
- **致命盲区（最终破局口）**：[待填]

---

## 三、核心配角卡（8 项反工具人，必含不经主角的独立隐秘联系）

### 配角 1：[待填]
- **身份定位**：[待填]
- **想要的东西（主角不在时也会自行动的目标）**：[待填]
- **软肋与执念（含主线外人生）**：[待填]
- **与主角核心关系（帮主角需付出的代价）**：[待填]
- **与主角最大冲突点**：[待填]
- **与其他角色的隐秘联系【不经主角的边】**：[待填]
- **不可替代作用**：[待填]
- **最可能背叛或拒绝配合主角的时刻**：[待填]

---

## 四、四大冲突关系网（利益 / 理念 / 情感 / 信息混搭）

| 角色 A | 角色 B | 冲突类型（混搭 ≥2 项） | 核心拉扯点与当前状态 |
|---|---|---|---|
| [主角] | [反派1] | 利益 + 理念 | [待填] |
| [配角1] | [其他角色] | 情感 + 信息（不经主角） | [待填] |

---

## 五、已出场人名防漂移总表（供 `lint_long_webnovel.py --char-card` 自动读取）

| 姓名 | 阵营/身份标签（他是谁） | 关联对象（跟谁有关） | 首次出场章 | 易误打同音字预警 |
|---|---|---|---|---|
| [待填] | 主角 | — | 第 1 章 | — |
"""


def build_timeline_card(title: str) -> str:
    return f"""# 《{title}》时间线与动态状态表

> 表 3 / 4（只记推动剧情、人物状态变动与时空跳跃的节点，不记流水账；每写完一章花 1 分钟更新）

## 一、当前连载快照

- **最新完稿章节**：尚未开笔
- **当前故事时间与季节**：[待填]
- **主角当前位置 / 境界 / 核心资源 / 伤势与状态**：[待填]
- **上一章末尾悬念与待接动作**：[待填]

---

## 二、关键节点时间线与角色状态表（防昼夜错乱与空间瞬移）

| 章节 | 故事时间/季节 | 地点（含多线位置） | 关键事件 | 主角状态（境界/伤势/筹码） | 配角与反派同步动态 |
|---|---|---|---|---|---|
| 第 1 章 | [待填] | [待填] | [待填] | [待填] | [待填] |

---

## 三、经济物价与重要物品账本（防通胀与道具凭空消失）

| 物品/资产名 | 获取章节 | 当前持有者 | 稀缺度/参考价值 | 使用代价或限制 | 当前去向/状态 |
|---|---|---|---|---|---|
| [待填] | — | — | — | — | — |
"""


def build_foreshadow_card(title: str) -> str:
    return f"""# 《{title}》伏笔追踪与阶段复盘「错题本」

> 表 4 / 4（伏笔随埋随记；每写满 10–20 万字执行系统复盘，问题汇总至错题本并在后续新剧情中前向自然填坑，不回头大修导致卡文）

## 一、伏笔埋收追踪表

| 编号 | 埋设章节 | 故事时间 | 伏笔内容 | 埋法/载体（道具/台词/段落） | 预定回收章 | 回收结果与状态（未收/部分回收/已收） |
|---|---|---|---|---|---|---|
| 01 | 第 1 章 | [待填] | [待填] | [待填] | 第 10 章 | 未收 |

---

## 二、每 10–20 万字阶段复盘与「错题本」（前向自然填坑）

### 复盘 #1（第 1–XX 章，约 XX 万字）

1. **三问总览**：
   - 重大事件：[待填]
   - 主角大目标进度：[待填]
   - 重要配角变化：[待填]
2. **对照四表四查**：
   - 世界观 / 战力 / 物价：[待查]
   - 主角与配角人设一致性：[待查]
   - 时间线 / 空间位移 / 因果链：[待查]
   - 到期未收伏笔清单：[待查]
3. **错题本与前向自然填坑计划（不回头大修前文）**：
   - 漏洞 1 → 计划在第 `[X]` 章通过 `[具体新情节]` 自然圆回 / 纠偏。
"""


def build_stage_outline(title: str) -> str:
    rows = "\n".join(
        f"| 第 {i:03d} 章 | 任务 {i} | [待填] | [待填] | [待填] | [待填] |"
        for i in range(1, 11)
    )
    return f"""# 《{title}》阶段细纲：第 001–010 章（开篇阶段）

> 5–10 章滚动细纲五步法：阶段大目标 → 3–9 个互不重叠子任务 → 分配到每章（1–1.5 任务）→ 钉死四要素 → 进下阶段前三问自检

## 一、阶段大目标与副本核心冲突

- **阶段范围**：第 001–010 章（对标 2 万字签约审稿包）
- **本阶段大目标**：[待填：主角这 10 章唯一要啃下来的硬目标]
- **本阶段核心冲突类型**：[如：求生反杀 / 智斗破局 / 规则求生 / 资源争夺（下一阶段须轮换）]
- **主爽点维度轮换**：[从信息差 / 规则反噬 / 掉马 / 借刀 / 掀桌 / 伏笔回收中选 2–3 项错开排布]

## 二、拆解 3–9 个互不重叠小任务

1. [待填]
2. [待填]
3. [待填]
4. [待填]
5. [待填]

## 三、黄金三章特别核对（第 1–3 章）

- **第 1 章（前 300 字入局）**：困局 + 核心卖点/金手指线索 + 主角底色（禁天气开篇、禁设定科普墙、禁人名轰炸）
- **第 2 章（首次验证）**：金手指/底牌首次拿到实质收益 + 新压迫/赌注升级
- **第 3 章（首轮小高潮）**：当场破局立威 + 收获清点 + 强留存断章钩子

## 四、逐章四要素细纲（每章边界至少命中：小事件收束 / 悬念立住 / 关系变化之一）

| 章节 | 对应小任务 | 本章目标 | 冲突阻碍 | 意外转折 | 结尾悬念（断章节点） |
|---|---|---|---|---|---|
{rows}

## 五、进入下一阶段前「三问自检」（第 10 章写完前核验）

1. **接得上吗？** 本阶段收尾结果与后遗症是否自然引出第 11–20 章危机？
2. **动机合理吗？** 主角与配角立场转变是否有真实利益/生死事件支撑？
3. **爽点没断吗？** 下一阶段是否切换了新冲突内核并保持高期待感？
"""


def write_if_needed(path: Path, content: str, force: bool, created: list[str], skipped: list[str]) -> None:
    if path.exists() and not force:
        skipped.append(str(path))
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    created.append(str(path))


def main() -> int:
    parser = argparse.ArgumentParser(
        description="初始化商业连载长篇网文项目（四张瘦身活表 + 滚动阶段细纲 + 正文/交付目录，默认非破坏性）。"
    )
    parser.add_argument("--root", type=Path, required=True, help="项目根目录路径")
    parser.add_argument("--title", required=True, help="作品标题（暂定名亦可）")
    parser.add_argument(
        "--platform",
        choices=tuple(PLATFORM_DEFAULTS.keys()),
        default="fanqie",
        help="目标连载平台（默认 fanqie）",
    )
    parser.add_argument("--genre", default="玄幻脑洞", help="核心题材（如 玄幻脑洞/都市高武/古言宅斗/现代悬疑）")
    parser.add_argument(
        "--target-words",
        type=int,
        default=0,
        help="单章参考汉字数（默认按平台预设：fanqie/qimao=2200, qidian=3200, jjwxc/ciweimao/general=2800）",
    )
    parser.add_argument(
        "--source-brief",
        type=Path,
        default=None,
        help="可选：上游 webnovel-market-radar 的选题简报/扫榜报告路径",
    )
    parser.add_argument("--force", action="store_true", help="覆盖已存在文件（默认跳过不覆盖）")
    args = parser.parse_args()

    if args.target_words < 0:
        parser.error("--target-words 不能为负数。")

    root = args.root.expanduser().resolve()
    title = args.title.strip()
    if not title:
        parser.error("--title 不能为空。")

    target_words = args.target_words or int(PLATFORM_DEFAULTS[args.platform]["target_words"])
    source_brief = str(args.source_brief.expanduser().resolve()) if args.source_brief else ""

    created: list[str] = []
    skipped: list[str] = []

    (root / "阶段细纲").mkdir(parents=True, exist_ok=True)
    (root / "正文").mkdir(parents=True, exist_ok=True)
    (root / "交付").mkdir(parents=True, exist_ok=True)

    write_if_needed(
        root / "00_书名简介与世界观卡.md",
        build_world_card(title, args.platform, args.genre.strip() or "玄幻脑洞", target_words, source_brief),
        args.force,
        created,
        skipped,
    )
    write_if_needed(
        root / "01_人物卡与冲突网.md",
        build_cast_card(title),
        args.force,
        created,
        skipped,
    )
    write_if_needed(
        root / "02_时间线与状态表.md",
        build_timeline_card(title),
        args.force,
        created,
        skipped,
    )
    write_if_needed(
        root / "03_伏笔与阶段复盘本.md",
        build_foreshadow_card(title),
        args.force,
        created,
        skipped,
    )
    write_if_needed(
        root / "阶段细纲" / "第001-010章_开篇阶段.md",
        build_stage_outline(title),
        args.force,
        created,
        skipped,
    )

    payload = {
        "root": str(root),
        "title": title,
        "platform": args.platform,
        "genre": args.genre,
        "target_words": target_words,
        "source_brief": source_brief or None,
        "directories": [
            str(root / "阶段细纲"),
            str(root / "正文"),
            str(root / "交付"),
        ],
        "created": created,
        "skipped": skipped,
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
