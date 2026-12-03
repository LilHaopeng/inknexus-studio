#!/usr/bin/env python3
"""Export clean commercial long-webnovel Markdown chapters to DOCX (without mutating Normal) and/or TXT."""

from __future__ import annotations

import argparse
import json
import re
import sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from datetime import date
from pathlib import Path
from typing import Any


CJK_RE = re.compile(r"[\u4e00-\u9fff]")
SCENE_BREAK_RE = re.compile(r"^\s*(?:\*\s*\*\s*\*|-{3,}|⸻|✦\s*✦\s*✦|———)\s*$")
WORKBENCH_TOKEN_RE = re.compile(
    r"\b(?:RULE|INST|FAC|HIST|CON|SEED|WS|WCR|REG|CHAR|ARC|SEQ|EVT|CH|LOOP|WLOOP|CR|F|T|S)-\d{2,3}\b"
    r"|@(?:CHAR|LOC|PROP|VOICE)-\d{2,3}\b"
    r"|\[(?:待确认|待补充|待填|待试写确认后填入)[^\]\n]*\]"
    r"|\{\{[^{}\n]+\}\}"
)
EXCLUDED_STEMS = {
    "00_书名简介与世界观卡",
    "01_人物卡与冲突网",
    "02_时间线与状态表",
    "03_伏笔与阶段复盘本",
    "readme",
    "license",
}
PAGE_SIZES_MM: dict[str, tuple[float, float, tuple[float, float, float, float]]] = {
    "a4": (210.0, 297.0, (24.0, 22.0, 26.0, 26.0)),
    "b5": (176.0, 250.0, (20.0, 19.0, 21.0, 21.0)),
    "a5": (148.0, 210.0, (17.0, 16.0, 18.0, 18.0)),
}
CN_NUM_MAP = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
CN_UNIT_MAP = {"十": 10, "百": 100, "千": 1000}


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


def parse_range_spec(spec: str) -> tuple[int | None, int | None]:
    s = spec.strip()
    if not s:
        return None, None
    m = re.match(r"^(\d+)?\s*-\s*(\d+)?$", s)
    if m:
        start = int(m.group(1)) if m.group(1) else None
        end = int(m.group(2)) if m.group(2) else None
        if start is None and end is None:
            raise ValueError(f"无效的 --range 格式：{spec}")
        if start is not None and end is not None and start > end:
            raise ValueError(f"--range 起始章 ({start}) 大于结束章 ({end})")
        return start, end
    if s.isdigit():
        v = int(s)
        return v, v
    raise ValueError(f"无效的 --range 格式（示例：1-20、1-50、10-、-20、5）：{spec}")


def discover_chapters(chapters_dir: Path, range_spec: str = "") -> list[Path]:
    if not chapters_dir.is_dir():
        raise ValueError(f"Chapters directory does not exist: {chapters_dir}")
    all_files: list[Path] = []
    for path in sorted(chapters_dir.glob("*.md"), key=natural_sort_key):
        stem_lower = path.stem.lower()
        if stem_lower in EXCLUDED_STEMS or stem_lower.startswith(("00_", "01_", "02_", "03_")):
            continue
        all_files.append(path)
    if not all_files:
        raise ValueError(f"No chapter Markdown files found in: {chapters_dir}")

    start, end = parse_range_spec(range_spec)
    if start is None and end is None:
        return all_files

    # Match by extracted chapter number when filenames carry numbers; fall back to 1-based sorted position
    extracted_nums = [extract_chapter_number(p.stem) for p in all_files]
    use_num = all(n is not None for n in extracted_nums)

    selected: list[Path] = []
    for idx, (path, ch_num) in enumerate(zip(all_files, extracted_nums), start=1):
        key = ch_num if (use_num and ch_num is not None) else idx
        if start is not None and key < start:
            continue
        if end is not None and key > end:
            continue
        selected.append(path)

    if not selected:
        raise ValueError(f"在目录 {chapters_dir} 中未找到匹配 --range {range_spec} 的章节文件。")
    return selected


def parse_chapter(path: Path, default_index: int) -> tuple[str, list[tuple[str, str]]]:
    """Parse Markdown chapter where EVERY non-empty body line is its own paragraph (never gluing lines!)."""
    raw = path.read_text(encoding="utf-8-sig", errors="replace")
    lines = raw.splitlines()
    chapter_title = ""
    blocks: list[tuple[str, str]] = []

    for line in lines:
        s = line.strip()
        if not s:
            continue
        if not chapter_title and not blocks and s.startswith("# "):
            chapter_title = re.sub(r"\s+#+\s*$", "", s[2:]).strip()
            continue
        if SCENE_BREAK_RE.match(s):
            blocks.append(("scene_break", "* * *"))
            continue
        if re.match(r"^#{2,6}\s+", s):
            sub = re.sub(r"^#{2,6}\s+|\s+#+\s*$", "", s).strip()
            blocks.append(("subheading", sub))
            continue
        blocks.append(("paragraph", s))

    if not chapter_title:
        chapter_title = path.stem.replace("_", " ") or f"第{default_index}章"
    return chapter_title, blocks


def strip_inline_md(text: str) -> str:
    return re.sub(r"\*\*([^*]+)\*\*|\*([^*]+)\*", lambda m: m.group(1) or m.group(2), text)


def parse_and_validate(
    chapter_paths: list[Path],
    allow_workbench_tokens: bool,
) -> tuple[list[tuple[Path, str, list[tuple[str, str]]]], int, list[str]]:
    parsed: list[tuple[Path, str, list[tuple[str, str]]]] = []
    leaks: list[str] = []
    sequence_warnings: list[str] = []
    total_cjk = 0
    prev_num: int | None = None
    seen_nums: set[int] = set()

    for idx, ch_path in enumerate(chapter_paths, start=1):
        ch_title, blocks = parse_chapter(ch_path, idx)
        parsed.append((ch_path, ch_title, blocks))

        # Scan BOTH chapter title AND body paragraphs for leaked workbench tokens / placeholders!
        if not allow_workbench_tokens:
            for m in WORKBENCH_TOKEN_RE.finditer(ch_title):
                leaks.append(f"{ch_path.name} [标题]: {m.group(0)}")
        for _, b_text in blocks:
            total_cjk += len(CJK_RE.findall(b_text))
            if not allow_workbench_tokens:
                for m in WORKBENCH_TOKEN_RE.finditer(b_text):
                    leaks.append(f"{ch_path.name} [正文]: {m.group(0)}")

        # Chapter numbering sequence continuity check
        fname_num = extract_chapter_number(ch_path.stem)
        title_num = extract_chapter_number(ch_title)
        if fname_num is not None and title_num is not None and fname_num != title_num:
            sequence_warnings.append(
                f"{ch_path.name}: 文件序号(第{fname_num}章)与正文标题(第{title_num}章)不一致"
            )
        eff_num = title_num if title_num is not None else fname_num
        if eff_num is not None:
            if eff_num in seen_nums:
                sequence_warnings.append(f"{ch_path.name}: 第{eff_num}章序号重复")
            elif prev_num is not None and eff_num != prev_num + 1:
                sequence_warnings.append(f"{ch_path.name}: 章节序号从第{prev_num}章跳至第{eff_num}章")
            seen_nums.add(eff_num)
            prev_num = eff_num

    if leaks:
        preview = ", ".join(leaks[:6])
        raise ValueError(
            f"检测到标题或正文残留内部工程标记/未填占位符（{preview}）。请清理后再导出，或传入 --allow-workbench-tokens。"
        )
    return parsed, total_cjk, sequence_warnings


def export_txt(
    parsed: list[tuple[Path, str, list[tuple[str, str]]]],
    out_txt: Path,
    title: str,
    include_title_header: bool = True,
) -> dict[str, Any]:
    lines: list[str] = []
    if include_title_header:
        lines.append(title)
        lines.append("")

    for ch_idx, (_, ch_title, blocks) in enumerate(parsed):
        if ch_idx > 0:
            lines.append("")
        lines.append(ch_title)
        lines.append("")
        for kind, b_text in blocks:
            if kind == "scene_break":
                lines.append("———")
                lines.append("")
            elif kind == "subheading":
                lines.append(strip_inline_md(b_text))
                lines.append("")
            else:
                lines.append(strip_inline_md(b_text))
                lines.append("")

    content = "\n".join(lines).rstrip() + "\n"
    out_txt.parent.mkdir(parents=True, exist_ok=True)
    out_txt.write_text(content, encoding="utf-8")
    return {"txt_output": str(out_txt.resolve())}


def set_style_fonts(style: Any, ascii_font: str, east_asia_font: str, qn: Any) -> None:
    style.font.name = ascii_font
    rfonts = style._element.get_or_add_rPr().get_or_add_rFonts()
    for slot in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme", "csTheme"):
        rfonts.attrib.pop(qn("w:" + slot), None)
    rfonts.set(qn("w:ascii"), ascii_font)
    rfonts.set(qn("w:hAnsi"), ascii_font)
    rfonts.set(qn("w:cs"), ascii_font)
    rfonts.set(qn("w:eastAsia"), east_asia_font)


def set_run_fonts(run: Any, ascii_font: str, east_asia_font: str, qn: Any) -> None:
    run.font.name = ascii_font
    rfonts = run._r.get_or_add_rPr().get_or_add_rFonts()
    for slot in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme", "csTheme"):
        rfonts.attrib.pop(qn("w:" + slot), None)
    rfonts.set(qn("w:ascii"), ascii_font)
    rfonts.set(qn("w:hAnsi"), ascii_font)
    rfonts.set(qn("w:cs"), ascii_font)
    rfonts.set(qn("w:eastAsia"), east_asia_font)


def set_outline_level(style: Any, level: int, OxmlElement: Any, qn: Any) -> None:
    ppr = style._element.get_or_add_pPr()
    for existing in ppr.findall(qn("w:outlineLvl")):
        ppr.remove(existing)
    lvl = OxmlElement("w:outlineLvl")
    lvl.set(qn("w:val"), str(level))
    ppr.append(lvl)


def add_inline_runs(paragraph: Any, text: str) -> None:
    pattern = re.compile(r"(\*\*[^*]+\*\*|\*[^*]+\*)")
    pos = 0
    for m in pattern.finditer(text):
        if m.start() > pos:
            paragraph.add_run(text[pos : m.start()])
        token = m.group(0)
        if token.startswith("**"):
            run = paragraph.add_run(token[2:-2])
            run.bold = True
        else:
            run = paragraph.add_run(token[1:-1])
            run.italic = True
        pos = m.end()
    if pos < len(text):
        paragraph.add_run(text[pos:])


def add_page_number_field(paragraph: Any, OxmlElement: Any, qn: Any) -> Any:
    run = paragraph.add_run()
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = "PAGE"
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_begin)
    run._r.append(instr)
    run._r.append(fld_end)
    return run


def export_docx(
    parsed: list[tuple[Path, str, list[tuple[str, str]]]],
    total_cjk: int,
    out_docx: Path,
    title: str,
    subtitle: str = "",
    author: str = "",
    preset: str = "screen",
    page_size: str = "a4",
) -> dict[str, Any]:
    try:
        from docx import Document
        from docx.enum.style import WD_STYLE_TYPE
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        from docx.shared import Mm, Pt, RGBColor
    except ImportError as exc:
        raise RuntimeError(
            "导出 DOCX 需要 python-docx，请先安装：python -m pip install python-docx"
        ) from exc

    doc = Document()
    section = doc.sections[0]
    w_mm, h_mm, (top_mm, bot_mm, left_mm, right_mm) = PAGE_SIZES_MM[page_size]
    section.page_width = Mm(w_mm)
    section.page_height = Mm(h_mm)
    section.top_margin = Mm(top_mm)
    section.bottom_margin = Mm(bot_mm)
    section.left_margin = Mm(left_mm)
    section.right_margin = Mm(right_mm)
    section.different_first_page_header_footer = True

    body_ascii, body_ea = ("Segoe UI", "微软雅黑") if preset == "screen" else ("Georgia", "宋体")
    head_ascii, head_ea = ("Segoe UI", "微软雅黑")
    body_pt = 11.0 if preset == "screen" else 11.5

    ink_color = RGBColor(0x22, 0x22, 0x22)
    title_color = RGBColor(0x1B, 0x26, 0x3B)
    muted_color = RGBColor(0x5C, 0x67, 0x7D)

    # IMPORTANT: Never mutate built-in `Normal` style font! Create dedicated custom styles instead.
    long_body = doc.styles.add_style("Long Body", WD_STYLE_TYPE.PARAGRAPH)
    set_style_fonts(long_body, body_ascii, body_ea, qn)
    long_body.font.size = Pt(body_pt)
    long_body.font.color.rgb = ink_color
    pf = long_body.paragraph_format
    pf.space_before = Pt(0)
    if preset == "screen":
        pf.line_spacing = 1.55
        pf.space_after = Pt(7.5)
        pf.first_line_indent = Pt(0)
    else:
        pf.line_spacing = 1.48
        pf.space_after = Pt(2.0)
        pf.first_line_indent = Pt(body_pt * 2)

    long_ch = doc.styles.add_style("Long Chapter Title", WD_STYLE_TYPE.PARAGRAPH)
    set_style_fonts(long_ch, head_ascii, head_ea, qn)
    long_ch.font.size = Pt(15.5)
    long_ch.font.bold = True
    long_ch.font.color.rgb = title_color
    long_ch.paragraph_format.space_before = Pt(14)
    long_ch.paragraph_format.space_after = Pt(12)
    long_ch.paragraph_format.first_line_indent = Pt(0)
    long_ch.paragraph_format.keep_with_next = True
    long_ch.paragraph_format.alignment = (
        WD_ALIGN_PARAGRAPH.LEFT if preset == "screen" else WD_ALIGN_PARAGRAPH.CENTER
    )
    set_outline_level(long_ch, 0, OxmlElement, qn)

    long_sub = doc.styles.add_style("Long Subheading", WD_STYLE_TYPE.PARAGRAPH)
    set_style_fonts(long_sub, head_ascii, head_ea, qn)
    long_sub.font.size = Pt(12.0)
    long_sub.font.bold = True
    long_sub.font.color.rgb = title_color
    long_sub.paragraph_format.first_line_indent = Pt(0)
    long_sub.paragraph_format.space_before = Pt(10)
    long_sub.paragraph_format.space_after = Pt(5)
    long_sub.paragraph_format.keep_with_next = True

    long_cover_title = doc.styles.add_style("Long Cover Title", WD_STYLE_TYPE.PARAGRAPH)
    set_style_fonts(long_cover_title, head_ascii, head_ea, qn)
    long_cover_title.font.size = Pt(24)
    long_cover_title.font.bold = True
    long_cover_title.font.color.rgb = title_color
    long_cover_title.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    long_cover_title.paragraph_format.first_line_indent = Pt(0)
    long_cover_title.paragraph_format.space_before = Pt(88)
    long_cover_title.paragraph_format.space_after = Pt(12)

    long_cover_meta = doc.styles.add_style("Long Cover Meta", WD_STYLE_TYPE.PARAGRAPH)
    set_style_fonts(long_cover_meta, body_ascii, body_ea, qn)
    long_cover_meta.font.size = Pt(11.0)
    long_cover_meta.font.color.rgb = muted_color
    long_cover_meta.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    long_cover_meta.paragraph_format.first_line_indent = Pt(0)
    long_cover_meta.paragraph_format.space_after = Pt(8)

    # Header & Footer
    hdr_p = section.header.paragraphs[0]
    hdr_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    hdr_run = hdr_p.add_run(title)
    set_run_fonts(hdr_run, body_ascii, body_ea, qn)
    hdr_run.font.size = Pt(9)
    hdr_run.font.color.rgb = muted_color

    ftr_p = section.footer.paragraphs[0]
    ftr_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    pg_run = add_page_number_field(ftr_p, OxmlElement, qn)
    set_run_fonts(pg_run, body_ascii, body_ea, qn)
    pg_run.font.size = Pt(9)
    pg_run.font.color.rgb = muted_color

    # Clean Cover Page
    ct = doc.add_paragraph(style="Long Cover Title")
    ct.add_run(title)

    if not subtitle:
        subtitle = f"共 {len(parsed)} 章 · 约 {total_cjk:,} 字"
    cs = doc.add_paragraph(style="Long Cover Meta")
    cs.add_run(subtitle)

    meta_parts = [p for p in (author.strip(), date.today().isoformat()) if p]
    cm = doc.add_paragraph(style="Long Cover Meta")
    cm.paragraph_format.space_before = Pt(24)
    cm_run = cm.add_run(" · ".join(meta_parts))
    cm_run.font.size = Pt(9.5)

    # Chapters
    total_paragraphs = 0
    for idx, (_, ch_title, blocks) in enumerate(parsed):
        hp = doc.add_paragraph(style="Long Chapter Title")
        hp.paragraph_format.page_break_before = True
        hp.add_run(ch_title)

        for kind, b_text in blocks:
            if kind == "scene_break":
                sp = doc.add_paragraph(style="Long Body")
                sp.alignment = WD_ALIGN_PARAGRAPH.CENTER
                sp.paragraph_format.first_line_indent = Pt(0)
                sp.paragraph_format.space_before = Pt(6)
                sp.paragraph_format.space_after = Pt(6)
                sr = sp.add_run("* * *")
                sr.font.color.rgb = muted_color
            elif kind == "subheading":
                sub_p = doc.add_paragraph(style="Long Subheading")
                sub_p.add_run(b_text)
            else:
                bp = doc.add_paragraph(style="Long Body")
                add_inline_runs(bp, b_text)
                total_paragraphs += 1

    out_docx.parent.mkdir(parents=True, exist_ok=True)
    doc.core_properties.title = title
    doc.core_properties.author = author
    doc.core_properties.subject = subtitle
    doc.save(out_docx)
    return {"docx_output": str(out_docx.resolve()), "paragraphs": total_paragraphs}


def main() -> int:
    parser = argparse.ArgumentParser(
        description="将商业连载长篇网文纯净正文导出为 DOCX（不修改 Normal 样式）与/或平台发布 TXT，支持 --range 分包导出。"
    )
    parser.add_argument("--chapters-dir", type=Path, required=True, help="正文章节目录")
    parser.add_argument("--out-docx", type=Path, default=None, help="输出 .docx 路径")
    parser.add_argument("--out-txt", type=Path, default=None, help="输出平台发布 .txt 路径")
    parser.add_argument("--title", default="", help="作品标题")
    parser.add_argument("--subtitle", default="", help="可选副标题")
    parser.add_argument("--author", default="", help="可选作者笔名")
    parser.add_argument(
        "--preset",
        choices=("screen", "book"),
        default="screen",
        help="DOCX 排版预设：screen（默认清爽屏幕审阅）或 book（传统首行缩进）",
    )
    parser.add_argument(
        "--page-size",
        choices=("a4", "b5", "a5"),
        default="a4",
        help="页面尺寸（默认 a4）",
    )
    parser.add_argument(
        "--range",
        dest="chapter_range",
        default="",
        help="可选章节范围（如 1-20 导出签约审稿包、1-50 导出首秀包；省略则导出全目录）",
    )
    parser.add_argument(
        "--allow-workbench-tokens",
        action="store_true",
        help="允许残留内部标记或占位符继续导出",
    )
    args = parser.parse_args()

    if not args.out_docx and not args.out_txt:
        parser.error("请至少指定 --out-docx 或 --out-txt 之一。")

    try:
        c_dir = args.chapters_dir.expanduser().resolve()
        chapters = discover_chapters(c_dir, args.chapter_range)
        inferred_title = args.title.strip() or c_dir.parent.name or "商业长篇网文"
        parsed, total_cjk, seq_warnings = parse_and_validate(chapters, args.allow_workbench_tokens)

        result: dict[str, Any] = {
            "title": inferred_title,
            "range": args.chapter_range or "all",
            "chapters": len(parsed),
            "cjk_chars": total_cjk,
            "sequence_warnings": seq_warnings,
        }
        if args.out_docx:
            result.update(
                export_docx(
                    parsed=parsed,
                    total_cjk=total_cjk,
                    out_docx=args.out_docx.expanduser().resolve(),
                    title=inferred_title,
                    subtitle=args.subtitle,
                    author=args.author,
                    preset=args.preset,
                    page_size=args.page_size,
                )
            )
        if args.out_txt:
            result.update(
                export_txt(
                    parsed=parsed,
                    out_txt=args.out_txt.expanduser().resolve(),
                    title=inferred_title,
                )
            )
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
