#!/usr/bin/env python3
"""Contextual prose craft, cadence, typography, and Fanqie pre-submission advisory linter (Chinese & English)."""

from __future__ import annotations

import argparse
import sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

import json
import re
import statistics
from dataclasses import asdict, dataclass
from pathlib import Path


CJK_RE = re.compile(r"[\u4e00-\u9fff]")
EN_WORD_RE = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?")
BULLET_LINE_RE = re.compile(r"^\s*(?:[-*•]|\d+\.)\s+.+$")
SUBHEADING_RE = re.compile(r"^\s*#{2,6}\s+.+$")
SCENE_BREAK_RE = re.compile(r"^\s*(?:\*\s*\*\s*\*|-{3,}|⸻|✦\s*✦\s*✦)\s*$")
SENTENCE_SPLIT_ZH_RE = re.compile(r"[。！？!?…；;]+")
SENTENCE_SPLIT_EN_RE = re.compile(r"[.!?]+(?:\s+|$)")
EXCLUDED_STEMS = {"写作状态", "00_文风与声口卡", "readme", "license"}

# Spoken dialogue quotes vs inline scare quotes in Chinese prose
SPEECH_VERB_PREFIX_ZH = (
    r"(?:说|道|喊|叫|骂|问|答|吼|嚷|喃|叹|笑|冷笑|轻声|低声|大声|喝|斥|唤|念|唱|回|接|补|嘀咕|嘟囔|开口|张口|插嘴|吐出|丢下|撂下)"
    r"(?:了|着|过|出|完)?(?:一声|一句|两句|半句|道)?\s*"
)
SPOKEN_QUOTE_ZH_RE = re.compile(
    rf"(?P<prefix>^|[：:，,]\s*|{SPEECH_VERB_PREFIX_ZH})(?P<quote1>“[^”]*”|「[^」]*」|『[^』]*』)"
    r"|(?P<quote2>“[^”]{6,}”|「[^」]{6,}」|『[^』]{6,}』"
    r"|“[^”]*[。！？!?…，,、～—~][^”]*”|「[^」]*[。！？!?…，,、～—~][^」]*」|『[^』]*[。！？!?…，,、～—~][^』]*』)"
)
SPOKEN_QUOTE_EN_RE = re.compile(r'"[^"\n]*"|“[^”\n]*”')
SCARE_QUOTE_ZH_RE = re.compile(r"(?<![：:])[“「]([^”」\s，。！？；：、]{1,5})[”」]")
BARE_DIALOGUE_ZH_RE = re.compile(r"^(?:“[^”]+”|「[^」]+」|『[^』]+』)$")
BARE_DIALOGUE_EN_RE = re.compile(r'^(?:"[^"]+"|“[^”]+”)$')

# Clean personal-pronoun detector (excludes 其他/他人/吉他/他乡/无他/利他/排他 etc.)
PRONOUN_ZH_RE = re.compile(r"(?<![其吉他无利排])[他她](?:们|的)?(?![人乡国日处])")

# Exemptions & typography / Fanqie 2026-11 precheck patterns
DIALOGUE_STACK_EXEMPT_RE = re.compile(
    r"短信|微信|聊天|弹幕|评论|留言|帖子|群聊|电话那头|【弹幕】|“\d+楼|围观|人群|议论|众人纷纷|齐声"
)
SYSTEM_PANEL_LINE_RE = re.compile(r"^\s*(?:【.+】|\[.+\])|^\s*[^：“”「」\n]{1,10}[：:]\s*\S+")
SYSTEM_PANEL_CUE_RE = re.compile(r"系统|面板|属性|任务|清单|提示|公告|【")
KEY_VALUE_LINE_RE = re.compile(r"^[^：“”「」\n]{1,10}[：:]\s*\S+")
URL_OR_CODE_RE = re.compile(r"https?://\S+|www\.\S+|[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+")
ASCII_PUNCT_NEAR_CJK_RE = re.compile(
    r"(?:[\u4e00-\u9fff][,?!;:]|[,?!;:][\u4e00-\u9fff]|[\u4e00-\u9fff]\.(?!\d)|(?<!\d)\.[\u4e00-\u9fff])"
)
DECORATIVE_SYMBOL_RE = re.compile(r"[△★☆♥♡♛♚√✔✕✖●○◆◇■□▲▼►◄※✦✧]")
ERRATIC_CJK_SPACE_RE = re.compile(r"[\u4e00-\u9fff][ \t]+[\u4e00-\u9fff]")
VALID_CHAPTER_END_ZH_RE = re.compile(r"[。！？!?…”」』’\"》）)）\]]\s*$")
VALID_CHAPTER_END_EN_RE = re.compile(r"[.!?\"'”’)\]]\s*$")
RIGID_CONNECTOR_RE = re.compile(
    r"不是[^，。！？；\n]{1,28}[，,]?\s*(?:而是|是)|(?<![不倒总算像])是[^，。！？；\n]{2,18}[，,]\s*是[^，。！？；\n]{2,18}"
)
CHRONICLE_OPENER_RE = re.compile(r"^(?:接着|然后|后来|最后)[，,\s]?")
OPENING_WEATHER_CLICHE_RE = re.compile(
    r"清晨的阳光透过|阳光洒在|暖阳洒在|微风拂过|鸟儿叽叽喳喳|从睡梦中醒来"
)
ENDING_PREACHING_RE = re.compile(
    r"强者之路注定|弱肉强食的世界|命运的磨砺|力量才是唯一的真理|成长意味着必须舍弃|命运的齿轮"
)
SUBJECTLESS_RANG_RE = re.compile(r"(?:望着|看着|听着|想到|见到)[^。！？；\n]{2,35}让")
BLOATED_MODIFIER_RE = re.compile(
    r"(?:一个|一位|那个|那位|一名|那张|那件|那只|这名|这个|穿着|戴着|披着|拎着|提着|握着|拿着|挽着|背着)[^，。！？；：“”「」\n]{20,}的[\u4e00-\u9fff]{1,6}"
    r"|[^，。！？；：“”「」\n]{4,}、[^，。！？；：“”「」\n]{4,}、[^，。！？；：“”「」\n]{3,}的[\u4e00-\u9fff]{1,6}"
    r"|(?:穿着|戴着|披着|拎着|提着|握着|拿着|挽着|背着|留着|蓄着)[^，。！？；：“”「」\n]{2,16}(?:[，、](?:穿着|戴着|披着|拎着|提着|握着|拿着|挽着|背着|留着|蓄着|满脸|一身|浑身)[^，。！？；：“”「」\n]{2,16}){1,3}的[\u4e00-\u9fff]{1,6}"
)
ROLE_ENTITY_RE = re.compile(r"对方|黑衣人|来人|男子|女子|那人|少年|老者|掌柜|管家|侍卫|警官|队长")

# Common Chinese words starting with frequent surnames (prevents false positives in typo-drift scan)
COMMON_SURNAME_WORDS: set[str] = {
    "林子", "林间", "林中", "林荫", "林木", "林业", "林地", "林立",
    "苏醒", "苏联", "苏州", "陈旧", "陈列", "陈设", "陈年", "陈皮", "陈词",
    "周遭", "周围", "周身", "周期", "周知", "周末", "周年", "周全", "周密", "周折",
    "高大", "高度", "高声", "高兴", "高级", "高原", "高空", "高山", "高处", "高傲", "高冷",
    "白昼", "白天", "白色", "白衣", "白雾", "白雪", "白纸", "白眼", "白费", "白忙",
    "明白", "明亮", "明天", "明日", "明显", "明确", "明月", "明晃",
    "张开", "张望", "张嘴", "张口", "张贴", "张扬", "张罗", "张灯",
    "王爷", "王子", "王朝", "王国", "王妃", "王座", "王位", "王宫",
    "地方", "地面", "地图", "地下", "地点", "地位", "地区", "地带", "地步",
    "方才", "方向", "方式", "方法", "方便", "方面", "方案", "方位",
    "时间", "时候", "时刻", "时代", "时辰", "时分", "时机",
    "石阶", "石头", "石板", "石壁", "石柱", "石门", "石桌",
    "金色", "金光", "金属", "金钱", "金银", "金针",
    "陆地", "陆续", "陆军", "沈阳", "沈默", "顾虑", "顾及", "顾忌", "顾盼", "顾客", "顾问",
    "谢意", "谢谢", "谢罪", "谢绝", "谢幕", "萧瑟", "萧条", "萧索",
    "温热", "温暖", "温柔", "温和", "温度", "温水", "温顺", "温润",
    "安稳", "安静", "安全", "安排", "安慰", "安心", "安顿", "安宁",
    "程碑", "程度", "程序", "程途", "叶脉", "叶片", "叶子", "叶落",
    "宋代", "宋朝", "唐朝", "唐代", "汉朝", "汉代", "秦朝", "秦代",
    "寒冷", "寒风", "寒意", "寒气", "寒光", "寒冬", "寒霜", "寒鸦",
    "水面", "水分", "水汽", "水声", "水波", "水流", "水晶", "水井",
    "马上", "马车", "马蹄", "马路", "马夫", "马匹", "马甲",
    "风声", "风云", "风景", "风格", "风险", "风向", "风沙", "风雪",
    "花瓣", "花园", "花香", "花费", "花纹", "花哨", "花生",
    "江南", "江面", "江水", "江边", "江湖", "江山",
    "云层", "云雾", "云端", "云朵", "云海",
    "柳树", "柳枝", "柳叶", "杨柳", "杨树", "梅花", "桃花", "李子",
    "许可", "许多", "许久", "许诺", "许愿",
    "任何", "任务", "任意", "任职", "任凭", "任性",
    "何况", "何必", "何时", "何处", "何等", "何尝",
    "竟然", "居然", "突然", "忽然", "当然", "虽然", "既然", "果然",
}
NAME_CONTEXT_AFTER_RE = re.compile(
    r"^[，。！？；：、\s]|^(?:说|道|笑|问|看|望|盯|皱|愣|叹|抬|低|走|站|坐|转|冷|轻|摇|点|拍|伸|握|抓|推|拉|冲|退|停|顿|咬|眯|抿|沉|嗯|的|一|没|不|却|也|正|刚|又|把|被|给|向|对|和|与|跟|才|便|就|忽|猛|缓|微|静)"
)
NAME_CONTEXT_BEFORE_RE = re.compile(r"(?:^|[，。！？；：“「『\s向对和与跟被把给让见看听找叫喊问离随替帮拦])$")

# Narration-level Chinese template patterns (checked outside spoken dialogue)
FORBIDDEN_PATTERNS_ZH: list[tuple[str, re.Pattern[str], str]] = [
    (
        "ai_contrast_rather_than",
        re.compile(r"与其说[^，。！？；\n]{1,30}[，,]?\s*不如说"),
        "旁白思辨腔「与其说……不如说……」，建议改为人物直观感受或动作细节。",
    ),
    (
        "ai_not_only_but_also",
        re.compile(r"这?不仅仅(?:是(?:一场|一次|一个)?|只是|在于)[^，。！？；\n]{1,30}[，,]?\s*更(?:是(?:一场|一次|一个)?|在于)"),
        "拔高汇报腔「这不仅仅是……更是……」，建议删除旁白拔高，用代价或后果体现分量。",
    ),
    (
        "ai_era_opening",
        re.compile(r"在(?:这个|那片|这座)[^，。！？\n]{2,20}的(?:时代|世界|大陆|社会|年代)里"),
        "纪录片解说腔「在这个……的时代/世界里」，建议直接从器物、天气或手头事务切入。",
    ),
    (
        "ai_named_metaphor",
        re.compile(r"名为[「“\"']?[^」”\"'，。！？\n]{1,8}[」”\"']?的(?:种子|火焰|毒蛇|情绪|野心|恐惧|嫉妒|枷锁|深渊)"),
        "翻译腔隐喻「名为XX的种子/火焰/情绪」，建议改为具体生理反应或行为变化。",
    ),
    (
        "ai_pie_chart_expression",
        re.compile(r"三分[^，。！？\n]{1,8}[，、\s]*三分[^，。！？\n]{1,8}[，、\s]*(?:四分|还有)"),
        "扇形统计图式神态「三分……三分……四分……」，建议只保留一个最准确的动作细节。",
    ),
    (
        "ai_wheel_of_fate",
        re.compile(r"命运的齿轮(?:开始|悄然|在这一刻)?转动"),
        "总结陈词「命运的齿轮开始转动」，建议删去，让章末停在具体动作或未完局面上。",
    ),
    (
        "ai_indefinite_calque",
        re.compile(
            r"(?:一种|一股)(?:难以言喻|莫名|无形|说不出|奇异|异样|前所未有)的[^，。！？\n]{1,8}"
            r"|带着一种[^，。！？\n]{1,12}的(?:语气|神情|目光|姿态|口吻)"
        ),
        "英文不定冠词翻译腔「一种莫名的……/带着一种……的语气」，建议删去虚词直接白描。",
    ),
    (
        "ai_explanatory_tail",
        re.compile(r"[，,]\s*(?:仿佛在(?:证明|昭示|诉说|宣告|掩饰)|这(?:无疑)?意味着|显然已经说明)"),
        "句尾解释性尾巴，建议动作落定即收句号，把余味留给读者。",
    ),
]

# High-frequency Chinese physical/atmospheric clichés (narration only)
CLICHE_PATTERNS_ZH: list[tuple[str, re.Pattern[str], str]] = [
    (
        "cliche_smirk_arc",
        re.compile(r"嘴角(?:勾起|扬起|扯出)(?:一抹|一丝)?[^，。！？\n]{0,8}弧度"),
        "高频神态套话「嘴角勾起弧度」，建议换为贴合人物身份与当下情境的具体反应。",
    ),
    (
        "cliche_eye_flash",
        re.compile(r"眼(?:底|中|眸中|里)(?:闪过|掠过|划过)(?:一丝|一抹)(?:不易察觉的)?"),
        "高频眼神套话「眼底闪过一丝……」，限知视角下建议改为可见的停顿或视线转移。",
    ),
    (
        "cliche_knuckles_white",
        re.compile(r"(?:骨节|指节)(?:捏得|攥得|有些)?发白|指甲(?:深深)?(?:嵌进|掐进|刺入)(?:掌心|肉里)"),
        "通用生理套话「骨节发白/指甲嵌进肉里」，建议结合角色职业与随身物件重塑动作。",
    ),
    (
        "cliche_air_froze",
        re.compile(r"空气(?:仿佛|似乎)?(?:在这一刻)?(?:凝固|冻结)了|死一般的寂静"),
        "氛围概括套话「空气凝固/死一般的寂静」，建议写具体环境声响的变化或旁人动作停滞。",
    ),
    (
        "cliche_pupil_earthquake",
        re.compile(r"瞳孔(?:猛地|骤然|剧烈)?(?:一缩|地震|收缩)"),
        "高频套话「瞳孔一缩/地震」，建议改为失手、退步或呼吸微滞等真实应激反应。",
    ),
    (
        "cliche_in_some_sense",
        re.compile(r"某种意义上(?:来说|而言)?|从某种程度上"),
        "论文解释词「某种意义上/某种程度上」，旁白中建议直接删去。",
    ),
]

ECHO_WORDS_ZH: tuple[str, ...] = (
    "微微", "缓缓", "轻轻", "冷冷", "静静", "死死", "淡淡", "默默",
    "指尖", "仿佛", "似乎", "不由得", "下意识", "莫名", "叹了口气", "顿了顿",
)

# English fiction LLM tells & craft patterns (narration only)
PATTERNS_EN: list[tuple[str, re.Pattern[str], str]] = [
    (
        "en_ai_not_but",
        re.compile(r"\bit was(?:n't| not) [^.!?;,\n]{2,40},\s*(?:it was|but rather)\b", re.I),
        "Binary LLM rhetorical contrast ('it was not X, it was Y'); state the concrete action or image directly.",
    ),
    (
        "en_ai_testament",
        re.compile(r"\ba testament to\b|\bpalpable tension\b|\bunspoken agreement\b", re.I),
        "High-frequency LLM abstract cliché; ground the moment in specific sensory or behavioral detail.",
    ),
    (
        "en_cliche_breath_held",
        re.compile(r"\blet out a breath [a-z]+ didn't know [a-z]+ was holding\b|\ba shiver ran down [a-z]+ spine\b", re.I),
        "Overused physical cliché; replace with a character-specific physical reaction.",
    ),
    (
        "en_filter_cluster",
        re.compile(r"\b(?:couldn't help but|could not help but|found (?:himself|herself|themselves) \w+ing)\b", re.I),
        "Narrative distance filter ('couldn't help but / found himself -ing'); render the action or thought directly.",
    ),
]

NON_ADVERB_LY: set[str] = {
    "only", "early", "family", "belly", "holy", "likely", "unlikely", "lonely", "lovely",
    "friendly", "ugly", "daily", "weekly", "monthly", "yearly", "hourly", "nightly",
    "reply", "supply", "apply", "rely", "comply", "imply", "multiply", "fly", "ply", "sly",
    "silly", "chilly", "hilly", "jolly", "rally", "tally", "ally", "bully", "gully",
    "folly", "holly", "molly", "polly", "lily", "emily", "july", "italy",
    "elderly", "orderly", "manly", "womanly", "motherly", "fatherly", "brotherly", "sisterly",
    "scholarly", "costly", "ghostly", "ghastly", "beastly", "earthly", "heavenly", "worldly",
    "timely", "untimely", "homely", "comely", "lively", "deadly", "kindly", "assembly", "anomaly",
}


@dataclass
class LintIssue:
    level: str  # always "advisory"
    code: str
    line: int
    excerpt: str
    suggestion: str


def natural_sort_key(text: str) -> list[int | str]:
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", text)]


def detect_language(text: str, requested: str = "auto") -> str:
    if requested in ("zh", "en"):
        return requested
    cjk = len(CJK_RE.findall(text))
    en_words = len(EN_WORD_RE.findall(text))
    if cjk == 0 and en_words > 0:
        return "en"
    if en_words > cjk * 2 and en_words >= 30:
        return "en"
    return "zh"


def extract_spoken_zh(para: str) -> list[str]:
    return [m.group("quote1") or m.group("quote2") for m in SPOKEN_QUOTE_ZH_RE.finditer(para)]


def strip_spoken_zh(para: str) -> str:
    """Remove spoken dialogue spans while keeping narration verbs and inline scare quotes."""
    if BARE_DIALOGUE_ZH_RE.match(para):
        return ""
    return SPOKEN_QUOTE_ZH_RE.sub(lambda m: (m.group("prefix") or "") + " ", para)


def strip_spoken_en(para: str) -> str:
    if BARE_DIALOGUE_EN_RE.match(para):
        return ""
    return SPOKEN_QUOTE_EN_RE.sub(" ", para)


def parse_known_names(raw_names: str, char_card: Path | None) -> list[str]:
    names: set[str] = set()
    skip_headers = {"角色名", "姓名", "人物", "角色", "名字", "名称", "称谓", "身份", "阵营", "备注", "说明"}
    if raw_names:
        for tok in re.split(r"[,，、;\s]+", raw_names.strip()):
            tok = tok.strip()
            if 2 <= len(tok) <= 3 and all("\u4e00" <= ch <= "\u9fff" for ch in tok) and tok not in skip_headers:
                names.add(tok)
    if char_card and char_card.is_file():
        text = char_card.read_text(encoding="utf-8-sig", errors="replace")
        for line in text.splitlines():
            s = line.strip()
            if not s:
                continue
            m_tbl = re.match(r"^\|\s*(?:\*\*)?([\u4e00-\u9fff]{2,3})(?:\*\*)?\s*\|", s)
            if m_tbl and m_tbl.group(1) not in skip_headers:
                names.add(m_tbl.group(1))
                continue
            m_field = re.match(r"^[-*]\s+(?:姓名|角色名|主角|名称)\s*[：:]\s*([\u4e00-\u9fff]{2,3})\b", s)
            if m_field and m_field.group(1) not in skip_headers:
                names.add(m_field.group(1))
                continue
            m_head = re.match(r"^#{2,4}\s+(?:CHAR-\d{3}\s+)?([\u4e00-\u9fff]{2,3})(?:[\s（(：:]|$)", s)
            if m_head and m_head.group(1) not in skip_headers:
                names.add(m_head.group(1))
    return sorted(names)


def check_uniform_blocks(
    para_units: list[tuple[int, int, bool]],
    issues: list[LintIssue],
    lang: str,
) -> int:
    """Flag runs of 5+ medium-sized narrative paragraphs with almost uniform length ('豆腐块')."""
    band_low, band_high, max_stdev = (65, 160, 22.0) if lang == "zh" else (50, 130, 18.0)
    unit_label = "汉字" if lang == "zh" else "words"
    streak: list[tuple[int, int]] = []
    flagged = 0

    def flush(run: list[tuple[int, int]]) -> None:
        nonlocal flagged
        if len(run) < 5:
            return
        sizes = [sz for _, sz in run]
        stdev = statistics.stdev(sizes) if len(sizes) >= 2 else 0.0
        if stdev <= max_stdev:
            flagged += 1
            start_line, end_line = run[0][0], run[-1][0]
            avg = round(statistics.mean(sizes), 1)
            msg = (
                f"连续 {len(run)} 段均为 {band_low}–{band_high} {unit_label}左右的等高段落（均长 {avg}，标准差 {stdev:.1f}），"
                "页面易显「豆腐块」沉闷感；建议穿插 1–2 行短动作段、单句气口或带动作锚点的快交锋。"
                if lang == "zh"
                else f"{len(run)} consecutive paragraphs have nearly uniform medium length (mean {avg} {unit_label}, stdev {stdev:.1f}); "
                "vary paragraph silhouettes with crisp 1-line beats or action-grounded dialogue."
            )
            issues.append(
                LintIssue("advisory", "uniform_paragraph_blocks", start_line, f"lines {start_line}-{end_line}", msg)
            )

    for line_no, size, is_bare_dialogue in para_units:
        if not is_bare_dialogue and band_low <= size <= band_high:
            streak.append((line_no, size))
        else:
            flush(streak)
            streak = []
    flush(streak)
    return flagged


def check_choppy_telegraph(
    para_records: list[tuple[int, int, bool]],
    issues: list[LintIssue],
    lang: str,
) -> int:
    """Detect reverse-AI-ness: mechanical runs of 12+ uniformly short non-dialogue paragraphs."""
    if lang != "zh":
        return 0
    streak: list[tuple[int, int]] = []
    flagged = 0

    def flush(run: list[tuple[int, int]]) -> None:
        nonlocal flagged
        if len(run) < 12:
            return
        sizes = [sz for _, sz in run]
        stdev = statistics.stdev(sizes) if len(sizes) >= 2 else 0.0
        if stdev <= 5.5:
            flagged += 1
            issues.append(
                LintIssue(
                    "advisory",
                    "choppy_telegraph_uniformity",
                    run[0][0],
                    f"lines {run[0][0]}-{run[-1][0]}",
                    f"连续 {len(run)} 段非对白短段挤在 12–38 汉字（标准差 {stdev:.1f}），疑似过度切段造成的「AI 电报排骨体」；建议合并同类镜头恢复自然长短反差。",
                )
            )

    for line_no, size, has_dialogue in para_records:
        if (not has_dialogue) and 12 <= size <= 38:
            streak.append((line_no, size))
        else:
            flush(streak)
            streak = []
    flush(streak)
    return flagged


def check_fanqie_zh_prechecks(
    body_lines: list[tuple[int, str]],
    narration_lines: list[tuple[int, str]],
    cjk_count: int,
    known_names: list[str],
    issues: list[LintIssue],
) -> None:
    """Unified Fanqie 2026-11 pre-submission anti-stiff-prose & typography checks."""
    if not body_lines:
        return

    # 1. bare_dialogue_stack (>=5 consecutive bare short spoken lines <=28 CJK, exempt SMS/danmaku/crowd)
    bare_run: list[tuple[int, int, str]] = []

    def flush_bare(run: list[tuple[int, int, str]]) -> None:
        if len(run) < 5:
            return
        first_idx = run[0][0]
        context_slice = [body_lines[j][1] for j in range(max(0, first_idx - 2), first_idx)]
        joined = "\n".join(context_slice + [text for _, _, text in run])
        if DIALOGUE_STACK_EXEMPT_RE.search(joined):
            return
        issues.append(
            LintIssue(
                "advisory",
                "bare_dialogue_stack",
                run[0][1],
                f"lines {run[0][1]}-{run[-1][1]}（连续 {len(run)} 句裸短对话）",
                "连续出现 ≥5 句纯引号裸短对话（无动作/神态/场景穿插），易触发番茄「短对话堆砌」观感；面对面快交锋建议最多连 2–3 句裸接，随后穿插动作或环境锚点（短信/弹幕/围观群议除外）。",
            )
        )

    for idx, (line_no, para) in enumerate(body_lines):
        if BARE_DIALOGUE_ZH_RE.match(para) and len(CJK_RE.findall(para)) <= 28:
            bare_run.append((idx, line_no, para))
        else:
            flush_bare(bare_run)
            bare_run = []
    flush_bare(bare_run)

    # 2. staircase_micro_paras (>=4 consecutive non-dialogue, non-panel paras each 1-10 CJK chars)
    stair_run: list[tuple[int, str]] = []

    def flush_stair(run: list[tuple[int, str]]) -> None:
        if len(run) < 4:
            return
        issues.append(
            LintIssue(
                "advisory",
                "staircase_micro_paras",
                run[0][0],
                " / ".join(text for _, text in run[:4]),
                f"连续 {len(run)} 段 1–10 字非对白极短段，疑似「阶梯式假排版」；建议合并成有呼吸感的完整短句或动作段。",
            )
        )

    for line_no, para in body_lines:
        cjk_len = len(CJK_RE.findall(para))
        has_quote = bool(extract_spoken_zh(para)) or bool(BARE_DIALOGUE_ZH_RE.match(para))
        is_panel = bool(SYSTEM_PANEL_LINE_RE.match(para))
        if (not has_quote) and (not is_panel) and 1 <= cjk_len <= 10:
            stair_run.append((line_no, para))
        else:
            flush_stair(stair_run)
            stair_run = []
    flush_stair(stair_run)

    # 3. dash_overuse
    total_dashes = 0
    for line_no, para in body_lines:
        cnt = para.count("——")
        total_dashes += cnt
        if cnt >= 3:
            issues.append(
                LintIssue(
                    "advisory",
                    "dash_overuse",
                    line_no,
                    para[:70],
                    f"单段出现 {cnt} 处破折号「——」，易显行文琐碎；建议改用逗号或句号自然断开。",
                )
            )
    dash_rate = total_dashes * 1000.0 / max(cjk_count, 1)
    if total_dashes >= 6 and dash_rate >= 2.5:
        issues.append(
            LintIssue(
                "advisory",
                "dash_overuse",
                1,
                f"全章共 {total_dashes} 处「——」（{dash_rate:.1f}/千字）",
                "全章破折号密度偏高，建议节制使用，能用句号/逗号停顿处不用破折号硬接。",
            )
        )

    # 4. punctuation_typography_hygiene
    for line_no, para in body_lines:
        if para.startswith("|") or SYSTEM_PANEL_LINE_RE.match(para):
            continue
        cleaned = URL_OR_CODE_RE.sub("", para)
        if ASCII_PUNCT_NEAR_CJK_RE.search(cleaned):
            m = ASCII_PUNCT_NEAR_CJK_RE.search(cleaned)
            issues.append(
                LintIssue(
                    "advisory",
                    "punctuation_typography_hygiene",
                    line_no,
                    para[:70],
                    f"中文句内混用英文标点（如「{m.group(0)}」），建议统一改为全角中文标点。",
                )
            )
        if DECORATIVE_SYMBOL_RE.search(cleaned):
            m = DECORATIVE_SYMBOL_RE.search(cleaned)
            issues.append(
                LintIssue(
                    "advisory",
                    "punctuation_typography_hygiene",
                    line_no,
                    para[:70],
                    f"正文含非常规装饰符号「{m.group(0)}」，投稿前建议清理。",
                )
            )
        if ERRATIC_CJK_SPACE_RE.search(cleaned):
            m = ERRATIC_CJK_SPACE_RE.search(cleaned)
            issues.append(
                LintIssue(
                    "advisory",
                    "punctuation_typography_hygiene",
                    line_no,
                    para[:70],
                    f"中文句中疑似夹杂异常空格（如「{m.group(0)}」），建议核查并清理。",
                )
            )

    # 5. broken_line_wrap (>=2 non-heading, non-panel paras ending in comma)
    comma_wrap_lines: list[tuple[int, str]] = []
    for line_no, para in body_lines:
        if SYSTEM_PANEL_LINE_RE.match(para) or para.startswith("|"):
            continue
        if para.endswith(("，", "、", ",")):
            comma_wrap_lines.append((line_no, para))
    if len(comma_wrap_lines) >= 2:
        issues.append(
            LintIssue(
                "advisory",
                "broken_line_wrap",
                comma_wrap_lines[0][0],
                f"共 {len(comma_wrap_lines)} 段以逗号结尾（首处第 {comma_wrap_lines[0][0]} 行：{comma_wrap_lines[0][1][-18:]}）",
                "检测到多处句中逗号处强行回车断行（「乱分行」），建议合并为完整自然段。",
            )
        )

    # 6. broken_chapter_cut (final body para not ending with sentence punctuation)
    last_line_no, last_para = body_lines[-1]
    if not VALID_CHAPTER_END_ZH_RE.search(last_para):
        issues.append(
            LintIssue(
                "advisory",
                "broken_chapter_cut",
                last_line_no,
                last_para[-45:],
                "章末最后一段未以完整句末标点（。！？…”」等）收束，疑似半句截断或「乱分章」，请核对。",
            )
        )

    # 7a. rigid_connector_variants (repeated >=2 times in narration across chapter)
    rigid_hits: list[tuple[int, str]] = []
    for line_no, narr in narration_lines:
        for m in RIGID_CONNECTOR_RE.finditer(narr):
            rigid_hits.append((line_no, m.group(0)))
    if len(rigid_hits) >= 2:
        sample = "；".join(h[1] for h in rigid_hits[:3])
        issues.append(
            LintIssue(
                "advisory",
                "rigid_connector_variants",
                rigid_hits[0][0],
                f"共 {len(rigid_hits)} 处（如：{sample}）",
                "旁白多次出现「不是……而是 / 不是……是 / 是……是」工整二元句式，易显文风呆板；建议删去否定/对称壳直接白描。",
            )
        )

    # 7b. parallel_short_sentences (>=3 consecutive non-dialogue sentences/paras sharing >=3-char opening prefix)
    sent_entries: list[tuple[int, str]] = []
    for line_no, narr in narration_lines:
        if SYSTEM_PANEL_LINE_RE.match(narr) or DIALOGUE_STACK_EXEMPT_RE.search(narr):
            continue
        for seg in SENTENCE_SPLIT_ZH_RE.split(narr):
            clean_seg = re.sub(r"^[\s，,、：:]+", "", seg).strip()
            cjk_only = "".join(CJK_RE.findall(clean_seg))
            if len(cjk_only) >= 5:
                sent_entries.append((line_no, cjk_only))
    run_start = 0
    while run_start + 2 < len(sent_entries):
        prefix = sent_entries[run_start][1][:3]
        run_end = run_start + 1
        while run_end < len(sent_entries) and sent_entries[run_end][1].startswith(prefix):
            run_end += 1
        if run_end - run_start >= 3:
            first_ln = sent_entries[run_start][0]
            issues.append(
                LintIssue(
                    "advisory",
                    "parallel_short_sentences",
                    first_ln,
                    f"连续 {run_end - run_start} 句均以「{prefix}…」起句",
                    "检测到连续 ≥3 句同构排比句式，易显 AI 句式过度工整；若非刻意铺陈口号或群议，建议错开句首结构。",
                )
            )
            run_start = run_end
        else:
            run_start += 1

    # 7c. chronicle_filler_openers (>=3 paras opening with 接着/然后/后来/最后)
    chronicle_hits = [
        (line_no, para[:25])
        for line_no, para in body_lines
        if CHRONICLE_OPENER_RE.match(para)
    ]
    if len(chronicle_hits) >= 3:
        issues.append(
            LintIssue(
                "advisory",
                "chronicle_filler_openers",
                chronicle_hits[0][0],
                f"共 {len(chronicle_hits)} 段以「接着/然后/后来/最后」起头",
                "高频出现流水账过渡词段首，建议删去报幕连接词，直接切入下一动作或场景变化。",
            )
        )

    # 8. structured_spec_list_dump (>=5 consecutive short key:value lines without system/panel cue)
    kv_run: list[tuple[int, int, str]] = []

    def flush_kv(run: list[tuple[int, int, str]]) -> None:
        if len(run) < 5:
            return
        first_idx = run[0][0]
        preceding = "\n".join(body_lines[j][1] for j in range(max(0, first_idx - 2), first_idx))
        if SYSTEM_PANEL_CUE_RE.search(preceding) or any("【" in t for _, _, t in run):
            return
        issues.append(
            LintIssue(
                "advisory",
                "structured_spec_list_dump",
                run[0][1],
                f"lines {run[0][1]}-{run[-1][1]}（连续 {len(run)} 行键：值罗列）",
                "正文中出现大段工整「键：值」参数/方案罗列（非系统面板），易有说明书感；建议融进人物动作、检验与对话中。",
            )
        )

    for idx, (line_no, para) in enumerate(body_lines):
        if KEY_VALUE_LINE_RE.match(para) and len(para) <= 60:
            kv_run.append((idx, line_no, para))
        else:
            flush_kv(kv_run)
            kv_run = []
    flush_kv(kv_run)

    # 9a. opening_weather_cliche (first 2 paras)
    for line_no, para in body_lines[:2]:
        m = OPENING_WEATHER_CLICHE_RE.search(para)
        if m:
            issues.append(
                LintIssue(
                    "advisory",
                    "opening_weather_cliche",
                    line_no,
                    para[:65],
                    f"章首命中常见天气/醒来模板「{m.group(0)}」，建议改用具体动作、器物、半句对白或当前麻烦直接切入。",
                )
            )
            break

    # 9b. ending_empty_preaching (last 4 paras narration)
    for line_no, narr in narration_lines[-4:]:
        m = ENDING_PREACHING_RE.search(narr)
        if m:
            issues.append(
                LintIssue(
                    "advisory",
                    "ending_empty_preaching",
                    line_no,
                    narr[:65],
                    f"章尾疑似脱离剧情的空泛哲理升华「{m.group(0)}」，建议删去说教，停在具体动作、悬念或余韵画面。",
                )
            )
            break

    # 10a. subjectless_run_on, overlong_comma_chain, bloated_modifier_chain & 10b. pronoun_confusion_local
    comma_chain_hits = 0
    modifier_chain_hits = 0
    for line_no, narr in narration_lines:
        for seg in SENTENCE_SPLIT_ZH_RE.split(narr):
            seg_cjk = len(CJK_RE.findall(seg))
            comma_cnt = seg.count("，") + seg.count(",")
            if seg_cjk > 45 and SUBJECTLESS_RANG_RE.search(seg):
                issues.append(
                    LintIssue(
                        "advisory",
                        "subjectless_run_on",
                        line_no,
                        seg.strip()[:65],
                        f"长句（{seg_cjk} 字）含「望着/看着/听着……让……」结构，易造成主语缺失或句式冗长，建议拆分为短句并补清主语。",
                    )
                )
            elif seg_cjk > 65:
                issues.append(
                    LintIssue(
                        "advisory",
                        "subjectless_run_on",
                        line_no,
                        seg.strip()[:65],
                        f"单句长达 {seg_cjk} 字无句末停顿，易造成阅读憋气或主语飘移；可按动作节点自然断句，或用精准成语/短语收束。",
                    )
                )
            elif seg_cjk >= 48 and comma_cnt >= 4 and comma_chain_hits < 3:
                comma_chain_hits += 1
                issues.append(
                    LintIssue(
                        "advisory",
                        "overlong_comma_chain",
                        line_no,
                        seg.strip()[:65],
                        f"单句旁白达 {seg_cjk} 字且连缀 {comma_cnt} 个逗号，读感偏细碎冗长；可按重心自然落句号，或改用凝练成语/短语表达（有意铺陈可保留）。",
                    )
                )

            if modifier_chain_hits < 3:
                m_mod = BLOATED_MODIFIER_RE.search(seg)
                if m_mod and len(CJK_RE.findall(m_mod.group(0))) >= 18:
                    modifier_chain_hits += 1
                    issues.append(
                        LintIssue(
                            "advisory",
                            "bloated_modifier_chain",
                            line_no,
                            m_mod.group(0)[:65],
                            "检测到欧化超长前置定语串（单名词前堆叠过多细碎修饰）；建议先落人物/物件再分句描写，或用精准成语一笔带过。",
                        )
                    )

        narr_cjk = len(CJK_RE.findall(narr))
        if 20 <= narr_cjk <= 120:
            pronouns = PRONOUN_ZH_RE.findall(narr)
            if len(pronouns) >= 4:
                distinct_entities: set[str] = set()
                for name in known_names:
                    if name in narr:
                        distinct_entities.add(name)
                for rm in ROLE_ENTITY_RE.finditer(narr):
                    distinct_entities.add(rm.group(0))
                if len(distinct_entities) >= 2:
                    issues.append(
                        LintIssue(
                            "advisory",
                            "pronoun_confusion_local",
                            line_no,
                            narr[:75],
                            f"短段（{narr_cjk} 字）内多名角色同场且出现 {len(pronouns)} 处「他/她」，易造成指代混乱；建议用姓名或身份标签锚定动作主体。",
                        )
                    )

    # 11. character_name_typo_drift (opt-in via --names / --char-card)
    if known_names:
        known_set = set(known_names)
        full_body = "\n".join(p for _, p in body_lines)
        known_counts = {n: full_body.count(n) for n in known_names}
        reported_drifts: set[tuple[str, str]] = set()
        for line_no, para in body_lines:
            for kname in known_names:
                klen = len(kname)
                surname = kname[0]
                for idx in range(len(para) - klen + 1):
                    if para[idx] != surname:
                        continue
                    cand = para[idx : idx + klen]
                    if cand == kname or cand in known_set or cand in COMMON_SURNAME_WORDS:
                        continue
                    if not all("\u4e00" <= ch <= "\u9fff" for ch in cand):
                        continue
                    diffs = sum(1 for a, b in zip(kname[1:], cand[1:]) if a != b)
                    if diffs != 1:
                        continue
                    before = para[idx - 1] if idx > 0 else ""
                    after = para[idx + klen :]
                    if not NAME_CONTEXT_BEFORE_RE.search(before):
                        continue
                    if after and not NAME_CONTEXT_AFTER_RE.search(after):
                        continue
                    cand_cnt = full_body.count(cand)
                    if known_counts[kname] > 0 and cand_cnt > max(3, known_counts[kname]):
                        continue
                    pair = (kname, cand)
                    if pair not in reported_drifts:
                        reported_drifts.add(pair)
                        issues.append(
                            LintIssue(
                                "advisory",
                                "character_name_typo_drift",
                                line_no,
                                f"疑似「{cand}」（对照角色名「{kname}」）— {para[max(0, idx - 8):idx + klen + 12]}",
                                f"检测到与已知角色名「{kname}」同姓且仅一字之差的「{cand}」，请核对是否为人名笔误（如林枫→林风）。",
                            )
                        )


def analyze_file(
    path: Path,
    target_words: int | None = None,
    tolerance: float = 0.15,
    lang: str = "auto",
    profile: str = "standard",
    known_names: list[str] | None = None,
) -> tuple[list[LintIssue], dict[str, int | float | str]]:
    text = path.read_text(encoding="utf-8-sig", errors="replace")
    resolved_lang = detect_language(text, lang)
    lines = text.splitlines()
    issues: list[LintIssue] = []

    body_lines: list[tuple[int, str]] = []
    for idx, raw_line in enumerate(lines, start=1):
        stripped = raw_line.strip()
        if not stripped:
            continue
        if not body_lines and stripped.startswith("# "):
            continue
        if SCENE_BREAK_RE.match(stripped):
            continue
        if SUBHEADING_RE.match(raw_line):
            issues.append(
                LintIssue(
                    "advisory",
                    "subheading_in_prose",
                    idx,
                    stripped[:50],
                    "检测到章节内 Markdown 小标题；请确认是否为刻意采用的分节体例。"
                    if resolved_lang == "zh"
                    else "Detected Markdown subheading inside chapter prose; verify whether intentional.",
                )
            )
            continue
        if BULLET_LINE_RE.match(raw_line):
            issues.append(
                LintIssue(
                    "advisory",
                    "bullet_point_in_prose",
                    idx,
                    stripped[:50],
                    "检测到列表项；请确认是否为角色阅读的文书、账目或其他有意排版。"
                    if resolved_lang == "zh"
                    else "Detected list bullet in prose; verify whether it represents an in-world document.",
                )
            )
        body_lines.append((idx, stripped))

    body_text = "\n".join(line for _, line in body_lines)
    cjk_count = len(CJK_RE.findall(body_text))
    en_word_count = len(EN_WORD_RE.findall(body_text))
    non_ws_count = len(re.sub(r"\s+", "", body_text))
    primary_count = cjk_count if resolved_lang == "zh" else en_word_count

    sentence_lengths: list[int] = []
    sentence_lines: list[int] = []
    para_units: list[tuple[int, int, bool]] = []
    para_dialogue_records: list[tuple[int, int, bool]] = []
    narration_lines: list[tuple[int, str]] = []
    long_paragraphs = 0
    bare_dialogue_paragraphs = 0
    scare_quotes: list[tuple[int, str]] = []
    narration_cjk_total = 0
    narration_pronouns = 0
    dialogue_cjk_total = 0
    dialogue_en_total = 0

    zh_long_thresh = {"standard": 220, "literary": 280, "fast": 160}[profile]
    en_long_thresh = {"standard": 175, "literary": 220, "fast": 150}[profile]

    for line_no, para in body_lines:
        if resolved_lang == "zh":
            para_size = len(CJK_RE.findall(para))
            is_bare = bool(BARE_DIALOGUE_ZH_RE.match(para))
            if is_bare:
                bare_dialogue_paragraphs += 1
            para_units.append((line_no, para_size, is_bare))

            narration = strip_spoken_zh(para)
            narration_lines.append((line_no, narration))
            narration_cjk = len(CJK_RE.findall(narration))
            para_dialogue_cjk = max(0, para_size - narration_cjk)
            dialogue_cjk_total += para_dialogue_cjk
            para_dialogue_records.append((line_no, para_size, para_dialogue_cjk > 0))

            if para_size > zh_long_thresh:
                long_paragraphs += 1
                issues.append(
                    LintIssue(
                        "advisory",
                        "paragraph_too_long",
                        line_no,
                        para[:45] + "...",
                        f"单段达 {para_size} 个汉字（{profile} 档参考上限 {zh_long_thresh}）；若非有意为之的抒情/论述长段，可在动作转换或气口处自然拆段。",
                    )
                )

            if profile == "fast":
                spoken_matches = extract_spoken_zh(para)
                max_span_cjk = max((len(CJK_RE.findall(sp)) for sp in spoken_matches), default=0)
                if max_span_cjk > 120 or para_dialogue_cjk > 135:
                    issues.append(
                        LintIssue(
                            "advisory",
                            "long_speech_monologue",
                            line_no,
                            para[:55] + "...",
                            f"fast 模式下单回合角色发言达 {para_dialogue_cjk} 字（最长单句 {max_span_cjk} 字），易显站桩演讲腔；可考虑拆成多轮交锋。",
                        )
                    )

            for seg in SENTENCE_SPLIT_ZH_RE.split(para):
                seg_cjk = len(CJK_RE.findall(seg))
                if seg_cjk > 0:
                    sentence_lengths.append(seg_cjk)
                    sentence_lines.append(line_no)

            narration_cjk_total += narration_cjk
            narration_pronouns += len(PRONOUN_ZH_RE.findall(narration))

            for sq in SCARE_QUOTE_ZH_RE.finditer(narration):
                scare_quotes.append((line_no, sq.group(1)))

            # Strictly run template and cliché checks on narration only (preserve character speech tics)
            for code, pattern, msg in FORBIDDEN_PATTERNS_ZH:
                for m in pattern.finditer(narration):
                    issues.append(
                        LintIssue("advisory", code, line_no, para[:90], f"旁白匹配「{m.group(0)}」— {msg}")
                    )

            for code, pattern, msg in CLICHE_PATTERNS_ZH:
                for m in pattern.finditer(narration):
                    issues.append(
                        LintIssue("advisory", code, line_no, para[:90], f"旁白匹配「{m.group(0)}」— {msg}")
                    )
        else:
            para_size = len(EN_WORD_RE.findall(para))
            is_bare = bool(BARE_DIALOGUE_EN_RE.match(para))
            if is_bare:
                bare_dialogue_paragraphs += 1
            para_units.append((line_no, para_size, is_bare))

            narration = strip_spoken_en(para)
            narration_lines.append((line_no, narration))
            narr_words = len(EN_WORD_RE.findall(narration))
            para_diag_words = max(0, para_size - narr_words)
            dialogue_en_total += para_diag_words
            para_dialogue_records.append((line_no, para_size, para_diag_words > 0))

            if para_size > en_long_thresh:
                long_paragraphs += 1
                issues.append(
                    LintIssue(
                        "advisory",
                        "paragraph_too_long",
                        line_no,
                        para[:60] + "...",
                        f"Paragraph has {para_size} words; unless intentionally sustained, consider breaking at an action beat.",
                    )
                )

            for seg in SENTENCE_SPLIT_EN_RE.split(para):
                seg_words = len(EN_WORD_RE.findall(seg))
                if seg_words > 0:
                    sentence_lengths.append(seg_words)
                    sentence_lines.append(line_no)

            for code, pattern, msg in PATTERNS_EN:
                for m in pattern.finditer(narration):
                    issues.append(
                        LintIssue("advisory", code, line_no, para[:90], f"Narration matched '{m.group(0)}' — {msg}")
                    )

    uniform_blocks = 0
    if profile != "literary":
        uniform_blocks = check_uniform_blocks(para_units, issues, resolved_lang)
    check_choppy_telegraph(para_dialogue_records, issues, resolved_lang)

    if resolved_lang == "zh":
        check_fanqie_zh_prechecks(body_lines, narration_lines, cjk_count, known_names or [], issues)
    elif body_lines:
        last_line_no, last_para = body_lines[-1]
        if not VALID_CHAPTER_END_EN_RE.search(last_para):
            issues.append(
                LintIssue(
                    "advisory",
                    "broken_chapter_cut",
                    last_line_no,
                    last_para[-50:],
                    "Final paragraph does not end with standard closing punctuation; verify chapter boundary.",
                )
            )

    para_sizes = [sz for _, sz, _ in para_units if sz > 0]
    median_para = round(statistics.median(para_sizes), 1) if para_sizes else 0.0
    if resolved_lang == "zh":
        dialogue_ratio = round(dialogue_cjk_total / cjk_count, 3) if cjk_count else 0.0
    else:
        dialogue_ratio = round(dialogue_en_total / en_word_count, 3) if en_word_count else 0.0

    if resolved_lang == "zh" and profile == "fast" and len(para_sizes) >= 8:
        heavy_ratio = sum(1 for sz in para_sizes if sz > 95) / len(para_sizes)
        if median_para > 72.0 or heavy_ratio > 0.25:
            issues.append(
                LintIssue(
                    "advisory",
                    "heavy_paragraph_distribution",
                    1,
                    f"中位段长 {median_para} 字，>95字重度段占 {heavy_ratio*100:.1f}%",
                    "fast 模式下整章段落分布偏重，可挑纯叙述长段在动作或气口处拆分，同时保留有意为之的长短反差。",
                )
            )
        wall_run: list[tuple[int, int]] = []
        for lno, psz, has_d in para_dialogue_records:
            if not has_d:
                wall_run.append((lno, psz))
            else:
                if len(wall_run) >= 5 and sum(s for _, s in wall_run) >= 280:
                    issues.append(
                        LintIssue(
                            "advisory",
                            "narration_wall_streak",
                            wall_run[0][0],
                            f"lines {wall_run[0][0]}-{wall_run[-1][0]}（共 {sum(s for _, s in wall_run)} 字）",
                            "fast 模式下局部出现较长连续纯叙述无对白闷段；若非刻意蓄势或独白，可切入对白交锋。",
                        )
                    )
                wall_run = []
        if len(wall_run) >= 5 and sum(s for _, s in wall_run) >= 280:
            issues.append(
                LintIssue(
                    "advisory",
                    "narration_wall_streak",
                    wall_run[0][0],
                    f"lines {wall_run[0][0]}-{wall_run[-1][0]}（共 {sum(s for _, s in wall_run)} 字）",
                    "fast 模式下局部出现较长连续纯叙述无对白闷段；若非刻意蓄势或独白，可切入对白交锋。",
                )
            )

    avg_sent = round(statistics.mean(sentence_lengths), 1) if sentence_lengths else 0.0
    stdev_sent = round(statistics.stdev(sentence_lengths), 1) if len(sentence_lengths) >= 2 else 0.0

    min_global_stdev = (
        (4.0 if profile == "literary" else 5.0)
        if resolved_lang == "zh"
        else (3.2 if profile == "literary" else 4.2)
    )
    if len(sentence_lengths) >= 12 and stdev_sent < min_global_stdev:
        issues.append(
            LintIssue(
                "advisory",
                "low_sentence_burstiness",
                1,
                f"句长标准差 {stdev_sent}（均长 {avg_sent}）"
                if resolved_lang == "zh"
                else f"Sentence length stdev {stdev_sent} (mean {avg_sent} words)",
                "全章句长起伏偏小，容易产生匀速朗读感；若非刻意追求舒缓平静语流，可在转折处穿插短句。"
                if resolved_lang == "zh"
                else "Low overall sentence-length variation; mix crisp short beats with longer flowing sentences.",
            )
        )
    elif profile != "literary" and len(sentence_lengths) >= 18:
        # Relaxed thresholds so crisp 冷硬白描 short-sentence style is never falsely punished
        win_size = 12
        win_thresh = 3.2 if resolved_lang == "zh" else 2.8
        min_mean = 18.0 if resolved_lang == "zh" else 14.0
        for idx in range(len(sentence_lengths) - win_size + 1):
            window = sentence_lengths[idx : idx + win_size]
            w_mean = statistics.mean(window)
            w_stdev = statistics.stdev(window)
            if w_mean >= min_mean and w_stdev < win_thresh:
                line_hint = sentence_lines[idx]
                issues.append(
                    LintIssue(
                        "advisory",
                        "local_monotonous_sentences",
                        line_hint,
                        f"第 {line_hint} 行附近连续 {win_size} 句均长 {w_mean:.1f}、标准差仅 {w_stdev:.1f}"
                        if resolved_lang == "zh"
                        else f"Near line {line_hint}: {win_size} consecutive sentences average {w_mean:.1f} words (stdev {w_stdev:.1f})",
                        "局部长句段落出现匀速平铺；建议打断复句链条或穿插短句调节呼吸。"
                        if resolved_lang == "zh"
                        else "Local stretch of uniform long sentences; vary rhythm to keep the prose lively.",
                    )
                )
                break

    if resolved_lang == "zh":
        # Lexical echo detector on NARRATION ONLY (preserve character speech tics)
        narration_body = "\n".join(narr for _, narr in narration_lines)
        if narration_cjk_total >= 400:
            echoed: list[str] = []
            for word in ECHO_WORDS_ZH:
                cnt = narration_body.count(word)
                rate = cnt * 1000.0 / max(narration_cjk_total, 1)
                if cnt >= 6 and rate >= 4.2:
                    echoed.append(f"{word}×{cnt}")
            if echoed:
                issues.append(
                    LintIssue(
                        "advisory",
                        "lexical_echo",
                        1,
                        "、".join(echoed[:8]),
                        "旁白中高频弱修饰词局部扎堆，易产生阅读腻味；建议删减冗余副词或换回贴合情境的自然表达（勿硬造生僻替代词）。",
                    )
                )

            pronoun_rate = narration_pronouns * 1000.0 / narration_cjk_total
            if pronoun_rate > 48.0:
                issues.append(
                    LintIssue(
                        "advisory",
                        "pronoun_density_high",
                        1,
                        f"旁白人称代词密度 {pronoun_rate:.1f}/千字（共 {narration_pronouns} 处）",
                        "单主体段落中「他/她」偏密，可利用中文承前省主语自然精简；多人同场交锋则优先保留姓名保清晰。",
                    )
                )

        scare_rate = len(scare_quotes) * 1000.0 / max(cjk_count, 1)
        if len(scare_quotes) >= 5 and scare_rate >= 2.2:
            samples = "、".join(f"“{w}”" for _, w in scare_quotes[:5])
            issues.append(
                LintIssue(
                    "advisory",
                    "scare_quote_clutter",
                    scare_quotes[0][0],
                    f"共 {len(scare_quotes)} 处短词引号（如 {samples}）",
                    "旁白中非对白强调引号偏多，易造成版面「引号麻子脸」；非专有黑话或强烈反讽建议直接去掉引号。",
                )
            )
    else:
        narration_en_body = "\n".join(narr for _, narr in narration_lines)
        narr_en_words = len(EN_WORD_RE.findall(narration_en_body))
        if narr_en_words >= 250:
            ly_words = re.findall(r"\b[a-z]{3,}ly\b", narration_en_body.lower())
            adverbs = [w for w in ly_words if w not in NON_ADVERB_LY]
            adv_rate = len(adverbs) * 1000.0 / narr_en_words
            if len(adverbs) >= 8 and adv_rate > 24.0:
                issues.append(
                    LintIssue(
                        "advisory",
                        "en_adverb_density_high",
                        1,
                        f"{len(adverbs)} '-ly' adverbs in narration ({adv_rate:.1f} per 1,000 words)",
                        "High '-ly' adverb density in narration; consider replacing weak verb + adverb pairs with stronger verbs.",
                    )
                )

    if target_words and target_words > 0:
        min_w = int(target_words * (1.0 - tolerance))
        max_w = int(target_words * (1.0 + tolerance))
        unit_name = "汉字数" if resolved_lang == "zh" else "word count"
        if primary_count < min_w:
            issues.append(
                LintIssue(
                    "advisory",
                    "word_count_under_target",
                    1,
                    f"当前{unit_name} {primary_count} < 目标下限 {min_w}（目标 {target_words}）",
                    "低于目标篇幅区间；若情节已充分落定可保留洗练篇幅，若展开不足可补充有效交互细节，勿靠废话注水。"
                    if resolved_lang == "zh"
                    else f"Current {unit_name} ({primary_count}) is below target floor ({min_w}); expand through scene action if needed, without padding.",
                )
            )
        elif primary_count > max_w:
            issues.append(
                LintIssue(
                    "advisory",
                    "word_count_over_target",
                    1,
                    f"当前{unit_name} {primary_count} > 目标上限 {max_w}（目标 {target_words}）",
                    "高于目标篇幅区间；请审视是否有重复铺垫或冗余解释可收紧。"
                    if resolved_lang == "zh"
                    else f"Current {unit_name} ({primary_count}) exceeds target ceiling ({max_w}); trim redundant beats or exposition if needed.",
                )
            )

    metrics: dict[str, int | float | str] = {
        "language": resolved_lang,
        "profile": profile,
        "cjk_chars": cjk_count,
        "en_words": en_word_count,
        "primary_units": primary_count,
        "non_whitespace_chars": non_ws_count,
        "paragraphs": len(body_lines),
        "median_para_len": median_para,
        "dialogue_ratio": dialogue_ratio,
        "bare_dialogue_paragraphs": bare_dialogue_paragraphs,
        "long_paragraphs": long_paragraphs,
        "uniform_block_streaks": uniform_blocks,
        "scare_quotes": len(scare_quotes),
        "sentences": len(sentence_lengths),
        "avg_sentence_len": avg_sent,
        "avg_sentence_cjk": avg_sent if resolved_lang == "zh" else 0.0,
        "sentence_burstiness_stdev": stdev_sent,
        "advisories": len(issues),
    }
    return issues, metrics


def discover_chapter_files(directory: Path) -> list[Path]:
    files = [
        p
        for p in sorted(directory.glob("*.md"), key=lambda x: natural_sort_key(x.name))
        if p.is_file()
        and p.stem.lower() not in EXCLUDED_STEMS
        and not p.stem.lower().startswith("00_")
    ]
    return files


def main() -> int:
    parser = argparse.ArgumentParser(
        description="扫描章节语感、分布节奏、排版卫生与番茄投稿自查项（纯 ADVISORY 体检镜子，不自动改稿）。"
    )
    target_group = parser.add_mutually_exclusive_group(required=True)
    target_group.add_argument("--file", help="Path to single chapter markdown file")
    target_group.add_argument("--dir", help="Path to directory of chapter markdown files for batch scan")
    parser.add_argument(
        "--target-words",
        type=int,
        default=0,
        help="Optional target count (CJK chars for Chinese, words for English)",
    )
    parser.add_argument(
        "--tolerance",
        type=float,
        default=0.15,
        help="Allowed count deviation ratio (default 0.15)",
    )
    parser.add_argument(
        "--lang",
        choices=("auto", "zh", "en"),
        default="auto",
        help="Prose language mode (default: auto)",
    )
    parser.add_argument(
        "--profile",
        choices=("standard", "fast", "literary"),
        default="standard",
        help="Pacing/craft profile: standard (default), fast (webnovel/light-novel), literary (slow/flowing)",
    )
    parser.add_argument(
        "--names",
        default="",
        help="Optional comma-separated known character names (e.g. '林枫,苏婉') for typo-drift check",
    )
    parser.add_argument(
        "--char-card",
        type=Path,
        default=None,
        help="Optional character ledger/card markdown file (e.g. 追踪/角色状态.md) for typo-drift check",
    )
    parser.add_argument(
        "--ignore",
        action="append",
        default=[],
        metavar="CODE",
        help="忽略指定规则代码，可重复传入或用逗号分隔",
    )
    parser.add_argument("--json", action="store_true", help="Output JSON")
    args = parser.parse_args()

    if args.target_words < 0:
        parser.error("--target-words 不能为负数。")
    if not 0 <= args.tolerance <= 1:
        parser.error("--tolerance 必须在 0 到 1 之间。")
    if args.char_card is not None and not args.char_card.is_file():
        parser.error(f"Character card not found: {args.char_card}")

    if args.file:
        path = Path(args.file).expanduser().resolve()
        if not path.is_file():
            parser.error(f"File not found: {path}")
        targets = [path]
    else:
        directory = Path(args.dir).expanduser().resolve()
        if not directory.is_dir():
            parser.error(f"Directory not found: {directory}")
        targets = discover_chapter_files(directory)
        if not targets:
            parser.error(f"No chapter markdown files found in: {directory}")

    known_names = parse_known_names(args.names, args.char_card)
    ignored = {
        code.strip()
        for group in args.ignore
        for code in group.split(",")
        if code.strip()
    }

    results = []
    for target in targets:
        issues, metrics = analyze_file(
            target,
            target_words=args.target_words or None,
            tolerance=args.tolerance,
            lang=args.lang,
            profile=args.profile,
            known_names=known_names,
        )
        issues = [issue for issue in issues if issue.code not in ignored]
        metrics["advisories"] = len(issues)
        notice = (
            "本报告为纯 [ADVISORY] 语感与排版体检镜子，绝非必须清零的硬考题；有意为之的长段铺陈、安静留白或角色口癖请直接保留，严禁为消提示机械切段或硬换生僻同义词。中文字数按正文 U+4E00–U+9FFF 汉字统计，英文按词数统计。"
            if metrics["language"] == "zh"
            else "Pure [ADVISORY] diagnostic mirror (not a rigid exam to zero out); preserve intentional pacing and character voice. English counts words and Chinese counts CJK characters."
        )
        results.append(
            {
                "file": str(target),
                "notice": notice,
                "ignored_codes": sorted(ignored),
                "known_names": known_names,
                "metrics": metrics,
                "issues": [asdict(i) for i in issues],
            }
        )

    if args.json:
        payload = results[0] if args.file else {"files": results, "total_files": len(results)}
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        for item in results:
            print(f"file={item['file']}")
            print(item["notice"])
            print("metrics " + " ".join(f"{k}={v}" for k, v in item["metrics"].items()))
            for issue in item["issues"]:
                print(
                    f"[{issue['level'].upper()}] line {issue['line']} ({issue['code']}): "
                    f"「{issue['excerpt']}」 -> {issue['suggestion']}"
                )
            if len(results) > 1:
                print("-" * 60)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
