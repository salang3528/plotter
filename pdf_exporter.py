"""High-precision vector PDF and cleaned DXF exporter optimized for maximum shape & annotation readability."""
from __future__ import annotations

import datetime
import io
import math
import os
from typing import Any

import ezdxf
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.collections import LineCollection
from matplotlib.patches import Polygon, Rectangle

from clustering import get_layout_metrics

MM_TO_INCH = 1.0 / 25.4

_FONT_REG = None
_FONT_BOLD = None


def _get_korean_fonts() -> tuple[font_manager.FontProperties, font_manager.FontProperties]:
    global _FONT_REG, _FONT_BOLD
    if _FONT_REG is not None and _FONT_BOLD is not None:
        return _FONT_REG, _FONT_BOLD

    reg_candidates = [
        r"C:\Windows\Fonts\malgun.ttf",
        r"C:\Windows\Fonts\gulim.ttc",
        r"C:\Windows\Fonts\batang.ttc",
    ]
    bold_candidates = [
        r"C:\Windows\Fonts\malgunbd.ttf",
        r"C:\Windows\Fonts\malgun.ttf",
        r"C:\Windows\Fonts\gulim.ttc",
    ]

    reg_path = next((p for p in reg_candidates if os.path.isfile(p)), None)
    bold_path = next((p for p in bold_candidates if os.path.isfile(p)), reg_path)

    _FONT_REG = font_manager.FontProperties(fname=reg_path) if reg_path else font_manager.FontProperties(family="DejaVu Sans")
    _FONT_BOLD = font_manager.FontProperties(fname=bold_path) if bold_path else font_manager.FontProperties(family="DejaVu Sans", weight="bold")
    return _FONT_REG, _FONT_BOLD


def _map_print_color(hex_color: str, color_mode: str = "clarity", role: str = "geometry") -> str:
    """Resolve crisp print colors separating main part geometry from dimensions and Korean notes."""
    if color_mode == "clarity":
        if role == "dim":
            return "#1d4ed8"      # Crisp engineering cobalt blue for dimension & leader lines
        if role == "dim_text":
            return "#0f172a"      # Deep ink navy for dimension numbers
        if role == "note":
            return "#991b1b"      # High-contrast dark crimson for machining/part notes
        return "#000000"          # Pure jet black for part outlines & holes

    if color_mode == "mono":
        if role == "dim":
            return "#475569"      # Distinct dark slate for dimension lines so part outline pops!
        return "#000000"          # Pure black for part geometry, numbers, and Korean notes

    if color_mode == "original":
        if hex_color.lower() in ("#ffffff", "#f8fafc", "#e2e8f0", "#f1f5f9"):
            return "#000000"
        return hex_color

    # "darkened" mode
    try:
        h = hex_color.lstrip("#")
        r = int(h[0:2], 16)
        g = int(h[2:4], 16)
        b = int(h[4:6], 16)
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        if lum > 165:
            if max(r, g, b) - min(r, g, b) < 28:
                return "#000000"
            r, g, b = int(r * 0.48), int(g * 0.48), int(b * 0.48)
        return f"#{r:02x}{g:02x}{b:02x}"
    except Exception:
        return "#000000"


def _draw_title_block(
    ax: plt.Axes,
    m: dict[str, float],
    meta: dict[str, Any],
    sheet_index: int,
    total_sheets: int,
    fp_reg: font_manager.FontProperties,
    fp_bold: font_manager.FontProperties,
) -> None:
    """Draw bottom-left Notes box (주석란) + bottom-right 3-row Sheet-Metal/Engineering Title Block."""
    ix = m["innerX"]
    iy = m["innerY"]
    th = m["tbH"]
    tw = m["tbW"]
    tx = ix + m["innerW"] - tw
    nw = max(tx - ix, 0.0)

    is_a3 = m["paperW"] > 350 or m["paperH"] > 350
    lbl_sz = 5.2 if is_a3 else 4.6
    val_sz = 8.4 if is_a3 else 7.3
    title_sz = 10.2 if is_a3 else 8.8

    # =========================================================================
    # 1. Bottom-Left Notes Box: 주석 / 가공 특기사항 (NOTES)
    # =========================================================================
    if nw >= 35.0:
        ax.add_patch(Rectangle((ix, iy), nw, th, facecolor="#ffffff", edgecolor="#000000", linewidth=1.2, zorder=10))
        hdr_h = 5.4 if is_a3 else 4.8
        ax.add_patch(Rectangle((ix, iy + th - hdr_h), nw, hdr_h, facecolor="#f1f5f9", edgecolor="#000000", linewidth=0.75, zorder=11))
        ax.text(
            ix + 2.0,
            iy + th - hdr_h * 0.5,
            "주석 / 가공 특기사항 (NOTES)",
            fontproperties=fp_bold,
            fontsize=6.2 if is_a3 else 5.5,
            color="#0f172a",
            ha="left",
            va="center",
            zorder=12,
        )

        notes_raw = str(meta.get("notes") or "").strip()
        if not notes_raw:
            notes_lines = ["• 일반공차: ±0.2mm / 절곡각도: ±1°", "• 가공 후 버(Burr) 및 날카로운 모서리 제거"]
        else:
            notes_lines = [ln.strip() for ln in notes_raw.splitlines() if ln.strip()]

        # Adapt font size generously when there are only 1-3 note lines so the box looks balanced
        n_lines = len(notes_lines)
        avail_h = th - hdr_h - 2.2
        if n_lines <= 2:
            note_pt = 9.4 if is_a3 else 8.0
        elif n_lines <= 4:
            note_pt = 7.8 if is_a3 else 6.7
        elif n_lines <= 6:
            note_pt = 6.4 if is_a3 else 5.5
        else:
            note_pt = 5.2 if is_a3 else 4.6
        line_step = min(avail_h / max(n_lines, 1), 6.2 if n_lines <= 2 else (4.8 if is_a3 else 4.1))
        y_start = iy + th - hdr_h - 1.8

        for i, ln in enumerate(notes_lines[:8]):
            y_pos = y_start - i * line_step
            if y_pos < iy + 1.0:
                break
            ax.text(
                ix + 2.2,
                y_pos,
                ln[:68],
                fontproperties=fp_bold if ("용접" in ln or "마스킹" in ln or "스탠드" in ln or "버링" in ln) else fp_reg,
                fontsize=note_pt,
                color="#991b1b" if ("마스킹" in ln or "용접" in ln) else "#0f172a",
                ha="left",
                va="top",
                zorder=12,
            )

    # =========================================================================
    # 2. Bottom-Right 3-Row Sheet-Metal / Engineering Title Block
    # =========================================================================
    ax.add_patch(Rectangle((tx, iy), tw, th, facecolor="#ffffff", edgecolor="#000000", linewidth=1.25, zorder=10))

    # Row heights (bottom -> mid -> top)
    # Row 0 (bot 31%): 도면번호(품번) | 축척 | 용지 | 출력날짜 | 시트
    # Row 1 (mid 31%): 재질(MAT.) | 두께(T) | 수량(QTY) | 표면처리/도장(FINISH)
    # Row 2 (top 38%): 프로젝트 | 도면명(품명) | 작성 / 검토 / 승인
    r0 = th * 0.31
    r1 = th * 0.31
    y1 = iy + r0
    y2 = iy + r0 + r1
    y3 = iy + th

    ax.plot([tx, tx + tw], [y1, y1], color="#000000", linewidth=0.75, zorder=11)
    ax.plot([tx, tx + tw], [y2, y2], color="#000000", linewidth=0.8, zorder=11)

    # Top row dividers
    t1 = tx + tw * 0.24
    t2 = tx + tw * 0.74
    t3 = tx + tw * 0.826
    t4 = tx + tw * 0.913
    for x in (t1, t2):
        ax.plot([x, x], [y2, y3], color="#000000", linewidth=0.75, zorder=11)
    for x in (t3, t4):
        ax.plot([x, x], [y2, y3], color="#000000", linewidth=0.45, zorder=11)

    # Mid row dividers (Material | Thickness | Qty | Finish)
    m1 = tx + tw * 0.24
    m2 = tx + tw * 0.42
    m3 = tx + tw * 0.64
    for x in (m1, m2, m3):
        ax.plot([x, x], [y1, y2], color="#000000", linewidth=0.75, zorder=11)

    # Bottom row dividers (DwgNo | Scale | Size | Date | Sheet)
    b1 = tx + tw * 0.30
    b2 = tx + tw * 0.50
    b3 = tx + tw * 0.66
    b4 = tx + tw * 0.88
    for x in (b1, b2, b3, b4):
        ax.plot([x, x], [iy, y1], color="#000000", linewidth=0.75, zorder=11)

    def cell(x0: float, y0: float, x1: float, y_hi: float, label: str, value: str, v_size: float = val_sz, bold: bool = False, color: str = "#000000") -> None:
        ax.text(
            x0 + 1.1,
            y_hi - 0.75,
            label,
            fontproperties=fp_reg,
            fontsize=lbl_sz,
            color="#475569",
            ha="left",
            va="top",
            zorder=12,
        )
        ax.text(
            (x0 + x1) * 0.5,
            y0 + (y_hi - y0) * 0.33,
            str(value or "-"),
            fontproperties=fp_bold if bold else fp_reg,
            fontsize=v_size,
            color=color,
            ha="center",
            va="center",
            zorder=12,
        )

    today_str = meta.get("printDate") or datetime.date.today().strftime("%Y-%m-%d")
    project = meta.get("project") or meta.get("company") or "도면 정리 프로젝트"
    title = meta.get("title") or f"도면 {sheet_index}"
    dwg_no = meta.get("drawingNo") or f"DWG-{sheet_index:03d}"
    scale_lbl = meta.get("scaleLabel") or "NS"
    orient_kr = "가로" if meta.get("orientation", "landscape") == "landscape" else "세로"
    paper_lbl = f"{meta.get('paper', 'A4')} {orient_kr}"
    author = meta.get("author") or "-"
    checker = meta.get("checker") or "-"
    approver = meta.get("approver") or "-"
    material = meta.get("material") or "-"
    thickness = meta.get("thickness") or "-"
    quantity = meta.get("quantity") or "-"
    finish = meta.get("finish") or "-"

    # Top row
    cell(tx, y2, t1, y3, "프로젝트", project[:16], v_size=val_sz - 0.4, bold=True)
    cell(t1, y2, t2, y3, "도면명 / 품명 (TITLE)", title[:34], v_size=title_sz, bold=True)
    cell(t2, y2, t3, y3, "작성", author, v_size=val_sz - 0.9)
    cell(t3, y2, t4, y3, "검토", checker, v_size=val_sz - 0.9)
    cell(t4, y2, tx + tw, y3, "승인", approver, v_size=val_sz - 0.9)

    # Mid row (Sheet-metal specs!)
    cell(tx, y1, m1, y2, "재질 (MAT.)", material, v_size=val_sz, bold=True, color="#1d4ed8")
    cell(m1, y1, m2, y2, "두께 (T)", thickness, v_size=val_sz, bold=True, color="#1d4ed8")
    cell(m2, y1, m3, y2, "수량 (QTY)", quantity, v_size=val_sz - 0.2, bold=True)
    cell(m3, y1, tx + tw, y2, "표면처리 / 도장 (FINISH)", finish[:18], v_size=val_sz - 0.2, bold=True, color="#991b1b" if finish != "-" else "#000000")

    # Bottom row
    cell(tx, iy, b1, y1, "도면번호 / 품번", dwg_no[:22], v_size=val_sz - 0.3, bold=True)
    cell(b1, iy, b2, y1, "축척", scale_lbl, v_size=val_sz - 0.5)
    cell(b2, iy, b3, y1, "용지", paper_lbl, v_size=val_sz - 0.5)
    cell(b3, iy, b4, y1, "출력날짜", today_str, v_size=val_sz - 0.4)
    cell(b4, iy, tx + tw, y1, "시트", f"{sheet_index}/{total_sheets}", v_size=val_sz - 0.4, bold=True)


def _draw_sheet_border(ax: plt.Axes, m: dict[str, float], fp_reg: font_manager.FontProperties, show_zones: bool = True) -> None:
    """Draw crisp double engineering border and optional zone markers."""
    ix, iy, iw, ih = m["innerX"], m["innerY"], m["innerW"], m["innerH"]

    ax.add_patch(Rectangle((ix, iy), iw, ih, fill=False, edgecolor="#000000", linewidth=1.35, zorder=8))
    ax.add_patch(Rectangle((ix - 2.2, iy - 2.2), iw + 4.4, ih + 4.4, fill=False, edgecolor="#64748b", linewidth=0.45, zorder=8))

    if show_zones:
        cols = 6 if iw > 320 else 4
        rows = 4 if ih > 250 else 3
        for c in range(1, cols):
            x = ix + iw * c / cols
            ax.plot([x, x], [iy - 2.2, iy], color="#64748b", linewidth=0.45, zorder=8)
            ax.plot([x, x], [iy + ih, iy + ih + 2.2], color="#64748b", linewidth=0.45, zorder=8)
        for c in range(cols):
            xc = ix + iw * (c + 0.5) / cols
            ax.text(xc, iy + ih + 1.1, str(c + 1), fontproperties=fp_reg, fontsize=5.0, color="#475569", ha="center", va="center", zorder=9)
        for r in range(1, rows):
            y = iy + ih * r / rows
            ax.plot([ix - 2.2, ix], [y, y], color="#64748b", linewidth=0.45, zorder=8)
            ax.plot([ix + iw, ix + iw + 2.2], [y, y], color="#64748b", linewidth=0.45, zorder=8)
        for r in range(rows):
            yc = iy + ih * (rows - r - 0.5) / rows
            lbl = chr(ord("A") + r)
            ax.text(ix - 1.1, yc, lbl, fontproperties=fp_reg, fontsize=5.0, color="#475569", ha="center", va="center", zorder=9)


def render_sheets_to_pdf_bytes(
    entities_by_id: dict[int, dict[str, Any]],
    sheets: list[dict[str, Any]],
    color_mode: str = "clarity",
    show_zones: bool = True,
    text_scale: float = 1.25,
    line_boost: float = 1.0,
) -> bytes:
    """Render one or more 도곽 sheets into a crisp, high-readability multi-page vector PDF."""
    buf = io.BytesIO()
    fp_reg, fp_bold = _get_korean_fonts()
    total = len(sheets)

    text_scale = max(0.7, min(float(text_scale or 1.25), 2.2))
    line_boost = max(0.7, min(float(line_boost or 1.0), 1.8))

    with PdfPages(buf) as pdf:
        for idx, sheet in enumerate(sheets, start=1):
            paper = sheet.get("paper", "A4")
            orientation = sheet.get("orientation", "landscape")
            m = get_layout_metrics(paper, orientation)
            is_a3 = paper.upper() == "A3"

            fig = plt.figure(figsize=(m["paperW"] * MM_TO_INCH, m["paperH"] * MM_TO_INCH), dpi=300)
            ax = fig.add_axes([0.0, 0.0, 1.0, 1.0])
            ax.set_xlim(0.0, m["paperW"])
            ax.set_ylim(0.0, m["paperH"])
            ax.set_aspect("equal")
            ax.axis("off")

            ent_ids = sheet.get("entityIds", [])
            ents = [entities_by_id[eid] for eid in ent_ids if eid in entities_by_id]

            scale = float(sheet.get("scale") or 1.0)
            if scale <= 1e-9:
                scale = 1.0

            if ents:
                minx = min(e["bbox"][0] for e in ents)
                miny = min(e["bbox"][1] for e in ents)
                maxx = max(e["bbox"][2] for e in ents)
                maxy = max(e["bbox"][3] for e in ents)
                cx = (minx + maxx) * 0.5
                cy = (miny + maxy) * 0.5
            else:
                cx, cy = 0.0, 0.0

            offset_x = float(sheet.get("offsetX", 0.0))
            offset_y = float(sheet.get("offsetY", 0.0))

            target_cx = m["drawX"] + m["drawW"] * 0.5 + offset_x
            target_cy = m["drawY"] + m["drawH"] * 0.5 + offset_y

            def to_mm(wx: float, wy: float) -> tuple[float, float]:
                return (
                    target_cx + (wx - cx) / scale,
                    target_cy + (wy - cy) / scale,
                )

            clip_rect = Rectangle(
                (m["innerX"] + 0.8, m["innerY"] + 0.8),
                m["innerW"] - 1.6,
                m["innerH"] - 1.6,
                transform=ax.transData,
            )

            # Separate line collections for strong visual hierarchy:
            # 1) Dim / leader lines (thin, crisp, behind geometry)
            # 2) Main part geometry outlines & holes (bold, razor-sharp, foreground)
            # 3) Dashed / center / hidden lines
            geom_segs: list[list[tuple[float, float]]] = []
            geom_colors: list[str] = []
            dim_segs: list[list[tuple[float, float]]] = []
            dim_colors: list[str] = []
            dashed_segs: list[list[tuple[float, float]]] = []
            dashed_colors: list[str] = []

            texts_to_draw: list[dict[str, Any]] = []

            for e in ents:
                etype = e.get("type")
                role = e.get("role", "geometry")
                col = _map_print_color(e.get("color", "#000000"), color_mode, role)
                is_dashed = bool(e.get("dashed", False))

                if etype == "polyline":
                    pts = [to_mm(p[0], p[1]) for p in e.get("pts", [])]
                    if len(pts) < 2:
                        continue
                    if e.get("fill"):
                        poly = Polygon(pts, closed=True, facecolor=col, edgecolor=col, linewidth=0.35, alpha=0.9, zorder=3)
                        poly.set_clip_path(clip_rect)
                        ax.add_patch(poly)
                    elif is_dashed:
                        dashed_segs.append(pts)
                        dashed_colors.append(col)
                    elif role == "dim":
                        dim_segs.append(pts)
                        dim_colors.append(col)
                    else:
                        geom_segs.append(pts)
                        geom_colors.append(col)

                elif etype == "circle":
                    mx_c, my_c = to_mm(e["x"], e["y"])
                    mr = e["r"] / scale
                    if mr > 0.04:
                        n_seg = 36 if mr > 4.0 else 20
                        c_pts = [
                            (
                                mx_c + mr * math.cos(2.0 * math.pi * k / n_seg),
                                my_c + mr * math.sin(2.0 * math.pi * k / n_seg),
                            )
                            for k in range(n_seg + 1)
                        ]
                        if is_dashed:
                            dashed_segs.append(c_pts)
                            dashed_colors.append(col)
                        elif role == "dim":
                            dim_segs.append(c_pts)
                            dim_colors.append(col)
                        else:
                            geom_segs.append(c_pts)
                            geom_colors.append(col)

                elif etype == "text":
                    texts_to_draw.append(e)

            # Draw dimension/leader lines first (thin & crisp)
            if dim_segs:
                lc_dim = LineCollection(dim_segs, colors=dim_colors, linewidths=0.45 * line_boost, zorder=2)
                lc_dim.set_clip_path(clip_rect)
                ax.add_collection(lc_dim)

            # Draw dashed/center/hidden lines
            if dashed_segs:
                lc_dash = LineCollection(
                    dashed_segs,
                    colors=dashed_colors,
                    linewidths=0.48 * line_boost,
                    linestyles=(0, (4, 2)),
                    zorder=3,
                )
                lc_dash.set_clip_path(clip_rect)
                ax.add_collection(lc_dash)

            # Draw main part outlines & holes (bold, jet-black, razor-sharp!)
            if geom_segs:
                lc_geom = LineCollection(geom_segs, colors=geom_colors, linewidths=0.95 * line_boost, zorder=4)
                lc_geom.set_clip_path(clip_rect)
                ax.add_collection(lc_geom)

            # Draw all dimension numbers & Korean machining notes on top with clean white halo backdrops!
            for e in texts_to_draw:
                role = e.get("role", "note")
                col = _map_print_color(e.get("color", "#000000"), color_mode, role)
                mx_t, my_t = to_mm(e["x"], e["y"])
                raw_t = (e.get("text", "") or "").replace("\u2205", "Ø").replace("\u2300", "Ø")
                if not raw_t.strip():
                    continue

                h_mm = (e.get("height", 2.5) / scale) * text_scale
                # Enforce legible floors so no number or Korean machining note becomes microscopic!
                if role == "note":
                    min_pt = (6.6 if is_a3 else 5.8) * min(text_scale, 1.35)
                    max_pt = 22.0
                    fp_use = fp_bold
                    z_ord = 6
                    pad_box = 0.45
                else:
                    min_pt = (5.6 if is_a3 else 5.0) * min(text_scale, 1.3)
                    max_pt = 16.0
                    fp_use = fp_bold if color_mode == "clarity" else fp_reg
                    z_ord = 5
                    pad_box = 0.25

                font_pt = min(max(h_mm * 2.65, min_pt), max_pt)

                txt_artist = ax.text(
                    mx_t,
                    my_t,
                    raw_t,
                    fontproperties=fp_use,
                    fontsize=font_pt,
                    color=col,
                    rotation=e.get("rotation", 0.0),
                    ha="left",
                    va="bottom",
                    bbox=dict(facecolor="#ffffff", edgecolor="none", pad=pad_box, alpha=0.88),
                    zorder=z_ord,
                )
                txt_artist.set_clip_path(clip_rect)

            _draw_sheet_border(ax, m, fp_reg, show_zones=show_zones)
            _draw_title_block(ax, m, sheet, idx, total, fp_reg, fp_bold)

            pdf.savefig(fig)
            plt.close(fig)

    return buf.getvalue()


def export_sheet_to_dxf_bytes(
    entities_by_id: dict[int, dict[str, Any]],
    sheet: dict[str, Any],
) -> bytes:
    """Export a single cleaned 도곽 sheet with its newly drawn border & title block as DXF."""
    doc = ezdxf.new("R2018")
    doc.header["$INSUNITS"] = 4
    msp = doc.modelspace()

    doc.layers.add("FRAME_BORDER", color=7)
    doc.layers.add("TITLE_BLOCK", color=3)
    doc.layers.add("DRAWING", color=7)

    ent_ids = sheet.get("entityIds", [])
    ents = [entities_by_id[eid] for eid in ent_ids if eid in entities_by_id]

    paper = sheet.get("paper", "A4")
    orientation = sheet.get("orientation", "landscape")
    m = get_layout_metrics(paper, orientation)
    scale = max(float(sheet.get("scale") or 1.0), 1e-6)

    if ents:
        minx = min(e["bbox"][0] for e in ents)
        miny = min(e["bbox"][1] for e in ents)
        maxx = max(e["bbox"][2] for e in ents)
        maxy = max(e["bbox"][3] for e in ents)
        cx, cy = (minx + maxx) * 0.5, (miny + maxy) * 0.5
    else:
        cx, cy = 0.0, 0.0

    draw_cx_mm = m["drawX"] + m["drawW"] * 0.5
    draw_cy_mm = m["drawY"] + m["drawH"] * 0.5
    ox = cx - draw_cx_mm * scale
    oy = cy - draw_cy_mm * scale

    def mm_to_world(mx: float, my: float) -> tuple[float, float]:
        return (ox + mx * scale, oy + my * scale)

    for e in ents:
        etype = e.get("type")
        if etype == "polyline":
            pts = e.get("pts", [])
            if len(pts) >= 2:
                msp.add_lwpolyline(pts, close=bool(e.get("closed", False)), dxfattribs={"layer": "DRAWING"})
        elif etype == "circle":
            msp.add_circle((e["x"], e["y"]), e["r"], dxfattribs={"layer": "DRAWING"})
        elif etype == "text":
            msp.add_text(
                e.get("text", ""),
                dxfattribs={
                    "layer": "DRAWING",
                    "height": max(e.get("height", 2.5), 0.5),
                    "rotation": e.get("rotation", 0.0),
                    "insert": (e["x"], e["y"]),
                },
            )

    def add_rect_mm(x: float, y: float, w: float, h: float, layer: str) -> None:
        pts = [
            mm_to_world(x, y),
            mm_to_world(x + w, y),
            mm_to_world(x + w, y + h),
            mm_to_world(x, y + h),
            mm_to_world(x, y),
        ]
        msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": layer})

    add_rect_mm(0, 0, m["paperW"], m["paperH"], "FRAME_BORDER")
    add_rect_mm(m["innerX"], m["innerY"], m["innerW"], m["innerH"], "FRAME_BORDER")

    tx = m["innerX"] + m["innerW"] - m["tbW"]
    ty = m["innerY"]
    tw, th = m["tbW"], m["tbH"]
    add_rect_mm(tx, ty, tw, th, "TITLE_BLOCK")

    today_str = sheet.get("printDate") or datetime.date.today().strftime("%Y-%m-%d")
    lines = [
        f"도면명: {sheet.get('title', '도면')}",
        f"도면번호: {sheet.get('drawingNo', 'DWG-001')} | 축척: {sheet.get('scaleLabel', 'NS')}",
        f"용지: {paper} | 출력일: {today_str} | 작성: {sheet.get('author', '-')}",
    ]
    for i, text_line in enumerate(lines):
        wx, wy = mm_to_world(tx + 4.0, ty + th - 6.5 - i * 6.0)
        msp.add_text(
            text_line,
            dxfattribs={"layer": "TITLE_BLOCK", "height": 2.6 * scale, "insert": (wx, wy)},
        )

    stream = io.StringIO()
    doc.write(stream)
    return stream.getvalue().encode("utf-8")
