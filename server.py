"""Local Tornado web server for DWG Auto-Frame & Plotter (도곽 프로)."""
from __future__ import annotations

import base64
import datetime
import json
import os
import subprocess
import tempfile
import threading
import urllib.parse
import uuid
import webbrowser
from pathlib import Path
from typing import Any

import tornado.ioloop
import tornado.web

from cad_parser import find_oda_converter, parse_cad_file
from clustering import build_base_islands, cluster_entities, extract_sheet_metadata, recommend_frame
from pdf_exporter import export_sheet_to_dxf_bytes, render_sheets_to_pdf_bytes
from sample_generator import create_messy_sample_dxf

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
WORK_DIR = BASE_DIR / "_workspace_tmp"
WORK_DIR.mkdir(exist_ok=True)


class AppState:
    def __init__(self) -> None:
        self.oda_path: str | None = find_oda_converter()
        self.current_doc: dict[str, Any] | None = None
        self.entities_by_id: dict[int, dict[str, Any]] = {}


STATE = AppState()


class BaseApiHandler(tornado.web.RequestHandler):
    def set_default_headers(self) -> None:
        self.set_header("Cache-Control", "no-store")

    def write_json(self, data: Any, status: int = 200) -> None:
        self.set_status(status)
        self.set_header("Content-Type", "application/json; charset=utf-8")
        self.write(json.dumps(data, ensure_ascii=False))

    def read_json(self) -> dict[str, Any]:
        if not self.request.body:
            return {}
        return json.loads(self.request.body.decode("utf-8"))


class IndexHandler(tornado.web.RequestHandler):
    def get(self) -> None:
        self.render(str(STATIC_DIR / "index.html"))


class StatusHandler(BaseApiHandler):
    def get(self) -> None:
        oda = find_oda_converter(STATE.oda_path)
        STATE.oda_path = oda
        self.write_json({
            "odaDetected": bool(oda),
            "odaPath": oda or "",
            "today": datetime.date.today().strftime("%Y-%m-%d"),
            "hasDocument": STATE.current_doc is not None,
            "filename": STATE.current_doc["filename"] if STATE.current_doc else "",
        })


class SettingsHandler(BaseApiHandler):
    def post(self) -> None:
        body = self.read_json()
        oda_path = str(body.get("odaPath", "")).strip() or None
        found = find_oda_converter(oda_path)
        STATE.oda_path = found or oda_path
        self.write_json({
            "odaDetected": bool(found),
            "odaPath": found or (oda_path or ""),
        })


class UploadHandler(BaseApiHandler):
    def post(self) -> None:
        files = self.request.files.get("file")
        if not files:
            self.write_json({"error": "파일이 업로드되지 않았습니다."}, status=400)
            return

        file_info = files[0]
        orig_name = Path(file_info["filename"]).name
        ext = Path(orig_name).suffix.lower()
        if ext not in (".dwg", ".dxf"):
            self.write_json({"error": "DWG 또는 DXF 파일만 불러올 수 있습니다."}, status=400)
            return

        # Use a safe pure-ASCII temporary filename on disk, but preserve original Korean name in UI
        tmp_path = WORK_DIR / f"upload_{uuid.uuid4().hex[:10]}{ext}"
        try:
            with open(tmp_path, "wb") as f:
                f.write(file_info["body"])
            parsed = parse_cad_file(str(tmp_path), oda_path=STATE.oda_path)
            parsed["filename"] = orig_name
            parsed["stem"] = Path(orig_name).stem
            parsed["islands"] = build_base_islands(parsed["entities"], base_tol=12.0)
            STATE.current_doc = parsed
            STATE.entities_by_id = {e["id"]: e for e in parsed["entities"]}
            self.write_json(parsed)
        except Exception as exc:
            self.write_json({"error": str(exc)}, status=400)
        finally:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass


class SampleHandler(BaseApiHandler):
    def post(self) -> None:
        sample_path = WORK_DIR / "sample_messy_drawing.dxf"
        try:
            create_messy_sample_dxf(str(sample_path))
            parsed = parse_cad_file(str(sample_path), oda_path=STATE.oda_path)
            parsed["islands"] = build_base_islands(parsed["entities"], base_tol=8.0)
            parsed["filename"] = "샘플_지저분한_도면.dwg (샘플)"
            parsed["stem"] = "샘플_도면"
            STATE.current_doc = parsed
            STATE.entities_by_id = {e["id"]: e for e in parsed["entities"]}
            self.write_json(parsed)
        except Exception as exc:
            self.write_json({"error": str(exc)}, status=500)


class AutoDetectHandler(BaseApiHandler):
    def post(self) -> None:
        if not STATE.current_doc:
            self.write_json({"error": "먼저 도면 파일을 불러와 주세요."}, status=400)
            return
        body = self.read_json()
        tol = float(body.get("tolerance", 25.0))
        visible_layers = set(body.get("visibleLayers", []))
        ents = STATE.current_doc["entities"]
        if visible_layers:
            ents = [e for e in ents if e["layer"] in visible_layers]

        groups = cluster_entities(ents, tolerance=tol, min_entities=2)
        today = datetime.date.today().strftime("%Y-%m-%d")
        stem = STATE.current_doc.get("stem", "도면")

        sheets = []
        for idx, ids in enumerate(groups, start=1):
            sub_ents = [STATE.entities_by_id[i] for i in ids if i in STATE.entities_by_id]
            rec = recommend_frame(sub_ents)
            meta = extract_sheet_metadata(sub_ents, f"{stem} #{idx}", f"DWG-{idx:03d}")
            sheets.append({
                "id": f"sheet-{idx}",
                "project": meta["project"],
                "title": meta["title"],
                "drawingNo": meta["drawingNo"],
                "material": meta["material"],
                "thickness": meta["thickness"],
                "quantity": meta["quantity"],
                "finish": meta["finish"],
                "notes": meta["notes"],
                "printDate": today,
                "paper": rec["paper"],
                "orientation": rec["orientation"],
                "scaleMode": "fit",
                "scale": rec["scale"],
                "scaleLabel": rec["scaleLabel"],
                "entityIds": ids,
                "offsetX": 0.0,
                "offsetY": 0.0,
                "selectedForPrint": True,
            })
        self.write_json({"sheets": sheets})


class ExportPdfHandler(BaseApiHandler):
    def post(self) -> None:
        if not STATE.current_doc:
            self.write_json({"error": "불러온 도면이 없습니다."}, status=400)
            return
        body = self.read_json()
        sheets = body.get("sheets", [])
        if not sheets:
            self.write_json({"error": "출력할 도곽이 없습니다."}, status=400)
            return

        color_mode = body.get("colorMode", "clarity")
        show_zones = bool(body.get("showZones", True))
        text_scale = float(body.get("textScale", 1.25))
        line_boost = float(body.get("lineBoost", 1.0))
        download_name = body.get("filename") or f"{STATE.current_doc.get('stem', 'drawing')}_도곽출력.pdf"
        if not download_name.lower().endswith(".pdf"):
            download_name += ".pdf"

        try:
            pdf_bytes = render_sheets_to_pdf_bytes(
                STATE.entities_by_id,
                sheets,
                color_mode=color_mode,
                show_zones=show_zones,
                text_scale=text_scale,
                line_boost=line_boost,
            )
            encoded = urllib.parse.quote(download_name)
            self.set_header("Content-Type", "application/pdf")
            disposition = "attachment" if body.get("download", False) else "inline"
            self.set_header(
                "Content-Disposition",
                f"{disposition}; filename=\"drawing.pdf\"; filename*=UTF-8''{encoded}",
            )
            self.write(pdf_bytes)
        except Exception as exc:
            self.write_json({"error": f"PDF 생성 오류: {exc}"}, status=500)


class ExportDxfHandler(BaseApiHandler):
    def post(self) -> None:
        if not STATE.current_doc:
            self.write_json({"error": "불러온 도면이 없습니다."}, status=400)
            return
        body = self.read_json()
        sheet = body.get("sheet")
        if not sheet:
            self.write_json({"error": "저장할 도곽이 없습니다."}, status=400)
            return

        try:
            dxf_bytes = export_sheet_to_dxf_bytes(STATE.entities_by_id, sheet)
            title = sheet.get("title") or "cleaned_sheet"
            safe_name = "".join(c for c in title if c not in r'\/:*?"<>|').strip() or "cleaned_sheet"
            encoded = urllib.parse.quote(f"{safe_name}_도곽.dxf")
            self.set_header("Content-Type", "application/dxf")
            self.set_header(
                "Content-Disposition",
                f"attachment; filename=\"cleaned.dxf\"; filename*=UTF-8''{encoded}",
            )
            self.write(dxf_bytes)
        except Exception as exc:
            self.write_json({"error": f"DXF 저장 오류: {exc}"}, status=500)


class DirectPrintHandler(BaseApiHandler):
    def post(self) -> None:
        if not STATE.current_doc:
            self.write_json({"error": "불러온 도면이 없습니다."}, status=400)
            return
        body = self.read_json()
        sheets = body.get("sheets", [])
        if not sheets:
            self.write_json({"error": "인쇄할 도곽이 없습니다."}, status=400)
            return
        try:
            pdf_bytes = render_sheets_to_pdf_bytes(
                STATE.entities_by_id,
                sheets,
                color_mode=body.get("colorMode", "clarity"),
                show_zones=bool(body.get("showZones", True)),
                text_scale=float(body.get("textScale", 1.25)),
                line_boost=float(body.get("lineBoost", 1.0)),
            )
            fd, tmp_pdf = tempfile.mkstemp(prefix="dwg_print_", suffix=".pdf", dir=str(WORK_DIR))
            with os.fdopen(fd, "wb") as f:
                f.write(pdf_bytes)
            if os.name == "nt":
                os.startfile(tmp_pdf, "print")
                self.write_json({"ok": True, "message": "Windows 기본 프린터로 출력 작업을 전송했습니다."})
            else:
                self.write_json({"error": "직접 인쇄는 Windows에서만 지원됩니다. 브라우저 인쇄를 이용해 주세요."}, status=400)
        except Exception as exc:
            self.write_json({"error": f"직접 인쇄 실패 (PDF 기본 뷰어 미연결 등): {exc}. 브라우저 인쇄 버튼을 사용해 주세요."}, status=500)


class NativePngPrintHandler(BaseApiHandler):
    """Receive crisp 300-DPI PNG image(s) from the UI and print via Windows native Photo Print (bypasses Chrome/Edge A3 bug!)."""

    def post(self) -> None:
        body = self.read_json()
        images = body.get("images") or []
        if not images:
            self.write_json({"error": "인쇄할 이미지 데이터가 없습니다."}, status=400)
            return

        if os.name != "nt":
            self.write_json({"error": "Windows 직접 인쇄는 Windows 환경에서만 지원됩니다."}, status=400)
            return

        try:
            batch_dir = WORK_DIR / f"print_{datetime.datetime.now().strftime('%Y%m%d_%H%M%S')}"
            batch_dir.mkdir(parents=True, exist_ok=True)
            saved_paths: list[str] = []

            for idx, item in enumerate(images, start=1):
                data_url = str(item.get("dataUrl", ""))
                if "," in data_url:
                    data_url = data_url.split(",", 1)[1]
                raw_bytes = base64.b64decode(data_url)
                name = str(item.get("name") or f"sheet_{idx:02d}.png")
                safe = "".join(c for c in name if c not in r'\/:*?"<>|').strip() or f"sheet_{idx:02d}.png"
                if not safe.lower().endswith(".png"):
                    safe += ".png"
                out_path = batch_dir / safe
                with open(out_path, "wb") as f:
                    f.write(raw_bytes)
                saved_paths.append(str(out_path))

            if len(saved_paths) == 1:
                # Opens Windows native Photo Print Wizard directly (exact same crisp A3/A4 color quality as Photo Viewer!)
                os.startfile(saved_paths[0], "print")
                self.write_json({
                    "ok": True,
                    "message": "Windows 사진 인쇄 창을 열었습니다! (A3/A4 컬러 선명 출력)",
                })
            else:
                # For multi-sheet batch, open folder in Explorer so user can Ctrl+A -> Print all sheets together
                subprocess.Popen(["explorer", str(batch_dir)])
                os.startfile(saved_paths[0], "print")
                self.write_json({
                    "ok": True,
                    "message": f"총 {len(saved_paths)}장을 저장하고 Windows 사진 인쇄 창과 폴더를 열었습니다.",
                })
        except Exception as exc:
            self.write_json({"error": f"Windows 직접 인쇄 오류: {exc}"}, status=500)


class SyncEntitiesHandler(BaseApiHandler):
    """Sync edited entities from the browser CAD Editor back to local backend state."""

    def post(self) -> None:
        body = self.read_json()
        entities = body.get("entities")
        if not isinstance(entities, list):
            self.write_json({"error": "잘못된 객체 목록입니다."}, status=400)
            return
        if STATE.current_doc is None:
            STATE.current_doc = {"filename": "edited.dxf", "stem": "edited", "entities": entities, "layers": [], "bounds": [0, 0, 100, 100]}
        else:
            STATE.current_doc["entities"] = entities
            STATE.current_doc["entityCount"] = len(entities)
        STATE.entities_by_id = {e["id"]: e for e in entities}
        self.write_json({"ok": True, "count": len(entities)})


class ExportEditedDwgHandler(BaseApiHandler):
    """Convert edited DXF text to binary DWG via local ODAFileConverter."""

    def post(self) -> None:
        exe = find_oda_converter(STATE.oda_path)
        if not exe:
            self.write_json({"error": "ODAFileConverter.exe를 찾을 수 없어 DWG 변환을 할 수 없습니다. DXF 저장을 이용해 주세요."}, status=400)
            return
        body = self.read_json()
        dxf_text = str(body.get("dxfText") or "")
        filename = str(body.get("filename") or "edited_drawing.dwg")
        if not dxf_text:
            self.write_json({"error": "DXF 데이터가 비어 있습니다."}, status=400)
            return

        in_dir = tempfile.mkdtemp(prefix="oda_dxf2dwg_in_")
        out_dir = tempfile.mkdtemp(prefix="oda_dxf2dwg_out_")
        try:
            # Normalize DXF via ezdxf into full R2018 DXF so ODAFileConverter converts cleanly with UTF-8 Korean support
            import io
            import ezdxf
            in_dxf = Path(in_dir) / "edited.dxf"
            try:
                src_doc = ezdxf.read(io.StringIO(dxf_text))
                dst_doc = ezdxf.new("R2018", setup=True)
                dst_msp = dst_doc.modelspace()
                for ent in src_doc.modelspace():
                    t = ent.dxftype()
                    dxf_attribs = {"layer": ent.dxf.layer, "color": getattr(ent.dxf, "color", 7)}
                    lt = getattr(ent.dxf, "linetype", None)
                    if lt and lt in dst_doc.linetypes:
                        dxf_attribs["linetype"] = lt
                    if t == "LINE":
                        dst_msp.add_line(ent.dxf.start, ent.dxf.end, dxfattribs=dxf_attribs)
                    elif t == "CIRCLE":
                        dst_msp.add_circle(ent.dxf.center, ent.dxf.radius, dxfattribs=dxf_attribs)
                    elif t == "LWPOLYLINE":
                        pts = [(p[0], p[1]) for p in ent.get_points("xy")]
                        if len(pts) >= 2:
                            dst_msp.add_lwpolyline(pts, close=bool(ent.closed), dxfattribs=dxf_attribs)
                    elif t == "POLYLINE":
                        pts = [(v.dxf.location.x, v.dxf.location.y) for v in ent.vertices]
                        if len(pts) >= 2:
                            dst_msp.add_lwpolyline(pts, close=bool(ent.is_closed), dxfattribs=dxf_attribs)
                    elif t == "TEXT":
                        dst_msp.add_text(
                            ent.dxf.text,
                            height=getattr(ent.dxf, "height", 5.0),
                            rotation=getattr(ent.dxf, "rotation", 0.0),
                            dxfattribs={**dxf_attribs, "insert": ent.dxf.insert},
                        )
                dst_doc.saveas(str(in_dxf))
            except Exception:
                in_dxf.write_text(dxf_text, encoding="utf-8")

            cmd = [exe, in_dir, out_dir, "ACAD2018", "DWG", "0", "1", "*.dxf"]
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=120,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            out_dwg = Path(out_dir) / "edited.dwg"
            if not out_dwg.is_file():
                dwgs = list(Path(out_dir).glob("*.dwg"))
                if dwgs:
                    out_dwg = dwgs[0]
                else:
                    raise RuntimeError(f"DWG 변환 실패 (exit={proc.returncode})")
            data = out_dwg.read_bytes()
            if not filename.lower().endswith(".dwg"):
                filename += ".dwg"
            encoded = urllib.parse.quote(filename)
            self.set_header("Content-Type", "application/octet-stream")
            self.set_header("Content-Disposition", f"attachment; filename=\"edited.dwg\"; filename*=UTF-8''{encoded}")
            self.write(data)
        except Exception as exc:
            self.write_json({"error": str(exc)}, status=500)
        finally:
            import shutil
            shutil.rmtree(in_dir, ignore_errors=True)
            shutil.rmtree(out_dir, ignore_errors=True)


def make_app() -> tornado.web.Application:
    return tornado.web.Application(
        [
            (r"/", IndexHandler),
            (r"/api/status", StatusHandler),
            (r"/api/settings", SettingsHandler),
            (r"/api/upload", UploadHandler),
            (r"/api/sample", SampleHandler),
            (r"/api/autodetect", AutoDetectHandler),
            (r"/api/export/pdf", ExportPdfHandler),
            (r"/api/export/dxf", ExportDxfHandler),
            (r"/api/print/windows", DirectPrintHandler),
            (r"/api/print/native-png", NativePngPrintHandler),
            (r"/api/sync-entities", SyncEntitiesHandler),
            (r"/api/export/edited-dwg", ExportEditedDwgHandler),
            (r"/static/(.*)", tornado.web.StaticFileHandler, {"path": str(STATIC_DIR)}),
            (r"/(.*\.(?:css|js|wasm|png|svg|ico))", tornado.web.StaticFileHandler, {"path": str(STATIC_DIR)}),
        ],
        max_buffer_size=200 * 1024 * 1024,  # Up to 200MB DWG files
    )


def main() -> None:
    port = int(os.environ.get("PORT", "8765"))
    open_browser = os.environ.get("NO_BROWSER", "0") != "1"
    app = make_app()
    app.listen(port, address="127.0.0.1")
    url = f"http://127.0.0.1:{port}"
    print(f"==========================================")
    print(f"  도곽 프로 (DWG 자동 도곽 & 출력기) 실행 중")
    print(f"  접속 주소: {url}")
    print(f"  ODA 변환기: {STATE.oda_path or '미감지 (DXF 전용 또는 설정 필요)'}")
    print(f"==========================================")
    if open_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    tornado.ioloop.IOLoop.current().start()


if __name__ == "__main__":
    main()
