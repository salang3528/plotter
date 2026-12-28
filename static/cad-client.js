/* Pure-Browser CAD Engine for Netlify Static Deployment (Zero Backend Needed)
 * - Direct DWG parsing via @mlightcad/libredwg-web (WebAssembly)
 * - Full ASCII DXF parser (Korean EUC-KR/UTF-8, BLOCKS, DIMENSION, LEADER, MTEXT, LWPOLYLINE bulges)
 * - Fast Sweep-and-Prune island builder & auto-clusterer
 * - 100% Vector SVG A4/A3 Print & Save-as-PDF sheet renderer with Notes box & Sheet-Metal Title Block
 * - Pure-JS cleaned DXF exporter & built-in sample messy drawing generator
 */
(() => {
  "use strict";

  const PAPER_MM = { A4: [210, 297], A3: [297, 420] };
  const STANDARD_SCALES = [
    0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10, 12, 15, 20, 25, 30, 40, 50,
    60, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 2000,
  ];

  // Basic AutoCAD Color Index (ACI) table
  const ACI_HEX = {
    1: "#ff0000", 2: "#ffff00", 3: "#00ff00", 4: "#00ffff",
    5: "#0000ff", 6: "#ff00ff", 7: "#f8fafc", 8: "#808080", 9: "#c0c0c0",
    10: "#ff0000", 30: "#ff7f00", 40: "#ffbf00", 50: "#ffff00",
    70: "#7fff00", 90: "#00ff00", 130: "#00ffff", 150: "#007fff",
    170: "#0000ff", 210: "#ff00ff", 250: "#333333", 251: "#505050",
    252: "#696969", 253: "#828282", 254: "#bebebe", 255: "#ffffff",
  };

  function aciToHex(aci) {
    const a = Math.abs(Number(aci) || 0);
    if (!a || a === 256 || a === 257) return "#e2e8f0";
    if (ACI_HEX[a]) return ACI_HEX[a];
    // Approximate hue for remaining ACI indices 10..249
    if (a >= 10 && a <= 249) {
      const hue = ((a - 10) / 240) * 360;
      return hslToHex(hue, 80, a % 2 === 0 ? 55 : 40);
    }
    return "#e2e8f0";
  }

  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
    return `#${f(0).toString(16).padStart(2, "0")}${f(8).toString(16).padStart(2, "0")}${f(4).toString(16).padStart(2, "0")}`;
  }

  function normalizeCadText(raw) {
    if (!raw) return "";
    let s = String(raw);
    // Decode AutoCAD \U+XXXX and \M+nXXXX escapes
    s = s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    s = s
      .replace(/%%c/gi, "Ø")
      .replace(/%%d/gi, "°")
      .replace(/%%p/gi, "±")
      .replace(/\u2205/g, "Ø")
      .replace(/\u2300/g, "Ø");
    return s.trim();
  }

  function cleanMtext(raw) {
    if (!raw) return "";
    let s = String(raw);
    s = s.replace(/\\P/g, "\n").replace(/\\~/g, " ");
    // Handle stacked fractions \Snum^den;
    s = s.replace(/\\S([^;^#\/]+)[\^#\/]([^;]*);/g, "$1/$2");
    // Strip formatting tags like \fMalgun|b0|i0; \H1.2x; \C1; \W0.8; \A1; \Q15; \T1; \O \L
    s = s.replace(/\\[A-Za-z][^;]*;/g, "");
    s = s.replace(/\\[LlOoKk]/g, "");
    s = s.replace(/[{}]/g, "");
    return normalizeCadText(s);
  }

  function bboxFromPts(pts) {
    if (!pts || !pts.length) return null;
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const x = pts[i][0], y = pts[i][1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minx) minx = x;
      if (y < miny) miny = y;
      if (x > maxx) maxx = x;
      if (y > maxy) maxy = y;
    }
    return Number.isFinite(minx) ? [minx, miny, maxx, maxy] : null;
  }

  function arcPoints(cx, cy, r, startDeg, endDeg, segments = 28) {
    let sweep = (endDeg - startDeg) % 360;
    if (sweep <= 1e-6) sweep += 360;
    const n = Math.max(6, Math.ceil((segments * sweep) / 360));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const ang = ((startDeg + (sweep * i) / n) * Math.PI) / 180;
      pts.push([+(cx + r * Math.cos(ang)).toFixed(3), +(cy + r * Math.sin(ang)).toFixed(3)]);
    }
    return pts;
  }

  function bulgeArcPoints(p1, p2, bulge) {
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-6 || Math.abs(bulge) < 1e-5) return [p1, p2];
    const theta = 4 * Math.atan(bulge);
    const r = Math.abs(chord / (2 * Math.sin(theta / 2)));
    const mx = (p1[0] + p2[0]) * 0.5;
    const my = (p1[1] + p2[1]) * 0.5;
    const h = r * Math.cos(theta / 2) * (bulge > 0 ? 1 : -1);
    const nx = -dy / chord;
    const ny = dx / chord;
    const cx = mx + nx * h;
    const cy = my + ny * h;
    const a1 = Math.atan2(p1[1] - cy, p1[0] - cx);
    const steps = Math.max(6, Math.ceil((Math.abs(theta) / (Math.PI * 2)) * 28));
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const a = a1 + (theta * i) / steps;
      pts.push([+(cx + r * Math.cos(a)).toFixed(3), +(cy + r * Math.sin(a)).toFixed(3)]);
    }
    return pts;
  }

  function applyTransform(x, y, xf) {
    if (!xf) return [x, y];
    const sx = x * xf.sx;
    const sy = y * xf.sy;
    const rx = sx * xf.cos - sy * xf.sin;
    const ry = sx * xf.sin + sy * xf.cos;
    return [rx + xf.tx, ry + xf.ty];
  }

  function combineTransform(parent, child) {
    if (!parent) return child;
    const [tx, ty] = applyTransform(child.tx, child.ty, parent);
    const rot = parent.rot + child.rot;
    const rad = (rot * Math.PI) / 180;
    return {
      tx, ty,
      sx: parent.sx * child.sx,
      sy: parent.sy * child.sy,
      rot,
      cos: Math.cos(rad),
      sin: Math.sin(rad),
    };
  }

  // =========================================================================
  // 1. Full ASCII DXF Parser in Pure JS (UTF-8 & Korean EUC-KR/CP949)
  // =========================================================================
  function decodeDxfBuffer(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    // Try strict UTF-8 first; if invalid UTF-8 sequences exist (common in Korean AutoCAD DXFs), use euc-kr/cp949!
    try {
      const strict = new TextDecoder("utf-8", { fatal: true });
      return strict.decode(bytes);
    } catch (_) {
      try {
        return new TextDecoder("euc-kr").decode(bytes);
      } catch (__) {
        return new TextDecoder("utf-8").decode(bytes);
      }
    }
  }

  function parseDxfInBrowser(arrayBuffer, filename) {
    const text = decodeDxfBuffer(arrayBuffer);
    const rawLines = text.split(/\r?\n/);
    const nLines = rawLines.length;

    let pos = 0;
    function nextPair() {
      while (pos + 1 < nLines) {
        const cStr = rawLines[pos++].trim();
        const val = rawLines[pos++].trim();
        if (cStr === "") continue;
        const code = parseInt(cStr, 10);
        if (!Number.isNaN(code)) return [code, val];
      }
      return null;
    }

    const header = { insunits: 4, version: "DXF" };
    const layerMeta = new Map(); // name -> { color, off, frozen }
    const blocks = new Map();    // blockName -> { baseX, baseY, rawEntities: [] }
    const mspRaw = [];

    let section = "";
    let pair = nextPair();

    function readRawEntity(firstType) {
      const e = { type: firstType, pairs: [] };
      while (true) {
        pair = nextPair();
        if (!pair || pair[0] === 0) break;
        e.pairs.push(pair);
      }
      return e;
    }

    while (pair) {
      if (pair[0] === 0 && pair[1] === "SECTION") {
        pair = nextPair();
        section = pair && pair[0] === 2 ? pair[1].toUpperCase() : "";
        pair = nextPair();

        if (section === "HEADER") {
          let curVar = "";
          while (pair && !(pair[0] === 0 && pair[1] === "ENDSEC")) {
            if (pair[0] === 9) curVar = pair[1];
            else if (curVar === "$INSUNITS" && pair[0] === 70) header.insunits = parseInt(pair[1], 10) || 4;
            else if (curVar === "$ACADVER" && pair[0] === 1) header.version = pair[1];
            pair = nextPair();
          }
        } else if (section === "TABLES") {
          while (pair && !(pair[0] === 0 && pair[1] === "ENDSEC")) {
            if (pair[0] === 0 && pair[1] === "LAYER") {
              let lname = "", lcol = 7, lflag = 0;
              pair = nextPair();
              while (pair && pair[0] !== 0) {
                if (pair[0] === 2) lname = pair[1];
                else if (pair[0] === 62) lcol = parseInt(pair[1], 10);
                else if (pair[0] === 70) lflag = parseInt(pair[1], 10);
                pair = nextPair();
              }
              if (lname) {
                layerMeta.set(lname, {
                  color: aciToHex(Math.abs(lcol)),
                  off: lcol < 0,
                  frozen: (lflag & 1) !== 0,
                });
              }
              continue;
            }
            pair = nextPair();
          }
        } else if (section === "BLOCKS") {
          while (pair && !(pair[0] === 0 && pair[1] === "ENDSEC")) {
            if (pair[0] === 0 && pair[1] === "BLOCK") {
              let bname = "", bx = 0, by = 0;
              pair = nextPair();
              while (pair && pair[0] !== 0) {
                if (pair[0] === 2) bname = pair[1];
                else if (pair[0] === 10) bx = parseFloat(pair[1]) || 0;
                else if (pair[0] === 20) by = parseFloat(pair[1]) || 0;
                pair = nextPair();
              }
              const ents = [];
              while (pair && !(pair[0] === 0 && (pair[1] === "ENDBLK" || pair[1] === "ENDSEC"))) {
                if (pair[0] === 0) {
                  const et = pair[1];
                  if (et === "POLYLINE") {
                    const pl = readRawEntity(et);
                    pl.vertices = [];
                    while (pair && pair[0] === 0 && pair[1] === "VERTEX") {
                      pl.vertices.push(readRawEntity("VERTEX"));
                    }
                    if (pair && pair[0] === 0 && pair[1] === "SEQEND") readRawEntity("SEQEND");
                    ents.push(pl);
                  } else {
                    ents.push(readRawEntity(et));
                  }
                  continue;
                }
                pair = nextPair();
              }
              if (bname) blocks.set(bname, { baseX: bx, baseY: by, rawEntities: ents });
              if (pair && pair[0] === 0 && pair[1] === "ENDBLK") {
                pair = nextPair();
                while (pair && pair[0] !== 0) pair = nextPair();
              }
              continue;
            }
            pair = nextPair();
          }
        } else if (section === "ENTITIES") {
          while (pair && !(pair[0] === 0 && pair[1] === "ENDSEC")) {
            if (pair[0] === 0) {
              const et = pair[1];
              if (et === "POLYLINE") {
                const pl = readRawEntity(et);
                pl.vertices = [];
                while (pair && pair[0] === 0 && pair[1] === "VERTEX") {
                  pl.vertices.push(readRawEntity("VERTEX"));
                }
                if (pair && pair[0] === 0 && pair[1] === "SEQEND") readRawEntity("SEQEND");
                mspRaw.push(pl);
              } else {
                mspRaw.push(readRawEntity(et));
              }
              continue;
            }
            pair = nextPair();
          }
        } else {
          while (pair && !(pair[0] === 0 && pair[1] === "ENDSEC")) pair = nextPair();
        }
      }
      pair = nextPair();
    }

    // Normalize raw entities into our standard primitive array
    const entities = [];
    let nextId = 1;

    function resolveEntityColor(aci, trueColor, layerName, inheritedColor) {
      if (trueColor) {
        const r = (trueColor >> 16) & 255;
        const g = (trueColor >> 8) & 255;
        const b = trueColor & 255;
        return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
      }
      if (aci === 0 && inheritedColor) return inheritedColor;
      if (aci === undefined || aci === null || aci === 256) {
        const lm = layerMeta.get(layerName);
        return lm ? lm.color : "#e2e8f0";
      }
      return aciToHex(aci);
    }

    function emitRaw(raw, xf, inhLayer, inhColor, blockHint, role, depth) {
      if (depth > 8) return;
      const p = raw.pairs;
      let layer = "0", aci = 256, trueColor = 0, linetype = "", invisible = 0, paperSpace = 0, handle = "";

      for (let i = 0; i < p.length; i++) {
        const [c, v] = p[i];
        if (c === 8) layer = v;
        else if (c === 62) aci = parseInt(v, 10);
        else if (c === 420) trueColor = parseInt(v, 10);
        else if (c === 6) linetype = v.toUpperCase();
        else if (c === 60) invisible = parseInt(v, 10);
        else if (c === 67) paperSpace = parseInt(v, 10);
        else if (c === 5) handle = v;
      }

      if (depth === 0 && paperSpace === 1) return; // Skip Paper Space entities
      if (invisible === 1) return;
      if (layer === "0" && inhLayer) layer = inhLayer;
      const lm = layerMeta.get(layer);
      if (lm && (lm.off || lm.frozen)) return;

      const color = resolveEntityColor(aci, trueColor, layer, inhColor);
      const dashed = /DASH|HIDDEN|CENTER|PHANTOM|DOT/.test(linetype);

      function push(item) {
        if (!item.bbox) return;
        const [x0, y0, x1, y1] = item.bbox;
        if (![x0, y0, x1, y1].every(Number.isFinite)) return;
        item.id = nextId++;
        item.layer = layer;
        item.color = color;
        item.dashed = dashed;
        item.role = item.role || role;
        item.cx = +((x0 + x1) * 0.5).toFixed(3);
        item.cy = +((y0 + y1) * 0.5).toFixed(3);
        item.bbox = [+x0.toFixed(3), +y0.toFixed(3), +x1.toFixed(3), +y1.toFixed(3)];
        if (blockHint) item.block = blockHint;
        entities.push(item);
      }

      const t = raw.type;
      if (t === "LINE") {
        let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
        for (const [c, v] of p) {
          if (c === 10) x1 = parseFloat(v) || 0;
          else if (c === 20) y1 = parseFloat(v) || 0;
          else if (c === 11) x2 = parseFloat(v) || 0;
          else if (c === 21) y2 = parseFloat(v) || 0;
        }
        const pts = [applyTransform(x1, y1, xf), applyTransform(x2, y2, xf)];
        push({ type: "polyline", pts, closed: false, bbox: bboxFromPts(pts) });
      } else if (t === "LWPOLYLINE") {
        const verts = [];
        let cur = null, flags = 0;
        for (const [c, v] of p) {
          if (c === 70) flags = parseInt(v, 10) || 0;
          else if (c === 10) {
            if (cur) verts.push(cur);
            cur = { x: parseFloat(v) || 0, y: 0, b: 0 };
          } else if (c === 20 && cur) cur.y = parseFloat(v) || 0;
          else if (c === 42 && cur) cur.b = parseFloat(v) || 0;
        }
        if (cur) verts.push(cur);
        if (verts.length < 2) return;
        const closed = (flags & 1) !== 0;
        const pts = [];
        const segCount = closed ? verts.length : verts.length - 1;
        for (let i = 0; i < segCount; i++) {
          const v1 = verts[i];
          const v2 = verts[(i + 1) % verts.length];
          const a = applyTransform(v1.x, v1.y, xf);
          const b = applyTransform(v2.x, v2.y, xf);
          if (Math.abs(v1.b) > 1e-5) {
            const arcP = bulgeArcPoints(a, b, v1.b);
            for (let k = i === 0 ? 0 : 1; k < arcP.length; k++) pts.push(arcP[k]);
          } else {
            if (i === 0) pts.push(a);
            pts.push(b);
          }
        }
        push({ type: "polyline", pts, closed, bbox: bboxFromPts(pts) });
      } else if (t === "POLYLINE" && raw.vertices) {
        let flags = 0;
        for (const [c, v] of p) if (c === 70) flags = parseInt(v, 10) || 0;
        const closed = (flags & 1) !== 0;
        const pts = [];
        for (const vtx of raw.vertices) {
          let x = 0, y = 0;
          for (const [c, v] of vtx.pairs) {
            if (c === 10) x = parseFloat(v) || 0;
            else if (c === 20) y = parseFloat(v) || 0;
          }
          pts.push(applyTransform(x, y, xf));
        }
        if (closed && pts.length >= 2) pts.push(pts[0]);
        if (pts.length >= 2) push({ type: "polyline", pts, closed, bbox: bboxFromPts(pts) });
      } else if (t === "CIRCLE") {
        let cx = 0, cy = 0, r = 0;
        for (const [c, v] of p) {
          if (c === 10) cx = parseFloat(v) || 0;
          else if (c === 20) cy = parseFloat(v) || 0;
          else if (c === 40) r = parseFloat(v) || 0;
        }
        const scaleR = xf ? Math.abs(xf.sx) : 1;
        const rr = r * scaleR;
        if (rr > 1e-5) {
          const [tx, ty] = applyTransform(cx, cy, xf);
          push({ type: "circle", x: +tx.toFixed(3), y: +ty.toFixed(3), r: +rr.toFixed(3), bbox: [tx - rr, ty - rr, tx + rr, ty + rr] });
        }
      } else if (t === "ARC") {
        let cx = 0, cy = 0, r = 0, sa = 0, ea = 360;
        for (const [c, v] of p) {
          if (c === 10) cx = parseFloat(v) || 0;
          else if (c === 20) cy = parseFloat(v) || 0;
          else if (c === 40) r = parseFloat(v) || 0;
          else if (c === 50) sa = parseFloat(v) || 0;
          else if (c === 51) ea = parseFloat(v) || 0;
        }
        if (r > 1e-5) {
          const pts = arcPoints(cx, cy, r, sa, ea, 24).map((pt) => applyTransform(pt[0], pt[1], xf));
          push({ type: "polyline", pts, closed: false, bbox: bboxFromPts(pts) });
        }
      } else if (t === "ELLIPSE") {
        let cx = 0, cy = 0, mx = 1, my = 0, ratio = 1, sp = 0, ep = Math.PI * 2;
        for (const [c, v] of p) {
          if (c === 10) cx = parseFloat(v) || 0;
          else if (c === 20) cy = parseFloat(v) || 0;
          else if (c === 11) mx = parseFloat(v) || 0;
          else if (c === 21) my = parseFloat(v) || 0;
          else if (c === 40) ratio = parseFloat(v) || 1;
          else if (c === 41) sp = parseFloat(v) || 0;
          else if (c === 42) ep = parseFloat(v) || Math.PI * 2;
        }
        const a = Math.hypot(mx, my);
        const b = a * ratio;
        const rot = Math.atan2(my, mx);
        const steps = 28;
        const sweep = ep > sp ? ep - sp : Math.PI * 2;
        const pts = [];
        for (let i = 0; i <= steps; i++) {
          const ang = sp + (sweep * i) / steps;
          const lx = a * Math.cos(ang);
          const ly = b * Math.sin(ang);
          const wx = cx + lx * Math.cos(rot) - ly * Math.sin(rot);
          const wy = cy + lx * Math.sin(rot) + ly * Math.cos(rot);
          pts.push(applyTransform(wx, wy, xf));
        }
        push({ type: "polyline", pts, closed: false, bbox: bboxFromPts(pts) });
      } else if (t === "SPLINE") {
        const fitPts = [];
        const ctrlPts = [];
        let fx = null, cxp = null;
        for (const [c, v] of p) {
          if (c === 11) fx = parseFloat(v) || 0;
          else if (c === 21 && fx !== null) { fitPts.push(applyTransform(fx, parseFloat(v) || 0, xf)); fx = null; }
          else if (c === 10) cxp = parseFloat(v) || 0;
          else if (c === 20 && cxp !== null) { ctrlPts.push(applyTransform(cxp, parseFloat(v) || 0, xf)); cxp = null; }
        }
        const pts = fitPts.length >= 2 ? fitPts : ctrlPts;
        if (pts.length >= 2) push({ type: "polyline", pts, closed: false, bbox: bboxFromPts(pts) });
      } else if (t === "LEADER") {
        const pts = [];
        let lx = null;
        for (const [c, v] of p) {
          if (c === 10) lx = parseFloat(v) || 0;
          else if (c === 20 && lx !== null) { pts.push(applyTransform(lx, parseFloat(v) || 0, xf)); lx = null; }
        }
        if (pts.length >= 2) {
          push({ type: "polyline", role: "dim", pts, closed: false, bbox: bboxFromPts(pts) });
        }
      } else if (t === "SOLID" || t === "3DFACE" || t === "TRACE") {
        const coords = {};
        for (const [c, v] of p) {
          if ([10, 20, 11, 21, 12, 22, 13, 23].includes(c)) coords[c] = parseFloat(v) || 0;
        }
        if (coords[10] !== undefined && coords[11] !== undefined && coords[12] !== undefined) {
          const pts = [
            applyTransform(coords[10], coords[20] || 0, xf),
            applyTransform(coords[11], coords[21] || 0, xf),
            applyTransform(coords[12], coords[22] || 0, xf),
          ];
          if (coords[13] !== undefined) {
            const p4 = applyTransform(coords[13], coords[23] || 0, xf);
            if (t === "SOLID") pts.splice(2, 0, p4);
            else pts.push(p4);
          }
          pts.push(pts[0]);
          push({ type: "polyline", pts, closed: true, fill: true, bbox: bboxFromPts(pts) });
        }
      } else if (t === "TEXT") {
        let x = 0, y = 0, ax = null, ay = null, h = 2.5, rot = 0, txt = "", halign = 0, valign = 0;
        for (const [c, v] of p) {
          if (c === 10) x = parseFloat(v) || 0;
          else if (c === 20) y = parseFloat(v) || 0;
          else if (c === 11) ax = parseFloat(v) || 0;
          else if (c === 21) ay = parseFloat(v) || 0;
          else if (c === 40) h = parseFloat(v) || 2.5;
          else if (c === 50) rot = parseFloat(v) || 0;
          else if (c === 1) txt = v;
          else if (c === 72) halign = parseInt(v, 10) || 0;
          else if (c === 73) valign = parseInt(v, 10) || 0;
        }
        const cleaned = normalizeCadText(txt);
        if (!cleaned) return;
        const useAlign = (halign !== 0 || valign !== 0) && ax !== null && ay !== null;
        const [tx, ty] = applyTransform(useAlign ? ax : x, useAlign ? ay : y, xf);
        const hh = Math.max(h * (xf ? Math.abs(xf.sy) : 1), 0.5);
        const totalRot = rot + (xf ? xf.rot : 0);
        const wEst = Math.max(hh * 0.65 * cleaned.length, hh);
        push({
          type: "text",
          role: role === "dim" ? "dim_text" : "note",
          x: +tx.toFixed(3),
          y: +ty.toFixed(3),
          text: cleaned,
          height: +hh.toFixed(3),
          rotation: +totalRot.toFixed(2),
          bbox: [tx, ty, tx + wEst, ty + hh],
        });
      } else if (t === "MTEXT") {
        let x = 0, y = 0, h = null, rot = 0, rawTxt = "", inEmbedded = false;
        for (const [c, v] of p) {
          if (c === 101) { inEmbedded = true; continue; }
          if (inEmbedded) continue;
          if (c === 10) x = parseFloat(v) || 0;
          else if (c === 20) y = parseFloat(v) || 0;
          else if (c === 40 && h === null) h = parseFloat(v) || 2.5;
          else if (c === 50) rot = parseFloat(v) || 0;
          else if (c === 3 || c === 1) rawTxt += v;
        }
        if (h === null) h = 2.5;
        const cleaned = cleanMtext(rawTxt);
        if (!cleaned) return;
        const [tx, ty] = applyTransform(x, y, xf);
        const hh = Math.max(h * (xf ? Math.abs(xf.sy) : 1), 0.5);
        const totalRot = rot + (xf ? xf.rot : 0);
        const lns = cleaned.split("\n");
        const maxLen = Math.max(...lns.map((l) => l.length), 1);
        const wEst = Math.max(hh * 0.65 * maxLen, hh);
        const hEst = hh * 1.3 * lns.length;
        push({
          type: "text",
          role: role === "dim" ? "dim_text" : "note",
          x: +tx.toFixed(3),
          y: +ty.toFixed(3),
          text: cleaned,
          height: +hh.toFixed(3),
          rotation: +totalRot.toFixed(2),
          bbox: [tx, ty - hEst, tx + wEst, ty + hh],
        });
      } else if (t === "DIMENSION") {
        let bname = "";
        for (const [c, v] of p) if (c === 2) bname = v;
        const blk = blocks.get(bname);
        if (blk) {
          const hint = `DIMENSION#${handle || nextId}`;
          for (const sub of blk.rawEntities) {
            emitRaw(sub, xf, layer, color, hint, "dim", depth + 1);
          }
        }
      } else if (t === "INSERT") {
        let bname = "", ix = 0, iy = 0, sx = 1, sy = 1, rot = 0;
        for (const [c, v] of p) {
          if (c === 2) bname = v;
          else if (c === 10) ix = parseFloat(v) || 0;
          else if (c === 20) iy = parseFloat(v) || 0;
          else if (c === 41) sx = parseFloat(v) || 1;
          else if (c === 42) sy = parseFloat(v) || 1;
          else if (c === 50) rot = parseFloat(v) || 0;
        }
        const blk = blocks.get(bname);
        if (blk) {
          const rad = (rot * Math.PI) / 180;
          const localXf = {
            tx: ix - blk.baseX * sx,
            ty: iy - blk.baseY * sy,
            sx, sy, rot,
            cos: Math.cos(rad),
            sin: Math.sin(rad),
          };
          const mergedXf = combineTransform(xf, localXf);
          for (const sub of blk.rawEntities) {
            emitRaw(sub, mergedXf, layer, color, blockHint, role, depth + 1);
          }
        }
      }
    }

    for (let i = 0; i < mspRaw.length; i++) {
      emitRaw(mspRaw[i], null, null, null, null, "geometry", 0);
    }

    return finalizeParsedDocument(filename, entities, header.insunits, header.version);
  }

  // =========================================================================
  // 2. Direct Binary DWG Parser in Browser via @mlightcad/libredwg-web (WASM)
  // =========================================================================
  let libreDwgPromise = null;

  async function getLibreDwg(customBaseDir = null) {
    if (libreDwgPromise) return libreDwgPromise;
    libreDwgPromise = (async () => {
      try {
        let base = customBaseDir;
        if (!base) {
          base = (typeof window !== "undefined" && window.location?.href)
            ? new URL("./vendor/libredwg", window.location.href).href.replace(/\/+$/, "")
            : "./vendor/libredwg";
        }
        const mod = await import(`${base}/dist/libredwg-web.js`);
        const LibreDwg = mod.LibreDwg || mod.default?.LibreDwg;
        const Dwg_File_Type = mod.Dwg_File_Type || { DWG: 0, DXF: 1 };
        // IMPORTANT: LibreDwg.create appends "/<filename>" internally -> never pass a trailing slash!
        const wasmDir = `${base}/wasm`.replace(/\/+$/, "");
        const instance = await LibreDwg.create(wasmDir);
        return { instance, Dwg_File_Type };
      } catch (err) {
        libreDwgPromise = null;
        throw err;
      }
    })();
    return libreDwgPromise;
  }

  async function parseDwgInBrowser(arrayBuffer, filename, customBaseDir = null) {
    const { instance, Dwg_File_Type } = await getLibreDwg(customBaseDir);
    const dataPtr = instance.dwg_read_data(new Uint8Array(arrayBuffer), Dwg_File_Type.DWG);
    if (!dataPtr) {
      throw new Error("브라우저 DWG 엔진이 이 버전을 읽지 못했습니다. 로컬 실행(start.bat + ODA) 또는 DXF 변환 후 불러와 주세요.");
    }
    const db = instance.convert(dataPtr);
    try {
      instance.dwg_free(dataPtr);
    } catch (_) {}

    // Index block definitions for INSERT & DIMENSION expansion
    const blockMap = new Map();
    const blockRecords = db?.tables?.BLOCK_RECORD?.entries || [];
    for (const br of blockRecords) {
      if (br?.name && Array.isArray(br.entities)) {
        blockMap.set(br.name, br);
      }
    }

    const layerColors = new Map();
    const layerEntries = db?.tables?.LAYER?.entries || [];
    for (const ly of layerEntries) {
      if (ly?.name) {
        layerColors.set(ly.name, {
          color: aciToHex(Math.abs(ly.colorIndex ?? ly.color ?? 7)),
          off: Boolean(ly.off || ly.frozen || (ly.colorIndex !== undefined && ly.colorIndex < 0)),
        });
      }
    }

    const entities = [];
    let nextId = 1;

    function emitDwgEntity(ent, xf, inhLayer, inhColor, blockHint, role, depth) {
      if (!ent || depth > 8) return;
      let layer = ent.layer || "0";
      if (layer === "0" && inhLayer) layer = inhLayer;
      const lm = layerColors.get(layer);
      if (lm?.off) return;

      const color = ent.colorIndex && ent.colorIndex !== 256
        ? aciToHex(ent.colorIndex)
        : (lm?.color || inhColor || "#e2e8f0");
      const dashed = /DASH|HIDDEN|CENTER|PHANTOM|DOT/i.test(ent.lineType || "");

      function push(item) {
        if (!item.bbox) return;
        const [x0, y0, x1, y1] = item.bbox;
        if (![x0, y0, x1, y1].every(Number.isFinite)) return;
        item.id = nextId++;
        item.layer = layer;
        item.color = color;
        item.dashed = dashed;
        item.role = item.role || role;
        item.cx = +((x0 + x1) * 0.5).toFixed(3);
        item.cy = +((y0 + y1) * 0.5).toFixed(3);
        item.bbox = [+x0.toFixed(3), +y0.toFixed(3), +x1.toFixed(3), +y1.toFixed(3)];
        if (blockHint) item.block = blockHint;
        entities.push(item);
      }

      const t = (ent.type || "").toUpperCase();
      if (t === "LINE" && ent.startPoint && ent.endPoint) {
        const pts = [
          applyTransform(ent.startPoint.x, ent.startPoint.y, xf),
          applyTransform(ent.endPoint.x, ent.endPoint.y, xf),
        ];
        push({ type: "polyline", pts, closed: false, bbox: bboxFromPts(pts) });
      } else if ((t === "LWPOLYLINE" || t === "POLYLINE" || t === "POLYLINE2D") && Array.isArray(ent.vertices)) {
        const verts = ent.vertices;
        if (verts.length < 2) return;
        const closed = Boolean(ent.flag & 1 || ent.closed);
        const pts = [];
        const segCount = closed ? verts.length : verts.length - 1;
        for (let i = 0; i < segCount; i++) {
          const v1 = verts[i], v2 = verts[(i + 1) % verts.length];
          const a = applyTransform(v1.x, v1.y, xf);
          const b = applyTransform(v2.x, v2.y, xf);
          if (Math.abs(v1.bulge || 0) > 1e-5) {
            const arcP = bulgeArcPoints(a, b, v1.bulge);
            for (let k = i === 0 ? 0 : 1; k < arcP.length; k++) pts.push(arcP[k]);
          } else {
            if (i === 0) pts.push(a);
            pts.push(b);
          }
        }
        push({ type: "polyline", pts, closed, bbox: bboxFromPts(pts) });
      } else if (t === "CIRCLE" && ent.center && ent.radius > 1e-5) {
        const rr = ent.radius * (xf ? Math.abs(xf.sx) : 1);
        const [tx, ty] = applyTransform(ent.center.x, ent.center.y, xf);
        push({ type: "circle", x: +tx.toFixed(3), y: +ty.toFixed(3), r: +rr.toFixed(3), bbox: [tx - rr, ty - rr, tx + rr, ty + rr] });
      } else if (t === "ARC" && ent.center && ent.radius > 1e-5) {
        const sa = ((ent.startAngle || 0) * 180) / Math.PI;
        const ea = ((ent.endAngle || Math.PI * 2) * 180) / Math.PI;
        const pts = arcPoints(ent.center.x, ent.center.y, ent.radius, sa, ea, 24).map((pt) => applyTransform(pt[0], pt[1], xf));
        push({ type: "polyline", pts, closed: false, bbox: bboxFromPts(pts) });
      } else if (t === "ELLIPSE" && ent.center && ent.majorAxisEndPoint) {
        const cx = ent.center.x, cy = ent.center.y;
        const mx = ent.majorAxisEndPoint.x, my = ent.majorAxisEndPoint.y;
        const a = Math.hypot(mx, my);
        const b = a * (ent.axisRatio || 1);
        const rot = Math.atan2(my, mx);
        const sp = ent.startAngle || 0;
        const ep = ent.endAngle || Math.PI * 2;
        const sweep = ep > sp ? ep - sp : Math.PI * 2;
        const pts = [];
        for (let i = 0; i <= 28; i++) {
          const ang = sp + (sweep * i) / 28;
          const lx = a * Math.cos(ang), ly = b * Math.sin(ang);
          pts.push(applyTransform(cx + lx * Math.cos(rot) - ly * Math.sin(rot), cy + lx * Math.sin(rot) + ly * Math.cos(rot), xf));
        }
        push({ type: "polyline", pts, closed: false, bbox: bboxFromPts(pts) });
      } else if (t === "SOLID" && ent.corner1 && ent.corner2 && ent.corner3) {
        const pts = [
          applyTransform(ent.corner1.x, ent.corner1.y, xf),
          applyTransform(ent.corner2.x, ent.corner2.y, xf),
          applyTransform(ent.corner3.x, ent.corner3.y, xf),
        ];
        if (ent.corner4) pts.splice(2, 0, applyTransform(ent.corner4.x, ent.corner4.y, xf));
        pts.push(pts[0]);
        push({ type: "polyline", pts, closed: true, fill: true, bbox: bboxFromPts(pts) });
      } else if (t === "SPLINE" && Array.isArray(ent.controlPoints)) {
        const src = Array.isArray(ent.fitPoints) && ent.fitPoints.length >= 2 ? ent.fitPoints : ent.controlPoints;
        const pts = src.map((pt) => applyTransform(pt.x, pt.y, xf));
        if (pts.length >= 2) push({ type: "polyline", pts, closed: false, bbox: bboxFromPts(pts) });
      } else if (t === "LEADER" && Array.isArray(ent.vertices)) {
        const pts = ent.vertices.map((pt) => applyTransform(pt.x, pt.y, xf));
        if (pts.length >= 2) push({ type: "polyline", role: "dim", pts, closed: false, bbox: bboxFromPts(pts) });
      } else if (t === "TEXT" || t === "MTEXT") {
        const raw = ent.text || "";
        const cleaned = t === "MTEXT" ? cleanMtext(raw) : normalizeCadText(raw);
        if (!cleaned) return;
        const pt = ent.insertionPoint || ent.startPoint || ent.position || { x: 0, y: 0 };
        const [tx, ty] = applyTransform(pt.x || 0, pt.y || 0, xf);
        const hh = Math.max((ent.textHeight || ent.height || 2.5) * (xf ? Math.abs(xf.sy) : 1), 0.5);
        const rotDeg = ((ent.rotation || 0) * 180) / Math.PI + (xf ? xf.rot : 0);
        const lns = cleaned.split("\n");
        const maxLen = Math.max(...lns.map((l) => l.length), 1);
        const wEst = Math.max(hh * 0.65 * maxLen, hh);
        const hEst = hh * 1.3 * lns.length;
        push({
          type: "text",
          role: role === "dim" ? "dim_text" : "note",
          x: +tx.toFixed(3),
          y: +ty.toFixed(3),
          text: cleaned,
          height: +hh.toFixed(3),
          rotation: +rotDeg.toFixed(2),
          bbox: [tx, ty - (t === "MTEXT" ? hEst : 0), tx + wEst, ty + hh],
        });
      } else if (t === "DIMENSION" || t.startsWith("DIMENSION")) {
        const blk = blockMap.get(ent.name);
        if (blk?.entities) {
          const hint = `DIMENSION#${ent.handle || nextId}`;
          for (const sub of blk.entities) {
            emitDwgEntity(sub, xf, layer, color, hint, "dim", depth + 1);
          }
        }
      } else if (t === "INSERT") {
        const blk = blockMap.get(ent.name);
        if (blk?.entities) {
          const ip = ent.insertionPoint || { x: 0, y: 0 };
          const sx = ent.xScale ?? 1, sy = ent.yScale ?? 1;
          const rotRad = ent.rotation || 0;
          const localXf = {
            tx: ip.x || 0,
            ty: ip.y || 0,
            sx, sy,
            rot: (rotRad * 180) / Math.PI,
            cos: Math.cos(rotRad),
            sin: Math.sin(rotRad),
          };
          const merged = combineTransform(xf, localXf);
          for (const sub of blk.entities) {
            emitDwgEntity(sub, merged, layer, color, blockHint, role, depth + 1);
          }
        }
      }
    }

    const rawEnts = db?.entities || [];
    for (let i = 0; i < rawEnts.length; i++) {
      emitDwgEntity(rawEnts[i], null, null, null, null, "geometry", 0);
    }

    return finalizeParsedDocument(filename, entities, 4, db?.header?.version || "DWG");
  }

  // =========================================================================
  // 3. Fast Sweep-and-Prune Island Builder & Auto-Clusterer in JS
  // =========================================================================
  function sweepAndPruneUnion(bboxes, tol, skipSet = null, initialPairs = null) {
    const n = bboxes.length;
    if (!n) return [];
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;

    function find(i) {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    }

    if (initialPairs) {
      for (let k = 0; k < initialPairs.length; k++) {
        const ra = find(initialPairs[k][0]);
        const rb = find(initialPairs[k][1]);
        if (ra !== rb) parent[rb] = ra;
      }
    }

    const indices = [];
    for (let i = 0; i < n; i++) {
      if (!skipSet || !skipSet.has(i)) indices.push(i);
    }
    indices.sort((a, b) => bboxes[a][0] - bboxes[b][0]);

    const tolSq = tol * tol;
    let active = [];

    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      const bi = bboxes[i];
      const x0 = bi[0], y0 = bi[1], y1 = bi[3];
      const xThresh = x0 - tol;
      const yLo = y0 - tol;
      const yHi = y1 + tol;
      const nextActive = [];
      const ri = find(i);

      for (let m = 0; m < active.length; m++) {
        const j = active[m];
        const bj = bboxes[j];
        if (bj[2] >= xThresh) {
          nextActive.push(j);
          const rj = find(j);
          if (ri !== rj && bj[3] >= yLo && bj[1] <= yHi) {
            const dx = x0 > bj[2] ? x0 - bj[2] : 0;
            const dy = y0 > bj[3] ? y0 - bj[3] : (bj[1] > y1 ? bj[1] - y1 : 0);
            if (dx * dx + dy * dy <= tolSq) parent[rj] = ri;
          }
        }
      }
      nextActive.push(i);
      active = nextActive;
    }

    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let arr = groups.get(r);
      if (!arr) { arr = []; groups.set(r, arr); }
      arr.push(i);
    }
    return [...groups.values()];
  }

  function buildBaseIslandsJS(entities, baseTol = 12) {
    if (!entities.length) return [];
    const spans = entities.map((e) => Math.max(e.bbox[2] - e.bbox[0], e.bbox[3] - e.bbox[1])).sort((a, b) => a - b);
    const medianSpan = spans[Math.floor(spans.length / 2)] || 50;

    const blockFirst = new Map();
    const initialPairs = [];
    const skipGiant = new Set();
    const bboxes = new Array(entities.length);

    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      const b = e.bbox;
      bboxes[i] = b;
      const w = b[2] - b[0], h = b[3] - b[1];
      if (e.type === "polyline") {
        const len = e.pts ? e.pts.length : 0;
        if (len <= 6 && w > Math.max(2600, medianSpan * 40) && h > Math.max(1200, medianSpan * 20)) {
          skipGiant.add(i);
          continue;
        }
        if (len <= 2 && (w > 3500 || h > 2400)) {
          skipGiant.add(i);
          continue;
        }
      }
      if (e.block) {
        if (blockFirst.has(e.block)) initialPairs.push([blockFirst.get(e.block), i]);
        else blockFirst.set(e.block, i);
      }
    }

    const rawGroups = sweepAndPruneUnion(bboxes, Math.max(baseTol, 1), skipGiant, initialPairs);
    return rawGroups.map((idxList, iid) => {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      const ids = [];
      for (let k = 0; k < idxList.length; k++) {
        const idx = idxList[k];
        ids.push(entities[idx].id);
        const b = bboxes[idx];
        if (b[0] < minx) minx = b[0];
        if (b[1] < miny) miny = b[1];
        if (b[2] > maxx) maxx = b[2];
        if (b[3] > maxy) maxy = b[3];
      }
      return {
        iid,
        ids,
        bbox: [+minx.toFixed(2), +miny.toFixed(2), +maxx.toFixed(2), +maxy.toFixed(2)],
        giant: idxList.length === 1 && skipGiant.has(idxList[0]),
      };
    });
  }

  function autoDetectGroupsJS(islands, entitiesById, visibleLayers, tolerance = 80) {
    const filtered = [];
    for (let i = 0; i < islands.length; i++) {
      const isl = islands[i];
      if (isl.giant) continue;
      const visIds = isl.ids.filter((id) => {
        const e = entitiesById.get(id);
        return e && visibleLayers.has(e.layer);
      });
      if (visIds.length) filtered.push({ ids: visIds, bbox: isl.bbox });
    }
    const mergedIdx = sweepAndPruneUnion(filtered.map((x) => x.bbox), Math.max(tolerance, 1));
    const groups = [];
    for (const grp of mergedIdx) {
      const allIds = [];
      for (const idx of grp) allIds.push(...filtered[idx].ids);
      if (allIds.length >= 2) groups.push(allIds);
    }
    groups.sort((a, b) => b.length - a.length);
    return groups;
  }

  function finalizeParsedDocument(filename, entities, insunits = 4, version = "DXF") {
    const unitMap = { 0: "mm(가정)", 1: "inch", 2: "ft", 4: "mm", 5: "cm", 6: "m" };
    let bounds = [0, 0, 100, 100];
    if (entities.length) {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (let i = 0; i < entities.length; i++) {
        const b = entities[i].bbox;
        if (b[0] < minx) minx = b[0];
        if (b[1] < miny) miny = b[1];
        if (b[2] > maxx) maxx = b[2];
        if (b[3] > maxy) maxy = b[3];
      }
      bounds = [minx, miny, maxx, maxy];
    }

    const layerMap = new Map();
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      let l = layerMap.get(e.layer);
      if (!l) {
        l = { name: e.layer, color: e.color, count: 0, visible: true };
        layerMap.set(e.layer, l);
      }
      l.count++;
    }

    const stem = filename.replace(/\.[^/.]+$/, "");
    const islands = buildBaseIslandsJS(entities, 12);

    return {
      filename,
      stem,
      units: unitMap[insunits] || "mm",
      entityCount: entities.length,
      bounds,
      layers: [...layerMap.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      entities,
      islands,
      dxfVersion: version,
    };
  }

  // =========================================================================
  // 4. Built-in Sample Messy Sheet-Metal + Mechanical Drawing Generator
  // =========================================================================
  function createSampleDocumentInBrowser() {
    const ents = [];
    let id = 1;
    function addPoly(pts, layer, color, role = "geometry", dashed = false, closed = false) {
      const b = bboxFromPts(pts);
      ents.push({ id: id++, type: "polyline", layer, color, role, dashed, closed, pts, bbox: b, cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2 });
    }
    function addCircle(x, y, r, layer, color, role = "geometry", dashed = false) {
      ents.push({ id: id++, type: "circle", layer, color, role, dashed, x, y, r, bbox: [x - r, y - r, x + r, y + r], cx: x, cy: y });
    }
    function addText(x, y, text, height, layer, color, role = "note") {
      const lns = text.split("\n");
      const w = Math.max(...lns.map((l) => l.length)) * height * 0.65;
      const h = lns.length * height * 1.3;
      ents.push({ id: id++, type: "text", layer, color, role, x, y, text, height, rotation: 0, bbox: [x, y - h, x + w, y + height], cx: x + w / 2, cy: y });
    }

    // 1) Sheet-metal bracket (A4 가로) + slightly detached side view (합치기 테스트)
    addPoly([[0, 0], [180, 0], [180, 110], [0, 110], [0, 0]], "FORM", "#f8fafc", "geometry", false, true);
    addPoly([[25, 22], [115, 22], [115, 86], [25, 86], [25, 22]], "FORM", "#f8fafc", "geometry", false, true);
    addCircle(148, 55, 18, "FORM", "#f8fafc");
    [[14, 14], [166, 14], [14, 96], [166, 96]].forEach(([bx, by]) => addCircle(bx, by, 4.5, "FORM", "#f8fafc"));
    addPoly([[0, -16], [180, -16]], "DIM", "#00ff00", "dim");
    addText(78, -12, "180", 6, "DIM", "#00ff00", "dim_text");
    addText(10, -34, "버블헤드2 VS\nSETUP PANEL BKT\nMBH20MEP022\nGI 1.2T X 1EA\n백색도장", 5.5, "TEXT", "#ffff00", "note");
    addText(125, 92, "4-M4 버링탭", 5.5, "TEXT", "#ffff00", "note");
    addText(125, 22, "도장마스킹", 5.5, "TEXT", "#ffff00", "note");
    // Detached side projection (42mm away -> Merge test!)
    addPoly([[222, 0], [244, 0], [244, 110], [222, 110], [222, 0]], "FORM", "#f8fafc", "geometry", false, true);
    addPoly([[222, 35], [244, 35]], "FORM", "#38bdf8", "geometry", true);
    addText(214, -14, "측면도 (합치기 테스트)", 5, "TEXT", "#ffff00", "note");

    // 2) Two different close shapes + stray scrap lines (떨구기 / 분리 테스트)
    const px = 460;
    addPoly([[px, 0], [px + 160, 0], [px + 160, 120], [px, 120], [px, 0]], "FORM", "#f8fafc", "geometry", false, true);
    addCircle(px + 80, 60, 34, "FORM", "#f8fafc");
    addCircle(px + 80, 60, 14, "FORM", "#f8fafc");
    addText(px + 10, -24, "버블헤드2 VS\nAC INPUT BKT\nMBH20MEP024\nCR 1.2T X 2EA\n흑색도장", 5.5, "TEXT", "#ffff00", "note");
    addText(px + 10, 128, "2-M4 스탠드볼트 길이=10mm", 5.5, "TEXT", "#ffff00", "note");
    // Stray scrap lines (only 9mm away!)
    addPoly([[px + 169, 10], [px + 196, 100]], "SCRAP", "#94a3b8");
    addPoly([[px + 170, 95], [px + 198, 20]], "SCRAP", "#94a3b8");
    addText(px + 166, 106, "삭제할 잡선", 4.5, "SCRAP", "#94a3b8", "note");
    // Adjacent different part
    const qx = px + 215;
    addCircle(qx + 48, 52, 44, "FORM", "#f8fafc");
    addCircle(qx + 48, 52, 20, "FORM", "#f8fafc");
    addText(qx + 6, -16, "커플링 (다른형상 분리)", 5.5, "TEXT", "#ffff00", "note");

    // 3) Large A3 sheet-metal cover (1400 x 720)
    const mx = 0, my = -1050;
    addPoly([[mx, my], [mx + 1400, my], [mx + 1400, my + 720], [mx, my + 720], [mx, my]], "FORM", "#f8fafc", "geometry", false, true);
    addPoly([[mx + 45, my + 45], [mx + 1355, my + 45], [mx + 1355, my + 675], [mx + 45, my + 675], [mx + 45, my + 45]], "FORM", "#f8fafc", "geometry", true, true);
    addPoly([[mx + 320, my + 160], [mx + 1080, my + 160], [mx + 1080, my + 560], [mx + 320, my + 560], [mx + 320, my + 160]], "FORM", "#f8fafc", "geometry", false, true);
    for (let i = 0; i < 6; i++) addCircle(mx + 140 + i * 220, my + 90, 14, "FORM", "#f8fafc");
    addPoly([[mx, my - 65], [mx + 1400, my - 65]], "DIM", "#00ff00", "dim");
    addText(mx + 640, my - 52, "1400", 34, "DIM", "#00ff00", "dim_text");
    addText(mx + 100, my - 135, "버블헤드2 VS\nFRONT TABLE LED COVER\nMBH20MEP050\nCR 1.2T X 1EA\n청색도장", 28, "TEXT", "#ffff00", "note");
    addText(mx + 920, my + 600, "코너 용접", 30, "TEXT", "#ffff00", "note");

    return finalizeParsedDocument("샘플_판금_복합도면.dxf (샘플)", ents, 4, "SAMPLE");
  }

  // =========================================================================
  // 5. 100% Vector SVG Multi-Page Print & Save-as-PDF Generator (No Server!)
  // =========================================================================
  function escXml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function mapPrintColor(hex, colorMode, role) {
    if (colorMode === "mono") {
      // 100% pure #000000 (ZERO gray halftone dithering on B&W laser printers -> solid unbroken lines!)
      return "#000000";
    }
    if (colorMode === "clarity") {
      if (role === "dim") return "#1d4ed8";
      if (role === "dim_text") return "#000000";
      if (role === "note") return "#991b1b";
      return "#000000";
    }
    if (colorMode === "original") return /^#(ffffff|f8fafc|e2e8f0|f1f5f9)$/i.test(hex) ? "#000000" : hex;
    // darkened
    const h = (hex || "#000000").replace("#", "");
    if (h.length === 6) {
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      if (0.299 * r + 0.587 * g + 0.114 * b > 165) {
        if (Math.max(r, g, b) - Math.min(r, g, b) < 28) return "#000000";
        return `rgb(${Math.round(r * 0.48)},${Math.round(g * 0.48)},${Math.round(b * 0.48)})`;
      }
    }
    return hex || "#000000";
  }

  function getLayoutMetrics(paper = "A4", orientation = "landscape") {
    const [shortSide, longSide] = PAPER_MM[paper] || PAPER_MM.A4;
    const pw = orientation === "portrait" ? shortSide : longSide;
    const ph = orientation === "portrait" ? longSide : shortSide;
    // Inkjet-safe margins (8mm on A3 / 7mm on A4 so outer frame stays well inside printer hardware margins)
    const margin = paper === "A3" ? 8 : 7;
    const leftMargin = paper === "A3" ? 10 : 8.5;
    const innerX = leftMargin;
    const innerY = margin;
    const innerW = pw - leftMargin - margin;
    const innerH = ph - 2 * margin;
    const tbW = paper === "A3" ? Math.min(220, innerW * 0.62) : Math.min(168, innerW * 0.64);
    const tbH = paper === "A3" ? 30 : 26;
    const notesW = Math.max(innerW - tbW, 40);
    const pad = 4;
    return {
      paperW: pw, paperH: ph, margin, leftMargin,
      innerX, innerY, innerW, innerH, tbW, tbH, notesW,
      drawX: innerX + pad, drawY: innerY + tbH + pad,
      drawW: innerW - 2 * pad, drawH: innerH - tbH - 2 * pad,
    };
  }

  function renderSheetsToVectorPrintHtml(entitiesById, sheets, opts = {}) {
    const colorMode = opts.colorMode || "clarity";
    const showZones = opts.showZones !== false;
    const textScale = Math.max(0.7, Math.min(Number(opts.textScale) || 1.25, 2.2));
    const lineBoost = Math.max(0.7, Math.min(Number(opts.lineBoost) || 1.05, 1.8));
    const total = sheets.length;

    // Set default @page size from first sheet so browser print picks exact A3/A4 automatically
    const first = sheets[0] || { paper: "A4", orientation: "landscape" };
    const firstM = getLayoutMetrics(first.paper, first.orientation);

    const svgPages = sheets.map((sheet, idx) => {
      const sheetNum = idx + 1;
      const paper = sheet.paper || "A4";
      const orientation = sheet.orientation || "landscape";
      const m = getLayoutMetrics(paper, orientation);
      const isA3 = paper === "A3";
      const pw = m.paperW, ph = m.paperH;

      // SVG Y goes DOWN (0 at top -> ph at bottom), CAD Y goes UP!
      const sy = (cadMmY) => ph - cadMmY;

      const ents = (sheet.entityIds || []).map((id) => entitiesById.get(id)).filter(Boolean);
      const scale = Math.max(Number(sheet.scale) || 1, 1e-6);
      let cx = 0, cy = 0;
      if (ents.length) {
        let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
        for (const e of ents) {
          if (e.bbox[0] < minx) minx = e.bbox[0];
          if (e.bbox[1] < miny) miny = e.bbox[1];
          if (e.bbox[2] > maxx) maxx = e.bbox[2];
          if (e.bbox[3] > maxy) maxy = e.bbox[3];
        }
        cx = (minx + maxx) * 0.5;
        cy = (miny + maxy) * 0.5;
      }

      const targetCx = m.drawX + m.drawW * 0.5 + (Number(sheet.offsetX) || 0);
      const targetCy = m.drawY + m.drawH * 0.5 + (Number(sheet.offsetY) || 0);
      const toSvg = (wx, wy) => [
        +(targetCx + (wx - cx) / scale).toFixed(2),
        +(ph - (targetCy + (wy - cy) / scale)).toFixed(2),
      ];

      // Chunk SVG paths to <=100 primitives per <path> so Windows GDI / Chrome Skia
      // NEVER hits path-complexity rasterization or drops lines on dense 1,500+ entity A3 sheets!
      const dimPaths = new Map();  // col -> string[]
      const dashPaths = new Map(); // col -> string[]
      const geomPaths = new Map(); // col -> string[]
      const textEls = [];

      function appendPath(map, col, d) {
        let list = map.get(col);
        if (!list) {
          list = [];
          map.set(col, list);
        }
        list.push(d);
      }

      function emitChunkedPaths(map, strokeWidth, dashAttr = "") {
        const CHUNK = 100;
        let out = "";
        for (const [col, segs] of map) {
          for (let i = 0; i < segs.length; i += CHUNK) {
            const d = segs.slice(i, i + CHUNK).join("");
            out += `<path d="${d}" stroke="${col}" stroke-width="${strokeWidth}"${dashAttr}/>`;
          }
        }
        return out;
      }

      for (const e of ents) {
        const role = e.role || "geometry";
        const col = mapPrintColor(e.color || "#000000", colorMode, role);
        const targetMap = e.dashed ? dashPaths : (role === "dim" ? dimPaths : geomPaths);

        if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
          const [x0, y0] = toSvg(e.pts[0][0], e.pts[0][1]);
          let d = `M${x0} ${y0}`;
          for (let k = 1; k < e.pts.length; k++) {
            const [xk, yk] = toSvg(e.pts[k][0], e.pts[k][1]);
            d += `L${xk} ${yk}`;
          }
          if (e.closed) d += "Z";
          appendPath(targetMap, col, d);
        } else if (e.type === "circle") {
          const mr = +(e.r / scale).toFixed(2);
          if (mr > 0.04) {
            const [xc, yc] = toSvg(e.x, e.y);
            const d = `M${(xc - mr).toFixed(2)} ${yc}a${mr} ${mr} 0 1 0 ${(mr * 2).toFixed(2)} 0a${mr} ${mr} 0 1 0 ${(-mr * 2).toFixed(2)} 0`;
            appendPath(targetMap, col, d);
          }
        } else if (e.type === "text") {
          const rawT = normalizeCadText(e.text || "");
          if (!rawT) continue;
          const [xt, yt] = toSvg(e.x, e.y);
          const hMm = (e.height / scale) * textScale;
          const minMm = role === "note"
            ? (isA3 ? 2.5 : 2.15) * Math.min(textScale, 1.35)
            : (isA3 ? 2.05 : 1.8) * Math.min(textScale, 1.3);
          const fontMm = Math.min(Math.max(hMm * 0.95, minMm), 8.5);
          const fw = (role === "note" || colorMode === "clarity") ? "700" : "500";
          const rotAttr = e.rotation ? ` transform="rotate(${(-e.rotation).toFixed(1)} ${xt} ${yt})"` : "";
          const lns = rawT.split("\n");
          lns.forEach((ln, li) => {
            const ly = +(yt + li * fontMm * 1.24).toFixed(2);
            // Avoid paint-order="stroke fill" (triggers low-DPI rasterization in Chrome/Windows print drivers!).
            // Instead emit a crisp vector white knockout rect + pure vector text.
            const estW = +(Math.max(ln.length * fontMm * 0.68, fontMm * 1.2) + 0.9).toFixed(2);
            const estH = +(fontMm * 1.12).toFixed(2);
            const rx = +(xt - 0.35).toFixed(2);
            const ry = +(ly - fontMm * 0.92).toFixed(2);
            textEls.push(
              `<g${rotAttr}><rect x="${rx}" y="${ry}" width="${estW}" height="${estH}" fill="#ffffff" stroke="none"/><text x="${xt}" y="${ly}" font-size="${fontMm.toFixed(2)}" font-weight="${fw}" fill="${col}" stroke="none">${escXml(ln)}</text></g>`
            );
          });
        }
      }

      // Solid ISO/KS CAD stroke widths in mm — thick enough so 300/600 DPI laser printers NEVER drop pixels!
      // Separate geometry (bold) vs dimensions (crisp thin) purely by line weight in mono mode!
      const swDim = (0.24 * lineBoost).toFixed(3);
      const swDash = (0.26 * lineBoost).toFixed(3);
      const swGeom = (0.48 * lineBoost).toFixed(3);
      const isMono = colorMode === "mono";
      const borderSubCol = isMono ? "#000000" : "#475569";

      let svgContent = `<defs><clipPath id="clip-${sheetNum}"><rect x="${m.innerX + 0.8}" y="${sy(m.innerY + m.innerH) + 0.8}" width="${m.innerW - 1.6}" height="${m.innerH - 1.6}"/></clipPath></defs>`;
      svgContent += `<rect x="0" y="0" width="${pw}" height="${ph}" fill="#ffffff"/>`;

      // Geometry + dim + text inside clip path (chunked pure vectors for crisp A3/A4 printing)
      svgContent += `<g clip-path="url(#clip-${sheetNum})" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision">`;
      svgContent += emitChunkedPaths(dimPaths, swDim);
      svgContent += emitChunkedPaths(dashPaths, swDash, ` stroke-dasharray="2.0 1.0"`);
      svgContent += emitChunkedPaths(geomPaths, swGeom);
      svgContent += textEls.join("");
      svgContent += `</g>`;

      // Borders & Zones (solid pure black >=0.24mm so laser printers never dither or drop lines)
      const ix = m.innerX, iyTop = sy(m.innerY + m.innerH), iw = m.innerW, ih = m.innerH;
      svgContent += `<rect x="${ix}" y="${iyTop}" width="${iw}" height="${ih}" fill="none" stroke="#000000" stroke-width="0.58"/>`;
      svgContent += `<rect x="${ix - 2.2}" y="${iyTop - 2.2}" width="${iw + 4.4}" height="${ih + 4.4}" fill="none" stroke="${borderSubCol}" stroke-width="0.24"/>`;

      if (showZones) {
        const cols = iw > 320 ? 6 : 4;
        const rows = ih > 250 ? 4 : 3;
        for (let c = 1; c < cols; c++) {
          const x = ix + (iw * c) / cols;
          svgContent += `<line x1="${x}" y1="${iyTop - 2.2}" x2="${x}" y2="${iyTop}" stroke="${borderSubCol}" stroke-width="0.22"/>`;
          svgContent += `<line x1="${x}" y1="${iyTop + ih}" x2="${x}" y2="${iyTop + ih + 2.2}" stroke="${borderSubCol}" stroke-width="0.22"/>`;
        }
        for (let c = 0; c < cols; c++) {
          const xc = ix + (iw * (c + 0.5)) / cols;
          svgContent += `<text x="${xc}" y="${iyTop - 0.6}" font-size="1.85" fill="${borderSubCol}" text-anchor="middle">${c + 1}</text>`;
        }
        for (let r = 1; r < rows; r++) {
          const y = iyTop + (ih * r) / rows;
          svgContent += `<line x1="${ix - 2.2}" y1="${y}" x2="${ix}" y2="${y}" stroke="${borderSubCol}" stroke-width="0.22"/>`;
          svgContent += `<line x1="${ix + iw}" y1="${y}" x2="${ix + iw + 2.2}" y2="${y}" stroke="${borderSubCol}" stroke-width="0.22"/>`;
        }
        for (let r = 0; r < rows; r++) {
          const yc = iyTop + (ih * (r + 0.5)) / rows + 0.6;
          svgContent += `<text x="${ix - 1.1}" y="${yc}" font-size="1.85" fill="${borderSubCol}" text-anchor="middle">${String.fromCharCode(65 + r)}</text>`;
        }
      }

      // Bottom-Left Notes Box + Bottom-Right 3-Row Sheet-Metal Title Block
      const tbYTop = sy(m.innerY + m.tbH);
      const th = m.tbH;
      const tw = m.tbW;
      const tx = ix + iw - tw;
      const nw = Math.max(tx - ix, 0);

      if (nw >= 35) {
        const hdrH = isA3 ? 6.0 : 5.2;
        svgContent += `<rect x="${ix}" y="${tbYTop}" width="${nw}" height="${th}" fill="#ffffff" stroke="#000000" stroke-width="0.48"/>`;
        svgContent += `<rect x="${ix}" y="${tbYTop}" width="${nw}" height="${hdrH}" fill="${isMono ? "#ffffff" : "#f1f5f9"}" stroke="#000000" stroke-width="0.32"/>`;
        svgContent += `<text x="${ix + 2.2}" y="${tbYTop + hdrH * 0.70}" font-size="${isA3 ? 2.6 : 2.25}" font-weight="700" fill="#000000">주석 / 가공 특기사항 (NOTES)</text>`;

        const rawNotes = (sheet.notes || "").trim();
        const noteLines = rawNotes
          ? rawNotes.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
          : ["• 일반공차: ±0.2mm / 절곡각도: ±1°", "• 가공 후 버(Burr) 및 날카로운 모서리 제거"];
        const nFs = noteLines.length <= 2
          ? (isA3 ? 3.5 : 2.9)
          : noteLines.length <= 4
            ? (isA3 ? 2.85 : 2.4)
            : (isA3 ? 2.2 : 1.9);
        const step = Math.min((th - hdrH - 2.4) / Math.max(noteLines.length, 1), nFs * 1.65);
        noteLines.slice(0, 7).forEach((ln, li) => {
          const ny = tbYTop + hdrH + 2.0 + li * step + nFs * 0.85;
          const isWarn = !isMono && /마스킹|용접/.test(ln);
          const isBold = /마스킹|용접|스탠드|버링|사발|사라/.test(ln);
          svgContent += `<text x="${ix + 2.4}" y="${ny.toFixed(2)}" font-size="${nFs}" font-weight="${isBold ? 700 : 500}" fill="${isWarn ? "#991b1b" : "#000000"}">${escXml(ln.slice(0, 62))}</text>`;
        });
      }

      // 3-Row Sheet-Metal Title Block (solid crisp borders >=0.28mm)
      svgContent += `<rect x="${tx}" y="${tbYTop}" width="${tw}" height="${th}" fill="#ffffff" stroke="#000000" stroke-width="0.50"/>`;
      const y1 = tbYTop + th * 0.38;
      const y2 = tbYTop + th * 0.69;
      const yBot = tbYTop + th;
      svgContent += `<line x1="${tx}" y1="${y1}" x2="${tx + tw}" y2="${y1}" stroke="#000000" stroke-width="0.34"/>`;
      svgContent += `<line x1="${tx}" y1="${y2}" x2="${tx + tw}" y2="${y2}" stroke="#000000" stroke-width="0.32"/>`;

      const t1 = tx + tw * 0.24, t2 = tx + tw * 0.74, t3 = tx + tw * 0.826, t4 = tx + tw * 0.913;
      const m1 = tx + tw * 0.24, m2 = tx + tw * 0.42, m3 = tx + tw * 0.64;
      const b1 = tx + tw * 0.30, b2 = tx + tw * 0.50, b3 = tx + tw * 0.66, b4 = tx + tw * 0.88;
      [t1, t2].forEach((x) => { svgContent += `<line x1="${x}" y1="${tbYTop}" x2="${x}" y2="${y1}" stroke="#000000" stroke-width="0.30"/>`; });
      [t3, t4].forEach((x) => { svgContent += `<line x1="${x}" y1="${tbYTop}" x2="${x}" y2="${y1}" stroke="#000000" stroke-width="0.24"/>`; });
      [m1, m2, m3].forEach((x) => { svgContent += `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="#000000" stroke-width="0.30"/>`; });
      [b1, b2, b3, b4].forEach((x) => { svgContent += `<line x1="${x}" y1="${y2}" x2="${x}" y2="${yBot}" stroke="#000000" stroke-width="0.30"/>`; });

      const lblFs = isA3 ? 1.85 : 1.6;
      const valFs = isA3 ? 3.05 : 2.6;
      const ttlFs = isA3 ? 3.65 : 3.15;
      const lblCol = isMono ? "#000000" : "#475569";

      function cell(x0, yTopC, x1, yBotC, label, val, fs = valFs, bold = false, col = "#000000") {
        const cxC = ((x0 + x1) * 0.5).toFixed(2);
        const ly = (yTopC + lblFs + 0.6).toFixed(2);
        const vy = (yTopC + (yBotC - yTopC) * 0.72).toFixed(2);
        const useCol = isMono ? "#000000" : col;
        return (
          `<text x="${(x0 + 1.1).toFixed(2)}" y="${ly}" font-size="${lblFs}" fill="${lblCol}">${escXml(label)}</text>` +
          `<text x="${cxC}" y="${vy}" font-size="${fs}" font-weight="${bold ? 700 : 500}" fill="${useCol}" text-anchor="middle">${escXml(val || "-")}</text>`
        );
      }

      const orientKr = orientation === "landscape" ? "가로" : "세로";
      svgContent += cell(tx, tbYTop, t1, y1, "프로젝트", (sheet.project || "프로젝트").slice(0, 16), valFs - 0.15, true);
      svgContent += cell(t1, tbYTop, t2, y1, "도면명 / 품명 (TITLE)", (sheet.title || `도면 ${sheetNum}`).slice(0, 34), ttlFs, true);
      svgContent += cell(t2, tbYTop, t3, y1, "작성", sheet.author || "-", valFs - 0.35);
      svgContent += cell(t3, tbYTop, t4, y1, "검토", sheet.checker || "-", valFs - 0.35);
      svgContent += cell(t4, tbYTop, tx + tw, y1, "승인", sheet.approver || "-", valFs - 0.35);

      svgContent += cell(tx, y1, m1, y2, "재질 (MAT.)", sheet.material || "-", valFs, true, "#1d4ed8");
      svgContent += cell(m1, y1, m2, y2, "두께 (T)", sheet.thickness || "-", valFs, true, "#1d4ed8");
      svgContent += cell(m2, y1, m3, y2, "수량 (QTY)", sheet.quantity || "-", valFs - 0.1, true);
      svgContent += cell(m3, y1, tx + tw, y2, "표면처리 / 도장 (FINISH)", (sheet.finish || "-").slice(0, 18), valFs - 0.1, true, sheet.finish ? "#991b1b" : "#000000");

      svgContent += cell(tx, y2, b1, yBot, "도면번호 / 품번", (sheet.drawingNo || `DWG-00${sheetNum}`).slice(0, 22), valFs - 0.15, true);
      svgContent += cell(b1, y2, b2, yBot, "축척", sheet.scaleLabel || "NS", valFs - 0.2);
      svgContent += cell(b2, y2, b3, yBot, "용지", `${paper} ${orientKr}`, valFs - 0.2);
      svgContent += cell(b3, y2, b4, yBot, "출력날짜", sheet.printDate || new Date().toISOString().slice(0, 10), valFs - 0.15);
      svgContent += cell(b4, y2, tx + tw, yBot, "시트", `${sheetNum}/${total}`, valFs - 0.15, true);

      const pageClass = `page-${paper.toLowerCase()}-${orientation}`;
      return `<div class="sheet-page ${pageClass}" style="--pw:${pw}mm;--ph:${ph}mm;"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${pw} ${ph}" preserveAspectRatio="xMidYMid meet">${svgContent}</svg></div>`;
    });

    // Use standard ISO paper keywords (A3/A4 + landscape/portrait) so Windows A3 printer drivers
    // match the exact A3 paper tray instead of falling back to custom/shrunk bitmap scaling!
    const defaultPageSize = `${first.paper || "A4"} ${first.orientation || "landscape"}`;

    return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<title>도곽 프로 벡터 도면 출력</title>
<style>
  @page { size: ${defaultPageSize}; margin: 0; }
  @page a4-landscape { size: A4 landscape; margin: 0; }
  @page a4-portrait  { size: A4 portrait;  margin: 0; }
  @page a3-landscape { size: A3 landscape; margin: 0; }
  @page a3-portrait  { size: A3 portrait;  margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body {
    font-family: "Malgun Gothic", "맑은 고딕", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif;
  }
  .page-a4-landscape { page: a4-landscape; }
  .page-a4-portrait  { page: a4-portrait; }
  .page-a3-landscape { page: a3-landscape; }
  .page-a3-portrait  { page: a3-portrait; }
  @media screen {
    body {
      background: #334155;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 18px;
      padding: 18px;
    }
    .sheet-page {
      background: #ffffff;
      box-shadow: 0 10px 30px rgba(0,0,0,0.45);
      width: var(--pw);
      max-width: 100%;
    }
    .sheet-page svg {
      display: block;
      width: 100%;
      height: auto;
      font-family: "Malgun Gothic", "맑은 고딕", "Noto Sans KR", sans-serif;
    }
  }
  @media print {
    html, body {
      background: #ffffff;
      margin: 0;
      padding: 0;
    }
    .sheet-page {
      width: 100vw;
      height: 100vh;
      margin: 0;
      padding: 0;
      background: #ffffff;
      page-break-after: always;
      break-after: page;
      overflow: hidden;
    }
    .sheet-page:last-child { page-break-after: auto; break-after: auto; }
    .sheet-page svg {
      display: block;
      width: 100%;
      height: 100%;
      font-family: "Malgun Gothic", "맑은 고딕", "Noto Sans KR", sans-serif;
    }
  }
</style>
</head>
<body>${svgPages.join("\n")}</body>
</html>`;
  }

  // =========================================================================
  // 5B. Real Pure-Vector PDF Generator via jsPDF (Exact ISO A3/A4 MediaBox!)
  //     - All CAD lines, circles, arcs, borders, title-block grids = 100% PDF vectors
  //     - Pure ASCII/Latin-1 dimensions (1420, Ø13, 60°) = 100% PDF vector text
  //     - Korean notes & title-block Korean labels = crisp 305-DPI native Malgun Gothic stamps
  // =========================================================================
  function parseRgb(col) {
    if (!col) return [0, 0, 0];
    if (col.startsWith("#")) {
      const h = col.slice(1);
      if (h.length === 6) {
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
      }
    }
    const m = col.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
    return [0, 0, 0];
  }

  const LATIN1_ONLY_RE = /^[\x20-\x7E\xB0\xB1\xD8\xD7]+$/; // ASCII + ° ± Ø ×

  function clipSegmentToRect(x1, y1, x2, y2, xmin, ymin, xmax, ymax) {
    // Liang-Barsky exact 2D line clipping -> avoids PDF clip() paths that trigger GDI rasterization on A3!
    const dx = x2 - x1;
    const dy = y2 - y1;
    let t0 = 0.0;
    let t1 = 1.0;
    const p = [-dx, dx, -dy, dy];
    const q = [x1 - xmin, xmax - x1, y1 - ymin, ymax - y1];
    for (let i = 0; i < 4; i++) {
      if (Math.abs(p[i]) < 1e-9) {
        if (q[i] < 0) return null;
      } else {
        const t = q[i] / p[i];
        if (p[i] < 0) {
          if (t > t1) return null;
          if (t > t0) t0 = t;
        } else {
          if (t < t0) return null;
          if (t < t1) t1 = t;
        }
      }
    }
    return [x1 + t0 * dx, y1 + t0 * dy, x1 + t1 * dx, y1 + t1 * dy];
  }

  function createKoreanTextStamper() {
    const canCanvas = typeof document !== "undefined" && typeof document.createElement === "function";
    const stampCanvas = canCanvas ? document.createElement("canvas") : null;
    const sctx = stampCanvas ? stampCanvas.getContext("2d") : null;
    const DPI_PX_PER_MM = 16; // ~406 DPI crisp opaque RGB JPEG (ZERO alpha / ZERO /SMask!)

    return function drawTextPdf(doc, text, xMm, yMm, fontMm, opts = {}) {
      const str = String(text || "");
      if (!str.trim()) return;
      const color = opts.color || "#000000";
      const bgFill = opts.bgColor || "#ffffff";
      const bold = !!opts.bold;
      const align = opts.align || "left";
      const baseline = opts.baseline || "bottom";
      const rotDeg = Number(opts.rotDeg) || 0;
      const knockout = !!opts.knockout;
      const maxWidthMm = opts.maxWidthMm || 0;
      const [r, g, b] = parseRgb(color);

      // Fast 100% pure PDF vector path for ASCII / Latin-1 numbers & symbols (°, ±, Ø)
      if (LATIN1_ONLY_RE.test(str) && !opts.forceKoreanFont) {
        let pt = fontMm * 2.83465;
        doc.setFont("helvetica", bold ? "bold" : "normal");
        doc.setFontSize(pt);
        let twMm = doc.getTextWidth(str);
        if (maxWidthMm > 0 && twMm > maxWidthMm) {
          pt = Math.max(4.5, pt * (maxWidthMm / twMm));
          doc.setFontSize(pt);
          twMm = doc.getTextWidth(str);
        }
        const hMm = pt / 2.83465;
        let yBase = yMm;
        if (baseline === "middle") yBase = yMm + hMm * 0.34;
        else if (baseline === "top") yBase = yMm + hMm * 0.85;

        if (knockout && Math.abs(rotDeg) < 0.5) {
          const rx = align === "center" ? xMm - twMm * 0.5 - 0.35 : xMm - 0.35;
          doc.setFillColor(255, 255, 255);
          doc.rect(rx, yBase - hMm * 0.92, twMm + 0.7, hMm * 1.12, "F");
        }
        doc.setTextColor(r, g, b);
        doc.text(str, xMm, yBase, { align, angle: rotDeg || undefined });
        return;
      }

      // Korean / Unicode text -> 406-DPI 100% OPAQUE RGB JPEG (NO alpha / NO /SMask transparency!)
      // Eliminates Chrome PDFium / Windows GDI A3 transparency-flattening fallback completely!
      if (!sctx) {
        doc.setFont("helvetica", bold ? "bold" : "normal");
        doc.setFontSize(Math.max(5, fontMm * 2.6));
        doc.setTextColor(r, g, b);
        doc.text(str.replace(/[^\x20-\x7E]/g, "?"), xMm, yMm, { align });
        return;
      }

      const fontStack = '"Malgun Gothic", "맑은 고딕", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
      let fsMm = fontMm;
      let fsPx = Math.max(14, Math.round(fsMm * DPI_PX_PER_MM));
      sctx.font = `${bold ? "700 " : "500 "}${fsPx}px ${fontStack}`;
      let textWpx = sctx.measureText(str).width;
      let textWmm = textWpx / DPI_PX_PER_MM;

      if (maxWidthMm > 0 && textWmm > maxWidthMm) {
        const ratio = maxWidthMm / textWmm;
        fsMm = Math.max(1.4, fsMm * ratio);
        fsPx = Math.max(12, Math.round(fsMm * DPI_PX_PER_MM));
        sctx.font = `${bold ? "700 " : "500 "}${fsPx}px ${fontStack}`;
        textWpx = sctx.measureText(str).width;
        textWmm = textWpx / DPI_PX_PER_MM;
      }

      const padPx = Math.max(4, Math.round(fsPx * 0.14));
      const cw = Math.max(8, Math.ceil(textWpx + padPx * 2));
      const ch = Math.max(8, Math.ceil(fsPx * 1.28 + padPx * 2));
      stampCanvas.width = cw;
      stampCanvas.height = ch;

      // Always paint 100% opaque solid background so JPEG has ZERO transparency mask!
      sctx.fillStyle = bgFill;
      sctx.fillRect(0, 0, cw, ch);
      sctx.font = `${bold ? "700 " : "500 "}${fsPx}px ${fontStack}`;
      sctx.fillStyle = color;
      sctx.textAlign = "left";
      sctx.textBaseline = "middle";
      sctx.fillText(str, padPx, ch * 0.52);

      const wMm = cw / DPI_PX_PER_MM;
      const hMm = ch / DPI_PX_PER_MM;
      let dx = align === "center" ? xMm - wMm * 0.5 : xMm - padPx / DPI_PX_PER_MM;
      let dy = yMm;
      if (baseline === "bottom") dy = yMm - hMm * 0.85;
      else if (baseline === "middle") dy = yMm - hMm * 0.5;
      else if (baseline === "top") dy = yMm;

      const dataUrl = stampCanvas.toDataURL("image/jpeg", 0.98);
      doc.addImage(dataUrl, "JPEG", dx, dy, wMm, hMm, undefined, "NONE", rotDeg || 0);
    };
  }

  function renderSheetsToVectorPdfBlob(entitiesById, sheets, opts = {}) {
    const jsPDFCtor = (typeof window !== "undefined" && window.jspdf && window.jspdf.jsPDF)
      || (opts.jsPDF);
    if (!jsPDFCtor) {
      throw new Error("PDF 엔진(jsPDF)이 로드되지 않았습니다.");
    }

    const colorMode = opts.colorMode || "clarity";
    const showZones = opts.showZones !== false;
    const textScale = Math.max(0.7, Math.min(Number(opts.textScale) || 1.25, 2.2));
    const lineBoost = Math.max(0.7, Math.min(Number(opts.lineBoost) || 1.05, 1.8));
    const total = sheets.length;
    const drawText = createKoreanTextStamper();

    let doc = null;

    sheets.forEach((sheet, idx) => {
      const sheetNum = idx + 1;
      const paper = (sheet.paper || "A4").toUpperCase();
      const orientation = sheet.orientation || "landscape";
      const m = getLayoutMetrics(paper, orientation);
      const isA3 = paper === "A3";
      const pw = m.paperW, ph = m.paperH;
      const sy = (cadMmY) => ph - cadMmY;

      if (!doc) {
        doc = new jsPDFCtor({
          orientation,
          unit: "mm",
          format: paper.toLowerCase(),
          compress: true,
        });
      } else {
        doc.addPage(paper.toLowerCase(), orientation);
      }

      // Crisp white sheet background
      doc.setFillColor(255, 255, 255);
      doc.rect(0, 0, pw, ph, "F");

      const ents = (sheet.entityIds || []).map((id) => entitiesById.get(id)).filter(Boolean);
      const scale = Math.max(Number(sheet.scale) || 1, 1e-6);
      let cx = 0, cy = 0;
      if (ents.length) {
        let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
        for (const e of ents) {
          if (e.bbox[0] < minx) minx = e.bbox[0];
          if (e.bbox[1] < miny) miny = e.bbox[1];
          if (e.bbox[2] > maxx) maxx = e.bbox[2];
          if (e.bbox[3] > maxy) maxy = e.bbox[3];
        }
        cx = (minx + maxx) * 0.5;
        cy = (miny + maxy) * 0.5;
      }

      const targetCx = m.drawX + m.drawW * 0.5 + (Number(sheet.offsetX) || 0);
      const targetCy = m.drawY + m.drawH * 0.5 + (Number(sheet.offsetY) || 0);
      const toPdf = (wx, wy) => [
        targetCx + (wx - cx) / scale,
        ph - (targetCy + (wy - cy) / scale),
      ];

      // Mathematical inner-border bounds (no PDF clip() operator needed -> 100% pure GDI vector path!)
      const ix = m.innerX, iyTop = sy(m.innerY + m.innerH), iw = m.innerW, ih = m.innerH;
      const cMinX = ix + 0.8, cMinY = iyTop + 0.8, cMaxX = ix + iw - 0.8, cMaxY = iyTop + ih - 0.8;

      const dimItems = [];
      const dashItems = [];
      const geomItems = [];
      const textItems = [];

      for (const e of ents) {
        if (e.type === "text") {
          textItems.push(e);
        } else if (e.dashed) {
          dashItems.push(e);
        } else if ((e.role || "geometry") === "dim") {
          dimItems.push(e);
        } else {
          geomItems.push(e);
        }
      }

      const drawVectorGroup = (items, lwMm, dashed) => {
        if (!items.length) return;
        doc.setLineWidth(lwMm);
        doc.setLineCap("round");
        doc.setLineJoin("round");
        if (doc.setLineDashPattern) {
          doc.setLineDashPattern(dashed ? [1.8, 0.9] : [], 0);
        }
        let lastCol = null;

        for (let i = 0; i < items.length; i++) {
          const e = items[i];
          const col = mapPrintColor(e.color || "#000000", colorMode, e.role || "geometry");
          if (col !== lastCol) {
            const [r, g, b] = parseRgb(col);
            doc.setDrawColor(r, g, b);
            doc.setFillColor(r, g, b);
            lastCol = col;
          }

          if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
            const pts = e.pts;
            let [px, py] = toPdf(pts[0][0], pts[0][1]);
            for (let k = 1; k < pts.length; k++) {
              const [nx, ny] = toPdf(pts[k][0], pts[k][1]);
              const clipped = clipSegmentToRect(px, py, nx, ny, cMinX, cMinY, cMaxX, cMaxY);
              if (clipped) {
                doc.line(clipped[0], clipped[1], clipped[2], clipped[3]);
              }
              px = nx;
              py = ny;
            }
          } else if (e.type === "circle") {
            const mr = e.r / scale;
            if (mr > 0.04) {
              const [xc, yc] = toPdf(e.x, e.y);
              if (xc + mr >= cMinX && xc - mr <= cMaxX && yc + mr >= cMinY && yc - mr <= cMaxY) {
                doc.circle(xc, yc, mr, "S");
              }
            }
          }
        }
        if (dashed && doc.setLineDashPattern) doc.setLineDashPattern([], 0);
      };

      // Pure vector CAD strokes (exact ISO/KS line weights!)
      drawVectorGroup(dimItems, 0.22 * lineBoost, false);
      drawVectorGroup(dashItems, 0.24 * lineBoost, true);
      drawVectorGroup(geomItems, 0.44 * lineBoost, false);

      // Texts (vector ASCII/Latin-1 + 406-DPI opaque JPEG Korean stamps)
      for (const e of textItems) {
        const rawT = normalizeCadText(e.text || "");
        if (!rawT) continue;
        const role = e.role || "note";
        const col = mapPrintColor(e.color || "#000000", colorMode, role);
        const [xt, yt] = toPdf(e.x, e.y);
        if (xt < cMinX - 5 || xt > cMaxX + 5 || yt < cMinY - 5 || yt > cMaxY + 5) continue;
        const hMm = (e.height / scale) * textScale;
        const minMm = role === "note"
          ? (isA3 ? 2.5 : 2.15) * Math.min(textScale, 1.35)
          : (isA3 ? 2.05 : 1.8) * Math.min(textScale, 1.3);
        const fontMm = Math.min(Math.max(hMm * 0.95, minMm), 8.5);
        const isBold = role === "note" || colorMode === "clarity";
        const lns = rawT.split("\n");
        lns.forEach((ln, li) => {
          drawText(doc, ln, xt, yt + li * fontMm * 1.24, fontMm, {
            color: col,
            bold: isBold,
            align: "left",
            baseline: "bottom",
            rotDeg: e.rotation || 0,
            knockout: true,
          });
        });
      }

      // Sheet Borders & Zones (100% pure PDF vectors)
      const isMono = colorMode === "mono";
      const [br, bg, bb] = isMono ? [0, 0, 0] : [71, 85, 105];
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.55);
      doc.rect(ix, iyTop, iw, ih, "S");

      doc.setDrawColor(br, bg, bb);
      doc.setLineWidth(0.22);
      doc.rect(ix - 2.2, iyTop - 2.2, iw + 4.4, ih + 4.4, "S");

      if (showZones) {
        const cols = iw > 320 ? 6 : 4;
        const rows = ih > 250 ? 4 : 3;
        doc.setLineWidth(0.2);
        for (let c = 1; c < cols; c++) {
          const x = ix + (iw * c) / cols;
          doc.line(x, iyTop - 2.2, x, iyTop);
          doc.line(x, iyTop + ih, x, iyTop + ih + 2.2);
        }
        for (let c = 0; c < cols; c++) {
          drawText(doc, String(c + 1), ix + (iw * (c + 0.5)) / cols, iyTop - 1.1, 1.75, {
            color: isMono ? "#000000" : "#475569", align: "center", baseline: "middle",
          });
        }
        for (let r = 1; r < rows; r++) {
          const y = iyTop + (ih * r) / rows;
          doc.line(ix - 2.2, y, ix, y);
          doc.line(ix + iw, y, ix + iw + 2.2, y);
        }
        for (let r = 0; r < rows; r++) {
          drawText(doc, String.fromCharCode(65 + r), ix - 1.1, iyTop + (ih * (r + 0.5)) / rows, 1.75, {
            color: isMono ? "#000000" : "#475569", align: "center", baseline: "middle",
          });
        }
      }

      // Bottom-Left Notes Box (주석 / 가공 특기사항)
      const tbYTop = sy(m.innerY + m.tbH);
      const th = m.tbH;
      const tw = m.tbW;
      const tx = ix + iw - tw;
      const nw = Math.max(tx - ix, 0);

      if (nw >= 35) {
        const hdrH = isA3 ? 6.0 : 5.2;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.48);
        doc.rect(ix, tbYTop, nw, th, "FD");

        if (isMono) doc.setFillColor(255, 255, 255);
        else doc.setFillColor(241, 245, 249);
        doc.setLineWidth(0.30);
        doc.rect(ix, tbYTop, nw, hdrH, "FD");

        drawText(doc, "주석 / 가공 특기사항 (NOTES)", ix + 2.2, tbYTop + hdrH * 0.5, isA3 ? 2.5 : 2.15, {
          color: "#000000", bgColor: isMono ? "#ffffff" : "#f1f5f9", bold: true, align: "left", baseline: "middle", maxWidthMm: nw - 4.4,
        });

        const rawNotes = (sheet.notes || "").trim();
        const noteLines = rawNotes
          ? rawNotes.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
          : ["• 일반공차: ±0.2mm / 절곡각도: ±1°", "• 가공 후 버(Burr) 및 날카로운 모서리 제거"];
        const nFs = noteLines.length <= 2
          ? (isA3 ? 3.3 : 2.75)
          : noteLines.length <= 4
            ? (isA3 ? 2.7 : 2.25)
            : (isA3 ? 2.1 : 1.8);
        const step = Math.min((th - hdrH - 2.4) / Math.max(noteLines.length, 1), nFs * 1.6);
        noteLines.slice(0, 7).forEach((ln, li) => {
          const ny = tbYTop + hdrH + 1.8 + li * step;
          const isWarn = !isMono && /마스킹|용접/.test(ln);
          const isBold = /마스킹|용접|스탠드|버링|사발|사라/.test(ln);
          drawText(doc, ln.slice(0, 64), ix + 2.4, ny, nFs, {
            color: isWarn ? "#991b1b" : "#000000",
            bold: isBold,
            align: "left",
            baseline: "top",
            maxWidthMm: nw - 4.8,
          });
        });
      }

      // Bottom-Right 3-Row Sheet-Metal Title Block (100% pure PDF vector grid)
      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.50);
      doc.rect(tx, tbYTop, tw, th, "FD");

      const y1 = tbYTop + th * 0.38;
      const y2 = tbYTop + th * 0.69;
      const yBot = tbYTop + th;
      doc.setLineWidth(0.32);
      doc.line(tx, y1, tx + tw, y1);
      doc.line(tx, y2, tx + tw, y2);

      const t1 = tx + tw * 0.24, t2 = tx + tw * 0.74, t3 = tx + tw * 0.826, t4 = tx + tw * 0.913;
      const m1 = tx + tw * 0.24, m2 = tx + tw * 0.42, m3 = tx + tw * 0.64;
      const b1 = tx + tw * 0.30, b2 = tx + tw * 0.50, b3 = tx + tw * 0.66, b4 = tx + tw * 0.88;

      doc.setLineWidth(0.28);
      [t1, t2].forEach((x) => doc.line(x, tbYTop, x, y1));
      [m1, m2, m3].forEach((x) => doc.line(x, y1, x, y2));
      [b1, b2, b3, b4].forEach((x) => doc.line(x, y2, x, yBot));
      doc.setLineWidth(0.20);
      [t3, t4].forEach((x) => doc.line(x, tbYTop, x, y1));

      const lblFs = isA3 ? 1.75 : 1.5;
      const valFs = isA3 ? 2.9 : 2.45;
      const ttlFs = isA3 ? 3.45 : 2.95;
      const lblCol = isMono ? "#000000" : "#475569";

      const cell = (x0, yTopC, x1, yBotC, label, val, fs = valFs, bold = false, col = "#000000") => {
        const cw = x1 - x0;
        const ch = yBotC - yTopC;
        drawText(doc, label, x0 + 1.1, yTopC + 1.0, lblFs, {
          color: lblCol, align: "left", baseline: "top", maxWidthMm: cw - 2.2,
        });
        drawText(doc, String(val || "-"), (x0 + x1) * 0.5, yTopC + ch * 0.68, fs, {
          color: isMono ? "#000000" : col, bold, align: "center", baseline: "middle", maxWidthMm: cw - 2.2,
        });
      };

      const orientKr = orientation === "landscape" ? "가로" : "세로";
      cell(tx, tbYTop, t1, y1, "프로젝트", (sheet.project || "프로젝트").slice(0, 18), valFs - 0.15, true);
      cell(t1, tbYTop, t2, y1, "도면명 / 품명 (TITLE)", (sheet.title || `도면 ${sheetNum}`).slice(0, 36), ttlFs, true);
      cell(t2, tbYTop, t3, y1, "작성", sheet.author || "-", valFs - 0.35);
      cell(t3, tbYTop, t4, y1, "검토", sheet.checker || "-", valFs - 0.35);
      cell(t4, tbYTop, tx + tw, y1, "승인", sheet.approver || "-", valFs - 0.35);

      cell(tx, y1, m1, y2, "재질 (MAT.)", sheet.material || "-", valFs, true, "#1d4ed8");
      cell(m1, y1, m2, y2, "두께 (T)", sheet.thickness || "-", valFs, true, "#1d4ed8");
      cell(m2, y1, m3, y2, "수량 (QTY)", sheet.quantity || "-", valFs - 0.1, true);
      cell(m3, y1, tx + tw, y2, "표면처리 / 도장 (FINISH)", (sheet.finish || "-").slice(0, 20), valFs - 0.1, true, sheet.finish ? "#991b1b" : "#000000");

      cell(tx, y2, b1, yBot, "도면번호 / 품번", (sheet.drawingNo || `DWG-00${sheetNum}`).slice(0, 24), valFs - 0.15, true);
      cell(b1, y2, b2, yBot, "축척", sheet.scaleLabel || "NS", valFs - 0.2);
      cell(b2, y2, b3, yBot, "용지", `${paper} ${orientKr}`, valFs - 0.2);
      cell(b3, y2, b4, yBot, "출력날짜", sheet.printDate || new Date().toISOString().slice(0, 10), valFs - 0.15);
      cell(b4, y2, tx + tw, yBot, "시트", `${sheetNum}/${total}`, valFs - 0.15, true);
    });

    return doc.output("blob");
  }

  // =========================================================================
  // 5C. Native 300-DPI Full-Sheet Canvas Renderer (A4: 3508x2480, A3: 4961x3508)
  //     - True native 300 DPI on BOTH A4 and A3 (NEVER A4 enlarged 140%!)
  //     - Exports lossless 300-DPI PNG (for Windows Photo Viewer / Hangul / Excel)
  //     - Exports single-image A3-compatible Portrait-normalized PDF (bypasses all GDI vector/A3 bugs!)
  // =========================================================================
  function renderSheetToHighResCanvas(entitiesById, sheet, sheetIndex, totalSheets, opts = {}) {
    const colorMode = opts.colorMode || "clarity";
    const showZones = opts.showZones !== false;
    const textScale = Math.max(0.7, Math.min(Number(opts.textScale) || 1.25, 2.2));
    const lineBoost = Math.max(0.7, Math.min(Number(opts.lineBoost) || 1.05, 1.8));
    const dpi = Number(opts.dpi) || 300;
    const pxPerMm = dpi / 25.4; // 300 DPI = 11.811 px/mm

    const paper = (sheet.paper || "A4").toUpperCase();
    const orientation = sheet.orientation || "landscape";
    const m = getLayoutMetrics(paper, orientation);
    const isA3 = paper === "A3";
    const pw = m.paperW, ph = m.paperH;

    const c = document.createElement("canvas");
    c.width = Math.round(pw * pxPerMm);
    c.height = Math.round(ph * pxPerMm);
    const g = c.getContext("2d");

    // Solid white background
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, c.width, c.height);

    const mmX = (x) => x * pxPerMm;
    const mmY = (cadMmY) => (ph - cadMmY) * pxPerMm;
    const mmS = (v) => v * pxPerMm;

    const ents = (sheet.entityIds || []).map((id) => entitiesById.get(id)).filter(Boolean);
    const scale = Math.max(Number(sheet.scale) || 1, 1e-6);
    let cx = 0, cy = 0;
    if (ents.length) {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const e of ents) {
        if (e.bbox[0] < minx) minx = e.bbox[0];
        if (e.bbox[1] < miny) miny = e.bbox[1];
        if (e.bbox[2] > maxx) maxx = e.bbox[2];
        if (e.bbox[3] > maxy) maxy = e.bbox[3];
      }
      cx = (minx + maxx) * 0.5;
      cy = (miny + maxy) * 0.5;
    }

    const targetCx = m.drawX + m.drawW * 0.5 + (Number(sheet.offsetX) || 0);
    const targetCy = m.drawY + m.drawH * 0.5 + (Number(sheet.offsetY) || 0);
    const toPx = (wx, wy) => [
      (targetCx + (wx - cx) / scale) * pxPerMm,
      (ph - (targetCy + (wy - cy) / scale)) * pxPerMm,
    ];

    const fontStack = '"Malgun Gothic", "맑은 고딕", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    const ix = m.innerX, iyTop = ph - (m.innerY + m.innerH), iw = m.innerW, ih = m.innerH;

    // Clip drawing inside inner border
    g.save();
    g.beginPath();
    g.rect(mmX(ix + 0.8), mmS(iyTop + 0.8), mmS(iw - 1.6), mmS(ih - 1.6));
    g.clip();

    const dimItems = [], dashItems = [], geomItems = [], textItems = [];
    for (const e of ents) {
      if (e.type === "text") textItems.push(e);
      else if (e.dashed) dashItems.push(e);
      else if ((e.role || "geometry") === "dim") dimItems.push(e);
      else geomItems.push(e);
    }

    const strokeGroup = (items, lwMm, dashed) => {
      if (!items.length) return;
      g.save();
      g.lineWidth = mmS(lwMm);
      g.lineCap = "round";
      g.lineJoin = "round";
      if (dashed) g.setLineDash([mmS(1.8), mmS(0.9)]);

      // Batch by color
      const byCol = new Map();
      for (const e of items) {
        const col = mapPrintColor(e.color || "#000000", colorMode, e.role || "geometry");
        let arr = byCol.get(col);
        if (!arr) { arr = []; byCol.set(col, arr); }
        arr.push(e);
      }
      for (const [col, list] of byCol) {
        g.strokeStyle = col;
        g.beginPath();
        for (const e of list) {
          if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
            const [x0, y0] = toPx(e.pts[0][0], e.pts[0][1]);
            g.moveTo(x0, y0);
            for (let k = 1; k < e.pts.length; k++) {
              const [xk, yk] = toPx(e.pts[k][0], e.pts[k][1]);
              g.lineTo(xk, yk);
            }
            if (e.closed) g.closePath();
          } else if (e.type === "circle") {
            const mrPx = (e.r / scale) * pxPerMm;
            if (mrPx > 0.4) {
              const [xc, yc] = toPx(e.x, e.y);
              g.moveTo(xc + mrPx, yc);
              g.arc(xc, yc, mrPx, 0, Math.PI * 2);
            }
          }
        }
        g.stroke();
      }
      g.restore();
    };

    // Exact same physical mm line widths on BOTH A4 and A3!
    strokeGroup(dimItems, 0.22 * lineBoost, false);
    strokeGroup(dashItems, 0.24 * lineBoost, true);
    strokeGroup(geomItems, 0.44 * lineBoost, false);

    // Draw all CAD texts with crisp white knockout halo
    for (const e of textItems) {
      const rawT = normalizeCadText(e.text || "");
      if (!rawT) continue;
      const role = e.role || "note";
      const col = mapPrintColor(e.color || "#000000", colorMode, role);
      const [xt, yt] = toPx(e.x, e.y);
      const hMm = (e.height / scale) * textScale;
      const minMm = role === "note"
        ? (isA3 ? 2.5 : 2.15) * Math.min(textScale, 1.35)
        : (isA3 ? 2.05 : 1.8) * Math.min(textScale, 1.3);
      const fontMm = Math.min(Math.max(hMm * 0.95, minMm), 8.5);
      const fsPx = fontMm * pxPerMm;
      const fw = (role === "note" || colorMode === "clarity") ? "700" : "500";

      g.save();
      g.translate(xt, yt);
      if (e.rotation) g.rotate((-e.rotation * Math.PI) / 180);
      g.font = `${fw} ${fsPx}px ${fontStack}`;
      g.textAlign = "left";
      g.textBaseline = "bottom";
      const lns = rawT.split("\n");
      lns.forEach((ln, li) => {
        const ly = li * fsPx * 1.24;
        const tw = g.measureText(ln).width;
        const pad = fsPx * 0.14;
        g.fillStyle = "#ffffff";
        g.fillRect(-pad, ly - fsPx * 0.96, tw + pad * 2, fsPx * 1.12);
        g.fillStyle = col;
        g.fillText(ln, 0, ly);
      });
      g.restore();
    }

    g.restore(); // end clip

    // Borders & Zones
    const isMono = colorMode === "mono";
    const subCol = isMono ? "#000000" : "#475569";
    g.strokeStyle = "#000000";
    g.lineWidth = mmS(0.55);
    g.strokeRect(mmX(ix), mmS(iyTop), mmS(iw), mmS(ih));

    g.strokeStyle = subCol;
    g.lineWidth = mmS(0.22);
    g.strokeRect(mmX(ix - 2.2), mmS(iyTop - 2.2), mmS(iw + 4.4), mmS(ih + 4.4));

    if (showZones) {
      const cols = iw > 320 ? 6 : 4;
      const rows = ih > 250 ? 4 : 3;
      g.font = `500 ${mmS(1.75)}px ${fontStack}`;
      g.fillStyle = subCol;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.beginPath();
      for (let c1 = 1; c1 < cols; c1++) {
        const x = mmX(ix + (iw * c1) / cols);
        g.moveTo(x, mmS(iyTop - 2.2)); g.lineTo(x, mmS(iyTop));
        g.moveTo(x, mmS(iyTop + ih)); g.lineTo(x, mmS(iyTop + ih + 2.2));
      }
      for (let r1 = 1; r1 < rows; r1++) {
        const y = mmS(iyTop + (ih * r1) / rows);
        g.moveTo(mmX(ix - 2.2), y); g.lineTo(mmX(ix), y);
        g.moveTo(mmX(ix + iw), y); g.lineTo(mmX(ix + iw + 2.2), y);
      }
      g.stroke();
      for (let c1 = 0; c1 < cols; c1++) {
        g.fillText(String(c1 + 1), mmX(ix + (iw * (c1 + 0.5)) / cols), mmS(iyTop - 1.1));
      }
      for (let r1 = 0; r1 < rows; r1++) {
        g.fillText(String.fromCharCode(65 + r1), mmX(ix - 1.1), mmS(iyTop + (ih * (r1 + 0.5)) / rows));
      }
    }

    // Bottom-Left Notes Box + Bottom-Right 3-Row Sheet-Metal Title Block
    const tbYTop = ph - (m.innerY + m.tbH);
    const th = m.tbH, tw = m.tbW, tx = ix + iw - tw, nw = Math.max(tx - ix, 0);

    const drawFitText = (txt, xPx, yPx, maxWpx, fsPx, weight, col, align, baseline) => {
      let fs = fsPx;
      g.font = `${weight} ${fs}px ${fontStack}`;
      const w = g.measureText(txt).width;
      if (maxWpx > 0 && w > maxWpx) {
        fs = Math.max(mmS(1.4), fs * (maxWpx / w));
        g.font = `${weight} ${fs}px ${fontStack}`;
      }
      g.fillStyle = col;
      g.textAlign = align;
      g.textBaseline = baseline;
      g.fillText(txt, xPx, yPx);
    };

    if (nw >= 35) {
      const hdrH = isA3 ? 6.0 : 5.2;
      g.fillStyle = "#ffffff";
      g.fillRect(mmX(ix), mmS(tbYTop), mmS(nw), mmS(th));
      g.fillStyle = isMono ? "#ffffff" : "#f1f5f9";
      g.fillRect(mmX(ix), mmS(tbYTop), mmS(nw), mmS(hdrH));

      g.strokeStyle = "#000000";
      g.lineWidth = mmS(0.48);
      g.strokeRect(mmX(ix), mmS(tbYTop), mmS(nw), mmS(th));
      g.lineWidth = mmS(0.30);
      g.strokeRect(mmX(ix), mmS(tbYTop), mmS(nw), mmS(hdrH));

      drawFitText("주석 / 가공 특기사항 (NOTES)", mmX(ix + 2.2), mmS(tbYTop + hdrH * 0.52), mmS(nw - 4.4), mmS(isA3 ? 2.5 : 2.15), "700", "#000000", "left", "middle");

      const rawNotes = (sheet.notes || "").trim();
      const noteLines = rawNotes
        ? rawNotes.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
        : ["• 일반공차: ±0.2mm / 절곡각도: ±1°", "• 가공 후 버(Burr) 및 날카로운 모서리 제거"];
      const nFs = noteLines.length <= 2 ? (isA3 ? 3.3 : 2.75) : noteLines.length <= 4 ? (isA3 ? 2.7 : 2.25) : (isA3 ? 2.1 : 1.8);
      const step = Math.min((th - hdrH - 2.4) / Math.max(noteLines.length, 1), nFs * 1.6);
      noteLines.slice(0, 7).forEach((ln, li) => {
        const ny = tbYTop + hdrH + 1.8 + li * step;
        const isWarn = !isMono && /마스킹|용접/.test(ln);
        const isBold = /마스킹|용접|스탠드|버링|사발|사라/.test(ln);
        drawFitText(ln.slice(0, 64), mmX(ix + 2.4), mmS(ny), mmS(nw - 4.8), mmS(nFs), isBold ? "700" : "500", isWarn ? "#991b1b" : "#000000", "left", "top");
      });
    }

    // 3-Row Sheet-Metal Title Block
    g.fillStyle = "#ffffff";
    g.fillRect(mmX(tx), mmS(tbYTop), mmS(tw), mmS(th));
    g.strokeStyle = "#000000";
    g.lineWidth = mmS(0.50);
    g.strokeRect(mmX(tx), mmS(tbYTop), mmS(tw), mmS(th));

    const y1 = tbYTop + th * 0.38, y2 = tbYTop + th * 0.69, yBot = tbYTop + th;
    const t1 = tx + tw * 0.24, t2 = tx + tw * 0.74, t3 = tx + tw * 0.826, t4 = tx + tw * 0.913;
    const m1 = tx + tw * 0.24, m2 = tx + tw * 0.42, m3 = tx + tw * 0.64;
    const b1 = tx + tw * 0.30, b2 = tx + tw * 0.50, b3 = tx + tw * 0.66, b4 = tx + tw * 0.88;

    g.lineWidth = mmS(0.30);
    g.beginPath();
    g.moveTo(mmX(tx), mmS(y1)); g.lineTo(mmX(tx + tw), mmS(y1));
    g.moveTo(mmX(tx), mmS(y2)); g.lineTo(mmX(tx + tw), mmS(y2));
    [t1, t2].forEach((x) => { g.moveTo(mmX(x), mmS(tbYTop)); g.lineTo(mmX(x), mmS(y1)); });
    [m1, m2, m3].forEach((x) => { g.moveTo(mmX(x), mmS(y1)); g.lineTo(mmX(x), mmS(y2)); });
    [b1, b2, b3, b4].forEach((x) => { g.moveTo(mmX(x), mmS(y2)); g.lineTo(mmX(x), mmS(yBot)); });
    g.stroke();

    g.lineWidth = mmS(0.20);
    g.beginPath();
    [t3, t4].forEach((x) => { g.moveTo(mmX(x), mmS(tbYTop)); g.lineTo(mmX(x), mmS(y1)); });
    g.stroke();

    const lblFs = isA3 ? 1.75 : 1.5;
    const valFs = isA3 ? 2.9 : 2.45;
    const ttlFs = isA3 ? 3.45 : 2.95;
    const lblCol = isMono ? "#000000" : "#475569";

    const cell = (x0, yTopC, x1, yBotC, label, val, fs = valFs, bold = false, col = "#000000") => {
      const cw = x1 - x0, ch = yBotC - yTopC;
      drawFitText(label, mmX(x0 + 1.1), mmS(yTopC + 1.0), mmS(cw - 2.2), mmS(lblFs), "500", lblCol, "left", "top");
      drawFitText(String(val || "-"), mmX((x0 + x1) * 0.5), mmS(yTopC + ch * 0.68), mmS(cw - 2.2), mmS(fs), bold ? "700" : "500", isMono ? "#000000" : col, "center", "middle");
    };

    const orientKr = orientation === "landscape" ? "가로" : "세로";
    cell(tx, tbYTop, t1, y1, "프로젝트", (sheet.project || "프로젝트").slice(0, 18), valFs - 0.15, true);
    cell(t1, tbYTop, t2, y1, "도면명 / 품명 (TITLE)", (sheet.title || `도면 ${sheetIndex}`).slice(0, 36), ttlFs, true);
    cell(t2, tbYTop, t3, y1, "작성", sheet.author || "-", valFs - 0.35);
    cell(t3, tbYTop, t4, y1, "검토", sheet.checker || "-", valFs - 0.35);
    cell(t4, tbYTop, tx + tw, y1, "승인", sheet.approver || "-", valFs - 0.35);

    cell(tx, y1, m1, y2, "재질 (MAT.)", sheet.material || "-", valFs, true, "#1d4ed8");
    cell(m1, y1, m2, y2, "두께 (T)", sheet.thickness || "-", valFs, true, "#1d4ed8");
    cell(m2, y1, m3, y2, "수량 (QTY)", sheet.quantity || "-", valFs - 0.1, true);
    cell(m3, y1, tx + tw, y2, "표면처리 / 도장 (FINISH)", (sheet.finish || "-").slice(0, 20), valFs - 0.1, true, sheet.finish ? "#991b1b" : "#000000");

    cell(tx, y2, b1, yBot, "도면번호 / 품번", (sheet.drawingNo || `DWG-00${sheetIndex}`).slice(0, 24), valFs - 0.15, true);
    cell(b1, y2, b2, yBot, "축척", sheet.scaleLabel || "NS", valFs - 0.2);
    cell(b2, y2, b3, yBot, "용지", `${paper} ${orientKr}`, valFs - 0.2);
    cell(b3, y2, b4, yBot, "출력날짜", sheet.printDate || new Date().toISOString().slice(0, 10), valFs - 0.15);
    cell(b4, y2, tx + tw, yBot, "시트", `${sheetIndex}/${totalSheets}`, valFs - 0.15, true);

    return c;
  }

  function renderSheetToPngBlob(entitiesById, sheet, sheetIndex = 1, totalSheets = 1, opts = {}) {
    return new Promise((resolve, reject) => {
      try {
        const canvas = renderSheetToHighResCanvas(entitiesById, sheet, sheetIndex, totalSheets, opts);
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("PNG 이미지 생성 실패"));
        }, "image/png");
      } catch (err) {
        reject(err);
      }
    });
  }

  async function renderSheetsToCrispPrintHtml(entitiesById, sheets, opts = {}) {
    // Renders every sheet at true native 300 DPI (A4: 3508x2480, A3: 4961x3508) as lossless PNGs
    // so browser printing matches Windows Photo Viewer's exact crisp color quality on BOTH A4 and A3!
    const total = sheets.length;
    const first = sheets[0] || { paper: "A4", orientation: "landscape" };
    const defaultPageSize = `${(first.paper || "A4").toUpperCase()} ${first.orientation || "landscape"}`;

    const pagesHtml = [];
    for (let idx = 0; idx < sheets.length; idx++) {
      const sheet = sheets[idx];
      const paper = (sheet.paper || "A4").toUpperCase();
      const orientation = sheet.orientation || "landscape";
      const [shortSide, longSide] = PAPER_MM[paper] || PAPER_MM.A4;
      const pw = orientation === "portrait" ? shortSide : longSide;
      const ph = orientation === "portrait" ? longSide : shortSide;

      const canvas = renderSheetToHighResCanvas(entitiesById, sheet, idx + 1, total, { ...opts, dpi: 300 });
      const dataUrl = canvas.toDataURL("image/png");
      const pageClass = `page-${paper.toLowerCase()}-${orientation}`;
      pagesHtml.push(
        `<div class="sheet-page ${pageClass}" style="--pw:${pw}mm;--ph:${ph}mm;"><img src="${dataUrl}" alt="${escXml(sheet.title || `Sheet ${idx + 1}`)}" /></div>`
      );
      // Yield to browser UI thread between sheets for multi-page batch renders
      if (idx + 1 < sheets.length) await new Promise((r) => setTimeout(r, 10));
    }

    return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<title>도곽 프로 300DPI 고해상도 인쇄</title>
<style>
  @page { size: ${defaultPageSize}; margin: 0; }
  @page a4-landscape { size: A4 landscape; margin: 0; }
  @page a4-portrait  { size: A4 portrait;  margin: 0; }
  @page a3-landscape { size: A3 landscape; margin: 0; }
  @page a3-portrait  { size: A3 portrait;  margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page-a4-landscape { page: a4-landscape; }
  .page-a4-portrait  { page: a4-portrait; }
  .page-a3-landscape { page: a3-landscape; }
  .page-a3-portrait  { page: a3-portrait; }
  @media screen {
    body {
      background: #334155;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 18px;
      padding: 18px;
    }
    .sheet-page {
      background: #ffffff;
      box-shadow: 0 10px 30px rgba(0,0,0,0.45);
      width: var(--pw);
      max-width: 100%;
    }
    .sheet-page img {
      display: block;
      width: 100%;
      height: auto;
    }
  }
  @media print {
    html, body { background: #ffffff; margin: 0; padding: 0; }
    .sheet-page {
      width: 100vw;
      height: 100vh;
      margin: 0;
      padding: 0;
      background: #ffffff;
      page-break-after: always;
      break-after: page;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .sheet-page:last-child { page-break-after: auto; break-after: auto; }
    .sheet-page img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
  }
</style>
</head>
<body>${pagesHtml.join("\n")}</body>
</html>`;
  }

  async function renderSheetsToImagePdfBlob(entitiesById, sheets, opts = {}) {
    // Ultra-compatible A3/A4 PDF: renders each sheet at native 300 DPI (4961x3508 for A3!)
    // and embeds as a single opaque 0.98-quality RGB JPEG on exact ISO A3/A4 page (ZERO /SMask, ZERO GDI vector glitches).
    const jsPDFCtor = (typeof window !== "undefined" && window.jspdf && window.jspdf.jsPDF) || opts.jsPDF;
    if (!jsPDFCtor) throw new Error("PDF 엔진(jsPDF)이 로드되지 않았습니다.");

    let doc = null;
    const total = sheets.length;
    for (let idx = 0; idx < sheets.length; idx++) {
      const sheet = sheets[idx];
      const paper = (sheet.paper || "A4").toUpperCase();
      const orientation = sheet.orientation || "landscape";
      const [shortSide, longSide] = PAPER_MM[paper] || PAPER_MM.A4;
      const pw = orientation === "portrait" ? shortSide : longSide;
      const ph = orientation === "portrait" ? longSide : shortSide;

      const canvas = renderSheetToHighResCanvas(entitiesById, sheet, idx + 1, total, { ...opts, dpi: 300 });
      const dataUrl = canvas.toDataURL("image/jpeg", 0.98);

      if (!doc) {
        doc = new jsPDFCtor({ orientation, unit: "mm", format: paper.toLowerCase(), compress: true });
      } else {
        doc.addPage(paper.toLowerCase(), orientation);
      }
      doc.addImage(dataUrl, "JPEG", 0, 0, pw, ph, undefined, "NONE");
      if (idx + 1 < sheets.length) await new Promise((r) => setTimeout(r, 10));
    }
    return doc.output("blob");
  }

  // =========================================================================
  // 6. Pure-JS Cleaned DXF Exporter (No Server Needed!)
  // =========================================================================
  function exportSheetToDxfInBrowser(entitiesById, sheet) {
    const ents = (sheet.entityIds || []).map((id) => entitiesById.get(id)).filter(Boolean);
    const m = getLayoutMetrics(sheet.paper || "A4", sheet.orientation || "landscape");
    const scale = Math.max(Number(sheet.scale) || 1, 1e-6);

    let cx = 0, cy = 0;
    if (ents.length) {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const e of ents) {
        if (e.bbox[0] < minx) minx = e.bbox[0];
        if (e.bbox[1] < miny) miny = e.bbox[1];
        if (e.bbox[2] > maxx) maxx = e.bbox[2];
        if (e.bbox[3] > maxy) maxy = e.bbox[3];
      }
      cx = (minx + maxx) * 0.5;
      cy = (miny + maxy) * 0.5;
    }

    const ox = cx - (m.drawX + m.drawW * 0.5) * scale;
    const oy = cy - (m.drawY + m.drawH * 0.5) * scale;
    const wpt = (mx, my) => [ox + mx * scale, oy + my * scale];

    const out = [
      "0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES",
    ];

    function emitLine(x1, y1, x2, y2, layer) {
      out.push("0", "LINE", "8", layer, "10", x1.toFixed(4), "20", y1.toFixed(4), "11", x2.toFixed(4), "21", y2.toFixed(4));
    }
    function emitRect(mx, my, mw, mh, layer) {
      const p1 = wpt(mx, my), p2 = wpt(mx + mw, my), p3 = wpt(mx + mw, my + mh), p4 = wpt(mx, my + mh);
      emitLine(p1[0], p1[1], p2[0], p2[1], layer);
      emitLine(p2[0], p2[1], p3[0], p3[1], layer);
      emitLine(p3[0], p3[1], p4[0], p4[1], layer);
      emitLine(p4[0], p4[1], p1[0], p1[1], layer);
    }

    for (const e of ents) {
      if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
        for (let i = 0; i < e.pts.length - 1; i++) {
          emitLine(e.pts[i][0], e.pts[i][1], e.pts[i + 1][0], e.pts[i + 1][1], e.layer || "DRAWING");
        }
      } else if (e.type === "circle") {
        out.push("0", "CIRCLE", "8", e.layer || "DRAWING", "10", e.x.toFixed(4), "20", e.y.toFixed(4), "40", e.r.toFixed(4));
      } else if (e.type === "text") {
        const line = (e.text || "").split(/\r?\n/)[0];
        if (line) {
          out.push("0", "TEXT", "8", e.layer || "TEXT", "10", e.x.toFixed(4), "20", e.y.toFixed(4), "40", Math.max(e.height || 2.5, 0.5).toFixed(4), "1", line, "50", (e.rotation || 0).toFixed(2));
        }
      }
    }

    emitRect(0, 0, m.paperW, m.paperH, "FRAME_BORDER");
    emitRect(m.innerX, m.innerY, m.innerW, m.innerH, "FRAME_BORDER");
    emitRect(m.innerX, m.innerY, m.notesW, m.tbH, "TITLE_BLOCK");
    emitRect(m.innerX + m.innerW - m.tbW, m.innerY, m.tbW, m.tbH, "TITLE_BLOCK");

    out.push("0", "ENDSEC", "0", "EOF");
    return new Blob([out.join("\r\n")], { type: "application/dxf;charset=utf-8" });
  }

  window.CadClientEngine = {
    parseDxfInBrowser,
    parseDwgInBrowser,
    createSampleDocumentInBrowser,
    autoDetectGroupsJS,
    renderSheetsToVectorPrintHtml,
    renderSheetsToVectorPdfBlob,
    renderSheetsToCrispPrintHtml,
    renderSheetToHighResCanvas,
    renderSheetToPngBlob,
    renderSheetsToImagePdfBlob,
    exportSheetToDxfInBrowser,
  };
})();
