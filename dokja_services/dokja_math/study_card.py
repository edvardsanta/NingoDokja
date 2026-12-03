"""Lay out a bounded, phone-readable branching study summary."""

import io
from pathlib import Path
from typing import Annotated, Literal

import matplotlib
from PIL import Image, ImageDraw, ImageFont, ImageOps
from pydantic import BaseModel, Field, StringConstraints

from math_render import MAX_PNG_BYTES, MathRenderError, render_math

Short = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
# Above the length the model is asked for, so a slightly long field still draws.
Detail = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=260)
]


class Option(BaseModel):
    heading: Short
    body: Detail
    other: Detail | None = None
    latex: str = Field(default="", max_length=256)


class StudyCard(BaseModel):
    layout: Literal["summary", "comparison", "decision", "sequence", "solution"] = (
        "summary"
    )
    columns: list[Short] = Field(default_factory=list, max_length=2)
    title: Short
    question: Detail
    options: list[Option] = Field(min_length=2, max_length=6)
    takeaway: Detail


WIDTH = 1080
INK = "#26354b"
PALETTE = ["#ddf0e3", "#e9e2f5", "#deecfa", "#f9e8d1"]
FONTS = Path(matplotlib.get_data_path()) / "fonts" / "ttf"


def font(size, bold=False):
    name = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
    return ImageFont.truetype(str(FONTS / name), size)


def wrapped(text, face, width):
    lines = []
    line = ""
    for word in text.split():
        if face.getlength(word) > width:
            raise MathRenderError("word exceeds available width")
        candidate = f"{line} {word}" if line else word
        if face.getlength(candidate) > width:
            lines.append(line)
            line = word
        else:
            line = candidate
    if line:
        lines.append(line)
    return "\n".join(lines)


def render_study_card(card: StudyCard) -> bytes:
    canvas = Image.new("RGB", (WIDTH, 2400), "#faf7f1")
    draw = ImageDraw.Draw(canvas)
    title_face, question_face = font(52, True), font(34, True)
    head_face, body_face = font(32, True), font(30)

    def paragraph(text, face, width):
        value = wrapped(text, face, width)
        bounds = draw.multiline_textbbox((0, 0), value, font=face, spacing=8)
        return value, bounds[3] + 6

    def centered_panel(y, text, face, fill, ink):
        value, height = paragraph(text, face, WIDTH - 160)
        draw.rounded_rectangle((40, y, WIDTH - 40, y + height + 48), 24, fill)
        draw.multiline_text(
            (WIDTH // 2, y + 24),
            value,
            font=face,
            anchor="ma",
            align="center",
            spacing=8,
            fill=ink,
        )
        return y + height + 48

    title, title_height = paragraph(card.title, title_face, WIDTH - 100)
    draw.multiline_text(
        (WIDTH // 2, 44),
        title,
        font=title_face,
        anchor="ma",
        align="center",
        spacing=8,
        fill=INK,
    )
    y = centered_panel(76 + title_height, card.question, question_face, "#e7e2f2", INK)
    if len(card.options) > 4 and card.layout != "decision":
        raise MathRenderError("too many entries")
    if card.layout == "comparison":
        y = comparison(draw, card, y)
    elif card.layout == "decision":
        y = decision(draw, card, y)
    elif card.layout in ("sequence", "solution"):
        y = ordered(canvas, draw, card, y)
    else:
        y = summary(canvas, draw, card, y, paragraph, head_face, body_face)
    bottom = centered_panel(y + 40, card.takeaway, body_face, INK, "white") + 40
    if bottom > canvas.height:
        raise MathRenderError("card exceeds available height")
    output = io.BytesIO()
    canvas.crop((0, 0, WIDTH, bottom)).save(output, format="PNG")
    if output.tell() > MAX_PNG_BYTES:
        raise MathRenderError("card exceeds image limit")
    return output.getvalue()


def summary(canvas, draw, card, y, paragraph, head_face, body_face):
    # A shared vertical spine connects every alternative to the guiding question.
    for start in range(0, len(card.options), 2):
        top = y + 44
        row = []
        for option in card.options[start : start + 2]:
            heading, hh = paragraph(option.heading, head_face, 412)
            body, bh = paragraph(option.body, body_face, 412)
            formula = None
            if option.latex:
                with Image.open(io.BytesIO(render_math(option.latex))) as source:
                    formula = source.convert("L")
                formula.thumbnail((412, 112), Image.Resampling.LANCZOS)
            height = 56 + hh + bh + (16 + formula.height if formula else 0)
            row.append((heading, hh, body, bh, formula, height))
        bottom = top + max(item[-1] for item in row)
        if bottom > 2020:
            raise MathRenderError("card exceeds available height")
        mid = top + 40
        spine_end = bottom if start + 2 < len(card.options) else mid
        draw.line((540, y, 540, spine_end), fill="#8390a2", width=4)
        for i, (heading, hh, body, bh, formula, _) in enumerate(row):
            x = 40 if i == 0 else 580
            edge, sign = (500, -1) if i == 0 else (580, 1)
            draw.line((540, mid, edge, mid), fill="#8390a2", width=4)
            draw.polygon(
                [(edge, mid), (edge - sign * 12, mid - 8), (edge - sign * 12, mid + 8)],
                fill="#8390a2",
            )
            draw.rounded_rectangle((x, top, x + 460, bottom), 24, PALETTE[start + i])
            draw.multiline_text(
                (x + 24, top + 20), heading, font=head_face, fill=INK, spacing=8
            )
            draw.multiline_text(
                (x + 24, top + 32 + hh), body, font=body_face, fill=INK, spacing=8
            )
            if formula:
                tinted = ImageOps.colorize(formula, INK, PALETTE[start + i])
                canvas.paste(tinted, (x + 24, top + 48 + hh + bh))
        y = bottom
    return y


def label(draw, text, face, width):
    value = wrapped(text, face, width)
    height = draw.multiline_textbbox((0, 0), value, font=face, spacing=8)[3]
    return value, height


def cells(draw, y, items):
    """Paint one row with a shared height and individually wrapped columns."""
    measured = []
    for x, width, text, face, color in items:
        value, height = label(draw, text, face, width - 40)
        measured.append((x, width, value, height, face, color))
    bottom = y + 40 + max(item[3] for item in measured)
    for x, width, value, _, face, color in measured:
        draw.rounded_rectangle((x, y, x + width, bottom), 14, color)
        draw.multiline_text((x + 20, y + 17), value, font=face, fill=INK, spacing=8)
    return bottom


def comparison(draw, card, y):
    if len(card.columns) != 2 or any(not opt.other for opt in card.options):
        raise MathRenderError(
            "comparison needs two named columns and two values per row"
        )
    head, body = font(29, True), font(29)
    y = cells(
        draw,
        y + 24,
        [
            (300, 358, card.columns[0], head, PALETTE[0]),
            (674, 366, card.columns[1], head, PALETTE[2]),
        ],
    )
    for row in card.options:
        y = cells(
            draw,
            y + 10,
            [
                (40, 244, row.heading, head, "#ede9e2"),
                (300, 358, row.body, body, PALETTE[0]),
                (674, 366, row.other, body, PALETTE[2]),
            ],
        )
    return y


def down_arrow(draw, x, y, bottom):
    color = "#647487"
    draw.line((x, y, x, bottom - 5), fill=color, width=4)
    draw.polygon([(x, bottom), (x - 9, bottom - 12), (x + 9, bottom - 12)], fill=color)


def decision(draw, card, y):
    nodes = {}
    for row in card.options:
        path = tuple(part.strip() for part in row.heading.split(">"))
        if len(path) > 2 or not all(path) or path in nodes or row.latex:
            raise MathRenderError("invalid decision branch")
        nodes[path] = row.body
    roots = [path for path in nodes if len(path) == 1]
    if len(roots) != 2 or any(path[:1] not in roots for path in nodes):
        raise MathRenderError("decision requires two connected branches")
    head, body = font(28, True), font(29)
    fork = y + 22
    draw.line((540, y, 540, fork), fill="#647487", width=4)
    draw.line((280, fork, 800, fork), fill="#647487", width=4)
    ends = []
    for index, root in enumerate(roots):
        x = 40 + 520 * index
        top = fork + 30
        down_arrow(draw, x + 240, fork, top)
        end = cells(draw, top, [(x, 480, root[0], head, PALETTE[index])])
        end = cells(draw, end + 3, [(x, 480, nodes[root], body, PALETTE[index])])
        children = [path for path in nodes if len(path) == 2 and path[:1] == root]
        if children and len(children) != 2:
            raise MathRenderError("a decision needs both outcomes")
        spine = end
        for path in children:
            top = end + 16
            mid = top + 33
            draw.line(
                (x + 16, spine, x + 16, mid, x + 38, mid), fill="#647487", width=4
            )
            draw.polygon(
                [(x + 44, mid), (x + 32, mid - 7), (x + 32, mid + 7)], fill="#647487"
            )
            end = cells(
                draw,
                top,
                [(x + 44, 436, path[-1] + " — " + nodes[path], body, PALETTE[index])],
            )
            spine = mid
        ends.append(end)
    return max(ends)


def ordered(canvas, draw, card, y):
    sequence = card.layout == "sequence"
    head, body = font(32 if sequence else 26, True), font(30)
    for index, row in enumerate(card.options):
        top = y + 38
        if sequence and index:
            down_arrow(draw, 90, y, top)
        x = 150 if sequence else 306
        header_width = 1000 - (x - 40) if sequence else 240
        heading, hh = label(draw, row.heading, head, header_width - 32)
        detail, bh = label(draw, row.body, body, 1016 - x)
        formula = None
        if row.latex:
            with Image.open(io.BytesIO(render_math(row.latex))) as source:
                formula = source.convert("L")
            formula.thumbnail((1000 - x, 130), Image.Resampling.LANCZOS)
        detail_y = top + (hh + 36 if sequence else 20)
        formula_y = detail_y + bh + 12
        y = max(top + hh + 40, formula_y + (formula.height if formula else 0) + 18)
        color = PALETTE[index]
        draw.rounded_rectangle((40, top, 1040, y), 18, color)
        if sequence:
            draw.ellipse((62, top + 16, 118, top + 72), fill=INK)
            draw.text(
                (90, top + 44), str(index + 1), font=head, fill="white", anchor="mm"
            )
        else:
            draw.line((280, top + 12, 280, y - 12), fill="#91a0ac", width=2)
        draw.multiline_text(
            (x if sequence else 60, top + 16), heading, font=head, fill=INK, spacing=8
        )
        draw.multiline_text((x, detail_y), detail, font=body, fill=INK, spacing=8)
        if formula:
            canvas.paste(ImageOps.colorize(formula, INK, color), (x, formula_y))
    return y
