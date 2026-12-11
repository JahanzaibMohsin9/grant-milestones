"""Builds docs/pitch.pdf, the GrantMilestones pitch deck (16:9 slides).

    python docs/pitch/make_pitch.py

Needs reportlab. Every revenue figure in the deck is an illustrative model
from the stated assumptions, not a forecast.
"""

from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.pdfgen import canvas

W, H = 960, 540
OUT = Path(__file__).resolve().parents[1] / "pitch.pdf"

BG = HexColor("#0d1117")
PANEL = HexColor("#151b23")
LINE = HexColor("#2a3441")
TEXT = HexColor("#e6edf3")
MUTED = HexColor("#8b98a7")
ACCENT = HexColor("#4f8cff")
OK = HexColor("#3fb68b")
WARN = HexColor("#e3b341")
DANGER = HexColor("#f06a6a")

c = canvas.Canvas(str(OUT), pagesize=(W, H))
c.setTitle("GrantMilestones: milestone-gated grant treasuries on Cardano")
c.setAuthor("Jahanzeb Mohsin")
page_no = 0


def wrap(text, font, size, width):
    words, lines, line = text.split(), [], ""
    for w in words:
        trial = f"{line} {w}".strip()
        if c.stringWidth(trial, font, size) <= width:
            line = trial
        else:
            lines.append(line)
            line = w
    if line:
        lines.append(line)
    return lines


def para(text, x, y, width, size=16, color=TEXT, font="Helvetica", leading=1.35):
    c.setFont(font, size)
    c.setFillColor(color)
    for line in wrap(text, font, size, width):
        c.drawString(x, y, line)
        y -= size * leading
    return y


def slide(title, kicker=None):
    global page_no
    if page_no:
        c.showPage()
    page_no += 1
    c.setFillColor(BG)
    c.rect(0, 0, W, H, stroke=0, fill=1)
    c.setFillColor(ACCENT)
    c.rect(0, H - 6, W, 6, stroke=0, fill=1)
    if kicker:
        c.setFont("Helvetica-Bold", 12)
        c.setFillColor(ACCENT)
        c.drawString(56, H - 58, kicker.upper())
    if title:
        c.setFont("Helvetica-Bold", 30)
        c.setFillColor(TEXT)
        c.drawString(56, H - 96, title)
    c.setFont("Helvetica", 10)
    c.setFillColor(MUTED)
    c.drawString(56, 24, "GrantMilestones · Cardano DevX Hackathon 2026")
    c.drawRightString(W - 56, 24, str(page_no))


def box(x, y, w, h, fill=PANEL, stroke=LINE, r=12):
    c.setFillColor(fill)
    c.setStrokeColor(stroke)
    c.setLineWidth(1)
    c.roundRect(x, y, w, h, r, stroke=1, fill=1)


def card(x, y, w, h, heading, body, color=ACCENT, size=13):
    box(x, y, w, h)
    c.setFillColor(color)
    c.rect(x, y + h - 4, w, 4, stroke=0, fill=1)
    c.setFont("Helvetica-Bold", 16)
    c.setFillColor(TEXT)
    c.drawString(x + 18, y + h - 34, heading)
    para(body, x + 18, y + h - 60, w - 36, size=size, color=MUTED)


def arrow(x1, y1, x2, y2, color=MUTED):
    c.setStrokeColor(color)
    c.setLineWidth(2)
    c.line(x1, y1, x2, y2)
    import math

    a = math.atan2(y2 - y1, x2 - x1)
    p = c.beginPath()
    p.moveTo(x2, y2)
    p.lineTo(x2 - 10 * math.cos(a - 0.4), y2 - 10 * math.sin(a - 0.4))
    p.lineTo(x2 - 10 * math.cos(a + 0.4), y2 - 10 * math.sin(a + 0.4))
    p.close()
    c.setFillColor(color)
    c.drawPath(p, stroke=0, fill=1)


def table(x, y, cols, rows, widths, size=13, row_h=30, head_color=MUTED):
    c.setFont("Helvetica-Bold", size)
    c.setFillColor(head_color)
    cx = x
    for col, w in zip(cols, widths):
        c.drawString(cx, y, col)
        cx += w
    y -= 12
    c.setStrokeColor(LINE)
    c.line(x, y, x + sum(widths), y)
    for row in rows:
        y -= row_h - 8
        cx = x
        for i, (cell, w) in enumerate(zip(row, widths)):
            c.setFont("Helvetica-Bold" if i == 0 else "Helvetica", size)
            c.setFillColor(TEXT if i == 0 else MUTED)
            c.drawString(cx, y, cell)
            cx += w
        y -= 8
        c.line(x, y, x + sum(widths), y)
    return y


# 1. Title ---------------------------------------------------------------
slide(None)
c.setFont("Helvetica-Bold", 52)
c.setFillColor(TEXT)
c.drawString(56, 330, "GrantMilestones")
para(
    "Milestone-gated grant treasuries on Cardano. Funds are locked once, released "
    "only when a milestone is approved, streamed to the builder, and returned to "
    "the funder when a milestone is missed.",
    56, 280, 760, size=20, color=MUTED,
)
c.setFont("Helvetica-Bold", 14)
c.setFillColor(ACCENT)
c.drawString(56, 150, "Team: Jahanzeb Mohsin (solo)")
c.setFont("Helvetica", 14)
c.setFillColor(MUTED)
c.drawString(56, 128, "Built with cardano-init, Aiken and IOG's contracts-library · deployed on preprod")

# 2. Problem -------------------------------------------------------------
slide("Grant money moves on trust, not on delivery", "The problem")
cw, ch, gy = 270, 210, 170
card(56, gy, cw, ch, "Paid up front",
     "Many grants pay a large share before any work ships. When a project stalls, "
     "the money is gone and there is no on-chain way to get it back.", DANGER, size=15)
card(56 + cw + 25, gy, cw, ch, "Paid by hand",
     "Milestone payouts wait on multisig holders to coordinate, which delays builders "
     "and costs administrators time every month.", WARN, size=15)
card(56 + 2 * (cw + 25), gy, cw, ch, "Hard to audit",
     "Who approved what, on which evidence, lives in spreadsheets and chat threads. "
     "Communities funding public goods cannot verify it.", MUTED, size=15)
para("Treasuries, foundations, DAOs and accelerators all hit the same three problems.",
     56, 100, 840, size=15, color=MUTED)

# 3. Solution ------------------------------------------------------------
slide("Lock once. Release per milestone. Stream. Claw back.", "The product")
items = [
    ("Locked", "The whole grant sits in a script, not a wallet. Nobody, not even the "
     "approver, can send it anywhere except the grantee's stream or the funder's refund address.", ACCENT),
    ("Evidence first", "The grantee posts evidence (an IPFS CID) on-chain before each "
     "deadline. Approval is public and tied to that evidence.", OK),
    ("Streamed, not dumped", "Each approved tranche goes into IOG's linear vesting "
     "contract and vests over a set period, for steady payouts.", WARN),
    ("Missed? Refunded.", "After a missed deadline the remaining funds go back to the "
     "refund address fixed at creation, even if an approver key leaks.", DANGER),
]
for i, (h, b, col) in enumerate(items):
    x = 56 + (i % 2) * 430
    y = 250 - (i // 2) * 150
    card(x, y, 410, 135, h, b, col, size=14)

# 4. How it works --------------------------------------------------------
slide("How a grant flows", "Architecture")
steps = [("Fund", "funder locks total,\nmints grant token,\npays fee"),
         ("Submit", "grantee posts\nevidence before\nthe deadline"),
         ("Approve", "key, M-of-N committee\nor DAO vote\n(withdraw-0)"),
         ("Vesting", "library linear\nvesting stream\nfor the grantee"),
         ("Claim", "grantee claims\nwhat has vested")]
bx, by, bw, bh, gap = 56, 300, 142, 110, 33
for i, (h, b) in enumerate(steps):
    x = bx + i * (bw + gap)
    box(x, by, bw, bh)
    c.setFont("Helvetica-Bold", 17)
    c.setFillColor(ACCENT if i < 3 else OK)
    c.drawString(x + 14, by + bh - 30, h)
    c.setFont("Helvetica", 12)
    c.setFillColor(MUTED)
    for j, line in enumerate(b.split("\n")):
        c.drawString(x + 14, by + bh - 52 - j * 16, line)
    if i < len(steps) - 1:
        arrow(x + bw + 4, by + bh / 2, x + bw + gap - 4, by + bh / 2)
# clawback branch
box(56 + bw + gap, 150, bw * 2 + gap, 80, fill=HexColor("#2a1519"), stroke=DANGER)
c.setFont("Helvetica-Bold", 17)
c.setFillColor(DANGER)
c.drawString(56 + bw + gap + 14, 200, "Deadline missed: Clawback")
c.setFont("Helvetica", 12)
c.setFillColor(MUTED)
c.drawString(56 + bw + gap + 14, 178, "rest goes to the refund address, token burned")
arrow(56 + bw + gap + 60, by - 4, 56 + bw + gap + 60, 234, DANGER)
para("A protocol Settings UTxO (contracts-library) holds the pause switch and the fee. Pausing stops new grants "
     "only and never traps funds: submit, approve, clawback and claims keep working.",
     56, 110, 850, size=13, color=MUTED)

# 5. Built on the library -----------------------------------------------
slide("Built on IOG's contracts-library", "Correct use of the stack")
rows = [
    ("Linear vesting", "every approved tranche is a standard vesting UTxO; claims use the library's claimParts"),
    ("Settings (typed)", "protocol config: pause flag, fee (capped at 5% on-chain), fee address"),
    ("Settings + smart wallet", "committee members and threshold; signed_m_of_n check"),
    ("Authorization", "grantee / approver are credentials: a key signs, a script runs as withdraw-0"),
    ("DAO effects", "a DAO proposal's winner can be a grant's approver"),
    ("withdraw_zero", "approver scripts register their stake credential (CIP-69 publish)"),
]
table(56, 400, ["Library part", "How GrantMilestones uses it"], rows, [210, 640], size=13, row_h=40)
para("Scaffolded with cardano-init (Aiken + MeshJS + Yaci DevKit). Aiken library and npm package are pinned to the same v0.2.0.",
     56, 90, 850, size=13, color=MUTED)

# 6. Security ------------------------------------------------------------
slide("Security by construction, verified by tests", "Security")
card(56, 170, 410, 230, "Invariants (spec/grants.md)",
     "Conservation: value leaves only as the current tranche (to vesting) or as a full refund. "
     "Refunds go only to the address fixed at creation. One grant per transaction (no double "
     "satisfaction). A unique token marks every real grant. No junk tokens. The fee is capped "
     "on-chain whatever Settings says.", OK, size=14)
card(494, 170, 410, 230, "Evidence",
     "Three independent reviews (value flow, authorization and time, library fit); every finding "
     "fixed or documented in SECURITY.md, each with a test. 117 Aiken tests (108 unit, 9 "
     "property-based) attack every rule, plus 48 off-chain tests and a devnet end-to-end run "
     "for a key approver and a 2-of-3 committee.", ACCENT, size=14)
para("Trust model: the approver decides whether work is done, within a fixed window. A DAO vote approves "
     "only the grant it names. An expired milestone can be returned by anyone, only to the funder.",
     56, 110, 850, size=13, color=MUTED)

# 7. Business model ------------------------------------------------------
slide("Business model: a small fee on grant volume", "Profitability")
para("Every grant pays a protocol fee, in basis points of its total, at creation. The rate lives in "
     "Settings (default 1%, never more than 5%). Users pay their own transaction fees, so a grant "
     "costs the operator almost nothing.", 56, 400, 850, size=14, color=MUTED)
rows = [
    ("Pilot", "$250k", "1.0%", "$2.5k", "$1.8k", "$0.7k"),
    ("One ecosystem", "$2M", "1.0%", "$20k", "$12k", "$8k"),
    ("Several programs", "$10M", "0.75%", "$75k", "$36k", "$39k"),
    ("White-label at scale", "$40M", "0.5%", "$200k", "$90k", "$110k"),
]
table(56, 320, ["Scenario (per year)", "Grant volume", "Fee", "Revenue", "Costs*", "Margin"],
      rows, [210, 140, 90, 120, 120, 150], size=13, row_h=36)
para("*Costs: $1.8k/yr base (indexer API, hosting), plus amortised audits and support as volume grows. "
     "Illustrative model from these assumptions, not a forecast. Break-even: about $15k of grant volume a month at 1%.",
     56, 105, 850, size=12, color=MUTED)

# 8. Customers & go-to-market -------------------------------------------
slide("Who pays, and how we reach them", "Market")
card(56, 200, 270, 200, "Treasury & foundations",
     "On-chain treasury withdrawals and ecosystem funds need accountable, milestone-based "
     "payouts that anyone can audit.", ACCENT, size=15)
card(345, 200, 270, 200, "DAOs & accelerators",
     "Committees approve with M-of-N signatures, or let a DAO vote pick the approver. "
     "No custom contract work.", OK, size=15)
card(634, 200, 270, 200, "White-label",
     "Each partner gets its own Settings instance: its own fee address, rate and pause "
     "switch. Same scripts, their brand.", WARN, size=15)
para("Go-to-market: pilot with one grant committee on preprod, then a mainnet program paid in ada or "
     "stablecoins, with a public dashboard every funder and community member can check.", 56, 120, 850,
     size=14, color=MUTED)

# 9. Roadmap -------------------------------------------------------------
slide("Roadmap", "What's next")
phases = [
    ("Now (hackathon)", "Live on preprod: key, 2-of-3 committee (browser co-signing) & DAO-vote approvals, "
     "tUSD stablecoins, key-less dashboard, terms verifier, demo video & security review", OK),
    ("Q1", "Pilot with a Cardano grant committee on preprod; IPFS file upload; DAO proposal creation UI", ACCENT),
    ("Q2", "Independent audit; mainnet launch (ada, USDM, iUSD); reporting and CSV exports", WARN),
    ("Q3+", "White-label partners; partial milestone approvals; analytics for treasuries and funders", MUTED),
]
y = 390
for h, b, col in phases:
    c.setFillColor(col)
    c.circle(76, y + 6, 8, stroke=0, fill=1)
    c.setFont("Helvetica-Bold", 17)
    c.setFillColor(TEXT)
    c.drawString(100, y, h)
    para(b, 280, y, 620, size=14, color=MUTED)
    y -= 72
c.setStrokeColor(LINE)
c.setLineWidth(2)
c.line(76, 396, 76, 396 - 3 * 72)

# 10. Close --------------------------------------------------------------
slide(None)
c.setFont("Helvetica-Bold", 40)
c.setFillColor(TEXT)
c.drawString(56, 320, "Fund outcomes, not promises.")
para("GrantMilestones turns any Cardano grant program into a transparent, milestone-gated, "
     "self-refunding treasury, built on IOG's open-source contracts-library.",
     56, 270, 800, size=18, color=MUTED)
c.setFont("Helvetica", 14)
c.setFillColor(ACCENT)
c.drawString(56, 150, "grant-milestones.vercel.app  ·  youtu.be/qo3oYXt8Y78  ·  github.com/JahanzaibMohsin9/grant-milestones")
c.setFillColor(MUTED)
c.drawString(56, 126, "Jahanzeb Mohsin · Cardano DevX Hackathon 2026")

c.save()
print(f"wrote {OUT}")
