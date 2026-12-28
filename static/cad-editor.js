/* 도곽 프로 — 2D CAD Editing Engine (cad-editor.js)
 * Implements all 19 practical CAD editing tools:
 *  1. Erase / Delete          2. Move                  3. Copy
 *  4. Rotate                  5. Mirror                6. Scale
 *  7. Edit Existing Text      8. Add Text              9. Arrow Leader + Note
 * 10. Dimensions (Linear/Dia/Angle)  11. RevCloud / Highlight Box
 * 12. Line (+ Ortho)         13. Rectangle / Circle   14. Trim / Extend
 * 15. Offset                 16. OSNAP (End/Mid/Cen/Int)
 * 17. Entity Style/Color     18. Measure (Dist / Dia / Total Cut Length)
 * 19. Full Edited Drawing DXF (and local ODA DWG) Export
 */
(() => {
  "use strict";

  const SNAP_RADIUS_PX = 14;

  // =========================================================================
  // Geometry Math Helpers
  // =========================================================================
  function bboxFromPts(pts) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const x = pts[i][0], y = pts[i][1];
      if (x < minx) minx = x;
      if (y < miny) miny = y;
      if (x > maxx) maxx = x;
      if (y > maxy) maxy = y;
    }
    return [minx, miny, maxx, maxy];
  }

  function cloneEntity(e) {
    const c = { ...e, bbox: [...e.bbox] };
    if (e.pts) c.pts = e.pts.map((p) => [p[0], p[1]]);
    return c;
  }

  function recomputeEntityBbox(e) {
    if (e.type === "polyline" && e.pts && e.pts.length) {
      e.bbox = bboxFromPts(e.pts);
    } else if (e.type === "circle") {
      e.bbox = [e.x - e.r, e.y - e.r, e.x + e.r, e.y + e.r];
    } else if (e.type === "text") {
      const lns = (e.text || "A").split(/\r?\n/);
      const maxLen = Math.max(...lns.map((l) => l.length), 1);
      const h = Math.max(e.height || 5, 0.5);
      const w = Math.max(h * 0.65 * maxLen, h);
      const hTot = h * 1.3 * lns.length;
      const rad = ((e.rotation || 0) * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      const corners = [
        [e.x, e.y],
        [e.x + w * cos, e.y + w * sin],
        [e.x + w * cos - hTot * sin, e.y + w * sin + hTot * cos],
        [e.x - hTot * sin, e.y + hTot * cos],
      ];
      e.bbox = bboxFromPts(corners);
    }
    e.cx = +((e.bbox[0] + e.bbox[2]) * 0.5).toFixed(3);
    e.cy = +((e.bbox[1] + e.bbox[3]) * 0.5).toFixed(3);
    e.bbox = e.bbox.map((v) => +v.toFixed(3));
    return e;
  }

  function segIntersect(x1, y1, x2, y2, x3, y3, x4, y4, infiniteFirst = false, infiniteSecond = false) {
    const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    if (Math.abs(denom) < 1e-9) return null;
    const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
    const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom;
    const eps = 1e-5;
    if (!infiniteFirst && (t < -eps || t > 1 + eps)) return null;
    if (!infiniteSecond && (u < -eps || u > 1 + eps)) return null;
    return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1), t, u };
  }

  function segCircleIntersections(x1, y1, x2, y2, cx, cy, r, infiniteSeg = false) {
    const dx = x2 - x1, dy = y2 - y1;
    const fx = x1 - cx, fy = y1 - cy;
    const a = dx * dx + dy * dy;
    if (a < 1e-10) return [];
    const b = 2 * (fx * dx + fy * dy);
    const c = fx * fx + fy * fy - r * r;
    let disc = b * b - 4 * a * c;
    if (disc < -1e-6) return [];
    disc = Math.max(0, disc);
    const sq = Math.sqrt(disc);
    const out = [];
    for (const sgn of [-1, 1]) {
      const t = (-b + sgn * sq) / (2 * a);
      if (infiniteSeg || (t >= -1e-5 && t <= 1 + 1e-5)) {
        out.push({ x: x1 + t * dx, y: y1 + t * dy, t });
      }
    }
    return out;
  }

  function distPointToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-10) return { dist: Math.hypot(px - x1, py - y1), t: 0 };
    let t = ((px - x1) * dx + (py - y1) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return { dist: Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)), t };
  }

  function entityPerimeterLength(e) {
    if (e.type === "circle") return 2 * Math.PI * (e.r || 0);
    if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
      let sum = 0;
      for (let i = 0; i < e.pts.length - 1; i++) {
        sum += Math.hypot(e.pts[i + 1][0] - e.pts[i][0], e.pts[i + 1][1] - e.pts[i][1]);
      }
      return sum;
    }
    return 0;
  }

  // Transform a single entity in place
  function translateEntity(e, dx, dy) {
    if (e.type === "polyline" && e.pts) {
      e.pts = e.pts.map((p) => [+(p[0] + dx).toFixed(3), +(p[1] + dy).toFixed(3)]);
    } else if (e.type === "circle" || e.type === "text") {
      e.x = +(e.x + dx).toFixed(3);
      e.y = +(e.y + dy).toFixed(3);
    }
    return recomputeEntityBbox(e);
  }

  function rotateEntity(e, cx, cy, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const rotPt = (x, y) => {
      const dx = x - cx, dy = y - cy;
      return [+(cx + dx * cos - dy * sin).toFixed(3), +(cy + dx * sin + dy * cos).toFixed(3)];
    };
    if (e.type === "polyline" && e.pts) {
      e.pts = e.pts.map((p) => rotPt(p[0], p[1]));
    } else if (e.type === "circle") {
      const [nx, ny] = rotPt(e.x, e.y);
      e.x = nx; e.y = ny;
    } else if (e.type === "text") {
      const [nx, ny] = rotPt(e.x, e.y);
      e.x = nx; e.y = ny;
      e.rotation = +(((e.rotation || 0) + angleDeg) % 360).toFixed(2);
    }
    return recomputeEntityBbox(e);
  }

  function mirrorEntityAcrossLine(e, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) return e;
    const ux = dx / Math.sqrt(l2), uy = dy / Math.sqrt(l2);
    const mirPt = (px, py) => {
      const vx = px - x1, vy = py - y1;
      const dot = vx * ux + vy * uy;
      const projX = x1 + dot * ux, projY = y1 + dot * uy;
      return [+(2 * projX - px).toFixed(3), +(2 * projY - py).toFixed(3)];
    };
    if (e.type === "polyline" && e.pts) {
      e.pts = e.pts.map((p) => mirPt(p[0], p[1]));
    } else if (e.type === "circle" || e.type === "text") {
      const [nx, ny] = mirPt(e.x, e.y);
      e.x = nx; e.y = ny;
    }
    return recomputeEntityBbox(e);
  }

  function scaleEntity(e, cx, cy, factor) {
    if (!(factor > 0)) return e;
    const scPt = (x, y) => [+(cx + (x - cx) * factor).toFixed(3), +(cy + (y - cy) * factor).toFixed(3)];
    if (e.type === "polyline" && e.pts) {
      e.pts = e.pts.map((p) => scPt(p[0], p[1]));
    } else if (e.type === "circle") {
      const [nx, ny] = scPt(e.x, e.y);
      e.x = nx; e.y = ny; e.r = +(e.r * factor).toFixed(3);
    } else if (e.type === "text") {
      const [nx, ny] = scPt(e.x, e.y);
      e.x = nx; e.y = ny; e.height = +(Math.max(e.height * factor, 0.5)).toFixed(3);
    }
    return recomputeEntityBbox(e);
  }

  // =========================================================================
  // Shape Builders (Dimensions, Leaders, RevCloud, Offset)
  // =========================================================================
  function buildArrowPts(tipX, tipY, dirX, dirY, size) {
    const len = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / len, uy = dirY / len;
    const nx = -uy, ny = ux;
    const bx = tipX - ux * size, by = tipY - uy * size;
    const w = size * 0.34;
    return [
      [+(bx + nx * w).toFixed(3), +(by + ny * w).toFixed(3)],
      [+tipX.toFixed(3), +tipY.toFixed(3)],
      [+(bx - nx * w).toFixed(3), +(by - ny * w).toFixed(3)],
    ];
  }

  function buildLinearDimensionEntities(p1, p2, offsetPt, textHeight, customLabel, makeEntity) {
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) return [];

    // Decide whether user dragged mostly horizontal, vertical, or aligned
    const absDx = Math.abs(dx), absDy = Math.abs(dy);
    const midX = (p1[0] + p2[0]) * 0.5, midY = (p1[1] + p2[1]) * 0.5;
    const ox = offsetPt[0] - midX, oy = offsetPt[1] - midY;

    let d1, d2, val, rotDeg;
    if (absDx > 1e-3 && absDy > 1e-3 && Math.abs(ox) > Math.abs(oy) * 1.4) {
      // Vertical dimension (measuring Y delta)
      const xLine = offsetPt[0];
      d1 = [xLine, p1[1]];
      d2 = [xLine, p2[1]];
      val = absDy;
      rotDeg = 90;
    } else if (absDx > 1e-3 && absDy > 1e-3 && Math.abs(oy) > Math.abs(ox) * 1.4) {
      // Horizontal dimension (measuring X delta)
      const yLine = offsetPt[1];
      d1 = [p1[0], yLine];
      d2 = [p2[0], yLine];
      val = absDx;
      rotDeg = 0;
    } else {
      // Aligned dimension along p1 -> p2
      const ux = dx / dist, uy = dy / dist;
      const nx = -uy, ny = ux;
      const off = (offsetPt[0] - p1[0]) * nx + (offsetPt[1] - p1[1]) * ny;
      d1 = [p1[0] + nx * off, p1[1] + ny * off];
      d2 = [p2[0] + nx * off, p2[1] + ny * off];
      val = dist;
      rotDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (rotDeg > 90 || rotDeg <= -90) rotDeg += 180;
    }

    const th = Math.max(textHeight || Math.min(Math.max(val * 0.06, 4), 25), 2);
    const arrowSz = th * 0.85;
    const extOver = th * 0.45;
    const blockTag = `DIM_ED#${Date.now()}`;

    const extLine = (a, b) => {
      const ex = b[0] - a[0], ey = b[1] - a[1];
      const el = Math.hypot(ex, ey);
      if (el < 1e-4) return [a, b];
      return [a, [+(b[0] + (ex / el) * extOver).toFixed(3), +(b[1] + (ey / el) * extOver).toFixed(3)]];
    };

    const vx = d2[0] - d1[0], vy = d2[1] - d1[1];
    const vl = Math.hypot(vx, vy) || 1;
    const label = customLabel || (Math.abs(val - Math.round(val)) < 0.05 ? String(Math.round(val)) : val.toFixed(1));

    const dmX = (d1[0] + d2[0]) * 0.5;
    const dmY = (d1[1] + d2[1]) * 0.5;
    const nx = -vy / vl, ny = vx / vl;
    const tx = dmX + nx * th * 0.35 - (vx / vl) * (label.length * th * 0.3);
    const ty = dmY + ny * th * 0.35 - (vy / vl) * (label.length * th * 0.3);

    return [
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: extLine(p1, d1), block: blockTag }),
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: extLine(p2, d2), block: blockTag }),
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: [d1, d2], block: blockTag }),
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: buildArrowPts(d1[0], d1[1], -vx, -vy, arrowSz), block: blockTag }),
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: buildArrowPts(d2[0], d2[1], vx, vy, arrowSz), block: blockTag }),
      makeEntity({ type: "text", role: "dim_text", layer: "DIM", color: "#38bdf8", x: +tx.toFixed(3), y: +ty.toFixed(3), text: label, height: +th.toFixed(2), rotation: +rotDeg.toFixed(1), block: blockTag }),
    ];
  }

  function buildDiameterDimensionEntities(circleEnt, textPt, textHeight, makeEntity) {
    const cx = circleEnt.x, cy = circleEnt.y, r = circleEnt.r;
    const dx = textPt[0] - cx, dy = textPt[1] - cy;
    const d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    const rim = [+(cx + ux * r).toFixed(3), +(cy + uy * r).toFixed(3)];
    const th = Math.max(textHeight || Math.min(Math.max(r * 0.45, 4), 22), 2);
    const dir = dx >= 0 ? 1 : -1;
    const shelfEnd = [+(textPt[0] + dir * th * 4.2).toFixed(3), +textPt[1].toFixed(3)];
    const dia = r * 2;
    const label = `Ø${Math.abs(dia - Math.round(dia)) < 0.05 ? Math.round(dia) : dia.toFixed(1)}`;
    const blockTag = `DIM_DIA#${Date.now()}`;

    return [
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: [rim, textPt, shelfEnd], block: blockTag }),
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: buildArrowPts(rim[0], rim[1], -ux, -uy, th * 0.85), block: blockTag }),
      makeEntity({
        type: "text", role: "dim_text", layer: "DIM", color: "#38bdf8",
        x: +(dir > 0 ? textPt[0] + th * 0.3 : shelfEnd[0] + th * 0.3).toFixed(3),
        y: +(textPt[1] + th * 0.25).toFixed(3),
        text: label, height: +th.toFixed(2), rotation: 0, block: blockTag,
      }),
    ];
  }

  function buildAngleDimensionEntities(vertex, p1, p2, textHeight, makeEntity) {
    const a1 = Math.atan2(p1[1] - vertex[1], p1[0] - vertex[0]);
    const a2 = Math.atan2(p2[1] - vertex[1], p2[0] - vertex[0]);
    let sweep = a2 - a1;
    while (sweep <= -Math.PI) sweep += Math.PI * 2;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    const deg = Math.abs((sweep * 180) / Math.PI);
    const rad = Math.max(Math.min(Math.hypot(p1[0] - vertex[0], p1[1] - vertex[1]), Math.hypot(p2[0] - vertex[0], p2[1] - vertex[1])) * 0.65, 10);
    const th = Math.max(textHeight || Math.min(Math.max(rad * 0.16, 4), 22), 2);
    const steps = 20;
    const arcPts = [];
    for (let i = 0; i <= steps; i++) {
      const a = a1 + (sweep * i) / steps;
      arcPts.push([+(vertex[0] + rad * Math.cos(a)).toFixed(3), +(vertex[1] + rad * Math.sin(a)).toFixed(3)]);
    }
    const midA = a1 + sweep * 0.5;
    const tx = vertex[0] + (rad + th * 0.6) * Math.cos(midA);
    const ty = vertex[1] + (rad + th * 0.6) * Math.sin(midA);
    const label = `${Math.abs(deg - Math.round(deg)) < 0.05 ? Math.round(deg) : deg.toFixed(1)}°`;
    const blockTag = `DIM_ANG#${Date.now()}`;

    return [
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: [vertex, p1], block: blockTag }),
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: [vertex, p2], block: blockTag }),
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#38bdf8", pts: arcPts, block: blockTag }),
      makeEntity({ type: "text", role: "dim_text", layer: "DIM", color: "#38bdf8", x: +tx.toFixed(3), y: +ty.toFixed(3), text: label, height: +th.toFixed(2), rotation: 0, block: blockTag }),
    ];
  }

  function buildLeaderEntities(tipPt, elbowPt, text, textHeight, makeEntity) {
    const th = Math.max(textHeight || 10, 2);
    const dx = elbowPt[0] - tipPt[0], dy = elbowPt[1] - tipPt[1];
    const dir = dx >= 0 ? 1 : -1;
    const lines = text.split(/\r?\n/);
    const maxLen = Math.max(...lines.map((l) => l.length), 4);
    const shelfLen = Math.max(th * maxLen * 0.72, th * 4);
    const shelfEnd = [+(elbowPt[0] + dir * shelfLen).toFixed(3), +elbowPt[1].toFixed(3)];
    const blockTag = `LEADER_ED#${Date.now()}`;

    return [
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#ef4444", pts: [tipPt, elbowPt, shelfEnd], block: blockTag }),
      makeEntity({ type: "polyline", role: "dim", layer: "DIM", color: "#ef4444", pts: buildArrowPts(tipPt[0], tipPt[1], -dx, -dy, th * 0.85), block: blockTag }),
      makeEntity({
        type: "text", role: "note", layer: "TEXT", color: "#ef4444",
        x: +(dir > 0 ? elbowPt[0] + th * 0.25 : shelfEnd[0] + th * 0.25).toFixed(3),
        y: +(elbowPt[1] + th * 0.3).toFixed(3),
        text, height: +th.toFixed(2), rotation: 0, block: blockTag,
      }),
    ];
  }

  function buildRevCloudEntity(x0, y0, x1, y1, makeEntity) {
    const minx = Math.min(x0, x1), maxx = Math.max(x0, x1);
    const miny = Math.min(y0, y1), maxy = Math.max(y0, y1);
    const w = maxx - minx, h = maxy - miny;
    const arcChord = Math.max(Math.min(w, h) * 0.18, 4);

    const pts = [];
    const addScallopedEdge = (ax, ay, bx, by) => {
      const len = Math.hypot(bx - ax, by - ay);
      const count = Math.max(2, Math.round(len / arcChord));
      const ux = (bx - ax) / (len || 1), uy = (by - ay) / (len || 1);
      // Outward normal for CCW rectangle traversal (right-hand normal)
      const nx = uy, ny = -ux;
      const bulge = (len / count) * 0.38;
      for (let i = 0; i < count; i++) {
        const s0 = (len * i) / count;
        const s1 = (len * (i + 1)) / count;
        const steps = 6;
        for (let k = i === 0 ? 0 : 1; k <= steps; k++) {
          const u = k / steps;
          const s = s0 + (s1 - s0) * u;
          const arch = Math.sin(u * Math.PI) * bulge;
          pts.push([+(ax + ux * s + nx * arch).toFixed(3), +(ay + uy * s + ny * arch).toFixed(3)]);
        }
      }
    };

    // Traverse CCW: bottom -> right -> top -> left
    addScallopedEdge(minx, miny, maxx, miny);
    addScallopedEdge(maxx, miny, maxx, maxy);
    addScallopedEdge(maxx, maxy, minx, maxy);
    addScallopedEdge(minx, maxy, minx, miny);

    return makeEntity({
      type: "polyline", role: "note", layer: "REVCLOUD", color: "#ef4444",
      pts, closed: true, dashed: false,
    });
  }

  function buildOffsetEntity(ent, dist, sidePt, makeEntity) {
    const d = Math.abs(Number(dist) || 0);
    if (d < 1e-4) return null;

    if (ent.type === "circle") {
      const distToCen = Math.hypot(sidePt[0] - ent.x, sidePt[1] - ent.y);
      const newR = distToCen >= ent.r ? ent.r + d : ent.r - d;
      if (newR <= 0.1) return null;
      return makeEntity({
        type: "circle", role: ent.role, layer: ent.layer, color: ent.color, dashed: ent.dashed,
        x: ent.x, y: ent.y, r: +newR.toFixed(3),
      });
    }

    if (ent.type === "polyline" && ent.pts && ent.pts.length >= 2) {
      // Find closest segment to determine which side (left/right normal)
      let bestSeg = 0, bestDist = Infinity;
      for (let i = 0; i < ent.pts.length - 1; i++) {
        const res = distPointToSeg(sidePt[0], sidePt[1], ent.pts[i][0], ent.pts[i][1], ent.pts[i + 1][0], ent.pts[i + 1][1]);
        if (res.dist < bestDist) { bestDist = res.dist; bestSeg = i; }
      }
      const a = ent.pts[bestSeg], b = ent.pts[bestSeg + 1];
      const cross = (b[0] - a[0]) * (sidePt[1] - a[1]) - (b[1] - a[1]) * (sidePt[0] - a[0]);
      const sign = cross >= 0 ? 1 : -1;

      const segs = [];
      for (let i = 0; i < ent.pts.length - 1; i++) {
        const p1 = ent.pts[i], p2 = ent.pts[i + 1];
        const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
        const l = Math.hypot(dx, dy);
        if (l < 1e-6) continue;
        const nx = (-dy / l) * sign * d;
        const ny = (dx / l) * sign * d;
        segs.push([[p1[0] + nx, p1[1] + ny], [p2[0] + nx, p2[1] + ny]]);
      }
      if (!segs.length) return null;

      const isClosed = ent.closed || (ent.pts.length >= 3 && Math.hypot(ent.pts[0][0] - ent.pts[ent.pts.length - 1][0], ent.pts[0][1] - ent.pts[ent.pts.length - 1][1]) < 1e-3);
      const newPts = [];
      if (!isClosed) newPts.push(segs[0][0]);
      for (let i = 0; i < segs.length - 1; i++) {
        const hit = segIntersect(segs[i][0][0], segs[i][0][1], segs[i][1][0], segs[i][1][1], segs[i + 1][0][0], segs[i + 1][0][1], segs[i + 1][1][0], segs[i + 1][1][1], true, true);
        if (hit && Math.hypot(hit.x - segs[i][1][0], hit.y - segs[i][1][1]) < d * 6) {
          newPts.push([+hit.x.toFixed(3), +hit.y.toFixed(3)]);
        } else {
          newPts.push(segs[i][1], segs[i + 1][0]);
        }
      }
      if (isClosed && segs.length >= 2) {
        const last = segs[segs.length - 1], first = segs[0];
        const hit = segIntersect(last[0][0], last[0][1], last[1][0], last[1][1], first[0][0], first[0][1], first[1][0], first[1][1], true, true);
        const corner = (hit && Math.hypot(hit.x - first[0][0], hit.y - first[0][1]) < d * 6)
          ? [+hit.x.toFixed(3), +hit.y.toFixed(3)]
          : first[0];
        newPts.unshift(corner);
        newPts.push(corner);
      } else {
        newPts.push(segs[segs.length - 1][1]);
      }

      return makeEntity({
        type: "polyline", role: ent.role, layer: ent.layer, color: ent.color, dashed: ent.dashed,
        closed: isClosed, pts: newPts.map((p) => [+p[0].toFixed(3), +p[1].toFixed(3)]),
      });
    }
    return null;
  }

  // =========================================================================
  // Trim (#14a) & Extend (#14b) Operations
  // =========================================================================
  function collectIntersectionsOnSegment(x1, y1, x2, y2, skipEntityId, pool, infiniteSeg = false) {
    const ts = [];
    const sMinX = Math.min(x1, x2), sMaxX = Math.max(x1, x2);
    const sMinY = Math.min(y1, y2), sMaxY = Math.max(y1, y2);

    for (let i = 0; i < pool.length; i++) {
      const other = pool[i];
      if (other.id === skipEntityId) continue;
      if (!infiniteSeg) {
        const b = other.bbox;
        if (b[2] < sMinX - 1 || b[0] > sMaxX + 1 || b[3] < sMinY - 1 || b[1] > sMaxY + 1) continue;
      }
      if (other.type === "polyline" && other.pts && other.pts.length >= 2) {
        for (let k = 0; k < other.pts.length - 1; k++) {
          const hit = segIntersect(
            x1, y1, x2, y2,
            other.pts[k][0], other.pts[k][1], other.pts[k + 1][0], other.pts[k + 1][1],
            infiniteSeg, false
          );
          if (hit) ts.push(hit.t);
        }
      } else if (other.type === "circle") {
        const hits = segCircleIntersections(x1, y1, x2, y2, other.x, other.y, other.r, infiniteSeg);
        for (const h of hits) ts.push(h.t);
      }
    }
    return ts;
  }

  // =========================================================================
  // Full Edited Drawing DXF Serializer (#19) — AutoCAD R12 (AC1009) Universal
  // =========================================================================
  function exportAllEntitiesToDxfBlob(entities, filename = "edited_drawing.dxf") {
    const hexToAci = (hex) => {
      if (!hex) return 7;
      const h = hex.toLowerCase();
      if (h === "#ff0000" || h === "#ef4444" || h === "#991b1b") return 1;
      if (h === "#ffff00" || h === "#fde047" || h === "#f59e0b") return 2;
      if (h === "#00ff00" || h === "#10b981" || h === "#22c55e") return 3;
      if (h === "#00ffff" || h === "#38bdf8" || h === "#06b6d4") return 4;
      if (h === "#0000ff" || h === "#1d4ed8" || h === "#3b82f6") return 5;
      if (h === "#ff00ff" || h === "#a855f7") return 6;
      return 7;
    };

    const layerSet = new Set(["0"]);
    for (let i = 0; i < entities.length; i++) {
      layerSet.add(entities[i].layer || "0");
    }

    const out = [
      "0", "SECTION", "2", "HEADER",
      "9", "$ACADVER", "1", "AC1009",
      "9", "$INSUNITS", "70", "4",
      "0", "ENDSEC",
      "0", "SECTION", "2", "TABLES",
      "0", "TABLE", "2", "LTYPE", "70", "2",
      "0", "LTYPE", "2", "CONTINUOUS", "70", "0", "3", "Solid line", "72", "65", "73", "0", "40", "0.0",
      "0", "LTYPE", "2", "DASHED", "70", "0", "3", "Dashed __ __ __", "72", "65", "73", "2", "40", "6.0", "49", "4.0", "49", "-2.0",
      "0", "ENDTAB",
      "0", "TABLE", "2", "LAYER", "70", String(layerSet.size),
    ];

    for (const lname of layerSet) {
      out.push("0", "LAYER", "2", lname, "70", "0", "62", "7", "6", "CONTINUOUS");
    }
    out.push(
      "0", "ENDTAB",
      "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES"
    );

    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      const layer = e.layer || "0";
      const aci = hexToAci(e.color);
      const ltype = e.dashed ? "DASHED" : "CONTINUOUS";

      if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
        if (e.pts.length === 2) {
          out.push(
            "0", "LINE", "8", layer, "6", ltype, "62", String(aci),
            "10", e.pts[0][0].toFixed(4), "20", e.pts[0][1].toFixed(4), "30", "0.0",
            "11", e.pts[1][0].toFixed(4), "21", e.pts[1][1].toFixed(4), "31", "0.0"
          );
        } else {
          out.push(
            "0", "POLYLINE", "8", layer, "6", ltype, "62", String(aci),
            "66", "1", "70", e.closed ? "1" : "0"
          );
          for (let k = 0; k < e.pts.length; k++) {
            out.push(
              "0", "VERTEX", "8", layer,
              "10", e.pts[k][0].toFixed(4), "20", e.pts[k][1].toFixed(4), "30", "0.0"
            );
          }
          out.push("0", "SEQEND", "8", layer);
        }
      } else if (e.type === "circle") {
        out.push(
          "0", "CIRCLE", "8", layer, "6", ltype, "62", String(aci),
          "10", e.x.toFixed(4), "20", e.y.toFixed(4), "30", "0.0", "40", e.r.toFixed(4)
        );
      } else if (e.type === "text" && e.text) {
        const lines = String(e.text).split(/\r?\n/);
        const h = Math.max(e.height || 5, 0.5);
        lines.forEach((ln, li) => {
          if (!ln.trim()) return;
          out.push(
            "0", "TEXT", "8", layer, "62", String(aci),
            "10", e.x.toFixed(4), "20", (e.y - li * h * 1.3).toFixed(4), "30", "0.0",
            "40", h.toFixed(3), "50", (e.rotation || 0).toFixed(2),
            "1", ln
          );
        });
      }
    }

    out.push("0", "ENDSEC", "0", "EOF");
    return new Blob([out.join("\r\n")], { type: "application/dxf;charset=utf-8" });
  }

  // =========================================================================
  // Interactive CAD Editor Controller
  // =========================================================================
  class CadEditorController {
    constructor(bridge) {
      this.b = bridge; // { state, worldToScreen, screenToWorld, hitTestEntity, entitiesInWorldBox, invalidateBase, scheduleDraw, showToast, syncAfterMutation, makeNewEntity }
      this.active = false;
      this.tool = "select";     // select | erase | move | copy | rotate | mirror | scale | line | rect | circle | trim | extend | offset | text | leader | dim | dim_dia | dim_ang | revcloud | measure
      this.osnap = true;        // F3
      this.ortho = false;       // F8
      this.selectedIds = new Set();
      this.snapPoint = null;    // { x, y, kind: "end"|"mid"|"cen"|"int" }
      this.stepPoints = [];     // Multi-click points for active tool
      this.offsetTarget = null; // Entity clicked first in offset tool
      this.measureResult = null;
      this.undoStack = [];
      this.redoStack = [];
      this.dragBox = null;      // { x0, y0, x1, y1 } in screen px
      this.defaultTextHeight = 14;
      this.defaultOffsetDist = 10;
      this.defaultColor = "#f8fafc";
      this.defaultDashed = false;
      this.defaultRole = "geometry";
      this.onUiChange = null;
    }

    setActive(flag) {
      this.active = !!flag;
      this.stepPoints = [];
      this.offsetTarget = null;
      this.snapPoint = null;
      this.dragBox = null;
      if (!flag) this.selectedIds.clear();
      this.notifyUi();
      this.b.invalidateBase();
    }

    setTool(tool) {
      this.tool = tool;
      this.stepPoints = [];
      this.offsetTarget = null;
      this.measureResult = null;
      this.dragBox = null;
      this.notifyUi();
      this.b.scheduleDraw();
    }

    notifyUi() {
      if (this.onUiChange) this.onUiChange(this);
    }

    reset() {
      this.selectedIds.clear();
      this.undoStack = [];
      this.redoStack = [];
      this.stepPoints = [];
      this.offsetTarget = null;
      this.snapPoint = null;
      this.measureResult = null;
      this.dragBox = null;
      this.notifyUi();
    }

    // Surgical Undo / Redo (instant even on 30,000 entities!)
    commitMutation(mut) {
      // mut: { added: Entity[], removed: Entity[], modified: { id, before, after }[] }
      this.undoStack.push(mut);
      if (this.undoStack.length > 60) this.undoStack.shift();
      this.redoStack = [];
      const modIds = (mut.modified || []).map((m) => m.id);
      this.b.syncAfterMutation(mut.added || [], mut.removed || [], modIds);
      this.notifyUi();
    }

    undo() {
      if (!this.undoStack.length) {
        this.b.showToast("되돌릴 편집 작업이 없습니다.");
        return false;
      }
      const mut = this.undoStack.pop();
      this.redoStack.push(mut);
      const doc = this.b.state.doc;
      if (!doc) return false;

      // Remove added
      if (mut.added?.length) {
        const remSet = new Set(mut.added.map((e) => e.id));
        doc.entities = doc.entities.filter((e) => !remSet.has(e.id));
        remSet.forEach((id) => {
          this.b.state.entitiesById.delete(id);
          this.selectedIds.delete(id);
        });
      }
      // Restore removed
      if (mut.removed?.length) {
        for (const e of mut.removed) {
          const restored = cloneEntity(e);
          doc.entities.push(restored);
          this.b.state.entitiesById.set(restored.id, restored);
        }
      }
      // Revert modified
      if (mut.modified?.length) {
        for (const m of mut.modified) {
          const cur = this.b.state.entitiesById.get(m.id);
          if (cur) Object.assign(cur, cloneEntity(m.before));
        }
      }
      const modIds = (mut.modified || []).map((m) => m.id);
      this.b.syncAfterMutation(mut.removed || [], mut.added || [], modIds);
      this.notifyUi();
      this.b.showToast("편집 실행 취소 (Ctrl+Z)");
      return true;
    }

    redo() {
      if (!this.redoStack.length) return false;
      const mut = this.redoStack.pop();
      this.undoStack.push(mut);
      const doc = this.b.state.doc;
      if (!doc) return false;

      if (mut.removed?.length) {
        const remSet = new Set(mut.removed.map((e) => e.id));
        doc.entities = doc.entities.filter((e) => !remSet.has(e.id));
        remSet.forEach((id) => {
          this.b.state.entitiesById.delete(id);
          this.selectedIds.delete(id);
        });
      }
      if (mut.added?.length) {
        for (const e of mut.added) {
          const copy = cloneEntity(e);
          doc.entities.push(copy);
          this.b.state.entitiesById.set(copy.id, copy);
        }
      }
      if (mut.modified?.length) {
        for (const m of mut.modified) {
          const cur = this.b.state.entitiesById.get(m.id);
          if (cur) Object.assign(cur, cloneEntity(m.after));
        }
      }
      const modIds = (mut.modified || []).map((m) => m.id);
      this.b.syncAfterMutation(mut.added || [], mut.removed || [], modIds);
      this.notifyUi();
      this.b.showToast("편집 다시 실행 (Ctrl+Y)");
      return true;
    }

    // =========================================================================
    // Object Snap (OSNAP #16): Endpoint, Midpoint, Circle Center, Intersection
    // =========================================================================
    computeSnapPoint(wx, wy, referencePt = null) {
      let x = wx, y = wy;
      if (this.ortho && referencePt) {
        if (Math.abs(wx - referencePt[0]) >= Math.abs(wy - referencePt[1])) y = referencePt[1];
        else x = referencePt[0];
      }
      if (!this.osnap || !this.b.state.doc) return { x, y, kind: null };

      const tolWorld = SNAP_RADIUS_PX / Math.max(this.b.state.cam.zoom, 1e-4);
      let best = null;
      let bestD = tolWorld;

      const vis = this.b.state.visibleLayers;
      const nearSegs = [];
      const islands = this.b.state.islands;

      for (let ii = 0; ii < islands.length; ii++) {
        const isl = islands[ii];
        const ib = isl.bbox;
        if (x < ib[0] - tolWorld || x > ib[2] + tolWorld || y < ib[1] - tolWorld || y > ib[3] + tolWorld) continue;

        for (let k = 0; k < isl.ids.length; k++) {
          const e = this.b.state.entitiesById.get(isl.ids[k]);
          if (!e || !vis.has(e.layer)) continue;
          const b = e.bbox;
          if (x < b[0] - tolWorld || x > b[2] + tolWorld || y < b[1] - tolWorld || y > b[3] + tolWorld) continue;

          if (e.type === "circle") {
            const dc = Math.hypot(x - e.x, y - e.y);
            if (dc < bestD) { bestD = dc; best = { x: e.x, y: e.y, kind: "cen" }; }
            // Quadrant snaps on circle
            for (const [qx, qy] of [[e.x + e.r, e.y], [e.x - e.r, e.y], [e.x, e.y + e.r], [e.x, e.y - e.r]]) {
              const dq = Math.hypot(x - qx, y - qy);
              if (dq < bestD) { bestD = dq; best = { x: qx, y: qy, kind: "end" }; }
            }
          } else if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
            const pts = e.pts;
            for (let p = 0; p < pts.length; p++) {
              const dp = Math.hypot(x - pts[p][0], y - pts[p][1]);
              if (dp < bestD) { bestD = dp; best = { x: pts[p][0], y: pts[p][1], kind: "end" }; }
              if (p < pts.length - 1) {
                const mx = (pts[p][0] + pts[p + 1][0]) * 0.5;
                const my = (pts[p][1] + pts[p + 1][1]) * 0.5;
                const dm = Math.hypot(x - mx, y - my);
                if (dm < bestD * 0.92) { bestD = dm; best = { x: mx, y: my, kind: "mid" }; }
                if (nearSegs.length < 24) {
                  nearSegs.push([pts[p][0], pts[p][1], pts[p + 1][0], pts[p + 1][1]]);
                }
              }
            }
          }
        }
      }

      // Check segment-segment intersections near cursor
      for (let i = 0; i < nearSegs.length; i++) {
        for (let j = i + 1; j < nearSegs.length; j++) {
          const hit = segIntersect(
            nearSegs[i][0], nearSegs[i][1], nearSegs[i][2], nearSegs[i][3],
            nearSegs[j][0], nearSegs[j][1], nearSegs[j][2], nearSegs[j][3]
          );
          if (hit) {
            const di = Math.hypot(x - hit.x, y - hit.y);
            if (di < bestD) { bestD = di; best = { x: hit.x, y: hit.y, kind: "int" }; }
          }
        }
      }

      return best || { x, y, kind: null };
    }

    // =========================================================================
    // Quick Actions Called from Right Inspector Buttons
    // =========================================================================
    deleteSelected() {
      if (!this.selectedIds.size) return this.b.showToast("삭제할 객체를 먼저 선택하세요.");
      const doc = this.b.state.doc;
      const removed = [];
      for (const id of this.selectedIds) {
        const e = this.b.state.entitiesById.get(id);
        if (e) {
          removed.push(cloneEntity(e));
          this.b.state.entitiesById.delete(id);
        }
      }
      const remSet = new Set(removed.map((e) => e.id));
      doc.entities = doc.entities.filter((e) => !remSet.has(e.id));
      this.selectedIds.clear();
      this.commitMutation({ removed });
      this.b.showToast(`${removed.length}개 객체 삭제 완료`);
    }

    getSelectionCenter() {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const id of this.selectedIds) {
        const e = this.b.state.entitiesById.get(id);
        if (!e) continue;
        if (e.bbox[0] < minx) minx = e.bbox[0];
        if (e.bbox[1] < miny) miny = e.bbox[1];
        if (e.bbox[2] > maxx) maxx = e.bbox[2];
        if (e.bbox[3] > maxy) maxy = e.bbox[3];
      }
      if (!Number.isFinite(minx)) return null;
      return [(minx + maxx) * 0.5, (miny + maxy) * 0.5];
    }

    rotateSelectedBy(angleDeg, pivot = null) {
      if (!this.selectedIds.size) return this.b.showToast("회전할 객체를 먼저 선택하세요.");
      const cen = pivot || this.getSelectionCenter();
      if (!cen) return;
      const modified = [];
      for (const id of this.selectedIds) {
        const e = this.b.state.entitiesById.get(id);
        if (!e) continue;
        const before = cloneEntity(e);
        rotateEntity(e, cen[0], cen[1], angleDeg);
        modified.push({ id, before, after: cloneEntity(e) });
      }
      this.commitMutation({ modified });
      this.b.showToast(`${modified.length}개 객체 ${angleDeg}° 회전 완료`);
    }

    mirrorSelected(axis = "h", keepOriginal = false) {
      if (!this.selectedIds.size) return this.b.showToast("반전할 객체를 먼저 선택하세요.");
      const cen = this.getSelectionCenter();
      if (!cen) return;
      const [cx, cy] = cen;
      const x1 = cx, y1 = cy;
      const x2 = axis === "h" ? cx : cx + 100;
      const y2 = axis === "h" ? cy + 100 : cy;

      if (keepOriginal) {
        const added = [];
        for (const id of this.selectedIds) {
          const e = this.b.state.entitiesById.get(id);
          if (!e) continue;
          const copy = this.b.makeNewEntity(cloneEntity(e));
          mirrorEntityAcrossLine(copy, x1, y1, x2, y2);
          this.b.state.doc.entities.push(copy);
          this.b.state.entitiesById.set(copy.id, copy);
          added.push(cloneEntity(copy));
        }
        this.commitMutation({ added });
        this.b.showToast(`${added.length}개 객체 대칭 복사 완료`);
      } else {
        const modified = [];
        for (const id of this.selectedIds) {
          const e = this.b.state.entitiesById.get(id);
          if (!e) continue;
          const before = cloneEntity(e);
          mirrorEntityAcrossLine(e, x1, y1, x2, y2);
          modified.push({ id, before, after: cloneEntity(e) });
        }
        this.commitMutation({ modified });
        this.b.showToast(`${modified.length}개 객체 ${axis === "h" ? "좌우" : "상하"} 대칭 완료`);
      }
    }

    scaleSelected(factor, pivot = null) {
      const f = Number(factor);
      if (!(f > 0)) return;
      if (!this.selectedIds.size) return this.b.showToast("크기 조절할 객체를 먼저 선택하세요.");
      const cen = pivot || this.getSelectionCenter();
      if (!cen) return;
      const modified = [];
      for (const id of this.selectedIds) {
        const e = this.b.state.entitiesById.get(id);
        if (!e) continue;
        const before = cloneEntity(e);
        scaleEntity(e, cen[0], cen[1], f);
        modified.push({ id, before, after: cloneEntity(e) });
      }
      this.commitMutation({ modified });
      this.b.showToast(`${modified.length}개 객체 ${f}배 크기 조절 완료`);
    }

    applyStyleToSelected({ color, dashed, role }) {
      if (!this.selectedIds.size) return this.b.showToast("스타일을 바꿀 객체를 먼저 선택하세요.");
      const modified = [];
      for (const id of this.selectedIds) {
        const e = this.b.state.entitiesById.get(id);
        if (!e) continue;
        const before = cloneEntity(e);
        if (color !== undefined) {
          e.color = color;
          e.customColor = true;
        }
        if (dashed !== undefined) e.dashed = dashed;
        if (role !== undefined) e.role = role;
        modified.push({ id, before, after: cloneEntity(e) });
      }
      this.commitMutation({ modified });
      this.b.showToast(`${modified.length}개 객체 속성 변경 완료`);
    }

    updateSelectedText(newText, newHeight, newRot) {
      const textEnts = [...this.selectedIds]
        .map((id) => this.b.state.entitiesById.get(id))
        .filter((e) => e && e.type === "text");
      if (!textEnts.length) return;
      const modified = [];
      for (const e of textEnts) {
        const before = cloneEntity(e);
        if (newText !== undefined && textEnts.length === 1) e.text = newText;
        if (newHeight > 0) e.height = Number(newHeight);
        if (newRot !== undefined && !Number.isNaN(Number(newRot))) e.rotation = Number(newRot);
        recomputeEntityBbox(e);
        modified.push({ id: e.id, before, after: cloneEntity(e) });
      }
      this.commitMutation({ modified });
      this.b.showToast("텍스트 수정 완료");
    }

    computeSelectedTotalLength() {
      let total = 0;
      let count = 0;
      for (const id of this.selectedIds) {
        const e = this.b.state.entitiesById.get(id);
        if (!e) continue;
        const len = entityPerimeterLength(e);
        if (len > 0) {
          total += len;
          count++;
        }
      }
      return { total, count };
    }

    // =========================================================================
    // Canvas Pointer Handlers when in CAD Edit Mode
    // =========================================================================
    handleMouseMove(sx, sy, wx, wy, isBoxDragging) {
      const ref = this.stepPoints.length ? this.stepPoints[this.stepPoints.length - 1] : null;
      this.snapPoint = this.computeSnapPoint(wx, wy, ref);
      if (isBoxDragging && this.dragBox) {
        this.dragBox.x1 = sx;
        this.dragBox.y1 = sy;
      }
      this.b.scheduleDraw();
    }

    handleDoubleClick(wx, wy) {
      const hitId = this.b.hitTestEntity(wx, wy);
      if (hitId === null) return;
      const e = this.b.state.entitiesById.get(hitId);
      if (e && e.type === "text") {
        this.selectedIds = new Set([hitId]);
        const updated = prompt("텍스트 내용을 수정하세요 (줄바꿈은 \\n 입력):", e.text.replace(/\n/g, "\\n"));
        if (updated !== null && updated.trim() !== "") {
          this.updateSelectedText(updated.replace(/\\n/g, "\n"), e.height, e.rotation);
        }
        this.notifyUi();
      }
    }

    handleBoxSelect(wx0, wy0, wx1, wy1, shiftKey) {
      if (this.tool === "revcloud") {
        const cloud = buildRevCloudEntity(wx0, wy0, wx1, wy1, (raw) => this.b.makeNewEntity(raw));
        this.addEntities([cloud]);
        this.b.showToast("수정 구름마크(RevCloud) 추가 완료");
        return;
      }
      if (this.tool === "rect") {
        const minx = Math.min(wx0, wx1), maxx = Math.max(wx0, wx1);
        const miny = Math.min(wy0, wy1), maxy = Math.max(wy0, wy1);
        const rect = this.b.makeNewEntity({
          type: "polyline", role: this.defaultRole, layer: "EDIT", color: this.defaultColor,
          dashed: this.defaultDashed, closed: true,
          pts: [[minx, miny], [maxx, miny], [maxx, maxy], [minx, maxy], [minx, miny]],
        });
        this.addEntities([rect]);
        this.b.showToast(`사각형 생성 (${(maxx - minx).toFixed(1)} × ${(maxy - miny).toFixed(1)} mm)`);
        return;
      }

      const picked = this.b.entitiesInWorldBox(wx0, wy0, wx1, wy1);
      if (this.tool === "erase") {
        if (!picked.length) return;
        this.selectedIds = new Set(picked);
        this.deleteSelected();
        return;
      }
      if (!shiftKey) this.selectedIds.clear();
      picked.forEach((id) => this.selectedIds.add(id));
      this.notifyUi();
      this.b.invalidateBase();
    }

    addEntities(newEnts) {
      if (!newEnts || !newEnts.length) return;
      const added = [];
      for (const e of newEnts) {
        recomputeEntityBbox(e);
        this.b.state.doc.entities.push(e);
        this.b.state.entitiesById.set(e.id, e);
        added.push(cloneEntity(e));
      }
      this.commitMutation({ added });
    }

    handleClick(wx, wy, shiftKey) {
      const ref = this.stepPoints.length ? this.stepPoints[this.stepPoints.length - 1] : null;
      const sp = this.computeSnapPoint(wx, wy, ref);
      const pt = [sp.x, sp.y];

      // 1) SELECT
      if (this.tool === "select") {
        const hit = this.b.hitTestEntity(wx, wy);
        if (hit === null) {
          if (!shiftKey) this.selectedIds.clear();
        } else if (shiftKey) {
          if (this.selectedIds.has(hit)) this.selectedIds.delete(hit);
          else this.selectedIds.add(hit);
        } else {
          this.selectedIds = new Set([hit]);
        }
        this.notifyUi();
        this.b.invalidateBase();
        return;
      }

      // 2) ERASE
      if (this.tool === "erase") {
        const hit = this.b.hitTestEntity(wx, wy);
        if (hit !== null) {
          this.selectedIds = new Set([hit]);
          this.deleteSelected();
        }
        return;
      }

      // 3) MOVE & 4) COPY (2-click base -> target)
      if (this.tool === "move" || this.tool === "copy") {
        if (!this.selectedIds.size) {
          const hit = this.b.hitTestEntity(wx, wy);
          if (hit !== null) {
            this.selectedIds = new Set([hit]);
            this.notifyUi();
            this.b.invalidateBase();
            this.b.showToast("기준점을 클릭한 뒤 이동할 위치를 클릭하세요.");
          } else {
            this.b.showToast("먼저 [선택]으로 객체를 고르거나 이동할 객체를 클릭하세요.");
          }
          return;
        }
        if (this.stepPoints.length === 0) {
          this.stepPoints.push(pt);
          this.b.showToast("기준점 지정됨 → 목표 위치를 클릭하세요.");
        } else {
          const base = this.stepPoints[0];
          const dx = pt[0] - base[0], dy = pt[1] - base[1];
          if (this.tool === "move") {
            const modified = [];
            for (const id of this.selectedIds) {
              const e = this.b.state.entitiesById.get(id);
              if (!e) continue;
              const before = cloneEntity(e);
              translateEntity(e, dx, dy);
              modified.push({ id, before, after: cloneEntity(e) });
            }
            this.commitMutation({ modified });
            this.stepPoints = [];
            this.b.showToast(`이동 완료 (ΔX=${dx.toFixed(1)}, ΔY=${dy.toFixed(1)})`);
          } else {
            const added = [];
            for (const id of this.selectedIds) {
              const e = this.b.state.entitiesById.get(id);
              if (!e) continue;
              const copy = this.b.makeNewEntity(cloneEntity(e));
              translateEntity(copy, dx, dy);
              this.b.state.doc.entities.push(copy);
              this.b.state.entitiesById.set(copy.id, copy);
              added.push(cloneEntity(copy));
            }
            this.commitMutation({ added });
            // Keep stepPoints[0] so user can stamp multiple copies; Esc finishes!
            this.b.showToast(`복사 완료 (${added.length}개) — 계속 찍거나 Esc로 종료`);
          }
        }
        return;
      }

      // 5) MIRROR (2-point axis)
      if (this.tool === "mirror") {
        if (!this.selectedIds.size) return this.b.showToast("먼저 [선택] 도구로 대칭할 객체를 선택하세요.");
        this.stepPoints.push(pt);
        if (this.stepPoints.length === 1) {
          this.b.showToast("대칭 축의 두 번째 점을 클릭하세요.");
        } else {
          const [p1, p2] = this.stepPoints;
          const keep = confirm("원본 객체를 유지하고 대칭 복사할까요?\n(취소 = 원본을 반전 이동)");
          if (keep) {
            const added = [];
            for (const id of this.selectedIds) {
              const e = this.b.state.entitiesById.get(id);
              if (!e) continue;
              const copy = this.b.makeNewEntity(cloneEntity(e));
              mirrorEntityAcrossLine(copy, p1[0], p1[1], p2[0], p2[1]);
              this.b.state.doc.entities.push(copy);
              this.b.state.entitiesById.set(copy.id, copy);
              added.push(cloneEntity(copy));
            }
            this.commitMutation({ added });
          } else {
            const modified = [];
            for (const id of this.selectedIds) {
              const e = this.b.state.entitiesById.get(id);
              if (!e) continue;
              const before = cloneEntity(e);
              mirrorEntityAcrossLine(e, p1[0], p1[1], p2[0], p2[1]);
              modified.push({ id, before, after: cloneEntity(e) });
            }
            this.commitMutation({ modified });
          }
          this.stepPoints = [];
          this.b.showToast("대칭 반전 완료");
        }
        return;
      }

      // 6) LINE (continuous chain, Esc or right-click ends)
      if (this.tool === "line") {
        if (this.stepPoints.length === 0) {
          this.stepPoints.push(pt);
          this.b.showToast("다음 점을 클릭하세요 (Esc로 선 그리기 종료)");
        } else {
          const prev = this.stepPoints[this.stepPoints.length - 1];
          const seg = this.b.makeNewEntity({
            type: "polyline", role: this.defaultRole, layer: "EDIT", color: this.defaultColor,
            dashed: this.defaultDashed, closed: false, pts: [prev, pt],
          });
          this.addEntities([seg]);
          this.stepPoints = [pt];
        }
        return;
      }

      // 7) RECTANGLE (2 corners)
      if (this.tool === "rect") {
        this.stepPoints.push(pt);
        if (this.stepPoints.length === 1) {
          this.b.showToast("반대쪽 모서리를 클릭하세요.");
        } else {
          const [a, b] = this.stepPoints;
          const minx = Math.min(a[0], b[0]), maxx = Math.max(a[0], b[0]);
          const miny = Math.min(a[1], b[1]), maxy = Math.max(a[1], b[1]);
          const rect = this.b.makeNewEntity({
            type: "polyline", role: this.defaultRole, layer: "EDIT", color: this.defaultColor,
            dashed: this.defaultDashed, closed: true,
            pts: [[minx, miny], [maxx, miny], [maxx, maxy], [minx, maxy], [minx, miny]],
          });
          this.addEntities([rect]);
          this.stepPoints = [];
          this.b.showToast(`사각형 생성 (${(maxx - minx).toFixed(1)} × ${(maxy - miny).toFixed(1)} mm)`);
        }
        return;
      }

      // 8) CIRCLE (center -> radius point or diameter prompt)
      if (this.tool === "circle") {
        this.stepPoints.push(pt);
        if (this.stepPoints.length === 1) {
          this.b.showToast("원 둘레 점을 클릭하세요 (또는 우측 패널에서 지름 직접 입력)");
        } else {
          const c = this.stepPoints[0];
          const r = Math.hypot(pt[0] - c[0], pt[1] - c[1]);
          if (r > 0.1) {
            const circ = this.b.makeNewEntity({
              type: "circle", role: this.defaultRole, layer: "EDIT", color: this.defaultColor,
              dashed: this.defaultDashed, x: +c[0].toFixed(3), y: +c[1].toFixed(3), r: +r.toFixed(3),
            });
            this.addEntities([circ]);
            this.b.showToast(`원 생성 (Ø${(r * 2).toFixed(1)} mm)`);
          }
          this.stepPoints = [];
        }
        return;
      }

      // 9) TEXT (#8)
      if (this.tool === "text") {
        const val = prompt("추가할 텍스트(주석)를 입력하세요 (줄바꿈은 \\n):", "");
        if (val && val.trim()) {
          const ent = this.b.makeNewEntity({
            type: "text", role: "note", layer: "TEXT", color: "#ef4444",
            x: +pt[0].toFixed(3), y: +pt[1].toFixed(3),
            text: val.replace(/\\n/g, "\n").trim(),
            height: this.defaultTextHeight, rotation: 0,
          });
          this.addEntities([ent]);
          this.b.showToast("텍스트 추가 완료");
        }
        return;
      }

      // 10) LEADER (#9)
      if (this.tool === "leader") {
        this.stepPoints.push(pt);
        if (this.stepPoints.length === 1) {
          this.b.showToast("지시선 글자를 놓을 위치를 클릭하세요.");
        } else {
          const [tip, elbow] = this.stepPoints;
          const val = prompt("지시선 가공 주석을 입력하세요 (예: 4-M4 버링탭):", "2-M4 버링탭");
          if (val && val.trim()) {
            const ents = buildLeaderEntities(tip, elbow, val.replace(/\\n/g, "\n").trim(), this.defaultTextHeight, (r) => this.b.makeNewEntity(r));
            this.addEntities(ents);
            this.b.showToast("화살표 지시선 추가 완료");
          }
          this.stepPoints = [];
        }
        return;
      }

      // 11) LINEAR / ALIGNED DIMENSION (#10a)
      if (this.tool === "dim") {
        this.stepPoints.push(pt);
        if (this.stepPoints.length === 1) {
          this.b.showToast("치수 끝점을 클릭하세요.");
        } else if (this.stepPoints.length === 2) {
          this.b.showToast("치수선을 배치할 위치를 클릭하세요.");
        } else {
          const [p1, p2, off] = this.stepPoints;
          const ents = buildLinearDimensionEntities(p1, p2, off, this.defaultTextHeight, null, (r) => this.b.makeNewEntity(r));
          this.addEntities(ents);
          this.stepPoints = [];
          this.b.showToast("길이 치수선 추가 완료");
        }
        return;
      }

      // 12) DIAMETER DIMENSION (#10b)
      if (this.tool === "dim_dia") {
        if (!this.offsetTarget) {
          const hit = this.b.hitTestEntity(wx, wy);
          const e = hit !== null ? this.b.state.entitiesById.get(hit) : null;
          if (!e || e.type !== "circle") return this.b.showToast("지름을 잴 원(홀)을 클릭하세요.");
          this.offsetTarget = e;
          this.b.showToast(`Ø${(e.r * 2).toFixed(1)} 선택됨 → 치수 글자를 놓을 위치를 클릭하세요.`);
        } else {
          const ents = buildDiameterDimensionEntities(this.offsetTarget, pt, this.defaultTextHeight, (r) => this.b.makeNewEntity(r));
          this.addEntities(ents);
          this.offsetTarget = null;
          this.b.showToast("지름(Ø) 치수 추가 완료");
        }
        return;
      }

      // 13) ANGLE DIMENSION (#10c)
      if (this.tool === "dim_ang") {
        this.stepPoints.push(pt);
        if (this.stepPoints.length === 1) this.b.showToast("첫 번째 변 위의 점을 클릭하세요.");
        else if (this.stepPoints.length === 2) this.b.showToast("두 번째 변 위의 점을 클릭하세요.");
        else {
          const [v, p1, p2] = this.stepPoints;
          const ents = buildAngleDimensionEntities(v, p1, p2, this.defaultTextHeight, (r) => this.b.makeNewEntity(r));
          this.addEntities(ents);
          this.stepPoints = [];
          this.b.showToast("각도 치수 추가 완료");
        }
        return;
      }

      // 14) REVCLOUD (#11)
      if (this.tool === "revcloud") {
        this.stepPoints.push(pt);
        if (this.stepPoints.length === 1) {
          this.b.showToast("강조할 영역의 반대쪽 모서리를 클릭하세요.");
        } else {
          const [a, b] = this.stepPoints;
          const cloud = buildRevCloudEntity(a[0], a[1], b[0], b[1], (r) => this.b.makeNewEntity(r));
          this.addEntities([cloud]);
          this.stepPoints = [];
          this.b.showToast("수정 구름마크(RevCloud) 추가 완료");
        }
        return;
      }

      // 15) TRIM (#14a)
      if (this.tool === "trim") {
        this.handleTrimClick(wx, wy);
        return;
      }

      // 16) EXTEND (#14b)
      if (this.tool === "extend") {
        this.handleExtendClick(wx, wy);
        return;
      }

      // 17) OFFSET (#15)
      if (this.tool === "offset") {
        if (!this.offsetTarget) {
          const hit = this.b.hitTestEntity(wx, wy);
          const e = hit !== null ? this.b.state.entitiesById.get(hit) : null;
          if (!e || (e.type !== "polyline" && e.type !== "circle")) {
            return this.b.showToast("간격 띄우기할 선·사각형·원을 클릭하세요.");
          }
          this.offsetTarget = e;
          this.b.showToast(`기준 객체 선택됨 → ${this.defaultOffsetDist}mm 띄울 방향(안쪽/바깥쪽)을 클릭하세요.`);
        } else {
          const created = buildOffsetEntity(this.offsetTarget, this.defaultOffsetDist, pt, (r) => this.b.makeNewEntity(r));
          if (created) {
            this.addEntities([created]);
            this.b.showToast(`${this.defaultOffsetDist}mm 간격 띄우기 완료`);
          } else {
            this.b.showToast("오프셋을 생성할 수 없습니다 (반지름/거리 확인).");
          }
          this.offsetTarget = null;
        }
        return;
      }

      // 18) MEASURE (#18)
      if (this.tool === "measure") {
        // If clicking a circle on first click and no stepPoints, also show circle dia & circumference!
        if (this.stepPoints.length === 0) {
          const hit = this.b.hitTestEntity(wx, wy);
          const e = hit !== null ? this.b.state.entitiesById.get(hit) : null;
          if (e && e.type === "circle" && Math.abs(Math.hypot(wx - e.x, wy - e.y) - e.r) < Math.max(10 / this.b.state.cam.zoom, 2)) {
            this.measureResult = {
              summary: `원 측정: 지름 Ø${(e.r * 2).toFixed(2)}mm · 반지름 R${e.r.toFixed(2)}mm · 둘레 ${(2 * Math.PI * e.r).toFixed(1)}mm`,
            };
            this.notifyUi();
            this.b.showToast(this.measureResult.summary, 4500);
            return;
          }
        }
        this.stepPoints.push(pt);
        if (this.stepPoints.length === 1) {
          this.b.showToast("측정할 두 번째 점을 클릭하세요.");
        } else {
          const [a, b] = this.stepPoints;
          const dx = b[0] - a[0], dy = b[1] - a[1];
          const dist = Math.hypot(dx, dy);
          const ang = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
          this.measureResult = {
            p1: a, p2: b,
            summary: `거리: ${dist.toFixed(2)} mm (ΔX=${Math.abs(dx).toFixed(2)}, ΔY=${Math.abs(dy).toFixed(2)}, 각도=${ang.toFixed(1)}°)`,
          };
          this.stepPoints = [];
          this.notifyUi();
          this.b.showToast(this.measureResult.summary, 5000);
        }
      }
    }

    handleTrimClick(wx, wy) {
      const hitId = this.b.hitTestEntity(wx, wy);
      if (hitId === null) return this.b.showToast("자를 선을 클릭하세요.");
      const e = this.b.state.entitiesById.get(hitId);
      if (!e || e.type !== "polyline" || !e.pts || e.pts.length < 2) {
        return this.b.showToast("자르기는 직선/폴리선에서 지원됩니다.");
      }

      // Find exact clicked sub-segment of the polyline
      let bestSeg = 0, bestInfo = { dist: Infinity, t: 0 };
      for (let i = 0; i < e.pts.length - 1; i++) {
        const info = distPointToSeg(wx, wy, e.pts[i][0], e.pts[i][1], e.pts[i + 1][0], e.pts[i + 1][1]);
        if (info.dist < bestInfo.dist) { bestInfo = info; bestSeg = i; }
      }

      const p1 = e.pts[bestSeg], p2 = e.pts[bestSeg + 1];
      const visPool = this.b.state.doc.entities.filter((x) => this.b.state.visibleLayers.has(x.layer));
      const rawTs = collectIntersectionsOnSegment(p1[0], p1[1], p2[0], p2[1], e.id, visPool, false);
      const ts = [0, 1, ...rawTs.filter((t) => t > 1e-4 && t < 1 - 1e-4)].sort((a, b) => a - b);

      // Deduplicate close t values
      const uniqueTs = [ts[0]];
      for (let i = 1; i < ts.length; i++) {
        if (ts[i] - uniqueTs[uniqueTs.length - 1] > 1e-4) uniqueTs.push(ts[i]);
      }
      if (uniqueTs.length <= 2) {
        // No intersection -> delete just this segment
        this.selectedIds = new Set([e.id]);
        this.deleteSelected();
        return;
      }

      // Find interval [ta, tb] containing click parameter bestInfo.t
      let ta = 0, tb = 1;
      for (let i = 0; i < uniqueTs.length - 1; i++) {
        if (bestInfo.t >= uniqueTs[i] - 1e-4 && bestInfo.t <= uniqueTs[i + 1] + 1e-4) {
          ta = uniqueTs[i]; tb = uniqueTs[i + 1];
          break;
        }
      }

      const lerp = (t) => [+(p1[0] + t * (p2[0] - p1[0])).toFixed(3), +(p1[1] + t * (p2[1] - p1[1])).toFixed(3)];
      const replacementEnts = [];

      // Preserve segments before bestSeg
      if (bestSeg > 0) {
        replacementEnts.push(this.b.makeNewEntity({
          type: "polyline", role: e.role, layer: e.layer, color: e.color, dashed: e.dashed, closed: false,
          pts: e.pts.slice(0, bestSeg + 1).map((p) => [p[0], p[1]]),
        }));
      }
      if (ta > 1e-4) {
        replacementEnts.push(this.b.makeNewEntity({
          type: "polyline", role: e.role, layer: e.layer, color: e.color, dashed: e.dashed, closed: false,
          pts: [p1, lerp(ta)],
        }));
      }
      if (tb < 1 - 1e-4) {
        replacementEnts.push(this.b.makeNewEntity({
          type: "polyline", role: e.role, layer: e.layer, color: e.color, dashed: e.dashed, closed: false,
          pts: [lerp(tb), p2],
        }));
      }
      if (bestSeg + 1 < e.pts.length - 1) {
        replacementEnts.push(this.b.makeNewEntity({
          type: "polyline", role: e.role, layer: e.layer, color: e.color, dashed: e.dashed, closed: false,
          pts: e.pts.slice(bestSeg + 1).map((p) => [p[0], p[1]]),
        }));
      }

      const removed = [cloneEntity(e)];
      this.b.state.doc.entities = this.b.state.doc.entities.filter((x) => x.id !== e.id);
      this.b.state.entitiesById.delete(e.id);
      const added = [];
      for (const ne of replacementEnts) {
        recomputeEntityBbox(ne);
        this.b.state.doc.entities.push(ne);
        this.b.state.entitiesById.set(ne.id, ne);
        added.push(cloneEntity(ne));
      }
      this.commitMutation({ removed, added });
      this.b.showToast("교차점 기준 자르기(Trim) 완료");
    }

    handleExtendClick(wx, wy) {
      const hitId = this.b.hitTestEntity(wx, wy);
      if (hitId === null) return this.b.showToast("연장할 직선을 클릭하세요.");
      const e = this.b.state.entitiesById.get(hitId);
      if (!e || e.type !== "polyline" || !e.pts || e.pts.length !== 2) {
        return this.b.showToast("연장은 직선 객체에서 지원됩니다.");
      }
      const p1 = e.pts[0], p2 = e.pts[1];
      const d1 = Math.hypot(wx - p1[0], wy - p1[1]);
      const d2 = Math.hypot(wx - p2[0], wy - p2[1]);
      const extendEnd = d2 <= d1; // extend p2 if clicked closer to p2, else extend p1

      const visPool = this.b.state.doc.entities.filter((x) => this.b.state.visibleLayers.has(x.layer));
      const ts = collectIntersectionsOnSegment(p1[0], p1[1], p2[0], p2[1], e.id, visPool, true);

      let targetT = null;
      if (extendEnd) {
        const forward = ts.filter((t) => t > 1 + 1e-4).sort((a, b) => a - b);
        if (forward.length) targetT = forward[0];
      } else {
        const backward = ts.filter((t) => t < -1e-4).sort((a, b) => b - a);
        if (backward.length) targetT = backward[0];
      }
      if (targetT === null) return this.b.showToast("연장 방향에 만나는 경계선이 없습니다.");

      const before = cloneEntity(e);
      const newPt = [+(p1[0] + targetT * (p2[0] - p1[0])).toFixed(3), +(p1[1] + targetT * (p2[1] - p1[1])).toFixed(3)];
      if (extendEnd) e.pts[1] = newPt;
      else e.pts[0] = newPt;
      recomputeEntityBbox(e);
      this.commitMutation({ modified: [{ id: e.id, before, after: cloneEntity(e) }] });
      this.b.showToast("경계선까지 연장(Extend) 완료");
    }

    // =========================================================================
    // Canvas Overlay Drawing (Selection, Snap Markers, Live Ghost Preview)
    // =========================================================================
    drawOverlay(ctx) {
      if (!this.active || !this.b.state.doc) return;
      const w2s = (x, y) => this.b.worldToScreen(x, y);
      const zoom = this.b.state.cam.zoom;

      // 1) Highlight selected entities in bright cyan
      if (this.selectedIds.size > 0) {
        ctx.save();
        ctx.strokeStyle = "#22d3ee";
        ctx.fillStyle = "#22d3ee";
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        for (const id of this.selectedIds) {
          const e = this.b.state.entitiesById.get(id);
          if (!e) continue;
          if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
            const [x0, y0] = w2s(e.pts[0][0], e.pts[0][1]);
            ctx.moveTo(x0, y0);
            for (let k = 1; k < e.pts.length; k++) {
              const [xk, yk] = w2s(e.pts[k][0], e.pts[k][1]);
              ctx.lineTo(xk, yk);
            }
          } else if (e.type === "circle") {
            const [xc, yc] = w2s(e.x, e.y);
            const sr = e.r * zoom;
            ctx.moveTo(xc + sr, yc);
            ctx.arc(xc, yc, sr, 0, Math.PI * 2);
          } else if (e.type === "text") {
            const [bx0, byTop] = w2s(e.bbox[0], e.bbox[3]);
            const [bx1, byBot] = w2s(e.bbox[2], e.bbox[1]);
            ctx.rect(bx0 - 2, byTop - 2, (bx1 - bx0) + 4, (byBot - byTop) + 4);
          }
        }
        ctx.stroke();
        ctx.restore();
      }

      // 2) Live ghost preview for multi-step drawing/modify tools
      if (this.snapPoint && this.stepPoints.length > 0) {
        const cur = [this.snapPoint.x, this.snapPoint.y];
        const p0 = this.stepPoints[this.stepPoints.length - 1];
        const [sx0, sy0] = w2s(p0[0], p0[1]);
        const [sx1, sy1] = w2s(cur[0], cur[1]);

        ctx.save();
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([6, 4]);

        if (["line", "leader", "mirror", "move", "copy", "measure"].includes(this.tool) || (this.tool === "dim" && this.stepPoints.length === 1)) {
          ctx.beginPath();
          ctx.moveTo(sx0, sy0);
          ctx.lineTo(sx1, sy1);
          ctx.stroke();
          const dist = Math.hypot(cur[0] - p0[0], cur[1] - p0[1]);
          ctx.setLineDash([]);
          ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
          ctx.fillRect((sx0 + sx1) * 0.5 + 6, (sy0 + sy1) * 0.5 - 18, 76, 20);
          ctx.fillStyle = "#fde047";
          ctx.font = '700 11px "Malgun Gothic", sans-serif';
          ctx.fillText(`${dist.toFixed(1)} mm`, (sx0 + sx1) * 0.5 + 11, (sy0 + sy1) * 0.5 - 4);
        } else if (this.tool === "rect" || this.tool === "revcloud") {
          const [ax, ay] = w2s(this.stepPoints[0][0], this.stepPoints[0][1]);
          ctx.strokeStyle = this.tool === "revcloud" ? "#ef4444" : "#fbbf24";
          ctx.strokeRect(Math.min(ax, sx1), Math.min(ay, sy1), Math.abs(sx1 - ax), Math.abs(sy1 - ay));
        } else if (this.tool === "circle") {
          const rPx = Math.hypot(sx1 - sx0, sy1 - sy0);
          ctx.beginPath();
          ctx.arc(sx0, sy0, rPx, 0, Math.PI * 2);
          ctx.stroke();
        } else if (this.tool === "dim" && this.stepPoints.length === 2) {
          const [a, b] = this.stepPoints;
          const [ax, ay] = w2s(a[0], a[1]);
          const [bx, by] = w2s(b[0], b[1]);
          ctx.beginPath();
          ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
          ctx.moveTo((ax + bx) * 0.5, (ay + by) * 0.5); ctx.lineTo(sx1, sy1);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3) Persistent measure result line
      if (this.tool === "measure" && this.measureResult?.p1 && this.measureResult?.p2) {
        const [ax, ay] = w2s(this.measureResult.p1[0], this.measureResult.p1[1]);
        const [bx, by] = w2s(this.measureResult.p2[0], this.measureResult.p2[1]);
        ctx.save();
        ctx.strokeStyle = "#10b981";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.restore();
      }

      // 4) Magnetic OSNAP indicator (#16)
      if (this.snapPoint && this.snapPoint.kind) {
        const [sx, sy] = w2s(this.snapPoint.x, this.snapPoint.y);
        ctx.save();
        ctx.strokeStyle = "#4ade80";
        ctx.lineWidth = 2;
        if (this.snapPoint.kind === "end") {
          ctx.strokeRect(sx - 5, sy - 5, 10, 10);
        } else if (this.snapPoint.kind === "mid") {
          ctx.beginPath();
          ctx.moveTo(sx, sy - 6); ctx.lineTo(sx + 6, sy + 5); ctx.lineTo(sx - 6, sy + 5); ctx.closePath();
          ctx.stroke();
        } else if (this.snapPoint.kind === "cen") {
          ctx.beginPath();
          ctx.arc(sx, sy, 6, 0, Math.PI * 2);
          ctx.stroke();
        } else if (this.snapPoint.kind === "int") {
          ctx.beginPath();
          ctx.moveTo(sx - 5, sy - 5); ctx.lineTo(sx + 5, sy + 5);
          ctx.moveTo(sx + 5, sy - 5); ctx.lineTo(sx - 5, sy + 5);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 5) Drag selection box
      if (this.dragBox) {
        const x = Math.min(this.dragBox.x0, this.dragBox.x1);
        const y = Math.min(this.dragBox.y0, this.dragBox.y1);
        const bw = Math.abs(this.dragBox.x1 - this.dragBox.x0);
        const bh = Math.abs(this.dragBox.y1 - this.dragBox.y0);
        ctx.save();
        const col = this.tool === "erase" || this.tool === "revcloud" ? "#ef4444" : "#22d3ee";
        ctx.fillStyle = col + "22";
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.fillRect(x, y, bw, bh);
        ctx.strokeRect(x, y, bw, bh);
        ctx.restore();
      }
    }
  }

  window.CadEditor = {
    CadEditorController,
    exportAllEntitiesToDxfBlob,
    recomputeEntityBbox,
  };
})();
