"""Draw the two diagrams for the video and README as SVG (1920x1080).   python3 video/diagrams/make.py

Every box and arrow stands for something that exists in the code. Groups have ids (for example "box-gemini"),
so a video tool can reveal them one by one.
"""
from html import escape
from pathlib import Path

HERE = Path(__file__).resolve().parent
INK, MUTED, LINE, BRAND, SOFT, SIDE, CANVAS, WARN = "#17211e", "#56625e", "#b9c5be", "#0d6455", "#e1f0eb", "#12332c", "#f3f5f2", "#8f4308"


def text(x, y, value, size=26, fill=INK, weight=400, anchor="start"):
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{fill}" font-weight="{weight}" text-anchor="{anchor}">{escape(value)}</text>'


def box(name, x, y, w, h, title, lines=(), dark=False, badge="", gap=0):
    fill, main, sub = (SIDE, "#ffffff", "#cfe3dc") if dark else ("#ffffff", INK, MUTED)
    parts = [f'<g id="box-{name}"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="{fill}" stroke="{SIDE if dark else LINE}" stroke-width="2"/>']
    parts.append(text(x + 26, y + 46, title, 30, main, 600))
    parts += [text(x + 26, y + 86 + gap + i * 34, value, 24, sub) for i, value in enumerate(lines)]
    if badge:
        width = len(badge) * 12.5 + 30
        parts.append(f'<rect x="{x + w - width - 18}" y="{y + 16}" width="{width}" height="38" rx="10" fill="{SOFT}"/>')
        parts.append(text(x + w - width / 2 - 18, y + 43, badge, 21, BRAND, 600, "middle"))
    return "".join(parts) + "</g>"


def arrow(points, label="", at=None, dashed=False, both=False, anchor="middle", color=BRAND):
    path = "M" + " L".join(f"{x} {y}" for x, y in points)
    out = f'<path d="{path}" fill="none" stroke="{color}" stroke-width="4" marker-end="url(#head)"{" marker-start=\"url(#tail)\"" if both else ""}{" stroke-dasharray=\"10 9\"" if dashed else ""}/>'
    return out + (text(*at, label, 22, MUTED, 500, anchor) if label else "")


def line(points):
    return f'<path d="M{" L".join(f"{x} {y}" for x, y in points)}" fill="none" stroke="{BRAND}" stroke-width="4"/>'


def group(name, *parts):
    return f'<g id="{name}">{"".join(parts)}</g>'


def page(name, title, body):
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" width="1920" height="1080" font-family="'Avenir Next','Segoe UI',system-ui,sans-serif" role="img" aria-label="{escape(title)}">
<defs><marker id="head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10z" fill="{BRAND}"/></marker>
<marker id="tail" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M10 0L0 5L10 10z" fill="{BRAND}"/></marker></defs>
<rect width="1920" height="1080" fill="{CANVAS}"/>{text(80, 92, title, 46, INK, 600)}
{"".join(body)}</svg>
'''
    (HERE / f"{name}.svg").write_text(svg)


page("architecture", "How it fits together", [
    # People and apps
    group("label-people", text(80, 168, "People and software", 24, MUTED, 600)),
    box("phone", 80, 182, 440, 178, "iPhone app", ["Voice guidance, photos,", "recordings, saved offline first"]),
    box("planner", 80, 388, 440, 144, "Planner workspace", ["Review, decide, approve"]),
    box("customer", 80, 560, 440, 144, "Customer page", ["Missing photos and answers"]),
    box("software", 80, 732, 440, 178, "Other software", ["REST and webhooks: business tools", "MCP: assistants, drafts only"]),
    # Cloud
    group("cloud", f'<rect x="720" y="182" width="560" height="728" rx="28" fill="{SOFT}"/>', text(752, 232, "Google Cloud", 26, BRAND, 600)),
    box("server", 752, 256, 496, 178, "Server and job queue", ["Cloud Run. Roles, audit trail.", "Interrupted jobs are picked up again."], dark=True),
    box("pipeline", 752, 476, 496, 212, "Evidence pipeline", ["1  Each photo on its own", "2  Speakers, quotes, documents", "3  Code rules + second AI check"], dark=True),
    box("data", 752, 730, 496, 148, "Cloud SQL + Cloud Storage", ["Visits and results, private files"]),
    # Partners
    group("label-partners", text(1480, 168, "Partner technology", 24, MUTED, 600)),
    box("gemini", 1480, 182, 360, 178, "Gemini 4 Hydrogen", ["Photos, conversations,", "documents, AI checks"]),
    box("gradium", 1480, 388, 360, 144, "Gradium", ["Voice, live text, translation"]),
    box("vonage", 1480, 560, 360, 110, "Vonage Verify", ["Text-message codes"]),
    box("clickhouse", 1480, 698, 360, 110, "ClickHouse", ["Traces and test results"]),
    box("tavily", 1480, 836, 360, 110, "Tavily", ["Public rules for risks"]),
    # Connections
    # One shared line on each side: crossing lines can't be read in a video.
    group("wire-apps", *[arrow([(620, y), (528, y)]) for y in (271, 460, 632, 821)], line([(620, 271), (620, 821)]), arrow([(620, 345), (744, 345)], both=True)),
    group("wire-inside", arrow([(1000, 440), (1000, 470)], both=True), arrow([(1000, 694), (1000, 724)], both=True)),
    group("wire-partners", line([(1380, 271), (1380, 891)]), arrow([(1256, 345), (1380, 345)], both=True), arrow([(1256, 582), (1380, 582)], both=True)),
    *[group(f"wire-{name}", arrow([(1380, y), (1472, y)])) for name, y in (("gemini", 271), ("gradium", 460), ("vonage", 615), ("clickhouse", 753), ("tavily", 891))],
    # Live audio goes straight from the phone to Gradium, using one-time links from the server.
    group("wire-live", arrow([(470, 176), (470, 136), (1885, 136), (1885, 460), (1848, 460)], dashed=True, both=True),
          text(1000, 122, "Live audio with one-time links. The API key stays on the server.", 22, MUTED, 500, "middle")),
    text(80, 1000, "Security scan of the code and app: Aikido.   Standard interfaces, not yet connected to Reonic's API.", 24, MUTED),
])

STEP_W, GAP = 312, 50
steps = [
    ("plan", "Plan", ["The office creates", "the visit, or business", "software does"], "REST API"),
    ("capture", "Capture", ["Spoken guidance,", "photo checks,", "conversations"], "Gradium"),
    ("leave", "Before leaving", ["What's still missing?", "Fix it on site, then", "submit"], "Gemini"),
    ("check", "Check", ["Photos, quotes and", "documents are", "compared"], "Gemini"),
    ("decide", "Decide", ["The planner settles", "what's open.", "The list updates"], "Planner"),
]
body = []
for i, (name, title, lines, badge) in enumerate(steps):
    x = 80 + i * (STEP_W + GAP)
    label = f'<rect x="{x + 26}" y="{312}" width="{len(badge) * 12.5 + 30}" height="36" rx="10" fill="{SOFT}"/>' + text(x + 41, 338, badge, 21, BRAND, 600)
    body.append(group(f"step-{name}", arrow([(x - GAP + 6, 385), (x - 8, 385)]) if i else "", box(name, x, 250, STEP_W, 270, title, ["", *lines], gap=18, dark=name == "check"), label))
decide_x = 80 + 4 * (STEP_W + GAP)
body += [
    text(80, 190, "From the first appointment to an approved checklist", 30, MUTED),
    group("step-ask", box("ask", 820, 650, 590, 178, "Something missing?", ["Worker: gets a task on the phone", "Customer: link and code, no new visit"], badge="Vonage"),
          arrow([(decide_x + 90, 520), (decide_x + 90, 739), (1418, 739)])),
    group("step-worker", arrow([(820, 739), (600, 739), (600, 528)]), text(580, 640, "Worker", 22, MUTED, 500, "end")),
    group("step-customer", arrow([(1330, 650), (1330, 528)]), text(1310, 596, "New evidence", 22, MUTED, 500, "end")),
    group("step-approve", box("approve", 1480, 830, 360, 178, "Approve", ["A person approves. Then", "webhook, API or export"], dark=True),
          arrow([(decide_x + 230, 520), (decide_x + 230, 822)])),
    group("footer", text(80, 900, "The model proposes. Code decides.", 44, BRAND, 600),
          text(80, 952, "No evidence, no answer. People make the final decisions.", 30, MUTED)),
]
page("workflow", "One visit, start to finish", body)
