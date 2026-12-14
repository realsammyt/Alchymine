# /// script
# requires-python = ">=3.11"
# dependencies = ["reportlab==5.1.3", "fonttools[woff]==4.69.1"]
# ///
"""Run with uv run docs/marketing/worksheet.py to build both print editions."""

from io import BytesIO
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from reportlab.graphics import renderPDF
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import letter
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont as EmbeddedFont
from reportlab.pdfgen.canvas import Canvas

WEB = Path(__file__).resolve().parents[2] / "alchymine" / "web"
PLANNER = "https://alchymine.com/purpose"
INK = "#142D3A"
TEAL = "#146159"
MUTED = "#445860"
BRASS = "#96631C"
RULE = "#7F979C"
EDGE = 568


def font(filename: str, name: str, weight: int) -> None:
    """Embed a fixed cut of the same type used by the site."""
    variable = TTFont(WEB / "src" / "fonts" / (filename + ".woff2"))
    fixed = instantiateVariableFont(variable, {"wght": weight})
    fixed.flavor = None
    fixed.recalcTimestamp = False
    for rec in fixed["name"].names:
        if rec.nameID == 6:
            rec.string = name.encode(rec.getEncoding())
    stream = BytesIO()
    fixed.save(stream)
    stream.seek(0)
    pdfmetrics.registerFont(EmbeddedFont(name, stream))


def build(filename: str, url: str) -> None:
    page = Canvas(str(WEB / "public" / filename), pagesize=letter, invariant=True, lang="en")
    page.setTitle("One thing worth trying | Alchymine")
    page.setAuthor("Alchymine")
    page.setSubject("A five-minute purpose exercise and a review for next week")
    page.setLineCap(1)
    page.setLineJoin(1)

    def text(x, y, value, face="Outfit", size=11.5, ink=INK, end=EDGE):
        if x + pdfmetrics.stringWidth(value, face, size) > end:
            raise ValueError(f"Line too long: {value}")
        page.setFillColor(HexColor(ink))
        page.setFont(face, size)
        page.drawString(x, y, value)

    def line(y, start=74, end=EDGE, color=RULE, weight=0.55):
        page.setStrokeColor(HexColor(color))
        page.setLineWidth(weight)
        page.line(start, y, end, y)

    def step(number, y, title):
        page.setStrokeColor(HexColor(TEAL))
        page.setLineWidth(0.85)
        page.circle(54, y + 6, 10)
        text(51, y + 2.6, str(number), "OutfitMedium", 10, TEAL)
        text(74, y, title, "Cormorant", 21)

    # A fine-line sunrise prints cleanly on a monochrome office printer.
    text(44, 746, "A L C H Y M I N E", "OutfitMedium", 10, TEAL)
    text(154, 746, " /   FIELD GUIDE     01", "Outfit", 9, MUTED)
    text(44, 698, "One thing worth trying", "Cormorant", 37, end=434)
    page.setStrokeColor(HexColor(BRASS))
    page.setLineWidth(0.95)
    for radius in (13, 20, 27):
        page.arc(509 - radius, 713 - radius, 509 + radius, 713 + radius, 12, 155)
    for offset in (0, 4, 8):
        mountain = page.beginPath()
        mountain.moveTo(439, 705 - offset)
        mountain.curveTo(469, 698 - offset, 477, 721 - offset, 497, 714 - offset)
        mountain.curveTo(523, 705 - offset, 532, 730 - offset, 568, 710 - offset)
        page.setStrokeColor(HexColor(TEAL))
        page.drawPath(mountain)
    text(45, 672, "Take five minutes now. Come back in a week to see what felt worth doing again.", size=12)
    line(652, 44, color=TEAL, weight=0.85)

    step(1, 620, "Start with a moment")
    text(74, 599, "Think of something you did recently, however ordinary. Which part would you repeat?")
    line(570)
    text(74, 549, "What mattered to you in that moment? A word or two is enough.")
    line(521)

    step(2, 488, "Turn it into a small experiment")
    page.setFillColor(HexColor("#F4F3EA"))
    page.roundRect(74, 421, 494, 51, 6, fill=1, stroke=0)
    text(86, 451, "Example", "OutfitMedium", 10.5, BRASS)
    text(142, 451, "“I loved showing my neighbour how to fix a bike. I like teaching.", size=11)
    text(142, 435, "After lunch on Friday, I’ll write a three-step guide to patching a tyre.”", size=11)
    text(74, 396, "After", "OutfitMedium", 11.5, TEAL)
    line(393, 108, 286)
    text(294, 396, "I’ll try", "OutfitMedium", 11.5, TEAL)
    line(393, 330)
    text(108, 379, "A routine or time", size=9.5, ink=MUTED)
    text(330, 379, "An action I can try this week", size=9.5, ink=MUTED)
    text(74, 347, "On a busy day, a smaller version could be", "OutfitMedium", 11.5, TEAL)
    line(344, 300)

    step(3, 302, "Choose a day to look back")
    text(74, 279, "I’ll check in on", "OutfitMedium", 11.5, TEAL)
    line(276, 159, 323)
    text(74, 253, "On that day, ask yourself what you noticed while trying it. What surprised you?")
    line(225)
    line(198)
    text(74, 167, "Circle a next step", "OutfitMedium", 11.5, TEAL)
    for x, choice in [(206, "Keep going"), (341, "Adjust it"), (457, "Let it go")]:
        text(x, 167, choice, "OutfitMedium", 12)
    text(74, 139, "If you didn’t get to it, what would make it easier to start?", size=11, ink=MUTED)
    line(119, 44, color=TEAL, weight=0.85)

    qr = QrCodeWidget(url, barWidth=73, barHeight=73, barLevel="M", barBorder=4)
    drawing = Drawing(73, 73)
    drawing.add(qr)
    renderPDF.draw(drawing, page, 36, 36)
    text(120, 89, "Prefer to plan online?", "Cormorant", 18)
    text(120, 70, "Scan or open the free planner. You can keep your answers on paper.", size=10.8, ink=MUTED)
    label = url.removeprefix("https://")
    end = 120 + pdfmetrics.stringWidth(label, "OutfitMedium", 11.5)
    text(120, 49, label, "OutfitMedium", 11.5, TEAL)
    line(46, 120, end, TEAL)
    page.linkURL(url, (38, 36, 111, 109), relative=0)
    page.linkURL(url, (119, 44, end + 1, 63), relative=0)
    page.showPage()
    page.save()


if __name__ == "__main__":
    font("Outfit-Variable", "Outfit", 420)
    font("Outfit-Variable", "OutfitMedium", 610)
    font("CormorantGaramond-Latin", "Cormorant", 610)
    build("purpose-worksheet.pdf", PLANNER)
    build("partner-worksheet.pdf", PLANNER + "?via=partner")
