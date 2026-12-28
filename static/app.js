/* 도곽 프로 (DWG 자동 도곽 & 출력기) — High-Performance 60FPS CAD Canvas Engine */
(() => {
  "use strict";

  const PAPER_MM = {
    A4: [210, 297],
    A3: [297, 420],
  };

  const STANDARD_SCALES = [
    0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10, 12, 15, 20, 25, 30, 40, 50,
    60, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 2000,
  ];

  const CALLOUT_WORDS = ["비트로", "사발", "사라", "가공", "삽입", "깊이", "관통", "탭", "드릴", "THRU", "DP"];
  const TITLE_WORDS = [
    "도", "평면", "단면", "양면", "상세", "배치", "브라켓", "플랜지", "플레이트",
    "기둥", "기계", "배관", "커플링", "조립", "부품", "판넬", "프레임",
    "MDF", "PW", "EA", "생피", "흑색", "백색", "판", "목", "보강", "받침", "고정", "커버", "측면", "전면", "후면", "상판", "하판",
    "DETAIL", "PLAN", "SECTION", "ASSY",
  ];

  // =========================================================================
  // Application State
  // =========================================================================
  const state = {
    backendMode: "browser",   // "local" (Python+ODA server) | "browser" (Netlify pure client-side)
    doc: null,
    entitiesById: new Map(),
    islands: [],              // Pre-clustered micro-islands from backend for <1ms hover/BFS
    entityToIsland: new Map(), // entityId -> island index
    visibleLayers: new Set(),
    sheets: [],
    activeSheetId: null,
    nextSheetNum: 1,
    mode: "select",           // "select" | "merge" | "drop" | "split" | "pan"
    tolerance: 80,
    darkBg: true,
    hideExcluded: false,
    subClusterOverlay: null,
    undoStack: [],
    today: new Date().toISOString().slice(0, 10),
    defaults: loadSavedDefaults(),

    cam: {
      cx: 0,
      cy: 0,
      zoom: 1,
    },

    pointer: {
      isDown: false,
      button: 0,
      isPanning: false,
      isBoxSelecting: false,
      startSx: 0,
      startSy: 0,
      currSx: 0,
      currSy: 0,
      lastSx: 0,
      lastSy: 0,
      wx: 0,
      wy: 0,
      hoverIds: new Set(),
    },

    previewBlobUrl: null,
    previewSheets: [],
    previewFilename: "도곽출력.pdf",
  };

  function loadSavedDefaults() {
    try {
      const raw = localStorage.getItem("dwg_frame_plotter_defaults");
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return {
      project: "도면 정리 프로젝트",
      author: "",
      checker: "",
      approver: "",
      colorMode: "clarity",
      textScale: "1.25",
      lineBoost: "1.05",
      showZones: true,
    };
  }

  function saveDefaults() {
    try {
      localStorage.setItem("dwg_frame_plotter_defaults", JSON.stringify(state.defaults));
    } catch (_) {}
  }

  // =========================================================================
  // DOM & Offscreen Base Layer Cache (60 FPS for 30,000+ entities)
  // =========================================================================
  const $ = (id) => document.getElementById(id);
  const canvas = $("cadCanvas");
  const ctx = canvas.getContext("2d");

  const baseCanvas = document.createElement("canvas");
  const baseCtx = baseCanvas.getContext("2d");
  let baseDirty = true;
  let rafId = null;

  function invalidateBase() {
    baseDirty = true;
    scheduleDraw();
  }

  function scheduleDraw() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      draw();
    });
  }

  const els = {
    docNameLabel: $("docNameLabel"),
    fileInput: $("fileInput"),
    btnSample: $("btnSample"),
    btnWelcomeSample: $("btnWelcomeSample"),
    btnAutoAll: $("btnAutoAll"),
    btnUndo: $("btnUndo"),
    btnRedo: $("btnRedo"),
    btnFit: $("btnFit"),
    tabFrame: $("tabFrame"),
    tabEdit: $("tabEdit"),
    frameModeGroup: $("frameModeGroup"),
    frameToolsDivider: $("frameToolsDivider"),
    cadRibbon: $("cadRibbon"),
    cadInspector: $("cadInspector"),
    cadSelCount: $("cadSelCount"),
    cadCutLenBox: $("cadCutLenBox"),
    cadCutLenVal: $("cadCutLenVal"),
    cadRotInput: $("cadRotInput"),
    btnCadRotCustom: $("btnCadRotCustom"),
    btnCadMirrorH: $("btnCadMirrorH"),
    btnCadMirrorV: $("btnCadMirrorV"),
    chkMirrorKeep: $("chkMirrorKeep"),
    cadScaleInput: $("cadScaleInput"),
    btnCadScaleApply: $("btnCadScaleApply"),
    btnCadDeleteSel: $("btnCadDeleteSel"),
    cadTextEditSection: $("cadTextEditSection"),
    cadEditTextVal: $("cadEditTextVal"),
    cadEditTextH: $("cadEditTextH"),
    cadEditTextRot: $("cadEditTextRot"),
    btnCadApplyText: $("btnCadApplyText"),
    cadStyleRole: $("cadStyleRole"),
    cadStyleLine: $("cadStyleLine"),
    cadColorSwatches: $("cadColorSwatches"),
    btnCadApplyStyle: $("btnCadApplyStyle"),
    cadDefaultTextH: $("cadDefaultTextH"),
    cadOffsetDist: $("cadOffsetDist"),
    cadQuickDia: $("cadQuickDia"),
    btnCadAddExactCircle: $("btnCadAddExactCircle"),
    cadMeasureBox: $("cadMeasureBox"),
    btnCadOsnap: $("btnCadOsnap"),
    btnCadOrtho: $("btnCadOrtho"),
    btnExportFullDxf: $("btnExportFullDxf"),
    btnExportFullDwg: $("btnExportFullDwg"),
    btnTheme: $("btnTheme"),
    btnHideExcluded: $("btnHideExcluded"),
    btnSettings: $("btnSettings"),
    btnPrintCurrent: $("btnPrintCurrent"),
    btnPrintAll: $("btnPrintAll"),
    tolSlider: $("tolSlider"),
    tolInput: $("tolInput"),
    tolBadge: $("tolBadge"),
    btnReclusterActive: $("btnReclusterActive"),
    btnTightenSplit: $("btnTightenSplit"),
    sheetCount: $("sheetCount"),
    sheetList: $("sheetList"),
    btnClearSheets: $("btnClearSheets"),
    layerCount: $("layerCount"),
    layerList: $("layerList"),
    btnToggleAllLayers: $("btnToggleAllLayers"),
    dropZone: $("dropZone"),
    dropOverlay: $("dropOverlay"),
    loadingOverlay: $("loadingOverlay"),
    loadingText: $("loadingText"),
    welcomeCard: $("welcomeCard"),
    modeBanner: $("modeBanner"),
    statusCoord: $("statusCoord"),
    statusZoom: $("statusZoom"),
    statusEntities: $("statusEntities"),
    statusOda: $("statusOda"),
    noSheetSelected: $("noSheetSelected"),
    sheetInspector: $("sheetInspector"),
    activeEntityCount: $("activeEntityCount"),
    paperSeg: $("paperSeg"),
    orientSeg: $("orientSeg"),
    scaleModeSeg: $("scaleModeSeg"),
    manualScaleRow: $("manualScaleRow"),
    inputManualScale: $("inputManualScale"),
    scalePills: $("scalePills"),
    btnResetOffset: $("btnResetOffset"),
    metaTitle: $("metaTitle"),
    metaDrawingNo: $("metaDrawingNo"),
    metaDate: $("metaDate"),
    metaMaterial: $("metaMaterial"),
    metaThickness: $("metaThickness"),
    metaQuantity: $("metaQuantity"),
    metaFinish: $("metaFinish"),
    metaProject: $("metaProject"),
    metaAuthor: $("metaAuthor"),
    metaChecker: $("metaChecker"),
    metaApprover: $("metaApprover"),
    metaNotes: $("metaNotes"),
    noteChips: $("noteChips"),
    btnApplyCommonMeta: $("btnApplyCommonMeta"),
    selectColorMode: $("selectColorMode"),
    selectTextScale: $("selectTextScale"),
    selectLineBoost: $("selectLineBoost"),
    chkZones: $("chkZones"),
    btnExportCurrentPdf: $("btnExportCurrentPdf"),
    btnDownloadCurrentPdf: $("btnDownloadCurrentPdf"),
    btnDownloadCurrentPng: $("btnDownloadCurrentPng"),
    btnDownloadCurrentDxf: $("btnDownloadCurrentDxf"),
    btnDeleteActiveSheet: $("btnDeleteActiveSheet"),
    printModal: $("printModal"),
    printModalTitle: $("printModalTitle"),
    printTipBar: $("printTipBar"),
    modalColorMode: $("modalColorMode"),
    pdfPreviewFrame: $("pdfPreviewFrame"),
    btnNativeWindowsPrint: $("btnNativeWindowsPrint"),
    btnBrowserPrint: $("btnBrowserPrint"),
    btnModalDownloadPng: $("btnModalDownloadPng"),
    btnModalDownloadPdf: $("btnModalDownloadPdf"),
    settingsModal: $("settingsModal"),
    inputOdaPath: $("inputOdaPath"),
    odaSaveMsg: $("odaSaveMsg"),
    btnSaveOda: $("btnSaveOda"),
    toast: $("toast"),
  };

  let toastTimer = null;
  function showToast(msg, duration = 2600) {
    els.toast.textContent = msg;
    els.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add("hidden"), duration);
  }

  function setLoading(show, text = "도면을 변환하고 분석하는 중...") {
    els.loadingText.textContent = text;
    els.loadingOverlay.classList.toggle("hidden", !show);
  }

  // =========================================================================
  // Layout & Frame Math (mirrors clustering.py 1:1)
  // =========================================================================
  function getPaperDims(paper = "A4", orientation = "landscape") {
    const [shortSide, longSide] = PAPER_MM[paper] || PAPER_MM.A4;
    return orientation === "portrait" ? [shortSide, longSide] : [longSide, shortSide];
  }

  function getLayoutMetrics(paper = "A4", orientation = "landscape") {
    const [pw, ph] = getPaperDims(paper, orientation);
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
      paperW: pw,
      paperH: ph,
      margin,
      leftMargin,
      innerX,
      innerY,
      innerW,
      innerH,
      tbW,
      tbH,
      notesW,
      drawX: innerX + pad,
      drawY: innerY + tbH + pad,
      drawW: innerW - 2 * pad,
      drawH: innerH - tbH - 2 * pad,
    };
  }

  function computeEntitiesBbox(ids) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const id of ids) {
      const e = state.entitiesById.get(id);
      if (!e) continue;
      const b = e.bbox;
      if (b[0] < minx) minx = b[0];
      if (b[1] < miny) miny = b[1];
      if (b[2] > maxx) maxx = b[2];
      if (b[3] > maxy) maxy = b[3];
    }
    if (!Number.isFinite(minx)) return [0, 0, 100, 100];
    return [minx, miny, maxx, maxy];
  }

  function recomputeSheetGeometry(sheet) {
    const ids = sheet.entityIds;
    const bbox = computeEntitiesBbox(ids);
    const w = Math.max(bbox[2] - bbox[0], 1e-3);
    const h = Math.max(bbox[3] - bbox[1], 1e-3);

    const orientation =
      !sheet.orientPref || sheet.orientPref === "auto"
        ? (w >= h * 0.92 ? "landscape" : "portrait")
        : sheet.orientPref;

    const paper =
      !sheet.paperPref || sheet.paperPref === "auto"
        ? (Math.max(w, h) > 900 || ids.length >= 450 ? "A3" : "A4")
        : sheet.paperPref;

    const m = getLayoutMetrics(paper, orientation);
    const rawScale = Math.max(w / m.drawW, h / m.drawH);

    let scale;
    const mode = sheet.scaleMode || "fit";
    if (mode === "manual" && sheet.manualScale > 0) {
      scale = Number(sheet.manualScale);
    } else if (mode === "fit") {
      scale = rawScale * 1.03;
    } else {
      scale = STANDARD_SCALES.find((s) => s >= rawScale * 1.02);
      if (!scale) scale = Math.ceil((rawScale * 1.05) / 100) * 100;
    }

    let scaleLabel;
    if (mode === "fit") {
      scaleLabel = scale >= 1 ? `NS (1:${scale.toFixed(1)})` : `NS (${(1 / scale).toFixed(1)}:1)`;
    } else if (scale < 1) {
      const inv = +(1 / scale).toFixed(2);
      scaleLabel = `${inv}:1`;
    } else {
      scaleLabel = `1:${Number.isInteger(scale) ? scale : +scale.toFixed(2)}`;
    }

    const cx = (bbox[0] + bbox[2]) * 0.5;
    const cy = (bbox[1] + bbox[3]) * 0.5;
    const drawCxMm = m.drawX + m.drawW * 0.5 + (sheet.offsetX || 0);
    const drawCyMm = m.drawY + m.drawH * 0.5 + (sheet.offsetY || 0);

    const paperX0 = cx - drawCxMm * scale;
    const paperY0 = cy - drawCyMm * scale;
    const paperX1 = paperX0 + m.paperW * scale;
    const paperY1 = paperY0 + m.paperH * scale;

    sheet.paper = paper;
    sheet.orientation = orientation;
    sheet.scale = scale;
    sheet.scaleLabel = scaleLabel;
    sheet.entityBbox = bbox;
    sheet.frameBbox = [paperX0, paperY0, paperX1, paperY1];
    sheet.metrics = m;
    return sheet;
  }

  const PART_NO_RE = /\b([A-Z]{2,6}\d{2,}[A-Z0-9-]*)\b/;
  const MAT_RE = /\b(SPCC|SPHC|SCP-?1|SECC|SGCC|EGI|SUS\d*|AL\d*|SS400|CR|GI|MDF|PW|PB|PC|PVC)\b/i;
  const THICK_RE = /(\d+(?:\.\d+)?)\s*T\b/i;
  const QTY_RE = /(?:[xX×]\s*)?(\d+\s*EA(?:\s*좌,우\(1조\))?)/i;
  const FINISH_WORDS = [
    "흑색도장", "백색도장", "분체도장", "무광도장", "유광도장", "전착도장",
    "아연도금", "니켈도금", "크롬도금", "아노다이징", "헤어라인", "도장마스킹",
    "흑색 단면", "백색 단면", "흑색 양면", "백색 양면", "생피", "무도장", "도장",
  ];
  const PROCESS_NOTE_WORDS = [
    "스탠드볼트", "스탠드오프", "버링탭", "버링", "배선고리", "도장마스킹",
    "코너 용접", "용접", "인쇄사양", "펨너트", "PEM", "리벳", "절곡",
    "비트로", "사발", "사라", "보링", "가공", "면취", "카운터싱크", "탭",
  ];

  function extractSheetMetadata(ids, fallbackTitle, fallbackNo) {
    const meta = {
      project: state.defaults.project || "도면 정리 프로젝트",
      title: fallbackTitle,
      drawingNo: fallbackNo,
      material: "",
      thickness: "",
      quantity: "",
      finish: "",
      notes: "",
    };

    const specCandidates = [];
    const processNotes = [];
    const seenNotes = new Set();

    for (const id of ids) {
      const e = state.entitiesById.get(id);
      if (!e || e.type !== "text") continue;
      const lines = (e.text || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!lines.length) continue;
      const joined = lines.join(" ");

      const hasMatOrQty = MAT_RE.test(joined) || THICK_RE.test(joined) || QTY_RE.test(joined);
      const hasPartNo = PART_NO_RE.test(joined);
      if ((lines.length >= 3 && (hasMatOrQty || hasPartNo)) || (hasPartNo && hasMatOrQty)) {
        specCandidates.push(lines);
        continue;
      }

      if (PROCESS_NOTE_WORDS.some((w) => joined.includes(w))) {
        if (!seenNotes.has(joined) && joined.length <= 60) {
          seenNotes.add(joined);
          processNotes.push(joined);
        }
      }
    }

    if (specCandidates.length) {
      specCandidates.sort((a, b) => {
        const sa = (PART_NO_RE.test(a.join(" ")) ? 10 : 0) + (THICK_RE.test(a.join(" ")) ? 5 : 0) + a.length;
        const sb = (PART_NO_RE.test(b.join(" ")) ? 10 : 0) + (THICK_RE.test(b.join(" ")) ? 5 : 0) + b.length;
        return sb - sa;
      });
      const best = specCandidates[0];
      const titleCandidates = [];
      let detectedProject = "";

      best.forEach((ln, idx) => {
        const mNo = ln.match(PART_NO_RE);
        const mMat = ln.match(MAT_RE);
        const mThk = ln.match(THICK_RE);
        const mQty = ln.match(QTY_RE);
        const finHit = FINISH_WORDS.find((fw) => ln.includes(fw));
        let isSpec = false;

        if (mNo && ln.length <= 28) { meta.drawingNo = mNo[1]; isSpec = true; }
        if (mMat) { meta.material = mMat[1].toUpperCase(); isSpec = true; }
        if (mThk) { meta.thickness = `${mThk[1]}T`; isSpec = true; }
        if (mQty) { meta.quantity = mQty[1].trim(); isSpec = true; }
        if (finHit && ln.length <= 20) { meta.finish = ln; isSpec = true; }
        if (ln === "용접" || ln === "코너 용접") {
          if (!seenNotes.has(ln)) { seenNotes.add(ln); processNotes.push(ln); }
          isSpec = true;
        }
        if (!isSpec) {
          if (idx === 0 && best.length >= 3 && !detectedProject) detectedProject = ln.slice(0, 30);
          else titleCandidates.push(ln);
        }
      });

      if (detectedProject) meta.project = detectedProject;
      if (titleCandidates.length) meta.title = titleCandidates[0].slice(0, 40);
    } else {
      meta.title = suggestTitle(ids, fallbackTitle);
      const mMat = meta.title.match(MAT_RE);
      const mThk = meta.title.match(THICK_RE);
      const mQty = meta.title.match(QTY_RE);
      const finHit = FINISH_WORDS.find((fw) => meta.title.includes(fw));
      if (mMat) meta.material = mMat[1].toUpperCase();
      if (mThk) meta.thickness = `${mThk[1]}T`;
      if (mQty) meta.quantity = mQty[1].trim();
      if (finHit) meta.finish = finHit;
    }

    if (processNotes.length) {
      meta.notes = processNotes.slice(0, 5).map((n) => `• ${n}`).join("\n");
    }
    return meta;
  }

  function suggestTitle(ids, fallback) {
    let best = null;
    let bestScore = 0;

    for (const id of ids) {
      const e = state.entitiesById.get(id);
      if (!e || e.type !== "text") continue;
      const line = (e.text || "").split(/\r?\n/)[0].trim();
      if (line.length < 2) continue;
      const stripped = line.replace(/[0-9.\-+×xX*/()\[\]°±Ø∅RMCZ\s,ㅡ~]/gi, "");
      if (stripped.length === 0) continue;
      if (CALLOUT_WORDS.some((w) => line.includes(w))) continue;
      if (/[Ø∅°±]/.test(line)) continue;
      const kw = TITLE_WORDS.some((k) => line.toUpperCase().includes(k)) ? 50 : 0;
      if (kw === 0) continue;
      const score = kw + (e.height || 2.5) * 1.5 + Math.min(line.length, 24);
      if (score > bestScore) {
        bestScore = score;
        best = line.slice(0, 36);
      }
    }
    return best || fallback;
  }

  // =========================================================================
  // Fast Island-Based Hit-Testing & Real-Time Clustering (<1ms on 30k ents)
  // =========================================================================
  function distPointToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function distPointToEntity(wx, wy, e) {
    const b = e.bbox;
    const bx = Math.max(0, Math.max(b[0] - wx, wx - b[2]));
    const by = Math.max(0, Math.max(b[1] - wy, wy - b[3]));
    const bboxDist = Math.hypot(bx, by);
    if (e.type === "text") return bboxDist;
    if (e.type === "circle") {
      const dCenter = Math.hypot(wx - e.x, wy - e.y);
      return Math.min(Math.abs(dCenter - e.r), dCenter <= e.r ? 0.5 * Math.abs(dCenter - e.r) : dCenter - e.r);
    }
    if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
      let best = Infinity;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const d = distPointToSeg(wx, wy, e.pts[i][0], e.pts[i][1], e.pts[i + 1][0], e.pts[i + 1][1]);
        if (d < best) best = d;
      }
      return best;
    }
    return bboxDist;
  }

  function bboxesWithin(a, b, tol) {
    const dx = Math.max(0, Math.max(a[0] - b[2], b[0] - a[2]));
    const dy = Math.max(0, Math.max(a[1] - b[3], b[1] - a[3]));
    return dx * dx + dy * dy <= tol * tol;
  }

  function hitTestEntity(wx, wy, subsetIds = null) {
    const pickWorldTol = Math.max(12 / state.cam.zoom, 2.0);
    let bestId = null;
    let bestDist = pickWorldTol;

    // Fast two-level hit test: check island bboxes first (usually ~300-600 islands)
    for (let ii = 0; ii < state.islands.length; ii++) {
      const isl = state.islands[ii];
      const ib = isl.bbox;
      if (wx < ib[0] - bestDist || wx > ib[2] + bestDist || wy < ib[1] - bestDist || wy > ib[3] + bestDist) {
        continue;
      }
      const ids = isl.ids;
      for (let k = 0; k < ids.length; k++) {
        const id = ids[k];
        if (subsetIds && !subsetIds.has(id)) continue;
        const e = state.entitiesById.get(id);
        if (!e || !state.visibleLayers.has(e.layer)) continue;
        const b = e.bbox;
        if (wx < b[0] - bestDist || wx > b[2] + bestDist || wy < b[1] - bestDist || wy > b[3] + bestDist) {
          continue;
        }
        const d = distPointToEntity(wx, wy, e);
        if (d < bestDist) {
          bestDist = d;
          bestId = e.id;
        }
      }
    }
    return bestId;
  }

  function expandIslandsFromSeeds(seedEntityIds, tol, excludeEntitySet = null, restrictToEntitySet = null) {
    const seedIslandIdx = new Set();
    for (const id of seedEntityIds) {
      const ii = state.entityToIsland.get(id);
      if (ii !== undefined) seedIslandIdx.add(ii);
    }

    const visited = new Set(seedIslandIdx);
    const queue = [...seedIslandIdx];
    const islands = state.islands;

    // If user explicitly clicked a giant enclosing box, return just that box (don't expand it into everything inside)
    if (queue.length === 1 && islands[queue[0]]?.giant) {
      return islands[queue[0]].ids.filter((id) => {
        const e = state.entitiesById.get(id);
        return e && state.visibleLayers.has(e.layer) && (!excludeEntitySet || !excludeEntitySet.has(id)) && (!restrictToEntitySet || restrictToEntitySet.has(id));
      });
    }

    // BFS over ~300-700 islands -> runs in <1ms!
    let head = 0;
    while (head < queue.length) {
      const curIdx = queue[head++];
      const cur = islands[curIdx];
      if (!cur || cur.giant) continue;
      const cb = cur.bbox;

      for (let j = 0; j < islands.length; j++) {
        if (visited.has(j)) continue;
        const cand = islands[j];
        if (cand.giant) continue;
        if (restrictToEntitySet) {
          // Check if candidate island has at least one entity in restrictToEntitySet
          let hasMember = false;
          for (let k = 0; k < cand.ids.length; k++) {
            if (restrictToEntitySet.has(cand.ids[k])) {
              hasMember = true;
              break;
            }
          }
          if (!hasMember) continue;
        }
        if (bboxesWithin(cb, cand.bbox, tol)) {
          visited.add(j);
          queue.push(j);
        }
      }
    }

    const out = [];
    for (const ii of visited) {
      const ids = islands[ii].ids;
      for (let k = 0; k < ids.length; k++) {
        const id = ids[k];
        if (excludeEntitySet && excludeEntitySet.has(id)) continue;
        if (restrictToEntitySet && !restrictToEntitySet.has(id)) continue;
        const e = state.entitiesById.get(id);
        if (e && state.visibleLayers.has(e.layer)) out.push(id);
      }
    }
    return out;
  }

  function entitiesInWorldBox(x0, y0, x1, y1, subsetIds = null) {
    const minx = Math.min(x0, x1);
    const maxx = Math.max(x0, x1);
    const miny = Math.min(y0, y1);
    const maxy = Math.max(y0, y1);
    const result = [];

    for (let ii = 0; ii < state.islands.length; ii++) {
      const isl = state.islands[ii];
      const ib = isl.bbox;
      if (ib[2] < minx || ib[0] > maxx || ib[3] < miny || ib[1] > maxy) continue;
      for (let k = 0; k < isl.ids.length; k++) {
        const id = isl.ids[k];
        if (subsetIds && !subsetIds.has(id)) continue;
        const e = state.entitiesById.get(id);
        if (!e || !state.visibleLayers.has(e.layer)) continue;
        const b = e.bbox;
        if (b[2] >= minx && b[0] <= maxx && b[3] >= miny && b[1] <= maxy) {
          result.push(id);
        }
      }
    }
    return result;
  }

  // =========================================================================
  // Undo & Sheet Management
  // =========================================================================
  function pushUndo() {
    const snap = {
      sheets: state.sheets.map((s) => ({
        ...s,
        entityIds: [...s.entityIds],
      })),
      activeSheetId: state.activeSheetId,
      nextSheetNum: state.nextSheetNum,
    };
    state.undoStack.push(snap);
    if (state.undoStack.length > 40) state.undoStack.shift();
  }

  function performUndo() {
    if (!state.undoStack.length) {
      showToast("되돌릴 작업이 없습니다.");
      return;
    }
    const snap = state.undoStack.pop();
    state.sheets = snap.sheets.map((s) => recomputeSheetGeometry(s));
    state.activeSheetId = snap.activeSheetId;
    state.nextSheetNum = snap.nextSheetNum;
    state.subClusterOverlay = null;
    renderSidebar();
    renderInspector();
    invalidateBase();
    showToast("이전 상태로 되돌렸습니다.");
  }

  function getActiveSheet() {
    return state.sheets.find((s) => s.id === state.activeSheetId) || null;
  }

  function createSheetFromIds(entityIds, customTitle = null) {
    if (!entityIds || !entityIds.length) return null;
    pushUndo();
    const num = state.nextSheetNum++;
    const stem = state.doc ? state.doc.stem : "도면";
    const meta = extractSheetMetadata(entityIds, `${stem} #${num}`, `DWG-${String(num).padStart(3, "0")}`);
    const sheet = {
      id: `sheet-${Date.now()}-${num}`,
      title: customTitle || meta.title,
      drawingNo: meta.drawingNo,
      material: meta.material,
      thickness: meta.thickness,
      quantity: meta.quantity,
      finish: meta.finish,
      notes: meta.notes,
      printDate: state.today,
      project: meta.project || state.defaults.project || "도면 정리 프로젝트",
      author: state.defaults.author || "",
      checker: state.defaults.checker || "",
      approver: state.defaults.approver || "",
      paperPref: "auto",
      orientPref: "auto",
      scaleMode: "fit",
      manualScale: 10,
      offsetX: 0,
      offsetY: 0,
      entityIds: [...new Set(entityIds)],
      selectedForPrint: true,
    };
    recomputeSheetGeometry(sheet);
    state.sheets.push(sheet);
    state.activeSheetId = sheet.id;
    state.subClusterOverlay = null;
    renderSidebar();
    renderInspector();
    invalidateBase();
    showToast(`도곽 생성: ${sheet.title} (${sheet.paper} ${sheet.orientation === "landscape" ? "가로" : "세로"}, ${sheet.scaleLabel})`);
    return sheet;
  }

  function selectSheet(sheetId, focusCamera = false) {
    state.activeSheetId = sheetId;
    state.subClusterOverlay = null;
    renderSidebar();
    renderInspector();
    const s = getActiveSheet();
    if (s && focusCamera && s.frameBbox) {
      fitCameraToBounds(s.frameBbox, 0.16);
    } else {
      invalidateBase();
    }
  }

  function deleteSheet(sheetId) {
    pushUndo();
    state.sheets = state.sheets.filter((s) => s.id !== sheetId);
    if (state.activeSheetId === sheetId) {
      state.activeSheetId = state.sheets.length ? state.sheets[0].id : null;
    }
    state.subClusterOverlay = null;
    renderSidebar();
    renderInspector();
    invalidateBase();
  }

  // =========================================================================
  // Camera & Coordinate Transforms
  // =========================================================================
  function resizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));

    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    baseCanvas.width = w;
    baseCanvas.height = h;
    baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    invalidateBase();
  }

  function worldToScreen(wx, wy) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    return [
      (wx - state.cam.cx) * state.cam.zoom + w * 0.5,
      (state.cam.cy - wy) * state.cam.zoom + h * 0.5,
    ];
  }

  function screenToWorld(sx, sy) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    return [
      (sx - w * 0.5) / state.cam.zoom + state.cam.cx,
      state.cam.cy - (sy - h * 0.5) / state.cam.zoom,
    ];
  }

  function fitCameraToBounds(bounds, padRatio = 0.1) {
    if (!bounds) return;
    const w = Math.max(canvas.clientWidth, 200);
    const h = Math.max(canvas.clientHeight - 26, 200);
    const bw = Math.max(bounds[2] - bounds[0], 10);
    const bh = Math.max(bounds[3] - bounds[1], 10);
    state.cam.cx = (bounds[0] + bounds[2]) * 0.5;
    state.cam.cy = (bounds[1] + bounds[3]) * 0.5;
    const scaleX = (w * (1 - padRatio * 2)) / bw;
    const scaleY = (h * (1 - padRatio * 2)) / bh;
    state.cam.zoom = Math.min(scaleX, scaleY);
    els.statusZoom.textContent = `줌: ${Math.round(state.cam.zoom * 100)}%`;
    invalidateBase();
  }

  // =========================================================================
  // Batched High-Speed Base Canvas Rendering (Viewport Culled)
  // =========================================================================
  const lightColorCache = new Map();
  function mapCanvasColor(hex) {
    if (state.darkBg) return hex || "#e2e8f0";
    if (!hex) return "#111827";
    let cached = lightColorCache.get(hex);
    if (cached) return cached;
    const h = hex.replace("#", "");
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum > 180) {
      cached = (Math.max(r, g, b) - Math.min(r, g, b) < 30)
        ? "#0f172a"
        : `rgb(${Math.round(r * 0.5)}, ${Math.round(g * 0.5)}, ${Math.round(b * 0.5)})`;
    } else {
      cached = hex;
    }
    lightColorCache.set(hex, cached);
    return cached;
  }

  function renderBaseLayer() {
    baseDirty = false;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    baseCtx.fillStyle = state.darkBg ? "#0b1120" : "#f8fafc";
    baseCtx.fillRect(0, 0, w, h);
    if (!state.doc) return;

    drawGrid(baseCtx, w, h);

    const activeSheet = getActiveSheet();
    const activeSet = activeSheet ? new Set(activeSheet.entityIds) : null;

    // Viewport world bounds for fast frustum culling
    const [vwMinX, vwMaxY] = screenToWorld(0, 0);
    const [vwMaxX, vwMinY] = screenToWorld(w, h);
    const zoom = state.cam.zoom;
    const cx = state.cam.cx;
    const cy = state.cam.cy;
    const halfW = w * 0.5;
    const halfH = h * 0.5;

    // Optional sub-cluster color map
    const subColors = ["#38bdf8", "#f472b6", "#34d399", "#fbbf24", "#a78bfa", "#fb7185", "#2dd4bf"];
    const subColorMap = new Map();
    if (state.subClusterOverlay) {
      state.subClusterOverlay.forEach((grp, idx) => {
        const c = subColors[idx % subColors.length];
        grp.forEach((id) => subColorMap.set(id, c));
      });
    }

    // Draw inactive sheet frames underneath
    state.sheets.forEach((s, idx) => {
      if (s.id !== state.activeSheetId) {
        drawSheetFrameOverlay(baseCtx, s, false, idx + 1, state.sheets.length);
      }
    });

    // Batch polylines & circles by style key -> huge speedup on 28,000+ entities!
    const lineBuckets = new Map(); // key -> { color, width, alpha, dashed, items: [] }
    const textsToDraw = [];

    const entities = state.doc.entities;
    const visLayers = state.visibleLayers;
    const dimAlpha = state.darkBg ? 0.24 : 0.22;

    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!visLayers.has(e.layer)) continue;

      const b = e.bbox;
      if (b[2] < vwMinX || b[0] > vwMaxX || b[3] < vwMinY || b[1] > vwMaxY) continue;

      const inActive = activeSet ? activeSet.has(e.id) : false;
      if (state.hideExcluded && activeSet && !inActive) continue;

      // Skip microscopic sub-pixel dots when zoomed far out
      if ((b[2] - b[0]) * zoom < 0.35 && (b[3] - b[1]) * zoom < 0.35) continue;

      let col;
      let alpha;
      let lw;
      const role = e.role || "geometry";
      const roleColor = () => {
        if (e.customColor || e.layer === "REVCLOUD") {
          const c = (e.color || "").toLowerCase();
          if (!state.darkBg && (c === "#f8fafc" || c === "#ffffff" || c === "#e2e8f0")) return "#000000";
          if (state.darkBg && (c === "#000000" || c === "#0f172a")) return "#f8fafc";
          return e.color;
        }
        if (role === "dim") return state.darkBg ? "#60a5fa" : "#2563eb";
        if (role === "note") return state.darkBg ? "#fde047" : "#991b1b";
        if (role === "dim_text") return state.darkBg ? "#e0f2fe" : "#0f172a";
        return state.darkBg ? "#f8fafc" : "#000000";
      };

      if (subColorMap.has(e.id)) {
        col = subColorMap.get(e.id);
        alpha = 1.0;
        lw = 1.65;
      } else if (activeSet) {
        col = roleColor();
        alpha = inActive ? 1.0 : dimAlpha;
        lw = inActive ? (role === "dim" ? 0.95 : 1.55) : 0.8;
      } else {
        col = roleColor();
        alpha = 0.95;
        lw = role === "dim" ? 0.85 : 1.25;
      }

      if (e.type === "text") {
        const pxH = e.height * zoom;
        if (pxH >= 3.2) {
          textsToDraw.push({ e, col, alpha, pxH, role });
        }
        continue;
      }

      const key = `${col}|${lw}|${alpha}|${e.dashed ? 1 : 0}`;
      let bucket = lineBuckets.get(key);
      if (!bucket) {
        bucket = { color: col, width: lw, alpha, dashed: !!e.dashed, items: [] };
        lineBuckets.set(key, bucket);
      }
      bucket.items.push(e);
    }

    // Flush batched paths (typically only 4-10 stroke() calls total for 28,000 entities!)
    for (const bucket of lineBuckets.values()) {
      baseCtx.save();
      baseCtx.globalAlpha = bucket.alpha;
      baseCtx.strokeStyle = bucket.color;
      baseCtx.lineWidth = bucket.width;
      if (bucket.dashed) baseCtx.setLineDash([6, 4]);
      baseCtx.beginPath();

      const items = bucket.items;
      for (let i = 0; i < items.length; i++) {
        const e = items[i];
        if (e.type === "polyline") {
          const pts = e.pts;
          if (!pts || pts.length < 2) continue;
          baseCtx.moveTo((pts[0][0] - cx) * zoom + halfW, (cy - pts[0][1]) * zoom + halfH);
          for (let k = 1; k < pts.length; k++) {
            baseCtx.lineTo((pts[k][0] - cx) * zoom + halfW, (cy - pts[k][1]) * zoom + halfH);
          }
        } else if (e.type === "circle") {
          const sr = e.r * zoom;
          if (sr >= 0.45) {
            const sx = (e.x - cx) * zoom + halfW;
            const sy = (cy - e.y) * zoom + halfH;
            baseCtx.moveTo(sx + sr, sy);
            baseCtx.arc(sx, sy, sr, 0, Math.PI * 2);
          }
        }
      }
      baseCtx.stroke();
      baseCtx.restore();
    }

    // Render readable texts with clean halo backdrop so notes never blend into lines
    const haloBg = state.darkBg ? "rgba(11, 17, 32, 0.78)" : "rgba(255, 255, 255, 0.86)";
    for (let i = 0; i < textsToDraw.length; i++) {
      const { e, col, alpha, pxH, role } = textsToDraw[i];
      const sx = (e.x - cx) * zoom + halfW;
      const sy = (cy - e.y) * zoom + halfH;
      const fs = Math.min(Math.max(pxH * 1.15, role === "note" ? 10 : 8.5), 42);
      baseCtx.save();
      baseCtx.globalAlpha = alpha;
      baseCtx.translate(sx, sy);
      if (e.rotation) baseCtx.rotate((-e.rotation * Math.PI) / 180);
      baseCtx.font = `${role === "note" ? "700 " : "600 "}${fs}px "Malgun Gothic", sans-serif`;
      baseCtx.textBaseline = "bottom";
      const lines = (e.text || "").split(/\r?\n/);
      for (let ln = 0; ln < lines.length; ln++) {
        const txt = lines[ln];
        const yOff = ln * fs * 1.24;
        if (alpha > 0.5 && fs >= 9) {
          const tw = baseCtx.measureText(txt).width;
          baseCtx.fillStyle = haloBg;
          baseCtx.fillRect(-2, yOff - fs - 1, tw + 4, fs + 3);
        }
        baseCtx.fillStyle = col;
        baseCtx.fillText(txt, 0, yOff);
      }
      baseCtx.restore();
    }

    // Active sheet frame on top
    if (activeSheet) {
      const idx = state.sheets.findIndex((s) => s.id === activeSheet.id);
      drawSheetFrameOverlay(baseCtx, activeSheet, true, idx + 1, state.sheets.length);
    }
  }

  function draw() {
    if (baseDirty) renderBaseLayer();

    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    // Blit cached base CAD scene in <1ms!
    ctx.drawImage(baseCanvas, 0, 0, w, h);

    if (!state.doc) return;

    // Draw CAD Editor overlay when in CAD Edit tab
    if (cadEditor && cadEditor.active) {
      cadEditor.drawOverlay(ctx);
      return;
    }

    // Draw hover highlight overlay (batched)
    const hoverSet = state.pointer.hoverIds;
    if (hoverSet.size > 0) {
      const hCol =
        state.mode === "merge"
          ? "#10b981"
          : state.mode === "drop"
          ? "#ef4444"
          : state.mode === "split"
          ? "#f59e0b"
          : "#38bdf8";

      const zoom = state.cam.zoom;
      const cx = state.cam.cx;
      const cy = state.cam.cy;
      const halfW = w * 0.5;
      const halfH = h * 0.5;

      ctx.save();
      ctx.strokeStyle = hCol;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;

      for (const id of hoverSet) {
        const e = state.entitiesById.get(id);
        if (!e) continue;
        const b = e.bbox;
        if (b[0] < minx) minx = b[0];
        if (b[1] < miny) miny = b[1];
        if (b[2] > maxx) maxx = b[2];
        if (b[3] > maxy) maxy = b[3];

        if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
          ctx.moveTo((e.pts[0][0] - cx) * zoom + halfW, (cy - e.pts[0][1]) * zoom + halfH);
          for (let k = 1; k < e.pts.length; k++) {
            ctx.lineTo((e.pts[k][0] - cx) * zoom + halfW, (cy - e.pts[k][1]) * zoom + halfH);
          }
        } else if (e.type === "circle") {
          const sr = e.r * zoom;
          if (sr >= 0.4) {
            const sx = (e.x - cx) * zoom + halfW;
            const sy = (cy - e.y) * zoom + halfH;
            ctx.moveTo(sx + sr, sy);
            ctx.arc(sx, sy, sr, 0, Math.PI * 2);
          }
        }
      }
      ctx.stroke();

      // Subtle dashed bounding preview box around hovered group
      if (Number.isFinite(minx)) {
        const [bx0, byTop] = worldToScreen(minx, maxy);
        const [bx1, byBot] = worldToScreen(maxx, miny);
        ctx.fillStyle = hCol + "16";
        ctx.strokeStyle = hCol;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([5, 4]);
        ctx.fillRect(bx0 - 4, byTop - 4, (bx1 - bx0) + 8, (byBot - byTop) + 8);
        ctx.strokeRect(bx0 - 4, byTop - 4, (bx1 - bx0) + 8, (byBot - byTop) + 8);
      }
      ctx.restore();
    }

    // Draw marquee selection box
    if (state.pointer.isBoxSelecting) {
      const x = Math.min(state.pointer.startSx, state.pointer.currSx);
      const y = Math.min(state.pointer.startSy, state.pointer.currSy);
      const bw = Math.abs(state.pointer.currSx - state.pointer.startSx);
      const bh = Math.abs(state.pointer.currSy - state.pointer.startSy);
      ctx.save();
      const boxCol =
        state.mode === "merge"
          ? "#10b981"
          : state.mode === "drop"
          ? "#ef4444"
          : state.mode === "split"
          ? "#f59e0b"
          : "#38bdf8";
      ctx.fillStyle = boxCol + "26";
      ctx.strokeStyle = boxCol;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.fillRect(x, y, bw, bh);
      ctx.strokeRect(x, y, bw, bh);
      ctx.restore();
    }
  }

  function drawSheetFrameOverlay(targetCtx, sheet, isActive, sheetIdx, totalSheets) {
    const fb = sheet.frameBbox;
    const m = sheet.metrics;
    if (!fb || !m) return;
    const scale = sheet.scale;
    const ox = fb[0];
    const oy = fb[1];

    const mmToScreen = (mx, my) => worldToScreen(ox + mx * scale, oy + my * scale);
    const [pLeft, pTop] = mmToScreen(0, m.paperH);
    const [pRight, pBot] = mmToScreen(m.paperW, 0);
    const pwPx = pRight - pLeft;
    const phPx = pBot - pTop;

    targetCtx.save();
    targetCtx.fillStyle = isActive
      ? (state.darkBg ? "rgba(56, 189, 248, 0.06)" : "rgba(59, 130, 246, 0.05)")
      : (state.darkBg ? "rgba(148, 163, 184, 0.03)" : "rgba(100, 116, 139, 0.04)");
    targetCtx.fillRect(pLeft, pTop, pwPx, phPx);

    targetCtx.strokeStyle = isActive ? "#38bdf8" : "#64748b";
    targetCtx.lineWidth = isActive ? 2.2 : 1.2;
    targetCtx.setLineDash(isActive ? [] : [6, 4]);
    targetCtx.strokeRect(pLeft, pTop, pwPx, phPx);
    targetCtx.setLineDash([]);

    const [iLeft, iTop] = mmToScreen(m.innerX, m.innerY + m.innerH);
    const [iRight, iBot] = mmToScreen(m.innerX + m.innerW, m.innerY);
    targetCtx.strokeStyle = isActive ? "#0ea5e9" : "#94a3b8";
    targetCtx.lineWidth = isActive ? 1.5 : 0.9;
    targetCtx.strokeRect(iLeft, iTop, iRight - iLeft, iBot - iTop);

    // Bottom-Left Notes Box (주석란) live preview — proportionally scaled to box height
    const [nLeft, nTop] = mmToScreen(m.innerX, m.innerY + m.tbH);
    const [nRight, nBot] = mmToScreen(m.innerX + (m.notesW || 0), m.innerY);
    const nwPx = nRight - nLeft;
    const thPx = nBot - nTop;

    const fitText = (text, maxW, maxFs, minFs, weight = "600") => {
      let fs = maxFs;
      targetCtx.font = `${weight} ${fs}px "Malgun Gothic", sans-serif`;
      const tw = targetCtx.measureText(text).width;
      if (tw > maxW && tw > 0) {
        fs = Math.max(minFs, fs * (maxW / tw));
        targetCtx.font = `${weight} ${fs}px "Malgun Gothic", sans-serif`;
      }
      return fs;
    };

    if (nwPx > 36 && thPx > 14) {
      const hdrH = thPx * 0.22;
      targetCtx.fillStyle = state.darkBg ? "rgba(15, 23, 42, 0.9)" : "rgba(255, 255, 255, 0.94)";
      targetCtx.fillRect(nLeft, nTop, nwPx, thPx);

      // Header strip
      targetCtx.fillStyle = state.darkBg ? "rgba(51, 65, 85, 0.55)" : "rgba(241, 245, 249, 0.95)";
      targetCtx.fillRect(nLeft, nTop, nwPx, hdrH);

      targetCtx.strokeStyle = isActive ? "#38bdf8" : "#94a3b8";
      targetCtx.lineWidth = isActive ? 1.2 : 0.85;
      targetCtx.strokeRect(nLeft, nTop, nwPx, thPx);
      targetCtx.beginPath();
      targetCtx.moveTo(nLeft, nTop + hdrH);
      targetCtx.lineTo(nRight, nTop + hdrH);
      targetCtx.stroke();

      const padX = Math.max(5, nwPx * 0.025);
      const fsHdr = Math.max(7, Math.min(18, hdrH * 0.58));
      targetCtx.fillStyle = state.darkBg ? "#e2e8f0" : "#0f172a";
      targetCtx.font = `700 ${fsHdr}px "Malgun Gothic", sans-serif`;
      targetCtx.textAlign = "left";
      targetCtx.textBaseline = "middle";
      targetCtx.fillText("주석 / 가공 특기사항 (NOTES)", nLeft + padX, nTop + hdrH * 0.52);

      const nLines = (sheet.notes || "• 일반공차: ±0.2mm / 절곡각도: ±1°\n• 가공 후 버(Burr) 제거")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 6);

      const bodyH = thPx - hdrH;
      const bodyPadY = Math.max(4, bodyH * 0.08);
      const usableH = Math.max(bodyH - bodyPadY * 2, 10);
      const targetFs = nLines.length <= 2
        ? bodyH * 0.24
        : nLines.length <= 4
          ? bodyH * 0.18
          : bodyH * 0.14;
      const fsNote = Math.max(7, Math.min(22, targetFs));
      const lineStep = Math.min(usableH / Math.max(nLines.length, 1), fsNote * 1.48);

      targetCtx.textBaseline = "top";
      nLines.forEach((ln, idx) => {
        const isWarn = /마스킹|용접/.test(ln);
        const isBold = /마스킹|용접|스탠드|버링|사발|사라/.test(ln);
        targetCtx.fillStyle = isWarn
          ? (state.darkBg ? "#fca5a5" : "#991b1b")
          : (state.darkBg ? "#f1f5f9" : "#0f172a");
        fitText(ln, nwPx - padX * 2, fsNote, 6.5, isBold ? "700" : "500");
        targetCtx.fillText(ln, nLeft + padX, nTop + hdrH + bodyPadY + idx * lineStep);
      });
    }

    const txMm = m.innerX + m.innerW - m.tbW;
    const tyMm = m.innerY;
    const [tLeft, tTop] = mmToScreen(txMm, tyMm + m.tbH);
    const [tRight, tBot] = mmToScreen(txMm + m.tbW, tyMm);
    const twPx = tRight - tLeft;

    targetCtx.fillStyle = state.darkBg ? "rgba(15, 23, 42, 0.92)" : "rgba(255, 255, 255, 0.95)";
    targetCtx.fillRect(tLeft, tTop, twPx, thPx);
    targetCtx.strokeStyle = isActive ? "#38bdf8" : "#94a3b8";
    targetCtx.lineWidth = isActive ? 1.3 : 0.9;
    targetCtx.strokeRect(tLeft, tTop, twPx, thPx);

    if (twPx > 60 && thPx > 18) {
      const y1 = tTop + thPx * 0.38;
      const y2 = tTop + thPx * 0.69;
      const r1H = y1 - tTop;
      const r2H = y2 - y1;
      const r3H = tBot - y2;

      const xT1 = tLeft + twPx * 0.24;
      const xM1 = tLeft + twPx * 0.24;
      const xM2 = tLeft + twPx * 0.42;
      const xM3 = tLeft + twPx * 0.64;
      const xB1 = tLeft + twPx * 0.30;
      const xB2 = tLeft + twPx * 0.50;

      targetCtx.beginPath();
      targetCtx.moveTo(tLeft, y1); targetCtx.lineTo(tRight, y1);
      targetCtx.moveTo(tLeft, y2); targetCtx.lineTo(tRight, y2);
      targetCtx.moveTo(xT1, tTop); targetCtx.lineTo(xT1, y2);
      targetCtx.moveTo(xM2, y1); targetCtx.lineTo(xM2, y2);
      targetCtx.moveTo(xM3, y1); targetCtx.lineTo(xM3, y2);
      targetCtx.moveTo(xB1, y2); targetCtx.lineTo(xB1, tBot);
      targetCtx.moveTo(xB2, y2); targetCtx.lineTo(xB2, tBot);
      targetCtx.stroke();

      const showLabels = thPx >= 52;
      const fsLbl = Math.max(6.5, Math.min(12, r2H * 0.26));
      const fsTitleMax = Math.max(8, Math.min(26, r1H * (showLabels ? 0.44 : 0.54)));
      const fsValMax = Math.max(7.5, Math.min(20, r2H * (showLabels ? 0.42 : 0.52)));

      const drawCell = (x0, yTopC, x1, yBotC, label, val, maxFs, weight, col) => {
        const cw = x1 - x0;
        const ch = yBotC - yTopC;
        const pad = Math.max(4, cw * 0.04);
        if (showLabels && label) {
          targetCtx.fillStyle = state.darkBg ? "#94a3b8" : "#64748b";
          targetCtx.font = `500 ${fsLbl}px "Malgun Gothic", sans-serif`;
          targetCtx.textAlign = "left";
          targetCtx.textBaseline = "top";
          targetCtx.fillText(label, x0 + pad, yTopC + Math.max(2, ch * 0.08));
        }
        const txt = String(val || "-");
        targetCtx.fillStyle = col;
        fitText(txt, Math.max(cw - pad * 2, 12), maxFs, 6.5, weight);
        targetCtx.textAlign = "center";
        targetCtx.textBaseline = "middle";
        const vy = showLabels ? yTopC + ch * 0.64 : yTopC + ch * 0.52;
        targetCtx.fillText(txt, (x0 + x1) * 0.5, vy);
      };

      const mainCol = state.darkBg ? "#f8fafc" : "#0f172a";
      const matCol = state.darkBg ? "#7dd3fc" : "#1d4ed8";
      const finCol = sheet.finish ? (state.darkBg ? "#fca5a5" : "#991b1b") : mainCol;

      // Row 1: Project | Drawing Title
      drawCell(tLeft, tTop, xT1, y1, "프로젝트", sheet.project || "프로젝트", fsValMax, "600", mainCol);
      drawCell(xT1, tTop, tRight, y1, "도면명 / 품명", sheet.title || "도면", fsTitleMax, "700", mainCol);

      // Row 2: Material | Thickness | Quantity | Finish
      drawCell(tLeft, y1, xM1, y2, "재질", sheet.material || "-", fsValMax, "700", matCol);
      drawCell(xM1, y1, xM2, y2, "두께", sheet.thickness || "-", fsValMax, "700", matCol);
      drawCell(xM2, y1, xM3, y2, "수량", sheet.quantity || "-", fsValMax, "600", mainCol);
      drawCell(xM3, y1, tRight, y2, "표면처리 / 도장", sheet.finish || "-", fsValMax, "700", finCol);

      // Row 3: Dwg No | Scale | Paper · Date
      const orientKr = sheet.orientation === "landscape" ? "가로" : "세로";
      drawCell(tLeft, y2, xB1, tBot, "도면번호", sheet.drawingNo || `DWG-00${sheetIdx}`, fsValMax, "700", mainCol);
      drawCell(xB1, y2, xB2, tBot, "축척", sheet.scaleLabel || "NS", fsValMax * 0.92, "600", mainCol);
      drawCell(xB2, y2, tRight, tBot, "용지 · 출력날짜", `${sheet.paper} ${orientKr} · ${sheet.printDate || state.today}`, fsValMax * 0.92, "600", mainCol);
    }

    const tagText = `#${sheetIdx} ${sheet.title}  [${sheet.paper} ${sheet.orientation === "landscape" ? "가로" : "세로"} · ${sheet.scaleLabel}]`;
    targetCtx.font = `700 11.5px "Malgun Gothic", sans-serif`;
    const tagW = targetCtx.measureText(tagText).width + 14;
    const tagH = 22;
    const tagY = pTop - tagH - 4;
    targetCtx.fillStyle = isActive ? "#0284c7" : "#334155";
    targetCtx.beginPath();
    targetCtx.roundRect(pLeft, tagY, tagW, tagH, 5);
    targetCtx.fill();
    targetCtx.fillStyle = "#ffffff";
    targetCtx.textAlign = "left";
    targetCtx.textBaseline = "middle";
    targetCtx.fillText(tagText, pLeft + 7, tagY + tagH * 0.5);

    targetCtx.restore();
  }

  function drawGrid(targetCtx, w, h) {
    const targetPx = 70;
    const rawStep = targetPx / state.cam.zoom;
    const mag = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1e-4))));
    let step = mag;
    if (rawStep / mag > 5) step = mag * 10;
    else if (rawStep / mag > 2) step = mag * 5;
    else if (rawStep / mag > 1) step = mag * 2;

    const [wx0, wyTop] = screenToWorld(0, 0);
    const [wx1, wyBot] = screenToWorld(w, h);
    const startX = Math.floor(wx0 / step) * step;
    const startY = Math.floor(wyBot / step) * step;

    targetCtx.save();
    targetCtx.strokeStyle = state.darkBg ? "rgba(148, 163, 184, 0.07)" : "rgba(15, 23, 42, 0.06)";
    targetCtx.lineWidth = 1;
    targetCtx.beginPath();
    for (let x = startX; x <= wx1; x += step) {
      const [sx] = worldToScreen(x, 0);
      targetCtx.moveTo(sx, 0);
      targetCtx.lineTo(sx, h);
    }
    for (let y = startY; y <= wyTop; y += step) {
      const [, sy] = worldToScreen(0, y);
      targetCtx.moveTo(0, sy);
      targetCtx.lineTo(w, sy);
    }
    targetCtx.stroke();
    targetCtx.restore();
  }

  // =========================================================================
  // Pointer Events (Click, Hover Preview, Drag Box, Zoom, Pan)
  // =========================================================================
  function getCanvasPos(ev) {
    const rect = canvas.getBoundingClientRect();
    return [ev.clientX - rect.left, ev.clientY - rect.top];
  }

  function computeHoverIds(wx, wy) {
    const out = new Set();
    if (!state.doc || state.mode === "pan") return out;
    const active = getActiveSheet();

    if (state.mode === "select") {
      const hit = hitTestEntity(wx, wy);
      if (hit !== null) {
        const ids = expandIslandsFromSeeds([hit], state.tolerance);
        ids.forEach((id) => out.add(id));
      }
    } else if (state.mode === "merge") {
      const hit = hitTestEntity(wx, wy);
      if (hit !== null) {
        const activeSet = active ? new Set(active.entityIds) : null;
        const ids = expandIslandsFromSeeds([hit], state.tolerance, activeSet, null);
        ids.forEach((id) => out.add(id));
      }
    } else if ((state.mode === "drop" || state.mode === "split") && active) {
      const activeSet = new Set(active.entityIds);
      const hit = hitTestEntity(wx, wy, activeSet);
      if (hit !== null) {
        if (state.subClusterOverlay) {
          const found = state.subClusterOverlay.find((g) => g.includes(hit));
          if (found) {
            found.forEach((id) => out.add(id));
            return out;
          }
        }
        // Highlight just the clicked micro-island inside the active sheet (ideal for dropping 1 view/part!)
        const ii = state.entityToIsland.get(hit);
        if (ii !== undefined) {
          const isl = state.islands[ii];
          for (const id of isl.ids) {
            if (activeSet.has(id)) out.add(id);
          }
        } else {
          out.add(hit);
        }
      }
    }
    return out;
  }

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  canvas.addEventListener("mousedown", (e) => {
    if (!state.doc) return;
    const [sx, sy] = getCanvasPos(e);
    state.pointer.isDown = true;
    state.pointer.button = e.button;
    state.pointer.startSx = sx;
    state.pointer.startSy = sy;
    state.pointer.currSx = sx;
    state.pointer.currSy = sy;
    state.pointer.lastSx = sx;
    state.pointer.lastSy = sy;

    if (e.button === 1 || e.button === 2 || (!cadEditor.active && state.mode === "pan")) {
      state.pointer.isPanning = true;
      canvas.style.cursor = "grabbing";
    } else if (e.button === 0) {
      state.pointer.isBoxSelecting = false;
      if (cadEditor.active) {
        cadEditor.dragBox = null;
      }
    }
  });

  canvas.addEventListener("dblclick", (e) => {
    if (!state.doc || !cadEditor.active) return;
    const [sx, sy] = getCanvasPos(e);
    const [wx, wy] = screenToWorld(sx, sy);
    cadEditor.handleDoubleClick(wx, wy);
  });

  window.addEventListener("mousemove", (e) => {
    if (!state.doc) return;
    const [sx, sy] = getCanvasPos(e);
    const [wx, wy] = screenToWorld(sx, sy);
    state.pointer.wx = wx;
    state.pointer.wy = wy;
    els.statusCoord.textContent = `X: ${wx.toFixed(1)}, Y: ${wy.toFixed(1)}`;

    if (state.pointer.isPanning) {
      const dx = sx - state.pointer.lastSx;
      const dy = sy - state.pointer.lastSy;
      state.cam.cx -= dx / state.cam.zoom;
      state.cam.cy += dy / state.cam.zoom;
      state.pointer.lastSx = sx;
      state.pointer.lastSy = sy;
      invalidateBase();
      return;
    }

    if (cadEditor.active) {
      const isDraggingBox = state.pointer.isDown && state.pointer.button === 0 &&
        Math.hypot(sx - state.pointer.startSx, sy - state.pointer.startSy) > 6 &&
        ["select", "erase", "rect", "revcloud"].includes(cadEditor.tool);
      if (isDraggingBox) {
        state.pointer.isBoxSelecting = true;
        cadEditor.dragBox = { x0: state.pointer.startSx, y0: state.pointer.startSy, x1: sx, y1: sy };
      }
      if (e.target === canvas || isDraggingBox) {
        cadEditor.handleMouseMove(sx, sy, wx, wy, isDraggingBox);
      }
      return;
    }

    if (state.pointer.isDown && state.pointer.button === 0) {
      state.pointer.currSx = sx;
      state.pointer.currSy = sy;
      const dist = Math.hypot(sx - state.pointer.startSx, sy - state.pointer.startSy);
      if (dist > 6 && (state.mode === "merge" || state.mode === "drop" || state.mode === "split" || state.mode === "select")) {
        state.pointer.isBoxSelecting = true;
      }
      scheduleDraw();
      return;
    }

    if (e.target === canvas) {
      state.pointer.hoverIds = computeHoverIds(wx, wy);
      scheduleDraw();
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (!state.pointer.isDown) return;
    const [sx, sy] = getCanvasPos(e);

    if (state.pointer.isPanning) {
      state.pointer.isPanning = false;
      state.pointer.isDown = false;
      updateCursorForMode();
      return;
    }

    if (state.pointer.button === 0 && state.doc) {
      const [wx0, wy0] = screenToWorld(state.pointer.startSx, state.pointer.startSy);
      const [wx1, wy1] = screenToWorld(sx, sy);

      if (cadEditor.active) {
        if (state.pointer.isBoxSelecting && cadEditor.dragBox) {
          cadEditor.dragBox = null;
          cadEditor.handleBoxSelect(wx0, wy0, wx1, wy1, e.shiftKey);
        } else {
          cadEditor.dragBox = null;
          cadEditor.handleClick(wx1, wy1, e.shiftKey);
        }
      } else if (state.pointer.isBoxSelecting) {
        handleBoxAction(wx0, wy0, wx1, wy1);
      } else {
        handleClickAction(wx1, wy1);
      }
    }

    state.pointer.isDown = false;
    state.pointer.isBoxSelecting = false;
    scheduleDraw();
  });

  canvas.addEventListener("wheel", (e) => {
    if (!state.doc) return;
    e.preventDefault();
    const [sx, sy] = getCanvasPos(e);
    const [wxBefore, wyBefore] = screenToWorld(sx, sy);
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    state.cam.zoom = Math.max(0.002, Math.min(200, state.cam.zoom * factor));
    const [wxAfter, wyAfter] = screenToWorld(sx, sy);
    state.cam.cx += wxBefore - wxAfter;
    state.cam.cy += wyBefore - wyAfter;
    els.statusZoom.textContent = `줌: ${Math.round(state.cam.zoom * 100)}%`;
    invalidateBase();
  }, { passive: false });

  function handleClickAction(wx, wy) {
    const active = getActiveSheet();

    if (state.mode === "select") {
      const hit = hitTestEntity(wx, wy);
      if (hit !== null) {
        const owner = state.sheets.find((s) => s.entityIds.includes(hit));
        if (owner) {
          selectSheet(owner.id, false);
          showToast(`도곽 선택됨: ${owner.title}`);
          return;
        }
        const ids = expandIslandsFromSeeds([hit], state.tolerance);
        createSheetFromIds(ids);
        return;
      }
      const frameHit = state.sheets.find((s) => {
        const f = s.frameBbox;
        return f && wx >= f[0] && wx <= f[2] && wy >= f[1] && wy <= f[3];
      });
      if (frameHit) {
        selectSheet(frameHit.id, false);
      }
      return;
    }

    if (state.mode === "merge") {
      if (!active) {
        showToast("먼저 도형을 클릭해 도곽을 하나 만들어 주세요.");
        return;
      }
      const hit = hitTestEntity(wx, wy);
      if (hit === null) return;

      const otherSheet = state.sheets.find((s) => s.id !== active.id && s.entityIds.includes(hit));
      pushUndo();
      if (otherSheet) {
        active.entityIds = [...new Set([...active.entityIds, ...otherSheet.entityIds])];
        state.sheets = state.sheets.filter((s) => s.id !== otherSheet.id);
        recomputeSheetGeometry(active);
        renderSidebar();
        renderInspector();
        invalidateBase();
        showToast(`두 도곽을 하나로 합쳤습니다! (${active.paper} ${active.scaleLabel})`);
        return;
      }

      const activeSet = new Set(active.entityIds);
      const addIds = expandIslandsFromSeeds([hit], state.tolerance, activeSet, null);
      if (!addIds.length) return;
      active.entityIds = [...new Set([...active.entityIds, ...addIds])];
      recomputeSheetGeometry(active);
      renderSidebar();
      renderInspector();
      invalidateBase();
      showToast(`+${addIds.length}개 요소를 합쳤습니다 → ${active.paper} ${active.scaleLabel}`);
      return;
    }

    if (state.mode === "drop" || state.mode === "split") {
      if (!active) {
        showToast("먼저 수정할 도곽을 선택해 주세요.");
        return;
      }
      const idsToDrop = [...computeHoverIds(wx, wy)];
      if (!idsToDrop.length) {
        showToast("현재 도곽 안의 요소를 클릭하거나 드래그 박스로 지정하세요.");
        return;
      }
      applyDropOrSplit(active, idsToDrop, state.mode === "split");
    }
  }

  function handleBoxAction(wx0, wy0, wx1, wy1) {
    const active = getActiveSheet();

    if (state.mode === "select") {
      const ids = entitiesInWorldBox(wx0, wy0, wx1, wy1);
      if (ids.length) createSheetFromIds(ids);
      return;
    }

    if (state.mode === "merge") {
      if (!active) {
        const ids = entitiesInWorldBox(wx0, wy0, wx1, wy1);
        if (ids.length) createSheetFromIds(ids);
        return;
      }
      const ids = entitiesInWorldBox(wx0, wy0, wx1, wy1);
      const activeSet = new Set(active.entityIds);
      const added = ids.filter((id) => !activeSet.has(id));
      if (!added.length) return;
      pushUndo();
      active.entityIds = [...active.entityIds, ...added];
      recomputeSheetGeometry(active);
      renderSidebar();
      renderInspector();
      invalidateBase();
      showToast(`박스 선택으로 +${added.length}개 요소 합치기 완료!`);
      return;
    }

    if (state.mode === "drop" || state.mode === "split") {
      if (!active) return;
      const activeSet = new Set(active.entityIds);
      const picked = entitiesInWorldBox(wx0, wy0, wx1, wy1, activeSet);
      if (!picked.length) return;
      applyDropOrSplit(active, picked, state.mode === "split");
    }
  }

  function applyDropOrSplit(active, targetIds, makeNewSheet) {
    const dropSet = new Set(targetIds);
    const remaining = active.entityIds.filter((id) => !dropSet.has(id));
    if (!remaining.length) {
      showToast("모든 요소를 떨굴 수는 없습니다. 도곽 삭제를 이용해 주세요.");
      return;
    }
    pushUndo();
    active.entityIds = remaining;
    recomputeSheetGeometry(active);
    state.subClusterOverlay = null;

    if (makeNewSheet) {
      const num = state.nextSheetNum++;
      const stem = state.doc ? state.doc.stem : "도면";
      const meta = extractSheetMetadata(targetIds, `${stem} #${num}`, `DWG-${String(num).padStart(3, "0")}`);
      const newSheet = {
        id: `sheet-${Date.now()}-${num}`,
        title: meta.title,
        drawingNo: meta.drawingNo,
        material: meta.material,
        thickness: meta.thickness,
        quantity: meta.quantity,
        finish: meta.finish,
        notes: meta.notes,
        printDate: state.today,
        project: meta.project || active.project,
        author: active.author,
        checker: active.checker,
        approver: active.approver,
        paperPref: "auto",
        orientPref: "auto",
        scaleMode: "fit",
        manualScale: 10,
        offsetX: 0,
        offsetY: 0,
        entityIds: [...targetIds],
        selectedForPrint: true,
      };
      recomputeSheetGeometry(newSheet);
      state.sheets.push(newSheet);
      showToast(`분리 완료! 새 도곽 "${newSheet.title}" 생성됨`);
    } else {
      showToast(`-${targetIds.length}개 요소 떨구기 완료 → ${active.paper} ${active.scaleLabel}`);
    }

    renderSidebar();
    renderInspector();
    invalidateBase();
  }

  // =========================================================================
  // UI Mode & Controls
  // =========================================================================
  const MODE_MESSAGES = {
    select: "도형을 클릭(또는 드래그 박스)하면 가장 적합한 A4/A3 도곽이 자동으로 그려집니다.",
    merge: "합치기(+) 모드: 같은 형상의 떨어진 부분이나 다른 도곽을 클릭·드래그하여 합치세요.",
    drop: "떨구기(-) 모드: 현재 도곽에서 빼낼 다른 형상·잡선을 클릭하거나 드래그 박스로 제외하세요.",
    split: "새 도곽 분리 모드: 현재 도곽 안의 다른 형상을 클릭·드래그하면 별도 도곽으로 깔끔히 분리됩니다.",
    pan: "화면 이동 모드: 드래그하여 도면을 이동하고 휠로 확대/축소하세요.",
  };

  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll(".btn-mode").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === mode);
    });
    els.modeBanner.textContent = MODE_MESSAGES[mode] || "";
    els.modeBanner.className = `mode-banner ${mode}`;
    updateCursorForMode();
    state.pointer.hoverIds.clear();
    scheduleDraw();
  }

  function updateCursorForMode() {
    canvas.style.cursor = state.mode === "pan" ? "grab" : "crosshair";
  }

  document.querySelectorAll(".btn-mode").forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.mode));
  });

  window.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (cadEditor.active) cadEditor.undo();
      else performUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      if (cadEditor.active) cadEditor.redo();
      return;
    }
    if (cadEditor.active) {
      const k = e.key.toLowerCase();
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        cadEditor.deleteSelected();
      } else if (e.key === "F3") {
        e.preventDefault();
        cadEditor.osnap = !cadEditor.osnap;
        els.btnCadOsnap.classList.toggle("active", cadEditor.osnap);
        showToast(cadEditor.osnap ? "객체 스냅(OSNAP) 켜짐" : "객체 스냅(OSNAP) 꺼짐");
      } else if (e.key === "F8") {
        e.preventDefault();
        cadEditor.ortho = !cadEditor.ortho;
        els.btnCadOrtho.classList.toggle("active", cadEditor.ortho);
        showToast(cadEditor.ortho ? "직교 모드(Ortho) 켜짐" : "직교 모드(Ortho) 꺼짐");
      } else if (e.key === "Escape") {
        cadEditor.stepPoints = [];
        cadEditor.offsetTarget = null;
        cadEditor.setTool("select");
      } else if (k === "v") cadEditor.setTool("select");
      else if (k === "l") cadEditor.setTool("line");
      else if (k === "m") cadEditor.setTool("move");
      else if (k === "c") cadEditor.setTool("copy");
      else if (k === "t") cadEditor.setTool("text");
      else if (k === "d") cadEditor.setTool("dim");
      else if (k === "o") cadEditor.setTool("offset");
      else if (k === "f" && state.doc) fitCameraToBounds(state.doc.bounds);
      return;
    }
    if (e.key === "1") setMode("select");
    else if (e.key === "2") setMode("merge");
    else if (e.key === "3") setMode("drop");
    else if (e.key === "4") setMode("split");
    else if (e.key.toLowerCase() === "f" && state.doc) fitCameraToBounds(state.doc.bounds);
    else if (e.key === "Escape") {
      state.subClusterOverlay = null;
      invalidateBase();
      setMode("select");
    }
  });

  function updateTolerance(val) {
    const v = Math.max(1, Number(val) || 1);
    state.tolerance = v;
    els.tolSlider.value = Math.min(Number(els.tolSlider.max), v);
    els.tolInput.value = v;
    els.tolBadge.textContent = `${v} mm`;
  }

  els.tolSlider.addEventListener("input", (e) => updateTolerance(e.target.value));
  els.tolInput.addEventListener("change", (e) => updateTolerance(e.target.value));

  els.btnReclusterActive.addEventListener("click", () => {
    const active = getActiveSheet();
    if (!active) {
      showToast("먼저 도곽을 하나 선택해 주세요.");
      return;
    }
    pushUndo();
    const expanded = expandIslandsFromSeeds(active.entityIds, state.tolerance);
    active.entityIds = expanded;
    recomputeSheetGeometry(active);
    state.subClusterOverlay = null;
    renderSidebar();
    renderInspector();
    invalidateBase();
    showToast(`허용 거리 ${state.tolerance}mm 기준으로 재탐색 완료 (${expanded.length}개 요소)`);
  });

  els.btnTightenSplit.addEventListener("click", () => {
    const active = getActiveSheet();
    if (!active) {
      showToast("먼저 쪼갤 도곽을 선택해 주세요.");
      return;
    }
    // Group active sheet's entities by their underlying micro-islands -> instant color separation!
    const activeSet = new Set(active.entityIds);
    const byIsland = new Map();
    for (const id of active.entityIds) {
      const ii = state.entityToIsland.get(id) ?? -id;
      let arr = byIsland.get(ii);
      if (!arr) {
        arr = [];
        byIsland.set(ii, arr);
      }
      arr.push(id);
    }
    const groups = [...byIsland.values()].filter((g) => g.some((id) => activeSet.has(id)));
    state.subClusterOverlay = groups;
    setMode("drop");
    invalidateBase();
    showToast(`${groups.length}개의 세부 덩어리로 표시했습니다. 떨굴 부분을 클릭하세요!`);
  });

  // =========================================================================
  // Sidebar & Inspector Rendering
  // =========================================================================
  function renderSidebar() {
    els.sheetCount.textContent = String(state.sheets.length);
    if (!state.sheets.length) {
      els.sheetList.innerHTML = `
        <div class="empty-state">
          도면을 불러온 뒤<br />원하는 <strong>도형을 클릭</strong>하면<br />A4/A3 도곽이 자동 생성됩니다.
        </div>`;
      return;
    }

    els.sheetList.innerHTML = "";
    state.sheets.forEach((s, idx) => {
      const card = document.createElement("div");
      card.className = `sheet-card ${s.id === state.activeSheetId ? "active" : ""}`;
      card.innerHTML = `
        <input type="checkbox" ${s.selectedForPrint ? "checked" : ""} title="일괄 출력에 포함" />
        <div class="sheet-card-body">
          <div class="sheet-card-title">#${idx + 1} ${escapeHtml(s.title)}</div>
          <div class="sheet-card-meta">
            <span class="sheet-pill">${s.paper} ${s.orientation === "landscape" ? "가로" : "세로"}</span>
            <span class="sheet-pill">${escapeHtml(s.scaleLabel)}</span>
            <span>${s.entityIds.length}개</span>
          </div>
        </div>
        <button class="sheet-del" title="도곽 삭제">✕</button>
      `;

      const chk = card.querySelector('input[type="checkbox"]');
      chk.addEventListener("click", (e) => {
        e.stopPropagation();
        s.selectedForPrint = chk.checked;
      });
      card.querySelector(".sheet-del").addEventListener("click", (e) => {
        e.stopPropagation();
        deleteSheet(s.id);
      });
      card.addEventListener("click", () => selectSheet(s.id, true));
      els.sheetList.appendChild(card);
    });
  }

  function renderLayers() {
    if (!state.doc) return;
    els.layerCount.textContent = String(state.doc.layers.length);
    els.layerList.innerHTML = "";
    state.doc.layers.forEach((layer) => {
      const row = document.createElement("label");
      row.className = "layer-item";
      const checked = state.visibleLayers.has(layer.name);
      row.innerHTML = `
        <input type="checkbox" ${checked ? "checked" : ""} />
        <span class="layer-swatch" style="background:${layer.color}"></span>
        <span class="layer-name">${escapeHtml(layer.name)}</span>
        <span class="layer-cnt">${layer.count}</span>
      `;
      row.querySelector("input").addEventListener("change", (e) => {
        if (e.target.checked) state.visibleLayers.add(layer.name);
        else state.visibleLayers.delete(layer.name);
        invalidateBase();
      });
      els.layerList.appendChild(row);
    });
  }

  function renderInspector() {
    const s = getActiveSheet();
    if (!s) {
      els.noSheetSelected.classList.remove("hidden");
      els.sheetInspector.classList.add("hidden");
      return;
    }
    els.noSheetSelected.classList.add("hidden");
    els.sheetInspector.classList.remove("hidden");

    els.activeEntityCount.textContent = `${s.entityIds.length}개 요소`;
    setSegActive(els.paperSeg, s.paperPref || "auto");
    setSegActive(els.orientSeg, s.orientPref || "auto");
    setSegActive(els.scaleModeSeg, s.scaleMode || "standard");

    els.manualScaleRow.classList.toggle("hidden", s.scaleMode !== "manual");
    els.inputManualScale.value = s.manualScale || s.scale;

    els.metaTitle.value = s.title || "";
    els.metaDrawingNo.value = s.drawingNo || "";
    els.metaDate.value = s.printDate || state.today;
    els.metaMaterial.value = s.material || "";
    els.metaThickness.value = s.thickness || "";
    els.metaQuantity.value = s.quantity || "";
    els.metaFinish.value = s.finish || "";
    els.metaProject.value = s.project || "";
    els.metaAuthor.value = s.author || "";
    els.metaChecker.value = s.checker || "";
    els.metaApprover.value = s.approver || "";
    els.metaNotes.value = s.notes || "";
  }

  function setSegActive(container, val) {
    container.querySelectorAll("button").forEach((b) => {
      b.classList.toggle("active", b.dataset.val === val);
    });
  }

  els.paperSeg.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    const s = getActiveSheet();
    if (!btn || !s) return;
    s.paperPref = btn.dataset.val;
    recomputeSheetGeometry(s);
    renderSidebar();
    renderInspector();
    invalidateBase();
  });

  els.orientSeg.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    const s = getActiveSheet();
    if (!btn || !s) return;
    s.orientPref = btn.dataset.val;
    recomputeSheetGeometry(s);
    renderSidebar();
    renderInspector();
    invalidateBase();
  });

  els.scaleModeSeg.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    const s = getActiveSheet();
    if (!btn || !s) return;
    s.scaleMode = btn.dataset.val;
    if (s.scaleMode === "manual") s.manualScale = s.scale;
    recomputeSheetGeometry(s);
    renderSidebar();
    renderInspector();
    invalidateBase();
  });

  els.inputManualScale.addEventListener("input", () => {
    const s = getActiveSheet();
    if (!s) return;
    const v = Number(els.inputManualScale.value);
    if (v > 0) {
      s.scaleMode = "manual";
      s.manualScale = v;
      recomputeSheetGeometry(s);
      renderSidebar();
      invalidateBase();
    }
  });

  els.scalePills.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    const s = getActiveSheet();
    if (!btn || !s) return;
    s.scaleMode = "manual";
    s.manualScale = Number(btn.dataset.s);
    recomputeSheetGeometry(s);
    renderSidebar();
    renderInspector();
    invalidateBase();
  });

  document.querySelectorAll(".nudge-btns button[data-dx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const s = getActiveSheet();
      if (!s) return;
      s.offsetX = (s.offsetX || 0) + Number(btn.dataset.dx);
      s.offsetY = (s.offsetY || 0) + Number(btn.dataset.dy);
      recomputeSheetGeometry(s);
      invalidateBase();
    });
  });

  els.btnResetOffset.addEventListener("click", () => {
    const s = getActiveSheet();
    if (!s) return;
    s.offsetX = 0;
    s.offsetY = 0;
    recomputeSheetGeometry(s);
    invalidateBase();
  });

  function bindMeta(inputEl, field, persistDefault = false) {
    inputEl.addEventListener("input", () => {
      const s = getActiveSheet();
      if (!s) return;
      s[field] = inputEl.value;
      if (persistDefault) {
        state.defaults[field] = inputEl.value;
        saveDefaults();
      }
      renderSidebar();
      invalidateBase();
    });
  }

  bindMeta(els.metaTitle, "title");
  bindMeta(els.metaDrawingNo, "drawingNo");
  bindMeta(els.metaDate, "printDate");
  bindMeta(els.metaMaterial, "material");
  bindMeta(els.metaThickness, "thickness");
  bindMeta(els.metaQuantity, "quantity");
  bindMeta(els.metaFinish, "finish");
  bindMeta(els.metaProject, "project", true);
  bindMeta(els.metaAuthor, "author", true);
  bindMeta(els.metaChecker, "checker", true);
  bindMeta(els.metaApprover, "approver", true);
  bindMeta(els.metaNotes, "notes");

  // 1-click sheet-metal standard note chips
  els.noteChips.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-note]");
    const s = getActiveSheet();
    if (!btn || !s) return;
    const line = btn.dataset.note;
    const cur = (s.notes || "").trim();
    if (cur.includes(line)) {
      showToast("이미 추가된 주석입니다.");
      return;
    }
    s.notes = cur ? `${cur}\n${line}` : line;
    els.metaNotes.value = s.notes;
    invalidateBase();
  });

  els.btnApplyCommonMeta.addEventListener("click", () => {
    const s = getActiveSheet();
    if (!s) return;
    const baseNotes = (s.notes || "").trim();
    state.sheets.forEach((sh) => {
      sh.project = s.project;
      sh.author = s.author;
      sh.checker = s.checker;
      sh.approver = s.approver;
      sh.printDate = s.printDate;
      if (baseNotes && !sh.notes) {
        sh.notes = baseNotes;
      }
    });
    invalidateBase();
    showToast(`전체 ${state.sheets.length}개 도곽에 공통 항목을 일괄 적용했습니다.`);
  });

  els.selectColorMode.value = state.defaults.colorMode || "clarity";
  els.selectTextScale.value = state.defaults.textScale || "1.25";
  els.selectLineBoost.value = state.defaults.lineBoost || "1.05";
  els.chkZones.checked = state.defaults.showZones !== false;

  els.selectColorMode.addEventListener("change", () => {
    state.defaults.colorMode = els.selectColorMode.value;
    saveDefaults();
  });
  els.selectTextScale.addEventListener("change", () => {
    state.defaults.textScale = els.selectTextScale.value;
    saveDefaults();
  });
  els.selectLineBoost.addEventListener("change", () => {
    state.defaults.lineBoost = els.selectLineBoost.value;
    saveDefaults();
  });
  els.chkZones.addEventListener("change", () => {
    state.defaults.showZones = els.chkZones.checked;
    saveDefaults();
  });

  els.btnDeleteActiveSheet.addEventListener("click", () => {
    if (state.activeSheetId) deleteSheet(state.activeSheetId);
  });

  els.btnClearSheets.addEventListener("click", () => {
    if (!state.sheets.length) return;
    pushUndo();
    state.sheets = [];
    state.activeSheetId = null;
    state.nextSheetNum = 1;
    renderSidebar();
    renderInspector();
    invalidateBase();
  });

  els.btnToggleAllLayers.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!state.doc) return;
    if (state.visibleLayers.size === state.doc.layers.length) {
      state.visibleLayers.clear();
    } else {
      state.doc.layers.forEach((l) => state.visibleLayers.add(l.name));
    }
    renderLayers();
    invalidateBase();
  });

  // =========================================================================
  // Toolbar Extra Buttons
  // =========================================================================
  els.btnUndo.addEventListener("click", () => {
    if (cadEditor.active) cadEditor.undo();
    else performUndo();
  });
  if (els.btnRedo) {
    els.btnRedo.addEventListener("click", () => {
      if (cadEditor.active) cadEditor.redo();
    });
  }
  els.btnFit.addEventListener("click", () => {
    if (state.doc) fitCameraToBounds(state.doc.bounds);
  });
  els.btnTheme.addEventListener("click", () => {
    state.darkBg = !state.darkBg;
    els.btnTheme.classList.toggle("active", !state.darkBg);
    invalidateBase();
  });
  els.btnHideExcluded.addEventListener("click", () => {
    state.hideExcluded = !state.hideExcluded;
    els.btnHideExcluded.classList.toggle("active", state.hideExcluded);
    invalidateBase();
    showToast(state.hideExcluded ? "현재 도곽에 포함된 도형만 표시 중" : "전체 도면 표시 중");
  });

  els.btnAutoAll.addEventListener("click", async () => {
    if (!state.doc) {
      showToast("먼저 도면 파일을 불러와 주세요.");
      return;
    }
    setLoading(true, "도면 내 모든 형상을 자동으로 찾고 도곽을 생성하는 중...");
    try {
      if (state.backendMode === "local") {
        const res = await fetch("/api/autodetect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tolerance: state.tolerance,
            visibleLayers: [...state.visibleLayers],
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "자동 분석 실패");

        pushUndo();
        state.sheets = data.sheets.map((s) => {
          const merged = {
            ...s,
            project: s.project || state.defaults.project || "도면 정리 프로젝트",
            author: state.defaults.author || "",
            checker: state.defaults.checker || "",
            approver: state.defaults.approver || "",
            paperPref: "auto",
            orientPref: "auto",
            manualScale: s.scale,
          };
          return recomputeSheetGeometry(merged);
        });
      } else {
        // Pure-browser Netlify mode: fast JS Sweep-and-Prune clustering!
        await new Promise((r) => setTimeout(r, 20));
        const groups = window.CadClientEngine.autoDetectGroupsJS(
          state.islands,
          state.entitiesById,
          state.visibleLayers,
          state.tolerance
        );
        pushUndo();
        const stem = state.doc.stem || "도면";
        state.sheets = groups.map((ids, idx) => {
          const num = idx + 1;
          const meta = extractSheetMetadata(ids, `${stem} #${num}`, `DWG-${String(num).padStart(3, "0")}`);
          return recomputeSheetGeometry({
            id: `sheet-${Date.now()}-${num}`,
            title: meta.title,
            drawingNo: meta.drawingNo,
            material: meta.material,
            thickness: meta.thickness,
            quantity: meta.quantity,
            finish: meta.finish,
            notes: meta.notes,
            printDate: state.today,
            project: meta.project || state.defaults.project || "도면 정리 프로젝트",
            author: state.defaults.author || "",
            checker: state.defaults.checker || "",
            approver: state.defaults.approver || "",
            paperPref: "auto",
            orientPref: "auto",
            scaleMode: "fit",
            manualScale: 10,
            offsetX: 0,
            offsetY: 0,
            entityIds: ids,
            selectedForPrint: true,
          });
        });
      }
      state.nextSheetNum = state.sheets.length + 1;
      state.activeSheetId = state.sheets.length ? state.sheets[0].id : null;
      renderSidebar();
      renderInspector();
      fitCameraToBounds(state.doc.bounds);
      showToast(`총 ${state.sheets.length}개의 도곽을 자동 생성했습니다!`);
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(false);
    }
  });

  // =========================================================================
  // File Loading (DWG / DXF Upload & Sample)
  // =========================================================================
  function loadParsedDocument(doc) {
    state.doc = doc;
    state.entitiesById = new Map(doc.entities.map((e) => [e.id, e]));
    state.islands = doc.islands || doc.entities.map((e, i) => ({ iid: i, ids: [e.id], bbox: e.bbox, giant: false }));
    state.entityToIsland = new Map();
    state.islands.forEach((isl, idx) => {
      for (let k = 0; k < isl.ids.length; k++) {
        state.entityToIsland.set(isl.ids[k], idx);
      }
    });

    state.visibleLayers = new Set(doc.layers.map((l) => l.name));
    state.sheets = [];
    state.activeSheetId = null;
    state.nextSheetNum = 1;
    state.undoStack = [];
    state.subClusterOverlay = null;

    // Reset CAD editor history & ensure new custom IDs never collide with loaded IDs
    let maxEntId = 0;
    for (let i = 0; i < doc.entities.length; i++) {
      if (doc.entities[i].id > maxEntId) maxEntId = doc.entities[i].id;
    }
    nextCustomEntityId = Math.max(1000000, maxEntId + 1000);
    cadEditor.reset();
    if (cadEditor.active) setAppTab("frame");

    // Auto-calibrate proximity slider to drawing size
    const bw = Math.max(doc.bounds[2] - doc.bounds[0], 10);
    const bh = Math.max(doc.bounds[3] - doc.bounds[1], 10);
    const span = Math.max(bw, bh);
    const suggestedTol = span > 8000 ? 120 : Math.max(20, Math.min(Math.round(span * 0.015), 150));
    const maxTol = Math.max(400, Math.min(Math.round(span * 0.06), 1500));
    els.tolSlider.max = String(maxTol);
    updateTolerance(suggestedTol);

    els.welcomeCard.classList.add("hidden");
    els.docNameLabel.textContent = `${doc.filename} (${doc.entityCount.toLocaleString()}개 객체)`;
    els.statusEntities.textContent = `객체: ${doc.entityCount.toLocaleString()} · 단위형상: ${state.islands.length}개 (${doc.units})`;

    renderLayers();
    renderSidebar();
    renderInspector();
    fitCameraToBounds(doc.bounds);
    setMode("select");
    showToast(`"${doc.filename}" 불러오기 완료! 원하는 도형을 클릭하세요.`);
  }

  async function uploadFile(file) {
    if (!file) return;
    const ext = file.name.split(".").pop().toLowerCase();
    if (ext !== "dwg" && ext !== "dxf") {
      alert("DWG 또는 DXF 파일만 불러올 수 있습니다.");
      return;
    }
    setLoading(
      true,
      state.backendMode === "local"
        ? `"${file.name}" DWG 변환 및 도면 분석 중...`
        : `"${file.name}" 브라우저에서 직접 해석 중 (서버 전송 없음)...`
    );
    try {
      if (state.backendMode === "local") {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("/api/upload", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "파일을 열지 못했습니다.");
        loadParsedDocument(data);
      } else {
        const buf = await file.arrayBuffer();
        const data = ext === "dwg"
          ? await window.CadClientEngine.parseDwgInBrowser(buf, file.name)
          : window.CadClientEngine.parseDxfInBrowser(buf, file.name);
        loadParsedDocument(data);
      }
    } catch (err) {
      alert(`파일 불러오기 오류:\n${err.message}`);
    } finally {
      setLoading(false);
    }
  }

  async function loadSample() {
    setLoading(true, "테스트용 지저분한 샘플 도면을 생성하는 중...");
    try {
      if (state.backendMode === "local") {
        const res = await fetch("/api/sample", { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "샘플 생성 실패");
        loadParsedDocument(data);
      } else {
        await new Promise((r) => setTimeout(r, 20));
        const data = window.CadClientEngine.createSampleDocumentInBrowser();
        loadParsedDocument(data);
      }
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(false);
    }
  }

  els.fileInput.addEventListener("change", (e) => {
    if (e.target.files?.[0]) uploadFile(e.target.files[0]);
    e.target.value = "";
  });
  els.btnSample.addEventListener("click", loadSample);
  els.btnWelcomeSample.addEventListener("click", loadSample);

  ["dragenter", "dragover"].forEach((evt) => {
    els.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.dropOverlay.classList.remove("hidden");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    els.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      if (evt === "drop" || e.target === els.dropOverlay) {
        els.dropOverlay.classList.add("hidden");
      }
    });
  });
  els.dropZone.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) uploadFile(file);
  });

  // =========================================================================
  // PDF Preview, Direct Print, and DXF Export
  // =========================================================================
  async function requestPdfBlob(sheets, filename, download = false) {
    const res = await fetch("/api/export/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheets,
        colorMode: els.selectColorMode.value,
        textScale: Number(els.selectTextScale.value) || 1.25,
        lineBoost: Number(els.selectLineBoost.value) || 1.05,
        showZones: els.chkZones.checked,
        filename,
        download,
      }),
    });
    if (!res.ok) {
      let msg = "PDF 생성 실패";
      try {
        const j = await res.json();
        msg = j.error || msg;
      } catch (_) {}
      throw new Error(msg);
    }
    return await res.blob();
  }

  async function openPrintPreview(sheets, titleLabel, filename) {
    if (!sheets.length) {
      showToast("출력할 도곽이 없습니다. 먼저 도형을 클릭해 도곽을 만들어 주세요.");
      return;
    }
    setLoading(true, `고해상도 벡터 도면 (${sheets.length}장) 생성 중...`);
    try {
      state.previewSheets = sheets;
      state.previewTitleLabel = titleLabel;
      state.previewFilename = filename;
      if (els.modalColorMode) {
        els.modalColorMode.value = els.selectColorMode.value === "clarity" ? "clarity" : "mono";
      }

      if (state.backendMode === "local") {
        const blob = await requestPdfBlob(sheets, filename, false);
        if (state.previewBlobUrl) URL.revokeObjectURL(state.previewBlobUrl);
        state.previewBlobUrl = URL.createObjectURL(blob);
        state.previewHtml = null;
        els.pdfPreviewFrame.removeAttribute("srcdoc");
        els.pdfPreviewFrame.src = state.previewBlobUrl;
        els.printModalTitle.textContent = `${titleLabel} (${sheets.length}장 · 벡터 PDF)`;
      } else {
        // Pure-browser Netlify mode: use the verified native 300-DPI PNG print engine
        // (guarantees identical full-color crisp quality on BOTH A4 & A3 inkjets!)
        await new Promise((r) => setTimeout(r, 20));
        const printOpts = {
          colorMode: els.selectColorMode.value,
          textScale: Number(els.selectTextScale.value) || 1.25,
          lineBoost: Number(els.selectLineBoost.value) || 1.05,
          showZones: els.chkZones.checked,
        };
        const html = await window.CadClientEngine.renderSheetsToCrispPrintHtml(
          state.entitiesById,
          sheets,
          printOpts
        );
        state.previewHtml = html;
        if (state.previewBlobUrl) URL.revokeObjectURL(state.previewBlobUrl);
        state.previewBlobUrl = null;
        els.pdfPreviewFrame.removeAttribute("src");
        els.pdfPreviewFrame.srcdoc = html;
        els.printModalTitle.textContent = `${titleLabel} (${sheets.length}장 · 300 DPI 고해상도 출력)`;
      }
      els.printModal.classList.remove("hidden");
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  }

  if (els.modalColorMode) {
    els.modalColorMode.addEventListener("change", () => {
      els.selectColorMode.value = els.modalColorMode.value;
      state.defaults.colorMode = els.modalColorMode.value;
      saveDefaults();
      if (state.previewSheets?.length) {
        openPrintPreview(state.previewSheets, state.previewTitleLabel || "도면 출력 미리보기", state.previewFilename);
      }
    });
  }

  function triggerBlobDownload(blobUrl, filename) {
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  els.btnPrintCurrent.addEventListener("click", () => {
    const s = getActiveSheet();
    if (!s) return showToast("먼저 출력할 도곽을 선택해 주세요.");
    openPrintPreview([s], `도면 출력 미리보기 — ${s.title}`, `${s.drawingNo}_${s.title}.pdf`);
  });

  els.btnExportCurrentPdf.addEventListener("click", () => els.btnPrintCurrent.click());

  els.btnPrintAll.addEventListener("click", () => {
    const target = state.sheets.filter((s) => s.selectedForPrint);
    if (!target.length) return showToast("출력할 도곽이 없습니다.");
    const stem = state.doc ? state.doc.stem : "도면";
    openPrintPreview(target, `전체 일괄 출력 미리보기`, `${stem}_전체도곽_${state.today}.pdf`);
  });

  els.btnDownloadCurrentPdf.addEventListener("click", async () => {
    const s = getActiveSheet();
    if (!s) return;
    setLoading(true, `300 DPI 고해상도 ${s.paper} PDF 생성 중...`);
    try {
      const fname = `${s.drawingNo}_${s.title}.pdf`;
      let blob;
      if (state.backendMode === "local") {
        blob = await requestPdfBlob([s], fname, true);
      } else {
        await new Promise((r) => setTimeout(r, 20));
        blob = await window.CadClientEngine.renderSheetsToImagePdfBlob(state.entitiesById, [s], {
          colorMode: els.selectColorMode.value,
          textScale: Number(els.selectTextScale.value) || 1.25,
          lineBoost: Number(els.selectLineBoost.value) || 1.05,
          showZones: els.chkZones.checked,
        });
      }
      const url = URL.createObjectURL(blob);
      triggerBlobDownload(url, fname);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast(`300 DPI PDF 저장 완료: ${fname}`);
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  });

  async function downloadPngForSheet(sheet, sheetIndex = 1, totalSheets = 1) {
    if (!sheet) return;
    setLoading(true, `300 DPI 초고해상도 ${sheet.paper} PNG 이미지 생성 중...`);
    try {
      await new Promise((r) => setTimeout(r, 20));
      const blob = await window.CadClientEngine.renderSheetToPngBlob(
        state.entitiesById,
        sheet,
        sheetIndex,
        totalSheets,
        {
          colorMode: els.selectColorMode.value,
          textScale: Number(els.selectTextScale.value) || 1.25,
          lineBoost: Number(els.selectLineBoost.value) || 1.05,
          showZones: els.chkZones.checked,
          dpi: 300,
        }
      );
      const fname = `${sheet.drawingNo}_${sheet.title}_${sheet.paper}_300DPI.png`;
      const url = URL.createObjectURL(blob);
      triggerBlobDownload(url, fname);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast(`300 DPI ${sheet.paper} PNG 저장 완료! (Windows 사진 뷰어 등에서 바로 인쇄 가능)`);
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  }

  if (els.btnDownloadCurrentPng) {
    els.btnDownloadCurrentPng.addEventListener("click", () => {
      const s = getActiveSheet();
      if (!s) return showToast("먼저 도곽을 선택해 주세요.");
      const idx = state.sheets.findIndex((x) => x.id === s.id) + 1;
      downloadPngForSheet(s, idx || 1, state.sheets.length || 1);
    });
  }

  if (els.btnModalDownloadPng) {
    els.btnModalDownloadPng.addEventListener("click", async () => {
      const list = state.previewSheets?.length ? state.previewSheets : (getActiveSheet() ? [getActiveSheet()] : []);
      if (!list.length) return;
      if (list.length === 1) {
        const idx = state.sheets.findIndex((x) => x.id === list[0].id) + 1;
        await downloadPngForSheet(list[0], idx || 1, state.sheets.length || 1);
        return;
      }
      setLoading(true, `전체 ${list.length}장 300 DPI PNG 일괄 생성 중...`);
      try {
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          setLoading(true, `300 DPI PNG 생성 중 (${i + 1} / ${list.length}): ${s.title}`);
          await new Promise((r) => setTimeout(r, 40));
          const blob = await window.CadClientEngine.renderSheetToPngBlob(
            state.entitiesById,
            s,
            i + 1,
            list.length,
            {
              colorMode: els.selectColorMode.value,
              textScale: Number(els.selectTextScale.value) || 1.25,
              lineBoost: Number(els.selectLineBoost.value) || 1.05,
              showZones: els.chkZones.checked,
              dpi: 300,
            }
          );
          const fname = `${String(i + 1).padStart(2, "0")}_${s.drawingNo}_${s.title}_${s.paper}_300DPI.png`;
          const url = URL.createObjectURL(blob);
          triggerBlobDownload(url, fname);
          setTimeout(() => URL.revokeObjectURL(url), 8000);
          await new Promise((r) => setTimeout(r, 180));
        }
        showToast(`총 ${list.length}장 300 DPI PNG 저장 완료! (Windows 사진 뷰어에서 모두 선택 후 일괄 인쇄 가능)`, 4500);
      } catch (err) {
        alert(err.message);
      } finally {
        setLoading(false);
      }
    });
  }

  els.btnDownloadCurrentDxf.addEventListener("click", async () => {
    const s = getActiveSheet();
    if (!s) return;
    setLoading(true, "도곽이 포함된 DXF 파일 생성 중...");
    try {
      let blob;
      if (state.backendMode === "local") {
        const res = await fetch("/api/export/dxf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sheet: s }),
        });
        if (!res.ok) throw new Error("DXF 생성 실패");
        blob = await res.blob();
      } else {
        blob = window.CadClientEngine.exportSheetToDxfInBrowser(state.entitiesById, s);
      }
      const url = URL.createObjectURL(blob);
      triggerBlobDownload(url, `${s.drawingNo}_${s.title}_도곽.dxf`);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast("정리된 DXF 저장 완료!");
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  });

  function printVectorCleanly() {
    if (state.previewHtml) {
      const w = window.open("", "_blank");
      if (w) {
        w.document.open();
        w.document.write(state.previewHtml);
        w.document.close();
        w.focus();
        setTimeout(() => {
          try { w.print(); } catch (_) {}
        }, 300);
        return;
      }
    }
    try {
      els.pdfPreviewFrame.contentWindow.focus();
      els.pdfPreviewFrame.contentWindow.print();
    } catch (_) {
      if (state.previewBlobUrl) window.open(state.previewBlobUrl, "_blank");
    }
  }

  els.btnBrowserPrint.addEventListener("click", printVectorCleanly);

  // Local Windows Mode: 1-Click Windows Native Photo Print (300 DPI PNG -> bypasses Chrome/Edge A3 bug completely!)
  if (els.btnNativeWindowsPrint) {
    els.btnNativeWindowsPrint.addEventListener("click", async () => {
      const list = state.previewSheets?.length ? state.previewSheets : (getActiveSheet() ? [getActiveSheet()] : []);
      if (!list.length) return;
      setLoading(true, `300 DPI 고해상도 인쇄 이미지 생성 중 (${list.length}장)...`);
      try {
        const images = [];
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          await new Promise((r) => setTimeout(r, 20));
          const canvas = window.CadClientEngine.renderSheetToHighResCanvas(
            state.entitiesById,
            s,
            i + 1,
            list.length,
            {
              colorMode: els.selectColorMode.value,
              textScale: Number(els.selectTextScale.value) || 1.25,
              lineBoost: Number(els.selectLineBoost.value) || 1.05,
              showZones: els.chkZones.checked,
              dpi: 300,
            }
          );
          images.push({
            name: `${String(i + 1).padStart(2, "0")}_${s.drawingNo}_${s.title}_${s.paper}.png`,
            dataUrl: canvas.toDataURL("image/png"),
          });
        }
        const res = await fetch("/api/print/native-png", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ images }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Windows 인쇄 호출 실패");
        showToast(data.message, 4500);
      } catch (err) {
        alert(err.message);
      } finally {
        setLoading(false);
      }
    });
  }

  els.btnModalDownloadPdf.addEventListener("click", async () => {
    if (state.backendMode === "local") {
      if (state.previewBlobUrl) {
        triggerBlobDownload(state.previewBlobUrl, state.previewFilename);
        showToast(`PDF 다운로드 완료: ${state.previewFilename}`);
      }
      return;
    }
    if (!state.previewSheets?.length) return;
    setLoading(true, `300 DPI 고해상도 PDF (${state.previewSheets.length}장) 생성 중...`);
    try {
      await new Promise((r) => setTimeout(r, 20));
      const pdfBlob = await window.CadClientEngine.renderSheetsToImagePdfBlob(state.entitiesById, state.previewSheets, {
        colorMode: els.selectColorMode.value,
        textScale: Number(els.selectTextScale.value) || 1.25,
        lineBoost: Number(els.selectLineBoost.value) || 1.05,
        showZones: els.chkZones.checked,
      });
      const url = URL.createObjectURL(pdfBlob);
      triggerBlobDownload(url, state.previewFilename);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast(`300 DPI PDF 저장 완료: ${state.previewFilename}`);
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  });

  // =========================================================================
  // Modals & ODA Settings
  // =========================================================================
  document.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => {
      $(el.dataset.close).classList.add("hidden");
    });
  });

  els.btnSettings.addEventListener("click", () => {
    els.odaSaveMsg.textContent = "";
    els.settingsModal.classList.remove("hidden");
  });

  els.btnSaveOda.addEventListener("click", async () => {
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ odaPath: els.inputOdaPath.value }),
    });
    const data = await res.json();
    updateOdaBadge(data);
    els.odaSaveMsg.textContent = data.odaDetected
      ? "✅ ODAFileConverter 확인 완료! DWG 파일을 바로 불러올 수 있습니다."
      : "⚠ 지정한 경로에서 ODAFileConverter.exe를 찾지 못했습니다.";
  });

  function updateOdaBadge(status) {
    if (status.odaDetected) {
      els.statusOda.textContent = "✓ ODA 감지됨 (DWG 직접 지원)";
      els.statusOda.className = "oda-badge ok";
    } else {
      els.statusOda.textContent = "⚠ ODA 미설치 (DXF 전용 / 설정 필요)";
      els.statusOda.className = "oda-badge warn";
    }
    els.inputOdaPath.value = status.odaPath || "";
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // =========================================================================
  // CAD Editor Integration (19 Tools Bridge + Tab Switching + Sync)
  // =========================================================================
  let nextCustomEntityId = 1000000;
  let syncTimer = null;

  function makeNewEntity(raw) {
    const id = nextCustomEntityId++;
    const col = raw.color || "#f8fafc";
    const isColored = col.toLowerCase() !== "#f8fafc" && col.toLowerCase() !== "#ffffff";
    const e = {
      id,
      type: raw.type || "polyline",
      role: raw.role || "geometry",
      layer: raw.layer || "EDIT",
      color: col,
      customColor: raw.customColor ?? isColored,
      dashed: !!raw.dashed,
      closed: !!raw.closed,
      ...raw,
      id,
    };
    return window.CadEditor.recomputeEntityBbox(e);
  }

  function syncAfterMutation(added = [], removed = [], modifiedIds = []) {
    if (!state.doc) return;
    const touchedSheets = new Set();

    // 1. Ensure any new layer is visible & registered
    const existingLayers = new Set(state.doc.layers.map((l) => l.name));
    for (const e of added) {
      if (!state.visibleLayers.has(e.layer)) state.visibleLayers.add(e.layer);
      if (!existingLayers.has(e.layer)) {
        state.doc.layers.push({ name: e.layer, color: e.color, count: 1, visible: true });
        existingLayers.add(e.layer);
      }
      // Register new micro-island for hit-testing & clustering
      const idx = state.islands.length;
      state.islands.push({ iid: idx, ids: [e.id], bbox: [...e.bbox], giant: false });
      state.entityToIsland.set(e.id, idx);

      // Auto-include newly created entity in any enclosing 도곽 sheet so it prints right away!
      for (const sh of state.sheets) {
        const fb = sh.frameBbox;
        if (fb && e.cx >= fb[0] && e.cx <= fb[2] && e.cy >= fb[1] && e.cy <= fb[3]) {
          if (!sh.entityIds.includes(e.id)) {
            sh.entityIds.push(e.id);
            touchedSheets.add(sh);
          }
        }
      }
    }

    // 2. Remove deleted IDs from islands & sheets
    if (removed.length) {
      const remSet = new Set(removed.map((e) => e.id));
      for (const id of remSet) {
        const ii = state.entityToIsland.get(id);
        if (ii !== undefined && state.islands[ii]) {
          state.islands[ii].ids = state.islands[ii].ids.filter((x) => !remSet.has(x));
          if (!state.islands[ii].ids.length) {
            state.islands[ii].bbox = [Infinity, Infinity, -Infinity, -Infinity];
          }
        }
        state.entityToIsland.delete(id);
      }
      for (const sh of state.sheets) {
        const beforeLen = sh.entityIds.length;
        sh.entityIds = sh.entityIds.filter((id) => !remSet.has(id));
        if (sh.entityIds.length !== beforeLen && sh.entityIds.length > 0) {
          touchedSheets.add(sh);
        }
      }
    }

    // 3. Update island bboxes & enclosing sheets for modified entities (handles move/rotate/scale/undo/redo)
    const modSet = new Set([...modifiedIds, ...cadEditor.selectedIds]);
    for (const id of modSet) {
      const e = state.entitiesById.get(id);
      const ii = state.entityToIsland.get(id);
      if (e && ii !== undefined && state.islands[ii] && state.islands[ii].ids.length) {
        state.islands[ii].bbox = computeEntitiesBbox(state.islands[ii].ids);
      }
    }
    if (modifiedIds.length) {
      const mSet = new Set(modifiedIds);
      for (const sh of state.sheets) {
        if (sh.entityIds.some((id) => mSet.has(id))) touchedSheets.add(sh);
      }
    }
    for (const sh of touchedSheets) {
      if (sh.entityIds.length > 0) recomputeSheetGeometry(sh);
    }

    state.doc.entityCount = state.doc.entities.length;
    els.statusEntities.textContent = `객체: ${state.doc.entityCount.toLocaleString()} · 단위형상: ${state.islands.length}개 (${state.doc.units})`;
    renderLayers();
    renderSidebar();
    invalidateBase();

    // Sync edited entities to local Python server if running locally
    if (state.backendMode === "local") {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        fetch("/api/sync-entities", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entities: state.doc.entities }),
        }).catch(() => {});
      }, 400);
    }
  }

  const cadEditor = new window.CadEditor.CadEditorController({
    state,
    worldToScreen,
    screenToWorld,
    hitTestEntity,
    entitiesInWorldBox,
    invalidateBase,
    scheduleDraw,
    showToast,
    syncAfterMutation,
    makeNewEntity,
  });

  const CAD_TOOL_HINTS = {
    select: "CAD 선택: 클릭·드래그로 선택, Shift+클릭 다중선택, 텍스트 더블클릭으로 즉시 수정 (Delete: 삭제)",
    erase: "삭제 모드: 지울 선·원·주석을 클릭하거나 드래그 박스로 지우세요.",
    move: "이동 모드: 객체 선택 후 기준점 클릭 → 목표점 클릭 (스냅/직교 지원)",
    copy: "복사 모드: 객체 선택 후 기준점 클릭 → 붙여넣을 위치들을 계속 클릭 (Esc 종료)",
    mirror: "대칭 축 모드: 선택 객체를 반전시킬 대칭 축의 2점을 클릭하세요 (또는 우측 좌우/상하 반전)",
    text: "텍스트 추가: 글자를 넣을 위치를 클릭하세요.",
    leader: "화살표 지시선: 화살표 끝점(구멍/모서리) 클릭 → 주석 위치 클릭",
    dim: "길이 치수: 시작점 클릭 → 끝점 클릭 → 치수선 위치 클릭 (스냅 자동 적용)",
    dim_dia: "지름(Ø) 치수: 원(홀) 클릭 → 치수 글자를 놓을 위치 클릭",
    dim_ang: "각도(°) 치수: 꼭짓점 클릭 → 첫 번째 변 클릭 → 두 번째 변 클릭",
    revcloud: "수정 구름마크: 강조할 영역을 드래그하거나 두 모서리를 클릭하세요.",
    line: "선 그리기: 시작점 클릭 → 끝점 클릭 (연속 작도 · Esc 종료 · F8 직교)",
    rect: "사각형: 대각선 두 모서리를 클릭하거나 드래그하세요.",
    circle: "원 그리기: 중심 클릭 → 반지름 위치 클릭 (또는 우측 패널에서 지름 Ø 직접 입력)",
    trim: "자르기(Trim): 교차선 밖으로 삐져나온 부분을 클릭하면 교차점까지 깔끔히 잘립니다.",
    extend: "연장(Extend): 직선의 연장할 끝쪽을 클릭하면 만나는 경계선까지 연장됩니다.",
    offset: "오프셋(간격 띄우기): 기준 선·원 클릭 → 띄울 방향(안쪽/바깥쪽) 클릭",
    measure: "측정 도구: 두 점(거리·각도) 또는 원(지름·둘레)을 클릭하세요. 선택 시 총 절단 길이도 계산됩니다.",
  };

  cadEditor.onUiChange = (ed) => {
    document.querySelectorAll("[data-cad-tool]").forEach((b) => {
      b.classList.toggle("active", b.dataset.cadTool === ed.tool);
    });
    if (ed.active) {
      els.modeBanner.textContent = CAD_TOOL_HINTS[ed.tool] || "";
      els.modeBanner.className = "mode-banner split";
    }
    els.cadSelCount.textContent = `${ed.selectedIds.size}개 선택`;

    // Show total cut length whenever lines/circles are selected! (#18)
    const { total, count } = ed.computeSelectedTotalLength();
    if (count > 0) {
      els.cadCutLenBox.classList.remove("hidden");
      els.cadCutLenVal.textContent = `${total.toFixed(1)} mm (${(total / 1000).toFixed(3)} M)`;
    } else {
      els.cadCutLenBox.classList.add("hidden");
    }

    // Show inline text editor when a text entity is selected (#7)
    const selTexts = [...ed.selectedIds].map((id) => state.entitiesById.get(id)).filter((e) => e && e.type === "text");
    if (selTexts.length >= 1) {
      els.cadTextEditSection.classList.remove("hidden");
      els.cadEditTextVal.value = selTexts[0].text || "";
      els.cadEditTextH.value = selTexts[0].height || 14;
      els.cadEditTextRot.value = selTexts[0].rotation || 0;
    } else {
      els.cadTextEditSection.classList.add("hidden");
    }

    if (ed.measureResult?.summary) {
      els.cadMeasureBox.textContent = `📏 ${ed.measureResult.summary}`;
    }
  };

  function setAppTab(tab) {
    const isEdit = tab === "edit";
    els.tabFrame.classList.toggle("active", !isEdit);
    els.tabEdit.classList.toggle("active", isEdit);
    els.cadRibbon.classList.toggle("hidden", !isEdit);
    els.cadInspector.classList.toggle("hidden", !isEdit);
    els.frameModeGroup.classList.toggle("hidden", isEdit);
    els.frameToolsDivider.classList.toggle("hidden", isEdit);
    if (els.btnRedo) els.btnRedo.classList.toggle("hidden", !isEdit);

    if (isEdit) {
      els.noSheetSelected.classList.add("hidden");
      els.sheetInspector.classList.add("hidden");
      if (state.backendMode === "local") els.btnExportFullDwg.classList.remove("hidden");
    } else {
      renderInspector();
    }

    cadEditor.setActive(isEdit);
    if (!isEdit) setMode(state.mode);
    resizeCanvas();
  }

  els.tabFrame.addEventListener("click", () => setAppTab("frame"));
  els.tabEdit.addEventListener("click", () => {
    if (!state.doc) return showToast("먼저 도면 파일을 불러오거나 샘플 도면을 열어주세요.");
    setAppTab("edit");
  });

  // Wire CAD Ribbon buttons
  document.querySelectorAll("[data-cad-tool]").forEach((btn) => {
    btn.addEventListener("click", () => cadEditor.setTool(btn.dataset.cadTool));
  });
  els.btnCadOsnap.addEventListener("click", () => {
    cadEditor.osnap = !cadEditor.osnap;
    els.btnCadOsnap.classList.toggle("active", cadEditor.osnap);
  });
  els.btnCadOrtho.addEventListener("click", () => {
    cadEditor.ortho = !cadEditor.ortho;
    els.btnCadOrtho.classList.toggle("active", cadEditor.ortho);
  });

  // Wire CAD Inspector Transform & Style controls
  document.querySelectorAll("[data-cad-rot]").forEach((btn) => {
    btn.addEventListener("click", () => cadEditor.rotateSelectedBy(Number(btn.dataset.cadRot)));
  });
  els.btnCadRotCustom.addEventListener("click", () => cadEditor.rotateSelectedBy(Number(els.cadRotInput.value) || 0));
  els.btnCadMirrorH.addEventListener("click", () => cadEditor.mirrorSelected("h", els.chkMirrorKeep.checked));
  els.btnCadMirrorV.addEventListener("click", () => cadEditor.mirrorSelected("v", els.chkMirrorKeep.checked));
  els.btnCadScaleApply.addEventListener("click", () => cadEditor.scaleSelected(Number(els.cadScaleInput.value) || 1));
  els.btnCadDeleteSel.addEventListener("click", () => cadEditor.deleteSelected());
  els.btnCadApplyText.addEventListener("click", () => {
    cadEditor.updateSelectedText(els.cadEditTextVal.value, Number(els.cadEditTextH.value), Number(els.cadEditTextRot.value));
  });

  let pickedCadColor = "#f8fafc";
  els.cadColorSwatches.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-col]");
    if (!btn) return;
    pickedCadColor = btn.dataset.col;
    cadEditor.defaultColor = pickedCadColor;
    els.cadColorSwatches.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
  });
  els.cadStyleRole.addEventListener("change", () => { cadEditor.defaultRole = els.cadStyleRole.value; });
  els.cadStyleLine.addEventListener("change", () => { cadEditor.defaultDashed = els.cadStyleLine.value === "dashed"; });
  els.btnCadApplyStyle.addEventListener("click", () => {
    cadEditor.applyStyleToSelected({
      color: pickedCadColor,
      dashed: els.cadStyleLine.value === "dashed",
      role: els.cadStyleRole.value,
    });
  });

  els.cadDefaultTextH.addEventListener("change", () => { cadEditor.defaultTextHeight = Math.max(1, Number(els.cadDefaultTextH.value) || 14); });
  els.cadOffsetDist.addEventListener("change", () => { cadEditor.defaultOffsetDist = Math.max(0.1, Number(els.cadOffsetDist.value) || 10); });

  els.btnCadAddExactCircle.addEventListener("click", () => {
    const dia = Number(els.cadQuickDia.value);
    if (!(dia > 0)) return;
    const center = cadEditor.stepPoints[0] || [state.cam.cx, state.cam.cy];
    const circ = makeNewEntity({
      type: "circle", role: cadEditor.defaultRole, layer: "EDIT", color: cadEditor.defaultColor,
      dashed: cadEditor.defaultDashed, x: +center[0].toFixed(3), y: +center[1].toFixed(3), r: +(dia * 0.5).toFixed(3),
    });
    cadEditor.addEntities([circ]);
    cadEditor.stepPoints = [];
    showToast(`지름 Ø${dia}mm 원 생성 완료!`);
  });

  // Full Edited Drawing DXF & DWG Export (#19)
  els.btnExportFullDxf.addEventListener("click", () => {
    if (!state.doc) return;
    const fname = `${state.doc.stem || "drawing"}_편집본.dxf`;
    const blob = window.CadEditor.exportAllEntitiesToDxfBlob(state.doc.entities, fname);
    const url = URL.createObjectURL(blob);
    triggerBlobDownload(url, fname);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast(`편집본 전체 DXF 저장 완료: ${fname}`);
  });

  els.btnExportFullDwg.addEventListener("click", async () => {
    if (!state.doc || state.backendMode !== "local") return;
    setLoading(true, "ODA 변환기로 편집본을 DWG 파일로 저장하는 중...");
    try {
      const fname = `${state.doc.stem || "drawing"}_편집본.dwg`;
      const dxfBlob = window.CadEditor.exportAllEntitiesToDxfBlob(state.doc.entities, "edited.dxf");
      const dxfText = await dxfBlob.text();
      const res = await fetch("/api/export/edited-dwg", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dxfText, filename: fname }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "DWG 저장 실패");
      }
      const dwgBlob = await res.blob();
      const url = URL.createObjectURL(dwgBlob);
      triggerBlobDownload(url, fname);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast(`편집본 DWG 저장 완료: ${fname}`);
    } catch (err) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  });

  // =========================================================================
  // Init
  // =========================================================================
  async function init() {
    resizeCanvas();
    window.addEventListener("resize", resizeCanvas);
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch("/api/status", { signal: ctrl.signal });
      clearTimeout(timer);
      const ct = res.headers.get("content-type") || "";
      if (res.ok && ct.includes("application/json")) {
        const status = await res.json();
        state.backendMode = "local";
        if (status.today) state.today = status.today;
        updateOdaBadge(status);
        // Show 1-click Windows Native Photo Print button & ODA settings in local mode
        els.btnSettings.classList.remove("hidden");
        if (els.btnNativeWindowsPrint) els.btnNativeWindowsPrint.classList.remove("hidden");
        if (els.btnModalDownloadPng) {
          els.btnModalDownloadPng.classList.remove("btn-success");
          els.btnModalDownloadPng.classList.add("btn-secondary");
          els.btnModalDownloadPng.textContent = "🖼️ PNG 저장";
        }
        if (els.printTipBar) {
          els.printTipBar.innerHTML =
            "💡 <strong>로컬 직출력 모드:</strong> <strong>[🖨 Windows 선명 인쇄]</strong>를 누르면 Edge/Chrome을 거치지 않고 Windows 기본 사진 인쇄 창이 바로 열려 A3·A4 모두 최고 화질로 출력됩니다.";
        }
        return;
      }
    } catch (_) {}

    // Pure-browser static mode (Netlify)
    state.backendMode = "browser";
    els.statusOda.textContent = "✓ 웹 독립 실행 모드 (DWG · DXF · 300DPI 출력)";
    els.statusOda.className = "oda-badge ok";
    els.btnSettings.classList.add("hidden");
    if (els.btnNativeWindowsPrint) els.btnNativeWindowsPrint.classList.add("hidden");
  }

  init();
})();
