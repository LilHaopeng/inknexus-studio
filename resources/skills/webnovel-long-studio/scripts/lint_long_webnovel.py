#!/usr/bin/env python3
"""Fanqie 2026-11 pre-submission & commercial long-webnovel diagnostic mirror.

Pure [ADVISORY] diagnostic tool (always exits 0 except CLI/file-not-found errors -> 2).
- Treats every non-empty body line as a separate paragraph (never glues single-newline prose).
- Covers all Fanqie 2026-11 anti-stiff-prose, typography, basic-error, and golden-3-chapter signals.
- Exempts system panels, task lists, SMS/chat logs, danmaku/comments, and crowd chants cleanly.
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any


CJK_RE = re.compile(r"[\u4e00-\u9fff]")
SCENE_BREAK_RE = re.compile(r"^\s*(?:\*\s*\*\s*\*|-{3,}|⸻|✦\s*✦\s*✦|———)\s*$")
SUBHEADING_RE = re.compile(r"^\s*#{2,6}\s+.+$")

SPOKEN_SPAN_RE = re.compile(
    r"“[^”\n]{2,}”|「[^」\n]{2,}」|『[^』\n]{2,}』|\"[^\"\n]{2,}\""
)
NON_SPEECH_SHORT_QUOTE_RE = re.compile(
    r"^[“「『\"][^”」』\"\s，。！？；：、…—～~!?]{1,5}[”」』\"]$"
)
BARE_DIALOGUE_RE = re.compile(r"^(?:“[^”\n]+”|「[^」\n]+」|『[^』\n]+』|\"[^\"\n]+\")$")

# Context exemptions
CHAT_DANMAKU_CUE_RE = re.compile(
    r"短信|微信|聊天|弹幕|评论|留言|帖子|群聊|手机屏幕|消息记录|电话那头|扩音器|喇叭|"
    r"齐声|高喊|口号|人群|围观|起哄|【弹幕|【评论|【群聊|\d+楼[:：]|“\d+楼"
)
SYSTEM_PANEL_CUE_RE = re.compile(
    r"系统|面板|属性|任务|清单|提示|公告|状态栏|技能栏|背包|商城|抽卡|词条|奖励|掉落|成就|"
    r"当前等级|获得积分|技能熟练度|生命值|气血值|经验值|HP|MP|Lv\.?\d|【(?:系统|任务|属性|提示|公告|状态|面板|奖励)"
)
SPEC_KV_LINE_RE = re.compile(r"^[^：“”「」\n]{1,10}[：:]\s*\S+")
PANEL_LINE_RE = re.compile(
    r"^(?:【[^】\n]+】|\[[^\]\n]+\]|[+\-•·▪□■◆◇]\s*|\d+[.、]\s*)"
)

# Typography & punctuation
URL_RE = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
ASCII_PUNCT_CJK_RE = re.compile(
    r"[\u4e00-\u9fff][,?!:;]|[,?!:;][\u4e00-\u9fff]|"
    r"[\u4e00-\u9fff]\.(?!\d)|(?<![\dA-Za-z])\.(?=[\u4e00-\u9fff])"
)
DECORATIVE_SYMBOL_RE = re.compile(r"[△★☆♥♡♛♚√✔✕✖●○◆◇■□▲▼►◄※✦✧]")
CJK_INNER_SPACE_RE = re.compile(r"[\u4e00-\u9fff][ \t]+[\u4e00-\u9fff]")
VALID_CHAPTER_END_RE = re.compile(r"[。！？!?…”」』’\"》）)】\]~～]$")
DASH_RE = re.compile(r"——|--")

# Rigid connectors & chronicle fillers
RIGID_NOT_BUT_RE = re.compile(
    r"不是[^，。！？；\n]{1,30}[，,]?\s*而是"
    r"|不是[^，。！？；\n]{1,25}[，,]\s*是"
    r"|(?<![不就总还只倒却也这那])是[^，。！？；\n]{1,16}[，,]\s*是[^，。！？；\n]{1,16}[。！？；]"
)
CHRONICLE_OPEN_PARA_RE = re.compile(r"^(?:接着|然后|后来|随后|紧接着|最后)[，,]?")
CHRONICLE_INLINE_RE = re.compile(r"(?:^|[，。；]\s*)(接着|然后|后来|最后)[，,]?")

# Opening weather & ending empty preaching
OPENING_WEATHER_RE = re.compile(
    r"清晨的阳光透过|阳光(?:斑斑驳驳地)?洒在|微风(?:轻轻)?拂过|鸟儿叽叽喳喳|"
    r"从睡梦中(?:缓缓)?醒来|晨光透过窗帘|清晨的微风|明媚的阳光洒"
)
ENDING_PREACHING_RE = re.compile(
    r"强者之路注定|弱肉强食的世界|命运的磨砺|力量才是唯一的真理|"
    r"成长(?:则)?意味着必须舍弃|命运的齿轮|只有踏过无数尸骨|这或许就是人生|这便是世间的残酷"
)

# Subjectless run-on, bloated pre-modifier, opening tension & local pronoun ambiguity
SUBJECTLESS_RANG_RE = re.compile(
    r"(?:望着|看着|听着|想着|随着|通过|经过)[^。！？；]{6,}让[^。！？；]{3,}"
)
BLOATED_MODIFIER_RE = re.compile(
    r"(?:一个|一位|那个|那位|一名|那张|那件|那只|这名|这个|穿着|戴着|披着|拎着|提着|握着|拿着|挽着|背着)[^，。！？；：“”「」\n]{20,}的[\u4e00-\u9fff]{1,6}"
    r"|[^，。！？；：“”「」\n]{4,}、[^，。！？；：“”「」\n]{4,}、[^，。！？；：“”「」\n]{3,}的[\u4e00-\u9fff]{1,6}"
    r"|(?:穿着|戴着|披着|拎着|提着|握着|拿着|挽着|背着|留着|蓄着)[^，。！？；：“”「」\n]{2,16}(?:[，、](?:穿着|戴着|披着|拎着|提着|握着|拿着|挽着|背着|留着|蓄着|满脸|一身|浑身)[^，。！？；：“”「」\n]{2,16}){1,3}的[\u4e00-\u9fff]{1,6}"
)
OPENING_TENSION_RE = re.compile(
    r"[！？!?]|摔[碎烂倒在出]|砸[碎烂向在]|扇[了巴耳]|甩开|扯[断下住开]|撕[碎裂毁]|踹[开倒翻]|推[倒开翻搡]|拔[剑刀枪]|劈[下向来]|"
    r"鲜血|流血|血迹|死亡|死了|杀[人了死意]|跪[下在地]|退婚|休书|辞职|倒计时|规则|系统|绑定|遗书|警报|尸体|欠债|退学|解约|赔偿|刀锋|枪声|爆炸|举报|开除|抄家|贬谪|追杀|悬赏"
)
PRONOUN_HE_RE = re.compile(r"(?<![其吉他无利排])他(?:们|的)?(?![人乡国日处方])")
PRONOUN_SHE_RE = re.compile(r"(?<![其吉他无利排])她(?:们|的)?(?![人乡国日处方])")
MULTI_ACTOR_CUE_RE = re.compile(
    r"对方|黑衣人|少年|老者|男子|女子|师兄|师姐|师弟|长老|执事|王爷|小姐|老板|掌柜|仇人|对手"
)

# Unambiguous LLM autopilot defects outside dialogue
NARRATION_DEFECTS: list[tuple[str, re.Pattern[str], str]] = [
    (
        "ai_contrast_rather_than",
        re.compile(r"与其说[^，。！？；\n]{1,30}[，,]?\s*不如说"),
        "旁白思辨腔「与其说……不如说……」，建议直给画面或感受。",
    ),
    (
        "ai_not_only_but_also",
        re.compile(r"这?不仅仅(?:是(?:一场|一次|一个)?|只是|在于)[^，。！？；\n]{1,30}[，,]?\s*更(?:是(?:一场|一次|一个)?|在于)"),
        "汇报拔高腔「这不仅仅是……更是……」，建议用具体筹码或后果说话。",
    ),
    (
        "ai_era_opening",
        re.compile(r"在(?:这个|那片|这座)[^，。！？\n]{2,20}的(?:时代|世界|大陆|社会|年代)里"),
        "纪录片解说开场「在这个……的时代/世界里」，建议直接切入当下现场。",
    ),
    (
        "ai_named_metaphor",
        re.compile(
            r"名为[「“\"']?[^」”\"'，。！？\n]{1,8}[」”\"']?的(?:种子|火焰|毒蛇|情绪|野心|恐惧|嫉妒|枷锁|深渊)"
        ),
        "翻译腔隐喻「名为XX的种子/火焰/情绪」，建议换成具体念头或生理反应。",
    ),
    (
        "ai_indefinite_calque",
        re.compile(
            r"(?:一种|一股)(?:难以言喻|莫名|无形|说不出|奇异|异样|前所未有)的[^，。！？\n]{1,8}"
            r"|带着一种[^，。！？\n]{1,12}的(?:语气|神情|目光|姿态|口吻)"
        ),
        "英文不定冠词翻译腔「一种难以言喻的……」，建议直接写具体表现。",
    ),
    (
        "ai_explanatory_tail",
        re.compile(r"[，,]\s*(?:仿佛在(?:证明|昭示|诉说|宣告|掩饰)|这(?:无疑)?意味着|显然已经说明)"),
        "画蛇添足的句尾解释尾巴，事实写清即可，不必替读者做总结。",
    ),
]

GLOBAL_CLICHES: list[tuple[str, re.Pattern[str], str]] = [
    (
        "cliche_smirk_arc",
        re.compile(r"嘴角(?:勾起|扬起|扯出)(?:一抹|一丝)?[^，。！？\n]{0,8}弧度"),
        "工业神态废料「嘴角勾起弧度」，建议换成本书角色自然的神情或一句台词。",
    ),
    (
        "cliche_eye_flash",
        re.compile(r"眼(?:底|中|眸中|里)(?:闪过|掠过|划过)(?:一丝|一抹)(?:不易察觉的)?"),
        "工业眼神废料「眼底闪过一丝……」，建议换成二次动作或停顿细节。",
    ),
    (
        "cliche_pupil_earthquake",
        re.compile(r"瞳孔(?:猛地|骤然|剧烈)?(?:一缩|地震|收缩)"),
        "工业应激废料「瞳孔一缩/地震」，建议换成贴合当下场景的具体身体反应。",
    ),
    (
        "cliche_air_froze",
        re.compile(r"空气(?:仿佛|似乎)?(?:在这一刻)?(?:凝固|冻结)了|死一般的寂静"),
        "偷懒氛围概括「空气凝固/死一般的寂静」，建议用具体声响停顿或旁观者反应呈现。",
    ),
]

PLATFORM_PROFILES: dict[str, dict[str, Any]] = {
    "fanqie": {"ref_words": 2200, "wall_paras": 5, "wall_cjk": 280},
    "qimao": {"ref_words": 2200, "wall_paras": 5, "wall_cjk": 280},
    "qidian": {"ref_words": 3200, "wall_paras": 7, "wall_cjk": 420},
    "jjwxc": {"ref_words": 2800, "wall_paras": 6, "wall_cjk": 320},
    "ciweimao": {"ref_words": 2800, "wall_paras": 6, "wall_cjk": 320},
    "general": {"ref_words": 2800, "wall_paras": 6, "wall_cjk": 320},
}

# Common 2-char Chinese words starting with frequent surnames (prevents false positives in typo drift)
COMMON_TWO_CHAR_WORDS = {
    "林间", "林中", "林立", "林荫", "林子", "林木", "林海", "林地", "林场", "林业",
    "苏醒", "苏联", "苏打", "苏绣",
    "周身", "周围", "周边", "周遭", "周末", "周密", "周全", "周到", "周折", "周期", "周年", "周转",
    "白天", "白昼", "白云", "白色", "白衣", "白光", "白眼", "白费", "白纸", "白骨", "白发", "白雾", "白雪", "白玉", "白银", "白日",
    "黑衣", "黑影", "黑夜", "黑暗", "黑水", "黑色", "黑雾", "黑纹", "黑袍", "黑市",
    "高台", "高手", "高声", "高大", "高处", "高原", "高位", "高阶", "高阶", "高度", "高昂", "高傲", "高冷", "高定", "高墙", "高峰",
    "方才", "方向", "方法", "方案", "方面", "方式", "方圆", "方位", "方便", "方桌",
    "江边", "江湖", "江面", "江河", "江水", "江南", "江山",
    "陈旧", "陈列", "陈述", "陈设", "陈年",
    "陆地", "陆续", "陆军", "陆路",
    "萧瑟", "萧条",
    "叶子", "叶落", "叶片", "叶脉",
    "温热", "温柔", "温暖", "温度", "温和", "温水", "温顺", "温文",
    "谢意", "谢谢", "谢罪", "谢幕", "谢绝",
    "马车", "马上", "马蹄", "马匹", "马路", "马甲",
    "胡说", "胡闹", "胡乱", "胡须", "胡同",
    "石阶", "石头", "石碑", "石门", "石壁", "石室", "石台",
    "金光", "金色", "金钱", "金丹", "金钗", "金牌", "金币", "金属", "金丝", "金甲",
    "青色", "青衣", "青年", "青云", "青石", "青铜", "青梅",
    "红梅", "红衣", "红光", "红色", "红线", "红颜",
    "沈沉", "沉重", "沉默", "沉稳", "沉闷",
    "王朝", "王府", "王妃", "王爷", "王座", "王国", "王室",
    "张望", "张口", "张嘴", "张开", "张扬", "张狂", "张贴",
    "李子", "桃李",
    "杨柳", "杨树",
    "黄昏", "黄色", "黄金", "黄泉", "黄纸",
    "赵国", "孙子", "孙女", "朱漆", "朱唇", "朱红", "何况", "何必", "何苦", "何时", "何处", "何止",
    "罗盘", "罗列", "罗网", "罗裙",
    "宋朝", "唐朝", "唐突", "许久", "许多", "许可", "或许",
    "韩服", "曹营", "曾祖", "曾经", "程途", "程度", "田地", "田野",
    "丁点", "任凭", "任何", "任意", "任务", "任命", "任由", "任性",
    "蔡氏", "傅粉", "顾忌", "顾虑", "顾及", "顾盼", "顾客", "顾问",
    "安稳", "安静", "安全", "安排", "安慰", "安心", "安抚", "安分", "安然",
    "平安", "平常", "平静", "平淡", "平时", "平白", "平缓", "平息",
    "明月", "明白", "明显", "明亮", "明日", "明天", "明珠", "明朗", "明摆",
    "华丽", "华服", "华贵", "秋风", "秋天", "春风", "春天", "夏夜", "冬天", "冬日",
    "叶间", "林外", "林下", "林边",
}

NON_NAME_SECOND_CHARS = set(
    "在是的了把被将和与给向朝对从到去来说道看望听笑哭问答走跑冲站坐躺起落抬低皱握拔挥拍打杀死生活"
    "心手眼脸头脚身口嘴眉冷热大小多少不没也又就才都正已还更很太真只竟却便则若虽因所而但可能要敢应须必得着过"
    "里中外上下前后左右旁边间内处时天日夜年月刻秒分步声次场个位名人家族府城村镇水门派宗殿宫院房屋桌椅床窗"
    "剑刀枪弓玉丹阵符花草树叶土火光影气血泪汗衣裙袍鞋帽"
)

PERSON_PRE_CUES = set("被把将对向朝与和同跟给让叫喊问看盯扶拦救杀见找帮替连像比除是为，。！？；：、“「『（《—… ")
PERSON_POST_CUES = set(
    "的地得便就也又还却竟才都正已只猛忽顿微冷怒笑说道问喝喊叫看望盯抬低转起站坐走冲拔握挥拍一不没有在是与和把被将对向朝给从往深轻缓沉皱咬眯愣怔心眼手身脸眉嘴脚头原此立当终突渐刚曾早本倒仍听闻知觉，。！？；：、”」』）》—… "
)

COMMON_SURNAMES = set(
    "王李张刘陈杨黄赵周吴徐孙马朱胡郭何罗高林郑梁宋唐许邓冯韩曹曾彭程袁田吕丁任姚方蔡"
    "沈顾陆裴谢傅晏萧祁岑郁温苏叶白楚燕霍段戚秦魏姜范薛杜韦崔卢柳江夏秋石金蓝钟汪潘"
)

PLACEHOLDER_NAMES = {
    "待填", "待定", "待确认", "待补充", "主角", "主角名", "角色名", "反派", "配角", "姓名",
    "人物", "暂无", "示例", "未知", "某某", "男主", "女主", "反派1", "配角1",
}

CN_NUM_MAP = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
CN_UNIT_MAP = {"十": 10, "百": 100, "千": 1000}

NOTICE_TEXT = (
    "本报告为番茄 2026-11 投稿前必查与商业长篇网感诊断镜子（纯 [ADVISORY]，退出码恒为 0），"
    "不是必须机械清零的硬考题；系统面板、任务清单、短信、弹幕与群喊已自动豁免，请结合 B 轨人感审读与「反向通读」综合修订。"
)


@dataclass
class Advisory:
    code: str
    line: int
    excerpt: str
    suggestion: str


def natural_sort_key(path: Path) -> list[int | str]:
    parts = re.split(r"(\d+)", path.name)
    return [int(p) if p.isdigit() else p.lower() for p in parts]


def parse_cn_int(token: str) -> int | None:
    if token.isdigit():
        return int(token)
    total = 0
    current = 0
    seen = False
    for ch in token:
        if ch in CN_NUM_MAP:
            current = CN_NUM_MAP[ch]
            seen = True
        elif ch in CN_UNIT_MAP:
            unit = CN_UNIT_MAP[ch]
            if current == 0 and not seen:
                current = 1
            total += current * unit
            current = 0
            seen = True
        else:
            return None
    return (total + current) if seen else None


def extract_chapter_number(text: str) -> int | None:
    m = re.search(r"第\s*([0-9]+|[零〇一二两三四五六七八九十百千]+)\s*[章节回]", text)
    if m:
        return parse_cn_int(m.group(1))
    m2 = re.match(r"^(?:ch|chapter)?\s*0*(\d+)(?:[_\-\s.]|$)", text.strip(), re.IGNORECASE)
    if m2:
        return int(m2.group(1))
    return None


def is_valid_person_name(token: str) -> bool:
    t = token.strip()
    if not (2 <= len(t) <= 4):
        return False
    if not all("\u4e00" <= ch <= "\u9fff" for ch in t):
        return False
    if t in PLACEHOLDER_NAMES or t.startswith("待"):
        return False
    return True


def parse_char_card(card_path: Path) -> set[str]:
    names: set[str] = set()
    raw = card_path.read_text(encoding="utf-8-sig", errors="replace")
    lines = raw.splitlines()
    in_name_table = False
    name_col_idx = 0

    for line in lines:
        s = line.strip()
        if not s:
            in_name_table = False
            continue
        # 1. Headings like "### 反派 1：王执事" or "### 主角：林枫"
        hm = re.match(r"^#{2,4}\s*(?:主角|男主|女主|反派|配角|角色|人物)[^：:\n]{0,8}[：:]\s*([^\s（(【\[]+)", s)
        if hm:
            cand = re.sub(r"[*_`]", "", hm.group(1)).strip()
            if is_valid_person_name(cand):
                names.add(cand)
            continue
        # 2. Field lines like "- **姓名**：林枫" or "主角名：林枫"
        fm = re.match(r"^[-*•]?\s*\*{0,2}(?:姓名|角色名|主角名|全名)\*{0,2}\s*[：:]\s*([^\s（(【\[,，、;；]+)", s)
        if fm:
            cand = re.sub(r"[*_`]", "", fm.group(1)).strip()
            if is_valid_person_name(cand):
                names.add(cand)
            continue
        # 3. Markdown tables with a 姓名/角色名 column
        if s.startswith("|") and s.endswith("|"):
            cells = [re.sub(r"[*_`]", "", c).strip() for c in s.strip("|").split("|")]
            if all(re.match(r"^:?-{2,}:?$", c) for c in cells if c):
                continue
            header_idx = next(
                (i for i, c in enumerate(cells) if c in {"姓名", "角色名", "人物名", "名字", "角色"}),
                None,
            )
            if header_idx is not None:
                in_name_table = True
                name_col_idx = header_idx
                continue
            if in_name_table and name_col_idx < len(cells):
                raw_cell = re.split(r"[（(【\[/、,，]", cells[name_col_idx])[0].strip()
                if is_valid_person_name(raw_cell):
                    names.add(raw_cell)
        else:
            in_name_table = False
    return names


def parse_names_arg(names_str: str) -> set[str]:
    out: set[str] = set()
    if not names_str.strip():
        return out
    for tok in re.split(r"[,，、;；\s]+", names_str.strip()):
        if is_valid_person_name(tok):
            out.add(tok)
    return out


def extract_spoken_spans(para: str) -> list[str]:
    spans: list[str] = []
    for m in SPOKEN_SPAN_RE.finditer(para):
        tok = m.group(0)
        if NON_SPEECH_SHORT_QUOTE_RE.match(tok):
            before = para[: m.start()].rstrip()
            if not (before.endswith("：") or before.endswith(":") or m.start() == 0):
                continue
        spans.append(tok)
    return spans


def strip_spoken_spans(para: str, spans: list[str]) -> str:
    if BARE_DIALOGUE_RE.match(para):
        return ""
    out = para
    for sp in spans:
        out = out.replace(sp, " ", 1)
    return out


def percentile(sorted_vals: list[int], q: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    idx = (len(sorted_vals) - 1) * q
    lo = int(idx)
    hi = min(lo + 1, len(sorted_vals) - 1)
    frac = idx - lo
    return round(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac, 1)


def is_panel_context(body_lines: list[tuple[int, str]], idx: int) -> bool:
    """Return True if body_lines[idx] is inside a system/game panel or task-list context."""
    _, cur = body_lines[idx]
    if SYSTEM_PANEL_CUE_RE.search(cur):
        return True
    # Look back up to 8 lines for an active system panel header (stopping at blank/long narrative)
    for back in range(1, min(9, idx + 1)):
        prev_line_no, prev_text = body_lines[idx - back]
        if SYSTEM_PANEL_CUE_RE.search(prev_text):
            return True
        if len(CJK_RE.findall(prev_text)) > 45 and not SPEC_KV_LINE_RE.match(prev_text):
            break
    return False


def is_chat_or_crowd_context(body_lines: list[tuple[int, str]], start_idx: int, end_idx: int) -> bool:
    lo = max(0, start_idx - 2)
    for i in range(lo, end_idx + 1):
        if CHAT_DANMAKU_CUE_RE.search(body_lines[i][1]):
            return True
    return False


def detect_name_typo_drift(
    body_lines: list[tuple[int, str]],
    known_names: set[str],
) -> list[Advisory]:
    if not known_names:
        return []
    advisories: list[Advisory] = []
    # Count exact hits of each known name across chapter
    full_text = "\n".join(s for _, s in body_lines)
    known_by_len: dict[int, list[str]] = {2: [], 3: []}
    for n in sorted(known_names):
        if len(n) in (2, 3):
            known_by_len[len(n)].append(n)

    reported: set[tuple[str, str]] = set()

    for line_no, para in body_lines:
        # 1. Check 3-char known names: same surname + Hamming distance 1, OR same 2-char given name + common surname
        for kn in known_by_len[3]:
            surname = kn[0]
            given = kn[1:]
            # Same surname + 1 char diff
            for i in range(len(para) - 2):
                if para[i] != surname:
                    continue
                cand = para[i : i + 3]
                if cand in known_names or not all("\u4e00" <= c <= "\u9fff" for c in cand):
                    continue
                diffs = sum(1 for a, b in zip(kn, cand) if a != b)
                if diffs == 1:
                    prev_ch = para[i - 1] if i > 0 else " "
                    # For 3-char names sharing the exact surname + 1 char diff (e.g. 沈清月->沈青月),
                    # checking only left boundary avoids missing valid verbs/adverbs following the name.
                    if prev_ch in PERSON_PRE_CUES or not ("\u4e00" <= prev_ch <= "\u9fff"):
                        key = (kn, cand)
                        if key not in reported:
                            reported.add(key)
                            advisories.append(
                                Advisory(
                                    "character_name_typo_drift",
                                    line_no,
                                    f"疑似将「{kn}」误写为「{cand}」",
                                    f"检测到与人物卡姓名「{kn}」同姓仅差 1 字的「{cand}」，请核实是否为人名错字漂移。",
                                )
                            )
            # Same 2-char given name + different common surname
            for m in re.finditer(re.escape(given), para):
                pos = m.start()
                if pos == 0:
                    continue
                alt_sur = para[pos - 1]
                if alt_sur == surname or alt_sur not in COMMON_SURNAMES:
                    continue
                cand = alt_sur + given
                if cand in known_names:
                    continue
                prev_ch = para[pos - 2] if pos >= 2 else " "
                next_ch = para[m.end()] if m.end() < len(para) else " "
                if (prev_ch in PERSON_PRE_CUES or not ("\u4e00" <= prev_ch <= "\u9fff")) and (
                    next_ch in PERSON_POST_CUES or not ("\u4e00" <= next_ch <= "\u9fff")
                ):
                    key = (kn, cand)
                    if key not in reported:
                        reported.add(key)
                        advisories.append(
                            Advisory(
                                "character_name_typo_drift",
                                line_no,
                                f"疑似将「{kn}」误写为「{cand}」",
                                f"检测到与人物卡姓名「{kn}」同名换姓的「{cand}」，请核实是否为人名错字漂移。",
                            )
                        )

        # 2. Check 2-char known names: same surname + 1 char diff inside clear person-name syntactic slot
        for kn in known_by_len[2]:
            surname = kn[0]
            # Only trigger 2-char drift cleanly when known name appears in chapter OR in unambiguous person slot
            kn_present = kn in full_text
            for i in range(len(para) - 1):
                if para[i] != surname:
                    continue
                cand = para[i : i + 2]
                if cand == kn or cand in known_names:
                    continue
                if not all("\u4e00" <= c <= "\u9fff" for c in cand):
                    continue
                if cand in COMMON_TWO_CHAR_WORDS or cand[1] in NON_NAME_SECOND_CHARS:
                    continue
                # Ensure not overlapping inside a longer known name
                if any(kn3 in para[max(0, i - 1) : min(len(para), i + 3)] for kn3 in known_by_len[3]):
                    continue
                prev_ch = para[i - 1] if i > 0 else " "
                next_ch = para[i + 2] if i + 2 < len(para) else " "
                prev_ok = (prev_ch in PERSON_PRE_CUES) or not ("\u4e00" <= prev_ch <= "\u9fff")
                next_ok = (next_ch in PERSON_POST_CUES) or not ("\u4e00" <= next_ch <= "\u9fff")
                if prev_ok and next_ok and (kn_present or next_ch in set("说道问喝喊便就冷笑皱猛")):
                    key = (kn, cand)
                    if key not in reported:
                        reported.add(key)
                        advisories.append(
                            Advisory(
                                "character_name_typo_drift",
                                line_no,
                                f"疑似将「{kn}」误写为「{cand}」",
                                f"检测到与人物卡姓名「{kn}」同姓仅差 1 字的「{cand}」（位于人物动作/主语位），请核实是否为人名错字漂移。",
                            )
                        )
    return advisories


def estimate_distinct_early_cast(body_lines: list[tuple[int, str]], known_names: set[str]) -> set[str]:
    """Count distinct characters appearing in a golden-3 chapter (known names + surname-anchored heuristic)."""
    full_text = "\n".join(s for _, s in body_lines)
    found: set[str] = set()
    for kn in known_names:
        if kn in full_text:
            found.add(kn)
    # Also detect obvious surname + 1-2 char names in person-subject positions when char-card is absent
    for _, para in body_lines:
        for m in re.finditer(r"(?:^|[，。！？；：、“「『（\s])([" + "".join(COMMON_SURNAMES) + r"][\u4e00-\u9fff]{1,2})(?=[说道问喝喊冷笑猛便就起身坐站看望指着正低头抬头])", para):
            cand = m.group(1)
            if len(cand) == 2 and (cand in COMMON_TWO_CHAR_WORDS or cand[1] in NON_NAME_SECOND_CHARS):
                continue
            if len(cand) == 3 and cand[:2] in COMMON_TWO_CHAR_WORDS:
                continue
            found.add(cand)
    return found


def analyze_file(
    path: Path,
    platform: str = "fanqie",
    golden3: bool = False,
    chapter_index_hint: int | None = None,
    target_words: int = 0,
    tolerance: float = 0.20,
    known_names: set[str] | None = None,
) -> tuple[list[Advisory], dict[str, Any]]:
    text = path.read_text(encoding="utf-8-sig", errors="replace")
    lines = text.splitlines()
    advisories: list[Advisory] = []
    profile = PLATFORM_PROFILES[platform]
    known_names = known_names or set()

    chapter_title = ""
    body_lines: list[tuple[int, str]] = []
    # Also record indices of structural breaks so streaks don't cross scene breaks/subheadings
    break_after_body_indices: set[int] = set()

    for idx, raw in enumerate(lines, start=1):
        s = raw.strip()
        if not s:
            continue
        if not chapter_title and not body_lines and s.startswith("# "):
            chapter_title = re.sub(r"\s+#+\s*$", "", s[2:]).strip()
            continue
        if SCENE_BREAK_RE.match(s) or SUBHEADING_RE.match(s):
            if body_lines:
                break_after_body_indices.add(len(body_lines) - 1)
            continue
        body_lines.append((idx, s))

    body_joined = "\n".join(s for _, s in body_lines)
    non_ws_chars = len(re.sub(r"\s+", "", body_joined))

    total_cjk = 0
    dialogue_cjk = 0
    para_lengths: list[int] = []
    # (body_idx, line_no, para_cjk, has_dialogue, is_bare_dialogue, is_panel, para_text, narration_text)
    para_records: list[tuple[int, int, int, bool, bool, bool, str, str]] = []

    dash_total = 0
    dash_para_hits: list[tuple[int, int, str]] = []
    double_quote_spans = 0
    corner_quote_spans = 0
    long_speeches = 0
    broken_wraps: list[tuple[int, str]] = []
    rigid_connector_hits: list[tuple[int, str]] = []
    chronicle_para_openers: list[tuple[int, str]] = []
    chronicle_inline_hits: list[tuple[int, str]] = []
    ascii_punct_hits: list[tuple[int, str]] = []
    decor_symbol_hits: list[tuple[int, str]] = []
    inner_space_hits: list[tuple[int, str]] = []

    for b_idx, (line_no, para) in enumerate(body_lines):
        p_cjk = len(CJK_RE.findall(para))
        if p_cjk == 0:
            continue
        total_cjk += p_cjk
        para_lengths.append(p_cjk)

        panel_ctx = is_panel_context(body_lines, b_idx) or bool(PANEL_LINE_RE.match(para)) and SYSTEM_PANEL_CUE_RE.search(para)
        spoken_spans = extract_spoken_spans(para)
        for sp in spoken_spans:
            if sp.startswith("“"):
                double_quote_spans += 1
            elif sp.startswith("「"):
                corner_quote_spans += 1
        d_cjk = sum(len(CJK_RE.findall(sp)) for sp in spoken_spans)
        dialogue_cjk += d_cjk
        has_dialogue = d_cjk > 0
        is_bare = bool(BARE_DIALOGUE_RE.match(para))
        narration = strip_spoken_spans(para, spoken_spans)
        para_records.append((b_idx, line_no, p_cjk, has_dialogue, is_bare, panel_ctx, para, narration))

        # 1. Single huge mobile paragraph (>180 CJK chars)
        if p_cjk > 180 and not panel_ctx:
            advisories.append(
                Advisory(
                    "paragraph_too_long",
                    line_no,
                    f"单段达 {p_cjk} 字：{para[:36]}...",
                    "单段超过 180 字，手机竖屏阅读压迫感过强；请在情绪拐弯、镜头切换或动作停顿处自然拆段。",
                )
            )

        # 2. Long speech monologue
        max_span_cjk = max((len(CJK_RE.findall(sp)) for sp in spoken_spans), default=0)
        if max_span_cjk > 120 or d_cjk > 140:
            long_speeches += 1
            sample_span = spoken_spans[0] if spoken_spans else para
            advisories.append(
                Advisory(
                    "long_speech_monologue",
                    line_no,
                    sample_span[:50] + "...",
                    f"单回合发言达 {d_cjk} 字（最长单句 {max_span_cjk} 字），易显站桩演讲腔；建议拆成带动作打断的多轮交锋。",
                )
            )

        # 3. Dash count
        dashes_in_para = len(DASH_RE.findall(para))
        if dashes_in_para:
            dash_total += dashes_in_para
            if dashes_in_para >= 3:
                dash_para_hits.append((line_no, dashes_in_para, para[:45]))

        # 4. Punctuation & typography hygiene
        cleaned_url = URL_RE.sub("", para)
        if not panel_ctx and not para.startswith("|"):
            m_asc = ASCII_PUNCT_CJK_RE.search(cleaned_url)
            if m_asc:
                ascii_punct_hits.append((line_no, m_asc.group(0)))
            m_dec = DECORATIVE_SYMBOL_RE.search(para)
            if m_dec:
                decor_symbol_hits.append((line_no, m_dec.group(0)))
            if not SPEC_KV_LINE_RE.match(para):
                m_sp = CJK_INNER_SPACE_RE.search(para)
                if m_sp:
                    inner_space_hits.append((line_no, m_sp.group(0)))

        # 5. Broken line wrap (ends with trailing comma)
        if not panel_ctx and not SPEC_KV_LINE_RE.match(para) and para.rstrip().endswith(("，", "、", ",")):
            broken_wraps.append((line_no, para[-20:]))

        # 6. Rigid connectors & chronicle fillers (narration only)
        if narration.strip() and not panel_ctx:
            for m in RIGID_NOT_BUT_RE.finditer(narration):
                rigid_connector_hits.append((line_no, m.group(0)))
            if CHRONICLE_OPEN_PARA_RE.match(narration.strip()):
                chronicle_para_openers.append((line_no, narration.strip()[:22]))
            for m in CHRONICLE_INLINE_RE.finditer(narration):
                chronicle_inline_hits.append((line_no, m.group(1)))

            # 7. Subjectless run-on, overlong comma chains & bloated pre-modifiers
            for sent in re.split(r"[。！？；]+", narration):
                sc = len(CJK_RE.findall(sent))
                comma_cnt = sent.count("，") + sent.count(",")
                if sc > 45 and SUBJECTLESS_RANG_RE.search(sent):
                    advisories.append(
                        Advisory(
                            "subjectless_run_on",
                            line_no,
                            sent.strip()[:48] + "...",
                            f"检测到 {sc} 字缺主语长句（望着/看着…让…），建议删去多余“让”字补清主语并拆成短句。",
                        )
                    )
                elif sc > 65:
                    advisories.append(
                        Advisory(
                            "subjectless_run_on",
                            line_no,
                            sent.strip()[:48] + "...",
                            f"单句旁白长达 {sc} 字且无句读停顿，读感发喘；建议按动作节奏拆为 2–3 个清晰短句，或用精准成语收束。",
                        )
                    )
                elif sc >= 48 and comma_cnt >= 4 and sum(1 for a in advisories if a.code == "overlong_comma_chain") < 3:
                    advisories.append(
                        Advisory(
                            "overlong_comma_chain",
                            line_no,
                            sent.strip()[:48] + "...",
                            f"单句旁白达 {sc} 字且连缀 {comma_cnt} 个逗号，读感偏细碎冗长；可按重心自然断句或改用凝练成语/短语（有意铺陈可保留）。",
                        )
                    )
                if sum(1 for a in advisories if a.code == "bloated_modifier_chain") < 3:
                    m_mod = BLOATED_MODIFIER_RE.search(sent)
                    if m_mod and len(CJK_RE.findall(m_mod.group(0))) >= 18:
                        advisories.append(
                            Advisory(
                                "bloated_modifier_chain",
                                line_no,
                                m_mod.group(0)[:52] + "...",
                                "检测到欧化超长前置定语串（单名词前堆叠过多细碎修饰）；建议先落人物/物件再分句补细节，或用精准成语一笔带过。",
                            )
                        )

            # 8. Local single-paragraph pronoun confusion
            nar_cjk = len(CJK_RE.findall(narration))
            if nar_cjk <= 140:
                he_hits = PRONOUN_HE_RE.findall(narration)
                she_hits = PRONOUN_SHE_RE.findall(narration)
                multi_actor = bool(MULTI_ACTOR_CUE_RE.search(para)) or (
                    sum(1 for kn in known_names if kn in para) >= 2
                )
                rapid_he = bool(re.search(r"他[^，。！？]{1,14}[，,][^，。！？]{0,6}他", narration))
                rapid_she = bool(re.search(r"她[^，。！？]{1,14}[，,][^，。！？]{0,6}她", narration))
                if len(he_hits) >= 4 and (multi_actor or rapid_he):
                    advisories.append(
                        Advisory(
                            "pronoun_confusion_local",
                            line_no,
                            para[:52] + ("..." if len(para) > 52 else ""),
                            f"同段短叙述内连续出现 {len(he_hits)} 次「他」，极易造成动作指代混乱；建议在关键交互处改用姓名或高辨识身份称呼。",
                        )
                    )
                if len(she_hits) >= 4 and (multi_actor or rapid_she):
                    advisories.append(
                        Advisory(
                            "pronoun_confusion_local",
                            line_no,
                            para[:52] + ("..." if len(para) > 52 else ""),
                            f"同段短叙述内连续出现 {len(she_hits)} 次「她」，极易造成动作指代混乱；建议在关键交互处改用姓名或高辨识身份称呼。",
                        )
                    )

            # 9. Unambiguous LLM autopilot defects & global industrial clichés (narration only; preserve character dialogue)
            for code, pattern, msg in NARRATION_DEFECTS:
                for m in pattern.finditer(narration):
                    advisories.append(Advisory(code, line_no, m.group(0), msg))

            for code, pattern, msg in GLOBAL_CLICHES:
                for m in pattern.finditer(narration):
                    advisories.append(Advisory(code, line_no, m.group(0), msg))

    # --- Chapter-level & multi-paragraph structural checks ---

    # A. Bare dialogue stack (>=5 consecutive bare short spoken dialogues <=28 CJK chars)
    bare_run: list[tuple[int, int]] = []  # (body_idx, line_no)

    def flush_bare(run: list[tuple[int, int]]) -> None:
        if len(run) >= 5:
            if not is_chat_or_crowd_context(body_lines, run[0][0], run[-1][0]):
                advisories.append(
                    Advisory(
                        "bare_dialogue_stack",
                        run[0][1],
                        f"第 {run[0][1]}–{run[-1][1]} 行连续 {len(run)} 句裸短对话（无动作/神态/场景穿插）",
                        "番茄防「短对话堆砌」：面对面交锋最多连 2–3 句裸接，随后须穿插动作、神态或环境锚点，并合并嗯/啊/是吗等过渡水词（短信/弹幕/群议除外）。",
                    )
                )

    for b_idx, line_no, p_cjk, _, is_bare, panel_ctx, _, _ in para_records:
        if is_bare and p_cjk <= 28 and not panel_ctx:
            bare_run.append((b_idx, line_no))
            if b_idx in break_after_body_indices:
                flush_bare(bare_run)
                bare_run = []
        else:
            flush_bare(bare_run)
            bare_run = []
    flush_bare(bare_run)

    # B. Staircase micro-paragraphs (>=4 consecutive non-dialogue, non-panel paras each 1-10 CJK chars)
    stair_run: list[tuple[int, int, str]] = []

    def flush_stair(run: list[tuple[int, int, str]]) -> None:
        if len(run) >= 4:
            if not is_chat_or_crowd_context(body_lines, run[0][0], run[-1][0]):
                sample = " / ".join(t for _, _, t in run[:4])
                advisories.append(
                    Advisory(
                        "staircase_micro_paras",
                        run[0][1],
                        f"连续 {len(run)} 段极短碎段：{sample}",
                        "番茄防「阶梯式 3–5 字假排版」：一句话能说清请勿强行拆成三五个字的碎段（系统面板与任务列表除外）。",
                    )
                )

    for b_idx, line_no, p_cjk, has_dialogue, _, panel_ctx, para, _ in para_records:
        is_kv = bool(SPEC_KV_LINE_RE.match(para))
        if (not has_dialogue) and (not panel_ctx) and (not is_kv) and (1 <= p_cjk <= 10):
            stair_run.append((b_idx, line_no, para))
            if b_idx in break_after_body_indices:
                flush_stair(stair_run)
                stair_run = []
        else:
            flush_stair(stair_run)
            stair_run = []
    flush_stair(stair_run)

    # C. Dash overuse
    dash_per_1k = (dash_total / (total_cjk / 1000.0)) if total_cjk > 0 else 0.0
    if dash_para_hits:
        ln, cnt, ex = dash_para_hits[0]
        advisories.append(
            Advisory(
                "dash_overuse",
                ln,
                f"单段出现 {cnt} 处破折号：{ex}...",
                "番茄防「破折号不断」：普通停顿请改用逗号或句号，破折号仅用于语气突转或必要补充。",
            )
        )
    elif dash_total >= 6 and dash_per_1k >= 2.5:
        advisories.append(
            Advisory(
                "dash_overuse",
                1,
                f"全章破折号共 {dash_total} 处（{dash_per_1k:.1f} 处/千字）",
                "番茄防「破折号不断」：本章破折号偏密，行文易显断续；普通停顿请先替换为逗号、句号或自然衔接。",
            )
        )

    # D. Punctuation & typography hygiene summary advisories
    if ascii_punct_hits:
        samples = "、".join(dict.fromkeys(tok for _, tok in ascii_punct_hits[:4]))
        advisories.append(
            Advisory(
                "punctuation_typography_hygiene",
                ascii_punct_hits[0][0],
                f"中英标点混用 {len(ascii_punct_hits)} 处（如：{samples}）",
                "正文句读须统一使用中文全角标点，勿混入英文半角逗号/问号/叹号/冒号/句点。",
            )
        )
    if decor_symbol_hits:
        samples = "、".join(dict.fromkeys(tok for _, tok in decor_symbol_hits[:4]))
        advisories.append(
            Advisory(
                "punctuation_typography_hygiene",
                decor_symbol_hits[0][0],
                f"正文出现装饰性特殊符号 {len(decor_symbol_hits)} 处（{samples}）",
                "请删去 △★☆♥♛√ 等装饰符号，表达情绪靠文字与常规中文标点。",
            )
        )
    if inner_space_hits:
        samples = "、".join(dict.fromkeys(tok for _, tok in inner_space_hits[:3]))
        advisories.append(
            Advisory(
                "punctuation_typography_hygiene",
                inner_space_hits[0][0],
                f"中文句中混入多余空格 {len(inner_space_hits)} 处（如：「{samples}」）",
                "请清除中文句子中间随意敲入的空格，保持干净排版。",
            )
        )

    # E. Broken line wrap (>=2 lines ending in comma)
    if len(broken_wraps) >= 2:
        sample = " / ".join(ex for _, ex in broken_wraps[:3])
        advisories.append(
            Advisory(
                "broken_line_wrap",
                broken_wraps[0][0],
                f"共 {len(broken_wraps)} 段在逗号/顿号处硬换行（如：{sample}）",
                "番茄防「乱分行」：完整句子请留在同一段落内，勿在逗号处随意回车割裂阅读节奏。",
            )
        )

    # F. Broken chapter cut (last body paragraph does not end with sentence-ending punctuation)
    if body_lines:
        last_line_no, last_para = body_lines[-1]
        if not VALID_CHAPTER_END_RE.search(last_para.rstrip()):
            advisories.append(
                Advisory(
                    "broken_chapter_cut",
                    last_line_no,
                    f"章末未收句：「{last_para[-28:]}」",
                    "番茄防「乱分章」：章末必须在完整句末标点与情节节点（小事件收束/悬念立住/关系变化）处收尾，严禁半句话截断。",
                )
            )

    # G. Rigid connector variants (>=2 repeats in chapter narration)
    if len(rigid_connector_hits) >= 2:
        sample = " / ".join(ex for _, ex in rigid_connector_hits[:3])
        advisories.append(
            Advisory(
                "rigid_connector_variants",
                rigid_connector_hits[0][0],
                f"固定关联句式（不是…而是 / 不是…是 / 是…是）重复 {len(rigid_connector_hits)} 次（如：{sample}）",
                "番茄防「句式过度工整」：单章反复出现同类否定对比关联词显模板呆板，建议多数改为直陈事实。",
            )
        )

    # H. Parallel short sentences (>=3 consecutive non-dialogue non-panel paras sharing >=3-char prefix or similar template)
    def get_cjk_prefix(s: str, n: int) -> str:
        chars = CJK_RE.findall(s)
        return "".join(chars[:n]) if len(chars) >= n else ""

    def get_cjk_suffix(s: str, n: int) -> str:
        chars = CJK_RE.findall(s)
        return "".join(chars[-n:]) if len(chars) >= n else ""

    i = 0
    while i < len(para_records):
        b_idx, line_no, p_cjk, has_dialogue, _, panel_ctx, para, narration = para_records[i]
        if has_dialogue or panel_ctx or not narration.strip():
            i += 1
            continue
        pref3 = get_cjk_prefix(narration, 3)
        pref1 = get_cjk_prefix(narration, 1)
        suff4 = get_cjk_suffix(narration, 4)
        j = i + 1
        while j < len(para_records):
            nb_idx, _, np_cjk, nhas_d, _, npanel, _, nnar = para_records[j]
            if (para_records[j - 1][0] in break_after_body_indices) or nhas_d or npanel or not nnar.strip():
                break
            same_pref3 = bool(pref3) and get_cjk_prefix(nnar, 3) == pref3
            same_frame = bool(pref1) and bool(suff4) and get_cjk_prefix(nnar, 1) == pref1 and get_cjk_suffix(nnar, 4) == suff4 and np_cjk <= 45 and p_cjk <= 45
            if same_pref3 or same_frame:
                j += 1
            else:
                break
        if j - i >= 3:
            start_b = para_records[i][0]
            end_b = para_records[j - 1][0]
            if not is_chat_or_crowd_context(body_lines, start_b, end_b):
                sample = " / ".join(para_records[k][6][:18] for k in range(i, min(i + 3, j)))
                advisories.append(
                    Advisory(
                        "parallel_short_sentences",
                        line_no,
                        f"连续 {j - i} 段句式高度排比工整：{sample}",
                        "番茄防「短句排比过度工整」：建议合并同类次要信息、详写最关键一处，融入动作与场景以拉开起伏（群众口号/弹幕除外）。",
                    )
                )
            i = j
        else:
            i += 1

    # I. Chronicle filler openers (接着/然后/后来/最后)
    distinct_fillers = {tok for _, tok in chronicle_inline_hits}
    if len(chronicle_para_openers) >= 3 or (len(chronicle_inline_hits) >= 3 and len(distinct_fillers) >= 2):
        hit_line = chronicle_para_openers[0][0] if chronicle_para_openers else chronicle_inline_hits[0][0]
        tokens = "、".join(tok for _, tok in chronicle_inline_hits[:5])
        advisories.append(
            Advisory(
                "chronicle_filler_openers",
                hit_line,
                f"流水账衔接词高频出现（段首 {len(chronicle_para_openers)} 次，旁白累计 {len(chronicle_inline_hits)} 次：{tokens}）",
                "番茄防「流水账推进」：跳过无关日常过程，改用时间锚点（如“三日后”）或直接从冲突现场切入，删去机械衔接词。",
            )
        )

    # J. Structured spec list dump (>=5 consecutive Key:Value lines outside true system/game panels)
    spec_run: list[tuple[int, int, str]] = []

    def flush_spec(run: list[tuple[int, int, str]]) -> None:
        if len(run) >= 5:
            first_b_idx = run[0][0]
            if not is_panel_context(body_lines, first_b_idx):
                sample = " / ".join(t[:16] for _, _, t in run[:3])
                advisories.append(
                    Advisory(
                        "structured_spec_list_dump",
                        run[0][1],
                        f"连续 {len(run)} 行工整「键：值」清单罗列：{sample}",
                        "番茄防「大段工整参数/图纸罗列」：除系统面板与任务列表外，请将关键参数拆散融进人物动作、观察与对话中。",
                    )
                )

    for b_idx, line_no, p_cjk, has_dialogue, _, _, para, _ in para_records:
        if (not has_dialogue) and SPEC_KV_LINE_RE.match(para) and p_cjk <= 60:
            spec_run.append((b_idx, line_no, para))
            if b_idx in break_after_body_indices:
                flush_spec(spec_run)
                spec_run = []
        else:
            flush_spec(spec_run)
            spec_run = []
    flush_spec(spec_run)

    # K. Opening weather cliché (first 2 paragraphs)
    for _, line_no, _, _, _, _, para, narration in para_records[:2]:
        m_w = OPENING_WEATHER_RE.search(narration)
        if m_w:
            advisories.append(
                Advisory(
                    "opening_weather_cliche",
                    line_no,
                    m_w.group(0),
                    "番茄防「章首天气/起床模板」：建议删去套路环境铺垫，直接切入人物动作、声响或当下危机现场。",
                )
            )
            break

    # L. Ending empty preaching (last 4 paragraphs)
    for _, line_no, _, _, _, _, para, narration in para_records[-4:]:
        m_p = ENDING_PREACHING_RE.search(narration)
        if m_p:
            advisories.append(
                Advisory(
                    "ending_empty_preaching",
                    line_no,
                    m_p.group(0),
                    "番茄防「章尾无意义哲理升华」：建议删去泛泛大道理，改用具体动作、台词或下章硬钩子收尾。",
                )
            )
            break

    # M. Character name typo drift (opt-in via --char-card / --names)
    advisories.extend(detect_name_typo_drift(body_lines, known_names))

    # N. Distribution-level readability & mobile craft signals
    sorted_lens = sorted(para_lengths)
    mean_para = round(statistics.mean(para_lengths), 1) if para_lengths else 0.0
    median_para = round(statistics.median(para_lengths), 1) if para_lengths else 0.0
    p90_para = percentile(sorted_lens, 0.90)
    heavy_paras = sum(1 for n in para_lengths if n > 110)
    heavy_ratio = round(heavy_paras / len(para_lengths), 3) if para_lengths else 0.0
    dialogue_ratio = round(dialogue_cjk / total_cjk, 3) if total_cjk else 0.0

    if len(para_lengths) >= 8 and (median_para > 75.0 or heavy_ratio > 0.25):
        advisories.append(
            Advisory(
                "heavy_paragraph_distribution",
                1,
                f"中位段长 {median_para} 字，P90={p90_para} 字，>110 字重段占 {heavy_ratio*100:.1f}%",
                "整章段落分布偏重，手机竖屏滑读容易发闷；建议在动作、镜头或情绪拐弯处拆分部分纯叙述长段。",
            )
        )

    # Reverse-AI-ness: mechanical uniform choppy telegraph paragraphs
    choppy_run: list[tuple[int, int]] = []
    choppy_flagged = False

    def flush_choppy(run: list[tuple[int, int]]) -> None:
        nonlocal choppy_flagged
        if choppy_flagged or len(run) < 12:
            return
        sizes = [sz for _, sz in run]
        stdev = statistics.stdev(sizes) if len(sizes) >= 2 else 0.0
        if stdev <= 5.5:
            choppy_flagged = True
            advisories.append(
                Advisory(
                    "choppy_telegraph_uniformity",
                    run[0][0],
                    f"第 {run[0][0]}–{run[-1][0]} 行连续 {len(run)} 段非对白短段均挤在 12–38 字（标准差 {stdev:.1f}）",
                    "检测到疑似机械切段（AI 电报排骨体）；建议合并同类动作并留出 1–2 个饱满段落，恢复长短起伏。",
                )
            )

    for _, line_no, p_cjk, has_dialogue, _, panel_ctx, _, _ in para_records:
        if (not has_dialogue) and (not panel_ctx) and 12 <= p_cjk <= 38:
            choppy_run.append((line_no, p_cjk))
        else:
            flush_choppy(choppy_run)
            choppy_run = []
    flush_choppy(choppy_run)

    # Narration wall streak
    wall_min_paras = int(profile["wall_paras"])
    wall_min_cjk = int(profile["wall_cjk"])
    wall_run: list[tuple[int, int]] = []
    wall_streaks = 0

    def flush_wall(run: list[tuple[int, int]]) -> None:
        nonlocal wall_streaks
        if len(run) >= wall_min_paras:
            sum_cjk = sum(sz for _, sz in run)
            if sum_cjk >= wall_min_cjk:
                wall_streaks += 1
                advisories.append(
                    Advisory(
                        "narration_wall_streak",
                        run[0][0],
                        f"第 {run[0][0]}–{run[-1][0]} 行连续 {len(run)} 段纯旁白无对白（共 {sum_cjk} 字）",
                        "局部出现较长纯叙述闷段；如非刻意蓄势或独行探险，建议穿插人物交锋、对话或压缩过场。",
                    )
                )

    for b_idx, line_no, p_cjk, has_dialogue, _, panel_ctx, _, _ in para_records:
        if (not has_dialogue) and (not panel_ctx):
            wall_run.append((line_no, p_cjk))
            if b_idx in break_after_body_indices:
                flush_wall(wall_run)
                wall_run = []
        else:
            flush_wall(wall_run)
            wall_run = []
    flush_wall(wall_run)

    # Mixed quote styles
    if double_quote_spans > 0 and corner_quote_spans > 0:
        advisories.append(
            Advisory(
                "mixed_quote_styles",
                1,
                f"同章混用 “” ({double_quote_spans} 处) 与 「」 ({corner_quote_spans} 处) 对话引号",
                "全书对话引号请保持统一：番茄/起点/七猫/晋江/刺猬猫统一用中文全角双引号 “”。",
            )
        )

    # O. Golden-3-chapters checks (opening-300-char wall & cast overload)
    early_cast_count = 0
    if golden3 and para_records:
        ch_num = chapter_index_hint or extract_chapter_number(chapter_title) or extract_chapter_number(path.name) or 1
        if ch_num == 1:
            for _, line_no, p_cjk, has_dialogue, _, panel_ctx, para, _ in para_records[:2]:
                if (not has_dialogue) and (not panel_ctx) and p_cjk > 120:
                    advisories.append(
                        Advisory(
                            "opening_300_exposition_wall",
                            line_no,
                            para[:45] + "...",
                            f"第 1 章前两段即出现 {p_cjk} 字纯旁白长段，黄金前 300 字入局门槛偏高；建议直接砸出当下困局或冲突动作。",
                        )
                    )
            open_chunks: list[str] = []
            open_lens: list[int] = []
            open_cjk = 0
            open_has_dialogue = False
            for _, _, p_cjk, has_dialogue, _, _, para, _ in para_records:
                open_chunks.append(para)
                open_lens.append(p_cjk)
                open_cjk += p_cjk
                if has_dialogue:
                    open_has_dialogue = True
                if open_cjk >= 300:
                    break
            open_text = "\n".join(open_chunks)
            open_median = statistics.median(open_lens) if open_lens else 0.0
            has_punchy_lines = len(open_lens) >= 3 and open_median <= 48.0
            has_tension_cue = bool(OPENING_TENSION_RE.search(open_text))
            if open_cjk >= 260 and (not open_has_dialogue) and (not has_punchy_lines) and (not has_tension_cue):
                advisories.append(
                    Advisory(
                        "opening_300_exposition_wall",
                        para_records[0][1],
                        f"第 1 章前 {open_cjk} 字为平铺长说明（中位段长 {open_median:.0f} 字，无对白且无明显冲突/危机动作）",
                        "黄金三章首章前 300 字偏平，请核对是否及时立住困局、金手指线索或当下冲突（无需硬塞感叹号）。",
                    )
                )
        early_cast = estimate_distinct_early_cast(body_lines, known_names)
        early_cast_count = len(early_cast)
        if early_cast_count >= 8:
            sample_names = "、".join(sorted(early_cast)[:8])
            advisories.append(
                Advisory(
                    "golden3_cast_overload",
                    1,
                    f"单章密集出现 {early_cast_count} 个疑似人物名（{sample_names}…）",
                    "黄金三章防「人名轰炸」：开篇请聚焦核心 2–4 人，龙套改用社会称呼，新出场重要人物必带三要素身份标签。",
                )
            )

    # P. Optional target word count check (opt-in via --target-words)
    if target_words > 0:
        min_w = int(target_words * (1.0 - tolerance))
        max_w = int(target_words * (1.0 + tolerance))
        if total_cjk < min_w:
            advisories.append(
                Advisory(
                    "word_count_under_target",
                    1,
                    f"当前净汉字 {total_cjk} < 参考下限 {min_w}（目标 {target_words}）",
                    "低于预设单章参考区间；如情节节点已干脆收束可酌情保留，切忌注水凑字。",
                )
            )
        elif total_cjk > max_w:
            advisories.append(
                Advisory(
                    "word_count_over_target",
                    1,
                    f"当前净汉字 {total_cjk} > 参考上限 {max_w}（目标 {target_words}）",
                    "高于预设单章参考区间；可检查是否有过场冗余或在自然悬念节点处拆分章节。",
                )
            )

    metrics: dict[str, Any] = {
        "platform": platform,
        "platform_ref_words": profile["ref_words"],
        "chapter_title": chapter_title,
        "cjk_chars": total_cjk,
        "non_ws_chars": non_ws_chars,
        "paragraphs": len(para_lengths),
        "mean_para_cjk": mean_para,
        "median_para_cjk": median_para,
        "p90_para_cjk": p90_para,
        "heavy_para_ratio_gt110": heavy_ratio,
        "dialogue_ratio": dialogue_ratio,
        "dash_count": dash_total,
        "dash_per_1k": round(dash_per_1k, 2),
        "narration_wall_streaks": wall_streaks,
        "long_speech_monologues": long_speeches,
        "golden3_checked": golden3,
        "early_cast_detected": early_cast_count,
        "known_names_loaded": len(known_names),
        "advisories": len(advisories),
    }
    return advisories, metrics


def discover_chapter_files(directory: Path) -> list[Path]:
    excluded = {
        "00_书名简介与世界观卡",
        "01_人物卡与冲突网",
        "02_时间线与状态表",
        "03_伏笔与阶段复盘本",
        "readme",
        "license",
    }
    files: list[Path] = []
    for p in sorted(directory.glob("*.md"), key=natural_sort_key):
        sl = p.stem.lower()
        if sl in excluded or sl.startswith(("00_", "01_", "02_", "03_")):
            continue
        files.append(p)
    return files


def check_dir_sequence(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seq_advisories: list[dict[str, Any]] = []
    prev_num: int | None = None
    seen_nums: set[int] = set()

    for item in results:
        fp = Path(item["file"])
        title = item["metrics"].get("chapter_title", "")
        fname_num = extract_chapter_number(fp.stem)
        title_num = extract_chapter_number(title) if title else None

        if fname_num is not None and title_num is not None and fname_num != title_num:
            seq_advisories.append(
                asdict(
                    Advisory(
                        "chapter_numbering_mismatch",
                        1,
                        f"{fp.name} 文件序号为第 {fname_num} 章，但正文标题为「{title}」（第 {title_num} 章）",
                        "番茄防低级失误：章节标题序号必须与文件名及正文顺序严格对应。",
                    )
                )
            )

        effective_num = title_num if title_num is not None else fname_num
        if effective_num is not None:
            if effective_num in seen_nums:
                seq_advisories.append(
                    asdict(
                        Advisory(
                            "chapter_numbering_gap",
                            1,
                            f"{fp.name} 章节号第 {effective_num} 章重复出现",
                            "检测到重复章节序号，请核查目录排序与章名编号。",
                        )
                    )
                )
            elif prev_num is not None and effective_num != prev_num + 1:
                seq_advisories.append(
                    asdict(
                        Advisory(
                            "chapter_numbering_gap",
                            1,
                            f"{fp.name} 章节号从第 {prev_num} 章跳至第 {effective_num} 章",
                            "章节编号不连续，发稿前请核查是否漏章或写错序号。",
                        )
                    )
                )
            seen_nums.add(effective_num)
            prev_num = effective_num
    return seq_advisories


def main() -> int:
    parser = argparse.ArgumentParser(
        description="商业连载长篇网文与番茄 2026-11 投稿前必查体检镜子（纯 [ADVISORY]，恒返回 0）。"
    )
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--file", type=Path, help="单个章节 Markdown 文件")
    target.add_argument("--dir", type=Path, help="正文章节目录（批量体检 + 黄金三章 + 章号连贯性核查）")
    parser.add_argument(
        "--platform",
        choices=tuple(PLATFORM_PROFILES.keys()),
        default="fanqie",
        help="目标连载平台（默认 fanqie）",
    )
    parser.add_argument(
        "--golden3",
        action="store_true",
        help="显式启用黄金三章专项检查（--dir 模式自动对前 3 章启用）",
    )
    parser.add_argument("--target-words", type=int, default=0, help="可选单章参考净汉字数（0 表示不检区间）")
    parser.add_argument("--tolerance", type=float, default=0.20, help="单章字数允许偏差比例（默认 0.20）")
    parser.add_argument("--char-card", type=Path, default=None, help="可选：01_人物卡与冲突网.md 路径，自动提取人名做漂移体检")
    parser.add_argument("--names", default="", help="可选：逗号分隔的已知人物名（如 '林枫,苏婉'）")
    parser.add_argument("--json", action="store_true", help="输出 JSON 格式")
    args = parser.parse_args()

    if args.target_words < 0:
        parser.error("--target-words 不能为负数。")
    if not 0.0 <= args.tolerance <= 1.0:
        parser.error("--tolerance 必须在 0 到 1 之间。")

    known_names = parse_names_arg(args.names)
    if args.char_card:
        card_path = args.char_card.expanduser().resolve()
        if not card_path.is_file():
            print(f"ERROR: Character card file not found: {card_path}", file=sys.stderr)
            return 2
        known_names |= parse_char_card(card_path)

    targets: list[tuple[Path, bool, int | None]] = []
    if args.file:
        p = args.file.expanduser().resolve()
        if not p.is_file():
            print(f"ERROR: File not found: {p}", file=sys.stderr)
            return 2
        ch_num = extract_chapter_number(p.stem)
        auto_g3 = args.golden3 or (ch_num in (1, 2, 3))
        targets.append((p, auto_g3, ch_num))
    else:
        d = args.dir.expanduser().resolve()
        if not d.is_dir():
            print(f"ERROR: Directory not found: {d}", file=sys.stderr)
            return 2
        files = discover_chapter_files(d)
        if not files:
            print(f"ERROR: No chapter Markdown files found in: {d}", file=sys.stderr)
            return 2
        for idx, fp in enumerate(files, start=1):
            ch_num = extract_chapter_number(fp.stem) or idx
            is_g3 = args.golden3 or (idx <= 3) or (ch_num in (1, 2, 3))
            targets.append((fp, is_g3, ch_num))

    results: list[dict[str, Any]] = []
    total_cjk_all = 0
    for fp, is_g3, ch_hint in targets:
        advs, metrics = analyze_file(
            fp,
            platform=args.platform,
            golden3=is_g3,
            chapter_index_hint=ch_hint,
            target_words=args.target_words,
            tolerance=args.tolerance,
            known_names=known_names,
        )
        total_cjk_all += int(metrics["cjk_chars"])
        results.append(
            {
                "file": str(fp),
                "metrics": metrics,
                "advisories": [asdict(a) for a in advs],
            }
        )

    sequence_advisories = check_dir_sequence(results) if args.dir else []

    if args.json:
        payload = {
            "notice": NOTICE_TEXT,
            "platform": args.platform,
            "files_scanned": len(results),
            "total_cjk_chars": total_cjk_all,
            "known_names": sorted(known_names),
            "sequence_advisories": sequence_advisories,
            "results": results,
        }
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(NOTICE_TEXT)
        if len(results) > 1:
            print(f"scanned={len(results)} total_cjk_chars={total_cjk_all} known_names={len(known_names)}")
        for sadv in sequence_advisories:
            print(f"  [ADVISORY] sequence ({sadv['code']}): 「{sadv['excerpt']}」 -> {sadv['suggestion']}")
        for item in results:
            m = item["metrics"]
            print(f"\nfile={item['file']}")
            print(
                "metrics "
                f"platform={m['platform']} cjk={m['cjk_chars']} paras={m['paragraphs']} "
                f"median_para={m['median_para_cjk']} p90={m['p90_para_cjk']} heavy>110={m['heavy_para_ratio_gt110']*100:.1f}% "
                f"dialogue={m['dialogue_ratio']*100:.1f}% dashes={m['dash_count']}({m['dash_per_1k']}/k) "
                f"walls={m['narration_wall_streaks']} golden3={m['golden3_checked']} advisories={m['advisories']}"
            )
            for adv in item["advisories"]:
                print(
                    f"  [ADVISORY] line {adv['line']} ({adv['code']}): "
                    f"「{adv['excerpt']}」 -> {adv['suggestion']}"
                )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
