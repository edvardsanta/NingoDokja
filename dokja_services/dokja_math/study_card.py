"""Lay out a bounded, phone-readable branching study summary."""

import io
from pathlib import Path
from typing import Annotated

import matplotlib
from PIL import Image, ImageDraw, ImageFont, ImageOps
from pydantic import BaseModel, Field, StringConstraints

from math_render import MAX_PNG_BYTES, MathRenderError, render_math

Short = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
Detail = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)
]


class Option(BaseModel):
    heading: Short
    body: Detail
    latex: str = Field(default="", max_length=256)


class StudyCard(BaseModel):
    title: Short
    question: Detail
    options: list[Option] = Field(min_length=2, max_length=4)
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
    bottom = centered_panel(y + 40, card.takeaway, body_face, INK, "white") + 40
    if bottom > canvas.height:
        raise MathRenderError("card exceeds available height")
    output = io.BytesIO()
    canvas.crop((0, 0, WIDTH, bottom)).save(output, format="PNG")
    if output.tell() > MAX_PNG_BYTES:
        raise MathRenderError("card exceeds image limit")
    return output.getvalue()
