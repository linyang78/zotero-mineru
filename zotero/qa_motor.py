"""Generate and check a synthetic two-column PMSM paper and its review cases."""

import argparse
import hashlib
import json
import math
import re
from contextlib import closing
from pathlib import Path

import pypdfium2 as pdfium
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas

WIDTH, HEIGHT = 612, 792
LEFT, RIGHT, COL = 40, 322, 250
INK, ACCENT, RULE = map(HexColor, ("#172535", "#106474", "#B8CAD0"))


def _math(c, x, y, text, size=13):
    # A tiny set of typesetting marks for the handwritten displays, independent of the LaTeX answers.
    runs = []
    for mark, token in re.findall(r"([_^@]?)(\{[^{}]+\}|.)", text):
        normal = token.startswith("{") or not token.isalpha()
        font = "Times-Roman" if normal else "Times-Italic"
        word = token.strip("{}")
        points = .7*size if mark in ("_", "^") else size
        runs.append((mark, word, font, points, stringWidth(word, font, points)))
    width = sum(r[-1] for r in runs)
    assert width < COL-27, text
    x -= width / 2
    for mark, word, font, points, advance in runs:
        if word == "3/2":
            c.setFont("Times-Roman", size*.76)
            c.drawCentredString(x+advance/2, y+5, "3")
            c.line(x+2,y+3,x+advance-2,y+3)
            c.drawCentredString(x+advance/2, y-5, "2")
            x += advance
            continue
        shift = {"_":-3.3, "^":5.6}.get(mark, 0)
        c.setFont(font, points)
        c.drawString(x, y+shift, word)
        if mark == "@":
            c.line(x, y-2.2, x+advance, y-2.2)
        x += advance


def _matrix(c, x, y, width, rows, spacing=20):
    height = len(rows)*spacing
    for edge, dx in ((x,4), (x+width,-4)):
        c.lines([(edge+dx,y+height/2,edge,y+height/2), (edge,y+height/2,edge,y-height/2),
                 (edge,y-height/2,edge+dx,y-height/2)])
    for r, row in enumerate(rows):
        for col, value in enumerate(row):
            cx = x + width*(col+.5)/len(row)
            cy = y + (len(rows)/2-r-.5)*spacing
            if "/" in value:
                top, bottom = value.split("/")
                if top.startswith("−"):
                    _math(c,cx-11,cy-4,"−",11)
                    top = top[1:]
                _math(c,cx,cy+2,top,10)
                c.line(cx-6,cy,cx+6,cy)
                _math(c,cx,cy-9,bottom,10)
            else:
                _math(c,cx,cy-4,value,12)


def _draw_transform(c, left, y, clarke):
    _matrix(c,left+4,y,26,[["i_α"],["i_β"]] if clarke else [["i_d"],["i_q"]])
    _math(c,left+41,y-4,"=")
    if clarke:
        _math(c,left+55,y+2,"2",11)
        c.line(left+49,y,left+61,y)
        _math(c,left+55,y-10,"3",11)
        _matrix(c,left+67,y,114,[["1","−1/2","−1/2"],["0","√3/2","−√3/2"]],27)
        _matrix(c,left+189,y,25,[["i_a"],["i_b"],["i_c"]])
    else:
        _matrix(c,left+53,y,119,[["{cos} θ_e","{sin} θ_e"],["−{sin} θ_e","{cos} θ_e"]])
        _matrix(c,left+182,y,26,[["i_α"],["i_β"]])


def _axes(c):
    x, y = LEFT+121, 148
    c.setLineWidth(.75)
    c.setFont("Times-Italic",11)
    for degrees, length, label in [(0,87,"α"), (90,72,"β"), (30,88,"d"), (120,78,"q"), (138.435,85,"i")]:
        a = math.radians(degrees)
        dx, dy = math.cos(a), math.sin(a)
        tx, ty = x+length*dx, y+length*dy
        c.setStrokeColor(ACCENT if degrees not in (0,90) else RULE)
        c.setDash([3,2] if label in ("d","q") else [])
        c.line(x-16*dx,y-16*dy,tx,ty)
        c.setDash([])
        for sign in (-1,1):
            c.line(tx,ty,tx-6*dx+2*sign*dy,ty-6*dy-2*sign*dx)
        c.drawCentredString(tx+11*dx,ty+11*dy-3,label)
    c.arc(x-28,y-28,x+28,y+28,0,30)
    c.drawString(x+34,y+5,"30°")


def _sweep(c):
    c.setStrokeColor(RULE)
    c.setLineWidth(.7)
    c.grid([RIGHT,RIGHT+70,RIGHT+165,RIGHT+COL], [455,432,410,388,366])
    for i,row in enumerate([("Current (A)","Torque (N m)","Loss (W)"),
                            ("3.00","1.386","2.34"),("6.00","2.772","7.20"),("9.00","4.158","15.30")]):
        c.setFont("Helvetica-Bold" if i==0 else "Helvetica",9)
        for x, s in zip([35,117,207],row):
            c.drawCentredString(RIGHT+x,440-22*i,s)
    x, y = RIGHT+36, 169
    c.setFont("Helvetica",9)
    for torque in range(5):
        c.line(x,y+30*torque,x+186,y+30*torque)
        c.drawRightString(x-6,y-3+30*torque,str(torque))
    c.setStrokeColor(INK)
    c.line(x,y,x,y+138)
    c.line(x,y,x+186,y)
    c.drawString(x-10,y+146,"Torque (N m)")
    c.drawCentredString(x+93,y-31,"Quadrature current (A)")
    c.setStrokeColor(ACCENT)
    c.setLineWidth(1.3)
    c.line(x,y,x+180,y+30*4.158)
    for current in (0,3,6,9):
        c.drawCentredString(x+20*current,y-14,str(current))
        if current:
            c.circle(x+20*current,y+30*.462*current,2.6,stroke=0,fill=1)


def _paper(c):
    equations, references = [], []
    def heading(page, title, lead):
        c.setFillColor(ACCENT)
        c.setFont("Helvetica-Bold",9)
        c.drawString(LEFT,752,"MOTOR DRIVE NOTES    /    SYNTHETIC CASE 01")
        c.drawRightString(WIDTH-LEFT,752,f"{page} / 2")
        c.setStrokeColor(RULE)
        c.line(LEFT,740,WIDTH-LEFT,740)
        c.line(306,55,306,655)
        c.setFillColor(INK)
        c.setFont("Times-Bold",23)
        c.drawString(LEFT,708,title)
        c.setFont("Times-Roman",11)
        c.drawString(LEFT,684,lead)
        c.setFont("Helvetica",8)
        c.drawString(LEFT,29,"Analytical example with synthetic inputs and calculated values.")
        c.setLineWidth(.72)
        c.setStrokeColor(INK)

    def section(x,y,text):
        c.setFont("Helvetica-Bold",11)
        c.setFillColor(ACCENT)
        c.drawString(x,y,text)
        c.setFillColor(INK)

    def body(x,y,text,limit):
        lines = simpleSplit(text,"Times-Roman",11,COL)
        assert y - 14*(len(lines)-1) >= limit, text
        c.setFont("Times-Roman",11)
        for i,line in enumerate(lines):
            c.drawString(x,y-14*i,line)
        for number in re.findall(r"(?:Eq\.|Equation) \((\d+)\)",text):
            references.append({"page":page, "column":"left" if x == LEFT else "right",
                               "tag":int(number), "text":text})

    def formula(x,y,tag,key,text,latex,*,continuation=False):
        c.setStrokeColor(INK)
        if tag in (1,2):
            _draw_transform(c,x,y,tag==1)
        else:
            _math(c,x+110,y-4,text,12.5)
        if tag!=9 or continuation:
            c.setFont("Times-Roman",11)
            c.drawRightString(x+COL-3,y-4,f"({tag})")
        dy = {1:35,2:26}.get(tag,15)
        bbox = [x/WIDTH, (HEIGHT-y-dy)/HEIGHT, (x+COL)/WIDTH, (HEIGHT-y+dy)/HEIGHT]
        region = {"page":page, "column":"left" if x == LEFT else "right",
                  "bbox":[round(v,6) for v in bbox], "fragment":latex}
        if continuation:
            row = equations[-1]
            assert row["tag"] == tag
            row["parts"].append(region)
            row["latex"] += latex
        else:
            equations.append({"tag":tag, "id":key, "latex":latex, "parts":[region],
                              "page":page, "column":region["column"], "bbox":region["bbox"]})

    page=1
    heading(1,"Current and torque in a salient-pole motor",
            "A two-axis calculation for a four-pole-pair permanent-magnet synchronous motor at a steady operating point.")
    section(LEFT,645,"1   From phase currents to rotating axes")
    body(LEFT,621,"The phase currents sum to zero. Equation (1) uses the amplitude-invariant Clarke transform. The phase order is a, b, c.",579)
    formula(LEFT,535,1,"clarke","",
            r"\begin{bmatrix}i_\alpha\\i_\beta\end{bmatrix}=\frac{2}{3}"
            r"\begin{bmatrix}1&-\frac{1}{2}&-\frac{1}{2}\\0&\frac{\sqrt{3}}{2}&-\frac{\sqrt{3}}{2}\end{bmatrix}"
            r"\begin{bmatrix}i_a\\i_b\\i_c\end{bmatrix}")
    body(LEFT,473,"In the Park transform of Eq. (2), the direct axis follows the rotor flux. The quadrature axis leads by 90 electrical degrees. The lower left entry is negative.",430)
    formula(LEFT,387,2,"park","",
            r"\begin{bmatrix}i_d\\i_q\end{bmatrix}="
            r"\begin{bmatrix}\cos\theta_e&\sin\theta_e\\-\sin\theta_e&\cos\theta_e\end{bmatrix}"
            r"\begin{bmatrix}i_\alpha\\i_\beta\end{bmatrix}")
    body(LEFT,337,"An underline identifies a complex space vector. The imaginary unit is j. Figure 1 shows the same current in the stationary and rotating frames.",295)
    formula(LEFT,263,3,"space-vector","@i_s = i_α + {j} i_β",r"\underline{i}_s=i_\alpha+\mathrm{j}i_\beta")
    _axes(c)
    body(LEFT,75,"Figure 1. The direct axis leads the stationary horizontal axis by 30 electrical degrees.",55)

    section(RIGHT,645,"2   Flux linkage and electromagnetic torque")
    body(RIGHT,621,"Apply Eq. (1) to phase currents of -4.732, 6.000 and -1.268 A. At 30 electrical degrees, Eq. (2) gives direct and quadrature currents of -2.00 and 6.00 A.",578)
    formula(RIGHT,548,4,"rotating-vector","@i_r = i_d + {j} i_q = @i_s ({cos} θ_e − {j} {sin} θ_e)",
            r"\underline{i}_r=i_d+\mathrm{j}i_q=\underline{i}_s(\cos\theta_e-\mathrm{j}\sin\theta_e)")
    body(RIGHT,508,"The direct and quadrature inductances are 1.90 and 2.90 mH. The permanent magnet contributes 0.075 Wb of flux linkage along the direct axis.",465)
    formula(RIGHT,430,5,"flux","@ψ_r = (ψ_m + L_d i_d) + {j} L_q i_q",
            r"\underline{\psi}_r=(\psi_m+L_di_d)+\mathrm{j}L_qi_q")
    body(RIGHT,392,"The asterisk in Eq. (6) denotes complex conjugation. Taking the imaginary part of the product gives the signed torque for p pole pairs.",349)
    formula(RIGHT,318,6,"conjugate","T_e = {3/2} p {Im}(@ψ_r^* @i_r)",
            r"T_e=\frac{3}{2}p\operatorname{Im}(\underline{\psi}_r^{*}\underline{i}_r)")
    formula(RIGHT,275,7,"torque","T_e = {3/2} p [ψ_m i_q + (L_d − L_q) i_d i_q]",
            r"T_e=\frac{3}{2}p[\psi_m i_q+(L_d-L_q)i_di_q]")
    body(RIGHT,237,"In Eq. (7) the inductance difference and the direct current are both negative. The resulting reluctance torque adds to the magnet torque.",194)
    formula(RIGHT,165,8,"torque-value","T_e = (2.700 + 0.072) {N m} = 2.772 {N m}",
            r"T_e=(2.700+0.072)\,\mathrm{N\,m}=2.772\,\mathrm{N\,m}")
    body(RIGHT,128,"The input power balance in Eq. (9) continues on the next page. We neglect core and mechanical losses.",98)
    formula(RIGHT,68,9,"power-balance","P_{in} = {3/2} (v_d i_d + v_q i_q)",
            r"P_{\mathrm{in}}=\frac{3}{2}(v_di_d+v_qi_q)")
    c.showPage()
    page=2
    heading(2,"Power balance and a current sweep",
            "The steady-state voltage model gives an independent check on the sign and magnitude of the torque.")
    formula(LEFT,638,9,"power-balance","= T_e ω_m + {3/2} R_s (i_d^2 + i_q^2)",
            r"=T_e\omega_m+\frac{3}{2}R_s(i_d^2+i_q^2)",continuation=True)
    body(LEFT,601,"The first term on this line is mechanical power. The second term is copper loss. All dq quantities use peak phase values.",558)
    section(LEFT,528,"3   Check against the terminal voltages")
    body(LEFT,504,"The mechanical speed is 100 rad/s. With four pole pairs, Eq. (10) gives the electrical speed.",476)
    formula(LEFT,441,10,"speed","ω_e = p ω_m = 400 {rad s}^{−1}",
            r"\omega_e=p\omega_m=400\,\mathrm{rad\,s^{-1}}")
    body(LEFT,402,"The winding resistance is 0.120 ohm per phase. With steady currents, the derivative terms vanish.",374)
    formula(LEFT,339,11,"d-voltage","v_d = R_s i_d − ω_e L_q i_q = −7.20 {V}",
            r"v_d=R_si_d-\omega_e L_qi_q=-7.20\,\mathrm{V}")
    formula(LEFT,300,12,"q-voltage","v_q = R_s i_q + ω_e (ψ_m + L_d i_d) = 29.20 {V}",
            r"v_q=R_si_q+\omega_e(\psi_m+L_di_d)=29.20\,\mathrm{V}")
    body(LEFT,261,"Substitute Eq. (11) and Eq. (12) into Eq. (9). The two power calculations agree to the precision shown.",232)
    formula(LEFT,201,13,"input-power","P_{in} = {3/2} {Re}(@v_r @i_r^*) = 284.4 {W}",
            r"P_{\mathrm{in}}=\frac{3}{2}\operatorname{Re}(\underline{v}_r\underline{i}_r^{*})=284.4\,\mathrm{W}")
    formula(LEFT,163,14,"loss","P_{Cu} = {3/2} R_s (i_d^2 + i_q^2) = 7.20 {W}",
            r"P_{\mathrm{Cu}}=\frac{3}{2}R_s(i_d^2+i_q^2)=7.20\,\mathrm{W}")
    formula(LEFT,125,15,"mechanical-power","P_{em} = T_e ω_m = 277.2 {W}",
            r"P_{\mathrm{em}}=T_e\omega_m=277.2\,\mathrm{W}")
    body(LEFT,87,"Subtracting the loss in Eq. (14) from input power recovers the mechanical power in Eq. (15).",57)
    section(RIGHT,645,"4   Quadrature current sensitivity")
    body(RIGHT,620,"Hold the direct current at -2.00 A. The slope of torque against quadrature current follows directly from Eq. (7).",578)
    formula(RIGHT,548,16,"torque-slope","K_t = {3/2} p [ψ_m + (L_d − L_q) i_d]",
            r"K_t=\frac{3}{2}p[\psi_m+(L_d-L_q)i_d]")
    body(RIGHT,511,"Equation (16) gives 0.462 N m per ampere. Table 1 lists calculated torque and winding loss.",481)
    section(RIGHT,466,"Table 1. Calculated operating points")
    _sweep(c)
    body(RIGHT,110,"Figure 2. Torque is linear in quadrature current at fixed direct current. The middle point reproduces the torque in Eq. (8).",68)
    c.showPage()
    return equations, references


def _cases(equations):
    def display(n):
        return "$$" + equations[n-1]["latex"] + r"\tag{" + str(n) + "}$$"

    cases = []
    def add(name, verdict, category, source, corrected=None):
        cases.append(dict(id=name, verdict=verdict, category=category, markdown=source,
                          reference=corrected or source))

    add("clean-article", "clean", "numbering", "\n\n".join(display(i) for i in range(1,17)))
    add("equivalent-brackets", "clean", "matrix", display(2).replace("bmatrix","pmatrix"))
    add("correct-reference", "clean", "reference", "Torque follows Eq. (7).\n\n"+display(7))
    add("mismatched-environments", "error", "matrix-delimiter",
        display(2).replace(r"\end{bmatrix}",r"\end{pmatrix}",1),display(2))
    add("missing-cell", "error", "matrix-columns",
        display(1).replace(r"&-\frac{1}{2}", "", 1),display(1))
    add("unbalanced-index", "error", "brace",
        display(14).replace(r"\mathrm{Cu}", r"\mathrm{Cu", 1),display(14))
    add("repeated-number", "error", "duplicate-tag",
        display(6)+"\n\n"+display(7).replace(r"\tag{7}",r"\tag{6}"),display(6)+"\n\n"+display(7))
    add("unnumbered-middle", "review", "missing-tag",
        "\n\n".join(display(i) for i in (5,6,7)).replace(r"\tag{6}", ""),
        "\n\n".join(display(i) for i in (5,6,7)))
    add("nonexistent-reference", "review", "reference", "Torque follows Eq. (77).\n\n"+display(7),
        "Torque follows Eq. (7).\n\n"+display(7))
    add("park-sign", "review", "sign",display(2).replace(r"-\sin",r"\sin"),display(2))
    add("lost-conjugate", "review", "conjugation",display(6).replace("^{*}",""),display(6))
    add("swapped-index", "review", "subscript",display(11).replace("L_q","L_d"),display(11))
    add("wrong-unit", "review", "unit",display(12).replace(r"\mathrm{V}",r"\mathrm{W}"),display(12))
    split = equations[8]["parts"][0]["fragment"]
    add("two-page-display", "review", "cross-page",display(9).replace(split, split+"\n"),display(9))
    cases[-1]["page_starts"] = [0, len(split)+3]
    add("interleaved-columns", "review", "reading-order",
        "\n\n".join(display(i) for i in (1,4,2,5,3,6)), "\n\n".join(display(i) for i in range(1,7)))
    cases[-1]["columns"] = ["left","right","left","right","left","right"]
    return cases


def _check_values():
    theta = math.pi/6
    d, q = -2, 6
    alpha, beta = d*math.cos(theta)-q*math.sin(theta), d*math.sin(theta)+q*math.cos(theta)
    phases = [alpha, -.5*alpha+math.sqrt(3)*beta/2, -.5*alpha-math.sqrt(3)*beta/2]
    assert [round(v,3) for v in phases] == [-4.732,6,-1.268]
    assert math.isclose(math.cos(theta)*alpha+math.sin(theta)*beta, d)
    assert math.isclose(-math.sin(theta)*alpha+math.cos(theta)*beta, q)
    flux = complex(.075+.0019*d, .0029*q)
    torque = 1.5*4*(flux.conjugate()*complex(d,q)).imag
    voltage = .12*complex(d,q)+400j*flux
    assert round(torque,3)==2.772 and round(voltage.real,2)==-7.20 and round(voltage.imag,2)==29.20
    assert math.isclose(1.5*(voltage*complex(d,-q)).real, torque*100+7.2)
    for current, value, loss in [(3,1.386,2.34),(6,2.772,7.2),(9,4.158,15.30)]:
        assert math.isclose(1.5*4*(.075+(.0019-.0029)*d)*current, value)
        assert math.isclose(1.5*.12*(d*d+current*current),loss)


def make_motor_fixture(folder: Path):
    """Write the reference PDF, annotated regions and JSON cases into a new output folder."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    pdf = folder / "motor-reference.pdf"
    labels = folder / "motor-reference.json"
    crops = folder / "motor-regions"
    if any(file.exists() for file in (pdf,labels,crops)):
        raise FileExistsError("Choose a fresh fixture directory")
    _check_values()
    with pdf.open("xb") as output:
        c = Canvas(output,pagesize=(WIDTH,HEIGHT), invariant=1)
        c.setTitle("Synthetic PMSM current and torque checks")
        c.setAuthor("Zotero MinerU test fixtures")
        equations, references = _paper(c)
        c.save()
    cases = _cases(equations)
    for row in equations:
        canonical = row["latex"]
        alternate = canonical.replace("bmatrix","pmatrix").replace(r"\frac",r"\tfrac")
        row["accepted"] = [canonical] + ([alternate] if alternate != canonical else [])
    assert [r["tag"] for r in equations] == list(range(1,17))
    assert all(1 <= r["tag"] <= 16 for r in references)
    assert len({r["id"] for r in cases}) == len(cases)
    assert all((r["markdown"]==r["reference"]) == (r["verdict"]=="clean") for r in cases)
    crops.mkdir()
    with pdfium.PdfDocument(pdf) as doc:
        assert len(doc)==2
        for n in (1,2):
            with closing(doc[n-1]) as page, closing(page.get_textpage()) as text:
                assert page.get_size()==(WIDTH, HEIGHT)
                content = text.get_text_bounded()
                assert "MOTOR DRIVE NOTES" in content
                for row in equations:
                    for part in row["parts"]:
                        if part["page"] != n:
                            continue
                        tag = row["tag"]
                        if tag!=9 or n==2:
                            assert f"({tag})" in content
                        x,y,u,v = part["bbox"]
                        assert 0 <= x < u <= 1 and 0 <= y < v <= 1
                        crop = (round(x*WIDTH),round((1-v)*HEIGHT),round((1-u)*WIDTH),round(y*HEIGHT))
                        file = crops / f"p{n}-eq{tag:02}.png"
                        with closing(page.render(scale=2,crop=crop)) as bitmap:
                            image = bitmap.to_pil()
                            assert image.convert("L").getextrema()[0] < 100
                            image.save(file)
                        part["crop"] = file.relative_to(folder).as_posix()
    assert len(list(crops.glob("*.png")))==17
    metadata = {
        "version":1,
        "scope":"Synthetic balanced PMSM, amplitude-invariant Clarke and q-leading Park conventions. "
                "Review flags require manual verification. The cases mutate text only.",
        "coordinates":"One-based pages. Normalized [left,top,right,bottom] from the upper left, including tags. "
                      "Use parts for the two physical regions of Eq. (9). LaTeX contains no display delimiters or tag.",
        "pdf":pdf.name, "sha256":hashlib.sha256(pdf.read_bytes()).hexdigest(),
        "order":["1-left","1-right","2-left","2-right"],
        "figures":[{"page":1,"column":"left","description":"Stationary and rotating axes at 30 degrees"},
                   {"page":2,"column":"right","description":"Torque over quadrature current"}],
        "table":{"page":2,"column":"right","fields":["i_q [A]","T_e [N m]","P_Cu [W]"],
                 "rows":[[3,1.386,2.34],[6,2.772,7.20],[9,4.158,15.30]]},
        "equations":equations, "references":references, "cases":cases
    }
    with labels.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(metadata,output,ensure_ascii=False,indent=2)
        output.write("\n")
    return pdf, labels


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    print(*(path.name for path in make_motor_fixture(parser.parse_args().folder)))
