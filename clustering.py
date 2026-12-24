"""Fast Sweep-and-Prune spatial clustering and optimal A4/A3 frame sizing."""
from __future__ import annotations

import math
import re
from typing import Any

PAPER_MM = {
    "A4": (210.0, 297.0),
    "A3": (297.0, 420.0),
}

STANDARD_SCALES = [
    0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10, 12, 15, 20, 25, 30, 40, 50,
    60, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 2000,
]


def get_paper_dims(paper: str = "A4", orientation: str = "landscape") -> tuple[float, float]:
    """Return (width_mm, height_mm) for paper and orientation."""
    short_side, long_side = PAPER_MM.get(paper.upper(), PAPER_MM["A4"])
    if orientation == "portrait":
        return (short_side, long_side)
    return (long_side, short_side)


def get_layout_metrics(paper: str = "A4", orientation: str = "landscape") -> dict[str, float]:
    """Return maximized millimeter layout metrics with sleek compact title block."""
    pw, ph = get_paper_dims(paper, orientation)
    margin = 8.0 if paper.upper() == "A3" else 7.0
    left_margin = 10.0 if paper.upper() == "A3" else 8.5
    inner_x = left_margin
    inner_y = margin
    inner_w = pw - left_margin - margin
    inner_h = ph - 2.0 * margin

    # Sleek low-profile bottom band: Left = Notes box (주석란), Right = Title Block (표제란)
    if paper.upper() == "A3":
        tb_w, tb_h = min(220.0, inner_w * 0.62), 30.0
    else:
        tb_w = min(168.0, inner_w * 0.64)
        tb_h = 26.0

    notes_w = max(inner_w - tb_w, 40.0)
    pad = 4.0
    draw_x = inner_x + pad
    draw_y = inner_y + tb_h + pad
    draw_w = inner_w - 2.0 * pad
    draw_h = inner_h - tb_h - 2.0 * pad

    return {
        "paperW": pw,
        "paperH": ph,
        "margin": margin,
        "leftMargin": left_margin,
        "innerX": inner_x,
        "innerY": inner_y,
        "innerW": inner_w,
        "innerH": inner_h,
        "tbW": tb_w,
        "tbH": tb_h,
        "notesW": notes_w,
        "drawX": draw_x,
        "drawY": draw_y,
        "drawW": draw_w,
        "drawH": draw_h,
    }


def compute_bbox(entities: list[dict[str, Any]]) -> list[float]:
    if not entities:
        return [0.0, 0.0, 100.0, 100.0]
    minx = min(e["bbox"][0] for e in entities)
    miny = min(e["bbox"][1] for e in entities)
    maxx = max(e["bbox"][2] for e in entities)
    maxy = max(e["bbox"][3] for e in entities)
    return [minx, miny, maxx, maxy]


def recommend_frame(
    entities: list[dict[str, Any]],
    paper: str | None = None,
    orientation: str | None = None,
    scale_mode: str = "fit",
    manual_scale: float | None = None,
) -> dict[str, Any]:
    """Recommend optimal A4/A3 paper, orientation, and standard CAD scale for a group of entities."""
    bbox = compute_bbox(entities)
    w = max(bbox[2] - bbox[0], 1e-3)
    h = max(bbox[3] - bbox[1], 1e-3)

    if not orientation or orientation == "auto":
        orientation = "landscape" if w >= h * 0.92 else "portrait"

    if not paper or paper == "auto":
        max_dim = max(w, h)
        count = len(entities)
        # Compact/simple parts fit crisply on A4; large or dense multi-view sheets use A3
        if max_dim > 900.0 or count >= 450:
            paper = "A3"
        else:
            paper = "A4"

    metrics = get_layout_metrics(paper, orientation)
    raw_scale = max(w / metrics["drawW"], h / metrics["drawH"])

    if scale_mode == "manual" and manual_scale and manual_scale > 0:
        scale = float(manual_scale)
    elif scale_mode == "fit":
        scale = raw_scale * 1.04
    else:
        scale = STANDARD_SCALES[-1]
        for s in STANDARD_SCALES:
            if s >= raw_scale * 1.03:
                scale = s
                break
        else:
            scale = math.ceil(raw_scale * 1.05 / 100.0) * 100.0

    if scale_mode == "fit":
        scale_label = f"NS (약 1:{scale:.1f})" if scale >= 1 else f"NS (약 {1/scale:.1f}:1)"
    elif scale < 1.0:
        inv = round(1.0 / scale, 2)
        scale_label = f"{int(inv) if inv.is_integer() else inv}:1"
    else:
        scale_label = f"1:{int(scale) if float(scale).is_integer() else scale}"

    cx = (bbox[0] + bbox[2]) * 0.5
    cy = (bbox[1] + bbox[3]) * 0.5
    draw_cx_mm = metrics["drawX"] + metrics["drawW"] * 0.5
    draw_cy_mm = metrics["drawY"] + metrics["drawH"] * 0.5

    paper_x0 = cx - draw_cx_mm * scale
    paper_y0 = cy - draw_cy_mm * scale
    paper_x1 = paper_x0 + metrics["paperW"] * scale
    paper_y1 = paper_y0 + metrics["paperH"] * scale

    return {
        "paper": paper,
        "orientation": orientation,
        "scale": scale,
        "scaleLabel": scale_label,
        "entityBbox": bbox,
        "frameBbox": [paper_x0, paper_y0, paper_x1, paper_y1],
        "metrics": metrics,
    }


def _is_giant_enclosing_box(e: dict[str, Any], median_span: float) -> bool:
    """Detect giant outer frame lines/rectangles (e.g., sheet border drawn around 15 unrelated parts)."""
    b = e["bbox"]
    w = b[2] - b[0]
    h = b[3] - b[1]
    if e.get("type") == "polyline":
        pts = e.get("pts", [])
        # A giant hollow rectangle or single huge divider line spanning >2500mm
        if len(pts) <= 6 and (w > max(2600.0, median_span * 40.0) and h > max(1200.0, median_span * 20.0)):
            return True
    return False


def _sweep_and_prune_union(
    bboxes: list[list[float]],
    tol: float,
    skip_indices: set[int] | None = None,
    initial_groups: list[tuple[int, int]] | None = None,
) -> list[list[int]]:
    """Fast O(n log n + k) sweep-and-prune Union-Find over axis-aligned bounding boxes."""
    n = len(bboxes)
    if n == 0:
        return []
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    if initial_groups:
        for a, b in initial_groups:
            ra, rb = find(a), find(b)
            if ra != rb:
                parent[rb] = ra

    skip = skip_indices or set()
    indices = [i for i in range(n) if i not in skip]
    indices.sort(key=lambda i: bboxes[i][0])

    tol_sq = tol * tol
    active: list[int] = []

    for i in indices:
        x0, y0, x1, y1 = bboxes[i]
        x_thresh = x0 - tol
        y_lo = y0 - tol
        y_hi = y1 + tol
        new_active: list[int] = []
        ri = find(i)

        for j in active:
            bj = bboxes[j]
            if bj[2] >= x_thresh:
                new_active.append(j)
                rj = find(j)
                if ri != rj:
                    if bj[3] >= y_lo and bj[1] <= y_hi:
                        dx = x0 - bj[2]
                        if dx < 0.0:
                            dx = 0.0
                        dy = y0 - bj[3] if y0 > bj[3] else (bj[1] - y1 if bj[1] > y1 else 0.0)
                        if dx * dx + dy * dy <= tol_sq:
                            parent[rj] = ri
        new_active.append(i)
        active = new_active

    groups: dict[int, list[int]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    return list(groups.values())


def build_base_islands(
    entities: list[dict[str, Any]],
    base_tol: float = 12.0,
) -> list[dict[str, Any]]:
    """Pre-cluster touching/near-touching entities into compact islands for instant UI interaction."""
    if not entities:
        return []

    spans = sorted(max(e["bbox"][2] - e["bbox"][0], e["bbox"][3] - e["bbox"][1]) for e in entities)
    median_span = spans[len(spans) // 2] if spans else 50.0

    # Keep DIMENSION/LEADER/INSERT virtual children together via block handle
    block_first: dict[str, int] = {}
    initial_pairs: list[tuple[int, int]] = []
    skip_giant: set[int] = set()
    bboxes: list[list[float]] = []

    for idx, e in enumerate(entities):
        bboxes.append(e["bbox"])
        if _is_giant_enclosing_box(e, median_span):
            skip_giant.add(idx)
            continue
        blk = e.get("block")
        if blk:
            prev = block_first.get(blk)
            if prev is not None:
                initial_pairs.append((prev, idx))
            else:
                block_first[blk] = idx

    # Also detect giant 4-line rectangular borders (single long framing lines > 2600mm spanning empty space)
    for idx, e in enumerate(entities):
        if idx in skip_giant:
            continue
        b = e["bbox"]
        w = b[2] - b[0]
        h = b[3] - b[1]
        if e.get("type") == "polyline" and len(e.get("pts", [])) <= 2:
            if w > 3500.0 or h > 2400.0:
                skip_giant.add(idx)

    raw_groups = _sweep_and_prune_union(
        bboxes,
        tol=max(base_tol, 1.0),
        skip_indices=skip_giant,
        initial_groups=initial_pairs,
    )

    islands: list[dict[str, Any]] = []
    for iid, idx_list in enumerate(raw_groups):
        ids = [entities[i]["id"] for i in idx_list]
        minx = min(bboxes[i][0] for i in idx_list)
        miny = min(bboxes[i][1] for i in idx_list)
        maxx = max(bboxes[i][2] for i in idx_list)
        maxy = max(bboxes[i][3] for i in idx_list)
        islands.append({
            "iid": iid,
            "ids": ids,
            "bbox": [round(minx, 2), round(miny, 2), round(maxx, 2), round(maxy, 2)],
            "giant": len(idx_list) == 1 and idx_list[0] in skip_giant,
        })
    return islands


def cluster_entities(
    entities: list[dict[str, Any]],
    tolerance: float = 25.0,
    min_entities: int = 1,
) -> list[list[int]]:
    """Two-stage ultra-fast clustering: base micro-islands -> macro tolerance clustering (<0.5s on 30k entities)."""
    if not entities:
        return []

    tol = max(float(tolerance), 0.5)
    base_tol = min(tol, 15.0)
    islands = build_base_islands(entities, base_tol=base_tol)

    if tol <= base_tol + 1e-6:
        groups_ids = [isl["ids"] for isl in islands if not isl["giant"] and len(isl["ids"]) >= min_entities]
    else:
        non_giant = [isl for isl in islands if not isl["giant"]]
        isl_bboxes = [isl["bbox"] for isl in non_giant]
        merged = _sweep_and_prune_union(isl_bboxes, tol=tol)
        groups_ids = []
        for idx_list in merged:
            all_ids: list[int] = []
            for ii in idx_list:
                all_ids.extend(non_giant[ii]["ids"])
            if len(all_ids) >= min_entities:
                groups_ids.append(all_ids)

    id_map = {e["id"]: e for e in entities}
    groups_ids.sort(key=lambda ids: (
        -len(ids),
        min(id_map[i]["bbox"][0] for i in ids),
    ))
    return groups_ids


_NOISE_PAT = re.compile(r"^[\d.\-+×xX*/()\[\]°±Ø∅RMCZ\s,ㅡ~]+$", re.IGNORECASE)
_CALLOUT_WORDS = ("비트로", "사발", "사라", "가공", "삽입", "깊이", "관통", "탭", "드릴", "THRU", "DP")
_TITLE_WORDS = (
    "도", "평면", "단면", "양면", "상세", "배치", "브라켓", "플랜지", "플레이트",
    "기둥", "기계", "배관", "커플링", "조립", "부품", "판넬", "프레임",
    "MDF", "PW", "EA", "생피", "흑색", "백색", "판", "목", "보강", "받침", "고정", "커버", "측면", "전면", "후면", "상판", "하판",
    "DETAIL", "PLAN", "SECTION", "ASSY",
)


_PART_NO_PAT = re.compile(r"\b([A-Z]{2,6}\d{2,}[A-Z0-9-]*)\b")
_MAT_PAT = re.compile(r"\b(SPCC|SPHC|SCP-?1|SECC|SGCC|EGI|SUS\d*|AL\d*|SS400|CR|GI|MDF|PW|PB|PC|PVC)\b", re.IGNORECASE)
_THICK_PAT = re.compile(r"(\d+(?:\.\d+)?)\s*T\b", re.IGNORECASE)
_QTY_PAT = re.compile(r"(?:[xX×]\s*)?(\d+\s*EA(?:\s*좌,우\(1조\))?)", re.IGNORECASE)
_FINISH_WORDS = (
    "흑색도장", "백색도장", "분체도장", "무광도장", "유광도장", "전착도장",
    "아연도금", "니켈도금", "크롬도금", "아노다이징", "헤어라인", "도장마스킹",
    "흑색 단면", "백색 단면", "흑색 양면", "백색 양면", "생피", "무도장", "도장",
)
_PROCESS_NOTE_WORDS = (
    "스탠드볼트", "스탠드오프", "버링탭", "버링", "배선고리", "도장마스킹",
    "코너 용접", "용접", "인쇄사양", "펨너트", "PEM", "리벳", "절곡",
    "비트로", "사발", "사라", "보링", "가공", "면취", "카운터싱크", "탭",
)


def extract_sheet_metadata(
    entities: list[dict[str, Any]],
    fallback_title: str,
    fallback_no: str = "DWG-001",
    fallback_project: str = "",
) -> dict[str, str]:
    """Automatically extract sheet-metal & CNC specs (품번, 품명, 재질, 두께, 수량, 표면처리, 가공 주석)."""
    texts = [e for e in entities if e.get("type") == "text" and len(e.get("text", "").strip()) >= 2]
    meta = {
        "project": fallback_project,
        "title": fallback_title,
        "drawingNo": fallback_no,
        "material": "",
        "thickness": "",
        "quantity": "",
        "finish": "",
        "notes": "",
    }
    if not texts:
        return meta

    spec_candidates: list[list[str]] = []
    process_notes: list[str] = []
    seen_notes: set[str] = set()

    for t in texts:
        raw = t.get("text", "").strip()
        lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
        if not lines:
            continue
        joined = " ".join(lines)

        # Detect multi-line part specification block (e.g. "버블헤드2 VS\nAC INPUT BKT\nMBH20MEP024\nCR 1.2T X 1EA\n흑색도장")
        has_mat_or_qty = bool(_MAT_PAT.search(joined) or _THICK_PAT.search(joined) or _QTY_PAT.search(joined))
        has_part_no = bool(_PART_NO_PAT.search(joined))
        if (len(lines) >= 3 and (has_mat_or_qty or has_part_no)) or (has_part_no and has_mat_or_qty):
            spec_candidates.append(lines)
            continue

        # Collect fabrication / sheet-metal process notes
        if any(w in joined for w in _PROCESS_NOTE_WORDS):
            clean_note = " ".join(lines)
            if clean_note not in seen_notes and len(clean_note) <= 60:
                seen_notes.add(clean_note)
                process_notes.append(clean_note)

    # Pick the richest spec block (prefer one with part no + material/thickness)
    if spec_candidates:
        spec_candidates.sort(
            key=lambda lns: (
                1 if _PART_NO_PAT.search(" ".join(lns)) else 0,
                1 if _THICK_PAT.search(" ".join(lns)) else 0,
                len(lns),
            ),
            reverse=True,
        )
        best_lines = spec_candidates[0]
        title_candidates: list[str] = []

        for idx, ln in enumerate(best_lines):
            m_no = _PART_NO_PAT.search(ln)
            m_mat = _MAT_PAT.search(ln)
            m_thk = _THICK_PAT.search(ln)
            m_qty = _QTY_PAT.search(ln)
            fin_hit = next((fw for fw in _FINISH_WORDS if fw in ln), None)

            is_spec_line = False
            if m_no and len(ln) <= 28:
                meta["drawingNo"] = m_no.group(1)
                is_spec_line = True
            if m_mat:
                meta["material"] = m_mat.group(1).upper()
                is_spec_line = True
            if m_thk:
                meta["thickness"] = f"{m_thk.group(1)}T"
                is_spec_line = True
            if m_qty:
                meta["quantity"] = m_qty.group(1).strip()
                is_spec_line = True
            if fin_hit and len(ln) <= 20:
                meta["finish"] = ln
                is_spec_line = True
            if ln in ("용접", "코너 용접"):
                if ln not in seen_notes:
                    seen_notes.add(ln)
                    process_notes.append(ln)
                is_spec_line = True

            if not is_spec_line:
                if idx == 0 and len(best_lines) >= 3 and not meta["project"]:
                    meta["project"] = ln[:30]
                else:
                    title_candidates.append(ln)

        if title_candidates:
            meta["title"] = title_candidates[0][:40]
        elif meta["project"] and meta["title"] == fallback_title:
            meta["title"] = best_lines[0][:40]
    else:
        # Fallback for single-line labels (e.g. "전면판 MDF 15T 흑색 단면 X 1EA")
        meta["title"] = suggest_title_from_entities(entities, fallback_title)
        all_txt = " ".join(t.get("text", "") for t in texts)
        m_mat = _MAT_PAT.search(meta["title"]) or _MAT_PAT.search(all_txt)
        m_thk = _THICK_PAT.search(meta["title"]) or _THICK_PAT.search(all_txt)
        m_qty = _QTY_PAT.search(meta["title"]) or _QTY_PAT.search(all_txt)
        fin_hit = next((fw for fw in _FINISH_WORDS if fw in meta["title"]), None)
        if m_mat:
            meta["material"] = m_mat.group(1).upper()
        if m_thk:
            meta["thickness"] = f"{m_thk.group(1)}T"
        if m_qty:
            meta["quantity"] = m_qty.group(1).strip()
        if fin_hit:
            meta["finish"] = fin_hit

    # Format concise, clean notes box lines (up to 5 auto-extracted items)
    if process_notes:
        meta["notes"] = "\n".join(f"• {n}" for n in process_notes[:5])

    return meta


def suggest_title_from_entities(entities: list[dict[str, Any]], fallback: str) -> str:
    """Extract a clean drawing title while filtering out dimensions and CNC machining callouts."""
    texts = [e for e in entities if e.get("type") == "text" and len(e.get("text", "").strip()) >= 2]
    if not texts:
        return fallback

    best_txt = None
    best_score = 0.0

    for t in texts:
        line = t["text"].splitlines()[0].strip()
        if len(line) < 2 or _NOISE_PAT.match(line):
            continue
        if any(w in line for w in _CALLOUT_WORDS):
            continue
        if any(ch in line for ch in ("Ø", "∅", "°", "±")):
            continue
        kw = 50.0 if any(k in line.upper() for k in _TITLE_WORDS) else 0.0
        sc = kw + float(t.get("height", 2.5)) * 1.5 + min(len(line), 24)
        if sc > best_score and kw > 0:
            best_score = sc
            best_txt = line[:36]

    return best_txt or fallback
