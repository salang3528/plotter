"""Generate a realistic messy engineering DXF sample to test all 5 features immediately."""
from __future__ import annotations

import math
from pathlib import Path
import ezdxf


def create_messy_sample_dxf(output_path: str) -> str:
    """Create a messy multi-part CAD drawing with:
    1. Flanged bracket (A4 landscape) + slightly separated detail note (test Merge / proximity slider)
    2. Large mechanical room plan (A3 landscape) with Korean labels
    3. Two different parts placed very close together + stray messy scrap lines (test Drop/Split)
    4. Vertical column cross-section (A4 portrait)
    """
    doc = ezdxf.new("R2018")
    doc.header["$INSUNITS"] = 4  # mm
    msp = doc.modelspace()

    # Layers
    doc.layers.add("OUTLINE", color=7)      # White/black
    doc.layers.add("CENTER", color=1, linetype="CENTER")  # Red
    doc.layers.add("DIM", color=3)          # Green
    doc.layers.add("TEXT", color=2)         # Yellow
    doc.layers.add("HIDDEN", color=5)       # Blue
    doc.layers.add("SCRAP", color=8)        # Gray messy construction lines

    # ==========================================================
    # 1. 플랜지 브라켓 (A4 가로 적합) + 조금 떨어진 상세 주석 (합치기 테스트)
    # ==========================================================
    ox, oy = 0.0, 0.0
    # Outer body 180 x 110
    msp.add_lwpolyline(
        [(ox, oy), (ox + 180, oy), (ox + 180, oy + 70), (ox + 130, oy + 110), (ox, oy + 110), (ox, oy)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    # Inner cutout
    msp.add_lwpolyline(
        [(ox + 25, oy + 20), (ox + 110, oy + 20), (ox + 110, oy + 85), (ox + 25, oy + 85), (ox + 25, oy + 20)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    # Main bore & 4 bolt holes
    msp.add_circle((ox + 145, oy + 45), 18, dxfattribs={"layer": "OUTLINE"})
    msp.add_line((ox + 120, oy + 45), (ox + 170, oy + 45), dxfattribs={"layer": "CENTER"})
    msp.add_line((ox + 145, oy + 20), (ox + 145, oy + 70), dxfattribs={"layer": "CENTER"})
    for bx, by in [(12, 12), (168, 12), (12, 98), (118, 98)]:
        msp.add_circle((ox + bx, oy + by), 5, dxfattribs={"layer": "OUTLINE"})
    # Dimension lines attached
    msp.add_line((ox, oy - 14), (ox + 180, oy - 14), dxfattribs={"layer": "DIM"})
    msp.add_line((ox, oy - 3), (ox, oy - 18), dxfattribs={"layer": "DIM"})
    msp.add_line((ox + 180, oy - 3), (ox + 180, oy - 18), dxfattribs={"layer": "DIM"})
    msp.add_text("180", dxfattribs={"layer": "DIM", "height": 5.5, "insert": (ox + 82, oy - 11)})
    msp.add_text("플랜지 브라켓 정면도", dxfattribs={"layer": "TEXT", "height": 7.0, "insert": (ox + 25, oy - 30)})

    # Slightly separated side-section & note (38mm away -> test proximity slider or Merge!)
    sx, sy = ox + 218.0, oy + 5.0
    msp.add_lwpolyline(
        [(sx, sy), (sx + 28, sy), (sx + 28, sy + 100), (sx, sy + 100), (sx, sy)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    msp.add_line((sx, sy + 30), (sx + 28, sy + 30), dxfattribs={"layer": "HIDDEN"})
    msp.add_line((sx, sy + 60), (sx + 28, sy + 60), dxfattribs={"layer": "HIDDEN"})
    msp.add_text("측면도 (합치기 테스트)", dxfattribs={"layer": "TEXT", "height": 5.0, "insert": (sx - 8, sy - 14)})

    # ==========================================================
    # 2. 가까이 붙어 있는 두 개의 다른 형상 + 잔여 잡선 (떨구기/분리 테스트)
    # ==========================================================
    px, py = 460.0, 0.0
    # Shape A: 모터 마운트 플레이트 (155 x 115)
    msp.add_lwpolyline(
        [(px, py), (px + 155, py), (px + 155, py + 115), (px, py + 115), (px, py)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    msp.add_circle((px + 77.5, py + 57.5), 32, dxfattribs={"layer": "OUTLINE"})
    msp.add_circle((px + 77.5, py + 57.5), 14, dxfattribs={"layer": "OUTLINE"})
    for ang in range(0, 360, 60):
        rad = math.radians(ang)
        msp.add_circle(
            (px + 77.5 + 46 * math.cos(rad), py + 57.5 + 46 * math.sin(rad)),
            4.5,
            dxfattribs={"layer": "OUTLINE"},
        )
    msp.add_text("모터 마운트 플레이트", dxfattribs={"layer": "TEXT", "height": 6.5, "insert": (px + 18, py - 18)})

    # Stray messy lines only 8mm away (should be dropped!)
    msp.add_line((px + 163, py + 10), (px + 195, py + 95), dxfattribs={"layer": "SCRAP"})
    msp.add_line((px + 166, py + 90), (px + 198, py + 25), dxfattribs={"layer": "SCRAP"})
    msp.add_text("임시 메모/삭제대상", dxfattribs={"layer": "SCRAP", "height": 4.5, "insert": (px + 162, py + 102)})

    # Shape B: 다른 형상 (커플링 허브) placed very close (16mm from scrap / 24mm from plate)
    qx, qy = px + 182.0, py - 10.0
    msp.add_circle((qx + 48, qy + 48), 44, dxfattribs={"layer": "OUTLINE"})
    msp.add_circle((qx + 48, qy + 48), 22, dxfattribs={"layer": "OUTLINE"})
    # Keyway slot
    msp.add_lwpolyline(
        [(qx + 43, qy + 68), (qx + 53, qy + 68), (qx + 53, qy + 78), (qx + 43, qy + 78), (qx + 43, qy + 68)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    msp.add_text("축 커플링 (다른형상)", dxfattribs={"layer": "TEXT", "height": 5.5, "insert": (qx + 6, qy - 14)})

    # ==========================================================
    # 3. 세로형 기둥 단면 상세도 (A4 세로 적합)
    # ==========================================================
    vx, vy = 960.0, -40.0
    msp.add_lwpolyline(
        [(vx, vy), (vx + 95, vy), (vx + 95, vy + 225), (vx, vy + 225), (vx, vy)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    # H-beam web & flange detail inside
    msp.add_lwpolyline(
        [(vx + 15, vy + 18), (vx + 80, vy + 18), (vx + 80, vy + 32), (vx + 54, vy + 32),
         (vx + 54, vy + 193), (vx + 80, vy + 193), (vx + 80, vy + 207), (vx + 15, vy + 207),
         (vx + 15, vy + 193), (vx + 41, vy + 193), (vx + 41, vy + 32), (vx + 15, vy + 32), (vx + 15, vy + 18)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    msp.add_line((vx + 47.5, vy - 10), (vx + 47.5, vy + 235), dxfattribs={"layer": "CENTER"})
    msp.add_text("기둥 단면 상세도", dxfattribs={"layer": "TEXT", "height": 6.5, "insert": (vx + 5, vy - 24)})

    # ==========================================================
    # 4. 대형 기계실 평면도 (A3 가로 적합 - 1800 x 1050 mm)
    # ==========================================================
    mx, my = 0.0, -1450.0
    # Outer walls (double wall)
    msp.add_lwpolyline(
        [(mx, my), (mx + 1800, my), (mx + 1800, my + 1050), (mx, my + 1050), (mx, my)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    msp.add_lwpolyline(
        [(mx + 45, my + 45), (mx + 1755, my + 45), (mx + 1755, my + 1005), (mx + 45, my + 1005), (mx + 45, my + 45)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    # Partition wall
    msp.add_lwpolyline(
        [(mx + 950, my + 45), (mx + 980, my + 45), (mx + 980, my + 680), (mx + 950, my + 680), (mx + 950, my + 45)],
        close=True,
        dxfattribs={"layer": "OUTLINE"},
    )
    # Equipment pads (3 pumps + tank)
    for i in range(3):
        ex = mx + 140 + i * 240
        ey = my + 180
        msp.add_lwpolyline(
            [(ex, ey), (ex + 170, ey), (ex + 170, ey + 280), (ex, ey + 280), (ex, ey)],
            close=True,
            dxfattribs={"layer": "OUTLINE"},
        )
        msp.add_circle((ex + 85, ey + 140), 55, dxfattribs={"layer": "OUTLINE"})
        msp.add_text(f"PUMP-{i + 1}", dxfattribs={"layer": "TEXT", "height": 28, "insert": (ex + 18, ey - 45)})
        # Piping run
        msp.add_line((ex + 85, ey + 280), (ex + 85, my + 780), dxfattribs={"layer": "CENTER"})

    # Main header pipe
    msp.add_line((mx + 225, my + 780), (mx + 1450, my + 780), dxfattribs={"layer": "CENTER"})
    # Storage tank
    msp.add_circle((mx + 1420, my + 420), 210, dxfattribs={"layer": "OUTLINE"})
    msp.add_circle((mx + 1420, my + 420), 175, dxfattribs={"layer": "HIDDEN"})
    msp.add_text("저장탱크 T-101", dxfattribs={"layer": "TEXT", "height": 34, "insert": (mx + 1290, my + 140)})

    # Structural grid axes
    for idx, gx in enumerate([0, 965, 1800]):
        msp.add_line((mx + gx, my - 120), (mx + gx, my + 1160), dxfattribs={"layer": "CENTER"})
        msp.add_circle((mx + gx, my + 1210), 42, dxfattribs={"layer": "DIM"})
        msp.add_text(f"X{idx + 1}", dxfattribs={"layer": "DIM", "height": 34, "insert": (mx + gx - 22, my + 1195)})

    msp.add_text("1층 기계실 배관 평면도", dxfattribs={"layer": "TEXT", "height": 52, "insert": (mx + 560, my - 190)})

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    doc.saveas(output_path)
    return output_path
