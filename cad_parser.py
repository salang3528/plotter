"""DWG/DXF conversion and parsing module using ODAFileConverter and ezdxf."""
from __future__ import annotations

import glob
import math
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import ezdxf
from ezdxf import colors as ez_colors
from ezdxf.math import Vec3


def find_oda_converter(custom_path: str | None = None) -> str | None:
    """Locate ODAFileConverter.exe on Windows."""
    candidates: list[str] = []
    if custom_path:
        candidates.append(custom_path)
    env_path = os.environ.get("ODA_CONVERTER_PATH")
    if env_path:
        candidates.append(env_path)

    # Search standard Windows installation folders
    patterns = [
        r"C:\Program Files\ODA\ODAFileConverter*\ODAFileConverter.exe",
        r"C:\Program Files (x86)\ODA\ODAFileConverter*\ODAFileConverter.exe",
        r"C:\ODA\ODAFileConverter*\ODAFileConverter.exe",
    ]
    for pat in patterns:
        matches = sorted(glob.glob(pat), reverse=True)
        candidates.extend(matches)

    which = shutil.which("ODAFileConverter") or shutil.which("ODAFileConverter.exe")
    if which:
        candidates.append(which)

    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return None


def convert_dwg_to_dxf(
    dwg_path: str,
    out_dir: str,
    oda_path: str | None = None,
    dxf_version: str = "ACAD2018",
) -> str:
    """Convert a DWG file to DXF using ODAFileConverter."""
    exe = find_oda_converter(oda_path)
    if not exe:
        raise RuntimeError(
            "ODAFileConverter.exe를 찾을 수 없습니다. "
            "설정에서 ODA File Converter 경로를 지정하거나 DXF 파일을 불러오세요."
        )

    dwg_file = Path(dwg_path).resolve()
    in_tmp = tempfile.mkdtemp(prefix="oda_in_")
    out_tmp = Path(out_dir).resolve()
    out_tmp.mkdir(parents=True, exist_ok=True)

    try:
        # Always copy to a clean ASCII filename inside the isolated temp dir so
        # Korean chars, spaces, brackets like [1], or uppercase .DWG never break
        # ODAFileConverter's Qt wildcard filter!
        copied_in = Path(in_tmp) / "input.dwg"
        shutil.copy2(dwg_file, copied_in)

        # ODAFileConverter CLI:
        # ODAFileConverter <Input Folder> <Output Folder> <Version> <FileType> <Recurse> <Audit> [Filter]
        cmd = [
            exe,
            in_tmp,
            str(out_tmp),
            dxf_version,
            "DXF",
            "0",
            "1",
            "*.dwg",
        ]
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=120,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        expected = out_tmp / "input.dxf"
        if not expected.is_file():
            dxf_files = list(out_tmp.glob("*.dxf")) + list(out_tmp.glob("*.DXF"))
            if dxf_files:
                expected = dxf_files[0]
            else:
                raise RuntimeError(
                    f"DWG -> DXF 변환 실패 (exit={proc.returncode}): "
                    f"{proc.stderr or proc.stdout or '출력 DXF가 생성되지 않았습니다.'}"
                )
        return str(expected)
    finally:
        shutil.rmtree(in_tmp, ignore_errors=True)


def _aci_to_hex(aci: int) -> str:
    """Convert AutoCAD Color Index (ACI) to hex string."""
    if aci is None or aci in (0, 256, 257):
        return "#e2e8f0"
    if aci == 7:
        return "#f8fafc"
    try:
        r, g, b = ez_colors.aci2rgb(int(aci))
        return f"#{r:02x}{g:02x}{b:02x}"
    except Exception:
        return "#e2e8f0"


def _resolve_color(entity: Any, doc: Any, inherited_color: str | None = None) -> str:
    """Resolve entity RGB hex color considering true_color, ACI, ByLayer, ByBlock."""
    try:
        if entity.dxf.hasattr("true_color"):
            tc = entity.dxf.true_color
            if tc:
                r, g, b = ez_colors.int2rgb(tc)
                return f"#{r:02x}{g:02x}{b:02x}"
    except Exception:
        pass

    aci = getattr(entity.dxf, "color", 256)
    if aci == 0 and inherited_color:  # ByBlock
        return inherited_color
    if aci == 256 or aci is None:  # ByLayer
        layer_name = getattr(entity.dxf, "layer", "0")
        try:
            layer = doc.layers.get(layer_name)
            if layer.dxf.hasattr("true_color") and layer.dxf.true_color:
                r, g, b = ez_colors.int2rgb(layer.dxf.true_color)
                return f"#{r:02x}{g:02x}{b:02x}"
            return _aci_to_hex(abs(layer.color))
        except Exception:
            return "#e2e8f0"
    return _aci_to_hex(abs(aci))


def _is_layer_visible(doc: Any, layer_name: str) -> bool:
    try:
        layer = doc.layers.get(layer_name)
        if layer.is_off() or layer.is_frozen():
            return False
    except Exception:
        pass
    return True


def _normalize_cad_text(raw: str) -> str:
    """Normalize AutoCAD special codes and glyphs unsupported by Malgun Gothic."""
    if not raw:
        return ""
    s = raw
    for src, dst in (
        ("%%c", "Ø"), ("%%C", "Ø"),
        ("%%d", "°"), ("%%D", "°"),
        ("%%p", "±"), ("%%P", "±"),
        ("\u2205", "Ø"),  # ∅ -> Ø (supported by Malgun Gothic)
        ("\u2300", "Ø"),  # ⌀ -> Ø
    ):
        s = s.replace(src, dst)
    return s.strip()


def _clean_mtext(raw: str) -> str:
    """Strip common AutoCAD MTEXT formatting codes."""
    if not raw:
        return ""
    try:
        from ezdxf.tools.text import plain_mtext
        return _normalize_cad_text(plain_mtext(raw))
    except Exception:
        import re
        s = raw.replace(r"\P", "\n").replace(r"\~", " ")
        s = re.sub(r"\\[A-Za-z][^;]*;", "", s)
        s = s.replace("{", "").replace("}", "")
        return _normalize_cad_text(s)


def _bbox_from_points(pts: list[list[float]]) -> list[float] | None:
    if not pts:
        return None
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return [min(xs), min(ys), max(xs), max(ys)]


def _arc_points(
    cx: float,
    cy: float,
    r: float,
    start_deg: float,
    end_deg: float,
    segments: int = 36,
) -> list[list[float]]:
    sweep = (end_deg - start_deg) % 360.0
    if sweep <= 1e-6:
        sweep = 360.0
    n = max(6, int(math.ceil(segments * sweep / 360.0)))
    pts = []
    for i in range(n + 1):
        ang = math.radians(start_deg + sweep * i / n)
        pts.append([round(cx + r * math.cos(ang), 4), round(cy + r * math.sin(ang), 4)])
    return pts


def _extract_entity(
    entity: Any,
    doc: Any,
    out: list[dict[str, Any]],
    next_id: list[int],
    inherited_layer: str | None = None,
    inherited_color: str | None = None,
    group_hint: str | None = None,
    role: str = "geometry",
    depth: int = 0,
) -> None:
    """Recursively convert ezdxf entities into normalized 2D primitives."""
    if depth > 8:
        return

    etype = entity.dxftype()
    layer = getattr(entity.dxf, "layer", "0")
    if layer == "0" and inherited_layer:
        layer = inherited_layer

    if not _is_layer_visible(doc, layer):
        return

    # Skip invisible entities
    if getattr(entity.dxf, "invisible", 0) == 1:
        return

    color = _resolve_color(entity, doc, inherited_color)
    linetype = str(getattr(entity.dxf, "linetype", "BYLAYER")).upper()
    is_dashed = any(k in linetype for k in ("DASH", "HIDDEN", "CENTER", "PHANTOM", "DOT"))

    def push(item: dict[str, Any]) -> None:
        bbox = item.get("bbox")
        if not bbox:
            return
        minx, miny, maxx, maxy = bbox
        if not all(math.isfinite(v) for v in (minx, miny, maxx, maxy)):
            return
        item["id"] = next_id[0]
        next_id[0] += 1
        item["layer"] = layer
        item["color"] = color
        item["dashed"] = is_dashed
        item["role"] = item.get("role") or role
        item["cx"] = round((minx + maxx) * 0.5, 4)
        item["cy"] = round((miny + maxy) * 0.5, 4)
        item["bbox"] = [round(minx, 4), round(miny, 4), round(maxx, 4), round(maxy, 4)]
        if group_hint:
            item["block"] = group_hint
        out.append(item)

    try:
        if etype == "LINE":
            s = entity.dxf.start
            e = entity.dxf.end
            pts = [[round(float(s.x), 4), round(float(s.y), 4)],
                   [round(float(e.x), 4), round(float(e.y), 4)]]
            push({"type": "polyline", "pts": pts, "closed": False, "bbox": _bbox_from_points(pts)})

        elif etype == "LWPOLYLINE":
            pts: list[list[float]] = []
            # Flatten bulges using virtual_entities for exact arcs
            has_bulge = any(abs(p[4]) > 1e-6 for p in entity.get_points("xyseb"))
            if has_bulge:
                for sub in entity.virtual_entities():
                    _extract_entity(sub, doc, out, next_id, layer, color, group_hint, role, depth + 1)
            else:
                for x, y in entity.get_points("xy"):
                    pts.append([round(float(x), 4), round(float(y), 4)])
                closed = bool(entity.closed)
                if closed and len(pts) >= 2 and pts[0] != pts[-1]:
                    pts.append(pts[0])
                if len(pts) >= 2:
                    push({"type": "polyline", "pts": pts, "closed": closed, "bbox": _bbox_from_points(pts)})

        elif etype == "POLYLINE":
            for sub in entity.virtual_entities():
                _extract_entity(sub, doc, out, next_id, layer, color, group_hint, role, depth + 1)

        elif etype == "CIRCLE":
            c = entity.dxf.center
            r = float(entity.dxf.radius)
            if r > 1e-6:
                cx, cy = round(float(c.x), 4), round(float(c.y), 4)
                push({
                    "type": "circle",
                    "x": cx,
                    "y": cy,
                    "r": round(r, 4),
                    "bbox": [cx - r, cy - r, cx + r, cy + r],
                })

        elif etype == "ARC":
            c = entity.dxf.center
            r = float(entity.dxf.radius)
            sa = float(entity.dxf.start_angle)
            ea = float(entity.dxf.end_angle)
            if r > 1e-6:
                pts = _arc_points(float(c.x), float(c.y), r, sa, ea, segments=32)
                push({
                    "type": "polyline",
                    "pts": pts,
                    "closed": False,
                    "bbox": _bbox_from_points(pts),
                })

        elif etype in ("ELLIPSE", "SPLINE"):
            pts_3d = list(entity.flattening(distance=0.5))
            pts = [[round(float(p.x), 4), round(float(p.y), 4)] for p in pts_3d]
            if len(pts) >= 2:
                push({"type": "polyline", "pts": pts, "closed": False, "bbox": _bbox_from_points(pts)})

        elif etype in ("SOLID", "TRACE", "3DFACE"):
            vtx = []
            for attr in ("vtx0", "vtx1", "vtx2", "vtx3"):
                if entity.dxf.hasattr(attr):
                    p = getattr(entity.dxf, attr)
                    vtx.append([round(float(p.x), 4), round(float(p.y), 4)])
            if len(vtx) >= 3:
                # AutoCAD SOLID swaps vtx2 and vtx3 for quads
                if etype == "SOLID" and len(vtx) == 4:
                    vtx = [vtx[0], vtx[1], vtx[3], vtx[2]]
                vtx.append(vtx[0])
                push({
                    "type": "polyline",
                    "pts": vtx,
                    "closed": True,
                    "fill": True,
                    "bbox": _bbox_from_points(vtx),
                })

        elif etype == "TEXT":
            txt = _normalize_cad_text(str(getattr(entity.dxf, "text", "")))
            if not txt:
                return
            pos = entity.get_placement()[1] if hasattr(entity, "get_placement") else entity.dxf.insert
            if pos is None:
                pos = entity.dxf.insert
            x, y = float(pos.x), float(pos.y)
            h = max(float(getattr(entity.dxf, "height", 2.5)), 0.5)
            rot = float(getattr(entity.dxf, "rotation", 0.0))
            w_est = max(h * 0.65 * len(txt), h)
            rad = math.radians(rot)
            dx = w_est * math.cos(rad)
            dy = w_est * math.sin(rad)
            hx = -h * math.sin(rad)
            hy = h * math.cos(rad)
            corners = [
                [x, y],
                [x + dx, y + dy],
                [x + dx + hx, y + dy + hy],
                [x + hx, y + hy],
            ]
            push({
                "type": "text",
                "role": "dim_text" if role == "dim" else "note",
                "x": round(x, 4),
                "y": round(y, 4),
                "text": txt,
                "height": round(h, 4),
                "rotation": round(rot, 2),
                "bbox": _bbox_from_points(corners),
            })

        elif etype == "MTEXT":
            txt = _clean_mtext(entity.text)
            if not txt:
                return
            pos = entity.dxf.insert
            x, y = float(pos.x), float(pos.y)
            h = max(float(getattr(entity.dxf, "char_height", 2.5)), 0.5)
            rot = float(getattr(entity.dxf, "rotation", 0.0))
            lines = txt.splitlines() or [txt]
            max_len = max(len(ln) for ln in lines)
            w_est = max(h * 0.65 * max_len, h)
            h_est = h * 1.35 * len(lines)
            push({
                "type": "text",
                "role": "dim_text" if role == "dim" else "note",
                "x": round(x, 4),
                "y": round(y, 4),
                "text": txt,
                "height": round(h, 4),
                "rotation": round(rot, 2),
                "bbox": [x, y - h_est, x + w_est, y + h],
            })

        elif etype in ("INSERT", "DIMENSION", "LEADER", "MLEADER"):
            # Only glue DIMENSION/LEADER sub-primitives together; INSERT blocks in messy DWGs can span many unrelated parts
            if etype in ("DIMENSION", "LEADER", "MLEADER") and hasattr(entity.dxf, "handle"):
                hint = f"{etype}#{entity.dxf.handle}"
                child_role = "dim"
            else:
                hint = group_hint
                child_role = role
            if hasattr(entity, "virtual_entities"):
                for sub in entity.virtual_entities():
                    _extract_entity(sub, doc, out, next_id, layer, color, hint, child_role, depth + 1)

        elif etype == "HATCH":
            # Extract hatch boundary polylines cleanly without overwhelming canvas
            for path in entity.paths:
                pts = []
                if hasattr(path, "vertices"):
                    for v in path.vertices:
                        pts.append([round(float(v[0]), 4), round(float(v[1]), 4)])
                    if len(pts) >= 2:
                        if pts[0] != pts[-1]:
                            pts.append(pts[0])
                        push({
                            "type": "polyline",
                            "pts": pts,
                            "closed": True,
                            "hatch": True,
                            "bbox": _bbox_from_points(pts),
                        })
                elif hasattr(path, "edges"):
                    for edge in path.edges:
                        etype_edge = type(edge).__name__
                        if etype_edge == "LineEdge":
                            epts = [
                                [round(float(edge.start.x), 4), round(float(edge.start.y), 4)],
                                [round(float(edge.end.x), 4), round(float(edge.end.y), 4)],
                            ]
                            push({
                                "type": "polyline",
                                "pts": epts,
                                "closed": False,
                                "hatch": True,
                                "bbox": _bbox_from_points(epts),
                            })
                        elif etype_edge == "ArcEdge":
                            apts = _arc_points(
                                float(edge.center.x),
                                float(edge.center.y),
                                float(edge.radius),
                                float(edge.start_angle),
                                float(edge.end_angle),
                                segments=20,
                            )
                            push({
                                "type": "polyline",
                                "pts": apts,
                                "closed": False,
                                "hatch": True,
                                "bbox": _bbox_from_points(apts),
                            })

    except Exception:
        # Skip malformed individual entities gracefully without failing whole file
        return


def parse_cad_file(
    file_path: str,
    oda_path: str | None = None,
) -> dict[str, Any]:
    """Load a DWG or DXF file and return normalized geometry, layers, and bounds."""
    path = Path(file_path)
    ext = path.suffix.lower()
    temp_dir = None

    try:
        if ext == ".dwg":
            temp_dir = tempfile.mkdtemp(prefix="dwg_dxf_")
            dxf_path = convert_dwg_to_dxf(str(path), temp_dir, oda_path=oda_path)
        elif ext == ".dxf":
            dxf_path = str(path)
        else:
            raise ValueError(f"지원하지 않는 파일 형식입니다: {ext} (DWG 또는 DXF만 지원)")

        try:
            doc = ezdxf.readfile(dxf_path)
        except Exception:
            # Recover mode handles messy / slightly corrupt CAD files cleanly!
            doc, _auditor = ezdxf.recover.readfile(dxf_path)

        msp = doc.modelspace()
        entities: list[dict[str, Any]] = []
        next_id = [1]

        for e in msp:
            _extract_entity(e, doc, entities, next_id)

        # Compute overall bounds and layer summary
        layers: dict[str, dict[str, Any]] = {}
        if entities:
            minx = min(e["bbox"][0] for e in entities)
            miny = min(e["bbox"][1] for e in entities)
            maxx = max(e["bbox"][2] for e in entities)
            maxy = max(e["bbox"][3] for e in entities)
            bounds = [minx, miny, maxx, maxy]
        else:
            bounds = [0.0, 0.0, 100.0, 100.0]

        for e in entities:
            ln = e["layer"]
            if ln not in layers:
                layers[ln] = {"name": ln, "color": e["color"], "count": 0, "visible": True}
            layers[ln]["count"] += 1

        # Detect drawing units from $INSUNITS
        insunits_map = {
            0: "단위없음(mm가정)",
            1: "inch",
            2: "ft",
            4: "mm",
            5: "cm",
            6: "m",
        }
        insunits = int(doc.header.get("$INSUNITS", 4)) if "$INSUNITS" in doc.header else 4

        return {
            "filename": path.name,
            "stem": path.stem,
            "units": insunits_map.get(insunits, "mm"),
            "entityCount": len(entities),
            "bounds": bounds,
            "layers": sorted(layers.values(), key=lambda x: (-x["count"], x["name"])),
            "entities": entities,
            "dxfVersion": doc.dxfversion,
        }
    finally:
        if temp_dir:
            shutil.rmtree(temp_dir, ignore_errors=True)
