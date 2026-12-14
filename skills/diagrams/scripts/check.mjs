#!/usr/bin/env node
// Static HTML + inline SVG checker for skills/diagrams.
// Zero dependencies (Node built-ins only). Validates document structure,
// accessible SVG contract, global ID uniqueness, viewBox bounds, node overlaps,
// orthogonal connectors, perpendicular non-corner ports, mask-before-node,
// label-to-connector clearance, callout-leader vs. mask collisions, and
// per-character text-width fit on both node boxes and arrow-label masks.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const DEF_TAGS = new Set(["defs", "marker", "pattern", "clippath", "mask", "symbol"]);
const PAPER_FILLS = new Set(["#f5f5f5", "#f5f5f5ff", "rgb(245,245,245)", "var(--paper)"]);
const XML_NS_RE = /^https?:\/\/www\.w3\.org\/(2000\/svg|1999\/xlink|1999\/xhtml)/i;

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function stripComments(src) {
  return src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
}

function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? "");
  }
  if (attrs.style) {
    for (const part of attrs.style.split(";")) {
      const idx = part.indexOf(":");
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim().toLowerCase();
      const v = part.slice(idx + 1).trim();
      if (k && !(k in attrs)) attrs[k] = v;
    }
  }
  return attrs;
}

function num(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s.endsWith("%")) return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

function normColor(v) {
  if (!v) return "";
  return v.trim().toLowerCase().replace(/\s+/g, "");
}

function hasVisibleStroke(attrs) {
  const s = normColor(attrs.stroke);
  if (!s || s === "none" || s === "transparent") return false;
  const w = num(attrs["stroke-width"]);
  if (w !== null && w <= 0) return false;
  const op = num(attrs["stroke-opacity"]);
  if (op !== null && op <= 0) return false;
  return true;
}

function parseTranslate(transform) {
  if (!transform) return { dx: 0, dy: 0 };
  let dx = 0;
  let dy = 0;
  const re = /translate\(\s*([+-]?\d*\.?\d+)(?:[\s,]+([+-]?\d*\.?\d+))?\s*\)/g;
  let m;
  while ((m = re.exec(transform)) !== null) {
    dx += parseFloat(m[1]);
    dy += m[2] != null ? parseFloat(m[2]) : 0;
  }
  return { dx, dy };
}

function lineAt(src, index) {
  let line = 1;
  for (let i = 0; i < index && i < src.length; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

function isWideChar(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6)
  );
}

function estimateTextWidth(text, attrs) {
  const fontSize = num(attrs["font-size"]) ?? 12;
  const fam = (attrs["font-family"] ?? "").toLowerCase();
  const isMono = fam.includes("mono") || fam.includes("courier") || fam.includes("menlo");
  const isSerif = !isMono && fam.includes("serif") && !fam.includes("sans-serif");
  const latinAdvance = isMono ? 0.62 : isSerif ? 0.50 : 0.60;

  let letterSpacing = 0;
  const lsRaw = attrs["letter-spacing"];
  if (lsRaw) {
    const trimmed = lsRaw.trim().toLowerCase();
    if (trimmed.endsWith("em")) {
      const em = parseFloat(trimmed);
      if (Number.isFinite(em)) letterSpacing = em * fontSize;
    } else {
      const px = parseFloat(trimmed);
      if (Number.isFinite(px)) letterSpacing = px;
    }
  }

  let width = 0;
  let count = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    // Ignore combining diacritical marks
    if (cp >= 0x0300 && cp <= 0x036f) continue;
    width += (isWideChar(cp) ? 1.0 : latinAdvance) * fontSize;
    count++;
  }
  if (count > 1 && letterSpacing > 0) {
    width += (count - 1) * letterSpacing;
  }
  return { width, fontSize };
}

function parsePathSegments(d) {
  const tokens = d.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/g);
  if (!tokens) return null;
  const segments = [];
  let i = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  const nextNum = () => {
    if (i >= tokens.length) return null;
    const v = parseFloat(tokens[i++]);
    return Number.isFinite(v) ? v : null;
  };

  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++];
    } else if (!cmd) {
      return null;
    }
    const rel = cmd === cmd.toLowerCase();
    const u = cmd.toUpperCase();

    if (u === "M") {
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      sx = cx;
      sy = cy;
      cmd = rel ? "l" : "L";
    } else if (u === "L") {
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      const nx = rel ? cx + x : x;
      const ny = rel ? cy + y : y;
      segments.push({ kind: "line", x1: cx, y1: cy, x2: nx, y2: ny });
      cx = nx;
      cy = ny;
    } else if (u === "H") {
      const x = nextNum();
      if (x === null) break;
      const nx = rel ? cx + x : x;
      segments.push({ kind: "line", x1: cx, y1: cy, x2: nx, y2: cy });
      cx = nx;
    } else if (u === "V") {
      const y = nextNum();
      if (y === null) break;
      const ny = rel ? cy + y : y;
      segments.push({ kind: "line", x1: cx, y1: cy, x2: cx, y2: ny });
      cy = ny;
    } else if (u === "Q") {
      const qx = nextNum();
      const qy = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      const nx = rel ? cx + x : x;
      const ny = rel ? cy + y : y;
      segments.push({ kind: "curve", x1: cx, y1: cy, x2: nx, y2: ny });
      cx = nx;
      cy = ny;
    } else if (u === "T") {
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      const nx = rel ? cx + x : x;
      const ny = rel ? cy + y : y;
      segments.push({ kind: "curve", x1: cx, y1: cy, x2: nx, y2: ny });
      cx = nx;
      cy = ny;
    } else if (u === "C") {
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      const nx = rel ? cx + x : x;
      const ny = rel ? cy + y : y;
      segments.push({ kind: "curve", x1: cx, y1: cy, x2: nx, y2: ny });
      cx = nx;
      cy = ny;
    } else if (u === "S") {
      nextNum();
      nextNum();
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      const nx = rel ? cx + x : x;
      const ny = rel ? cy + y : y;
      segments.push({ kind: "curve", x1: cx, y1: cy, x2: nx, y2: ny });
      cx = nx;
      cy = ny;
    } else if (u === "A") {
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      const nx = rel ? cx + x : x;
      const ny = rel ? cy + y : y;
      segments.push({ kind: "curve", x1: cx, y1: cy, x2: nx, y2: ny });
      cx = nx;
      cy = ny;
    } else if (u === "Z") {
      if (Math.hypot(sx - cx, sy - cy) > 0.5) {
        segments.push({ kind: "line", x1: cx, y1: cy, x2: sx, y2: sy });
      }
      cx = sx;
      cy = sy;
      cmd = "";
    } else {
      break;
    }
  }
  return segments;
}

function rectContains(outer, inner, tol = 1) {
  return (
    inner.x >= outer.x - tol &&
    inner.y >= outer.y - tol &&
    inner.x + inner.w <= outer.x + outer.w + tol &&
    inner.y + inner.h <= outer.y + outer.h + tol
  );
}

function rectOverlap(a, b) {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return { ox, oy };
}

function pointInRect(px, py, r, pad = 0) {
  return px >= r.x - pad && px <= r.x + r.w + pad && py >= r.y - pad && py <= r.y + r.h + pad;
}

function sameRect(a, b, tol = 2) {
  return (
    Math.abs(a.x - b.x) <= tol &&
    Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.w - b.w) <= tol &&
    Math.abs(a.h - b.h) <= tol
  );
}

function segmentIntersectsRectInterior(seg, r) {
  // Only check orthogonal straight segments against the interior of a mask rect
  const eps = 1.5;
  const rx1 = r.x + eps;
  const rx2 = r.x + r.w - eps;
  const ry1 = r.y + eps;
  const ry2 = r.y + r.h - eps;
  if (rx2 <= rx1 || ry2 <= ry1) return false;

  if (Math.abs(seg.y1 - seg.y2) <= 1) {
    const y = (seg.y1 + seg.y2) / 2;
    const minX = Math.min(seg.x1, seg.x2);
    const maxX = Math.max(seg.x1, seg.x2);
    return y > ry1 && y < ry2 && maxX > rx1 && minX < rx2;
  }
  if (Math.abs(seg.x1 - seg.x2) <= 1) {
    const x = (seg.x1 + seg.x2) / 2;
    const minY = Math.min(seg.y1, seg.y2);
    const maxY = Math.max(seg.y1, seg.y2);
    return x > rx1 && x < rx2 && maxY > ry1 && minY < ry2;
  }
  return false;
}

function extractSvgs(clean) {
  const svgs = [];
  const re = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi;
  let m;
  while ((m = re.exec(clean)) !== null) {
    svgs.push({
      attrs: parseAttrs(m[1]),
      inner: m[2],
      offset: m.index,
      innerOffset: m.index + m[0].indexOf(">") + 1,
    });
  }
  return svgs;
}

function checkFile(filePath, { offline = false } = {}) {
  const raw = readFileSync(filePath, "utf8");
  const clean = stripComments(raw);
  const findings = [];

  // 1. HTML document completeness
  if (!/<!doctype\s+html>/i.test(clean)) findings.push("Missing <!DOCTYPE html> declaration");
  for (const tag of ["html", "head", "body"]) {
    if (!new RegExp(`<${tag}\\b`, "i").test(clean)) findings.push(`Missing <${tag}> element`);
  }

  // 2. Offline check
  if (offline) {
    const urlRe = /\b(?:href|src)\s*=\s*(?:"(https?:\/\/[^"]+)"|'(https?:\/\/[^']+)')/gi;
    let m;
    while ((m = urlRe.exec(clean)) !== null) {
      const u = m[1] ?? m[2];
      if (!XML_NS_RE.test(u)) {
        findings.push(`Line ${lineAt(clean, m.index)}: external URL disallowed in --offline mode (${u})`);
      }
    }
  }

  // 3. Global unique ID check
  const seenIds = new Map();
  const idRe = /\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let idMatch;
  while ((idMatch = idRe.exec(clean)) !== null) {
    const id = idMatch[1] ?? idMatch[2];
    const ln = lineAt(clean, idMatch.index);
    if (seenIds.has(id)) {
      findings.push(`Line ${ln}: duplicate id="${id}" (first defined on line ${seenIds.get(id)})`);
    } else {
      seenIds.set(id, ln);
    }
  }

  // 4. Per-SVG checks
  const svgs = extractSvgs(clean);
  if (svgs.length === 0) {
    findings.push("No <svg> element found in document");
    return findings;
  }

  svgs.forEach((svg, idx) => {
    const svgLine = lineAt(clean, svg.offset);
    const label = `SVG #${idx + 1} (line ${svgLine})`;

    // Accessible SVG contract
    if (svg.attrs["aria-hidden"] !== "true") {
      if (svg.attrs.role !== "img") {
        findings.push(`${label}: missing role="img" on <svg>`);
      }
      const labelledBy = (svg.attrs["aria-labelledby"] ?? "").trim().split(/\s+/).filter(Boolean);
      if (labelledBy.length === 0) {
        findings.push(`${label}: missing aria-labelledby on <svg>`);
      }

      const firstTagMatch = /<([a-zA-Z][\w:-]*)\b([^>]*)>([\s\S]*?)<\/\1>/i.exec(svg.inner);
      if (!firstTagMatch || firstTagMatch[1].toLowerCase() !== "title") {
        findings.push(`${label}: <title> must be the first child element of <svg>`);
      } else {
        const titleAttrs = parseAttrs(firstTagMatch[2]);
        const titleText = decodeEntities(firstTagMatch[3]).trim();
        if (!titleText) findings.push(`${label}: <title> is empty`);
        if (!titleAttrs.id || titleAttrs.id === "title") {
          findings.push(`${label}: <title> needs a unique prefixed id (not bare "title")`);
        } else if (labelledBy.length > 0 && !labelledBy.includes(titleAttrs.id)) {
          findings.push(`${label}: aria-labelledby does not reference <title> id="${titleAttrs.id}"`);
        }
      }

      const descMatch = /<desc\b([^>]*)>([\s\S]*?)<\/desc>/i.exec(svg.inner);
      if (!descMatch) {
        findings.push(`${label}: missing <desc> element`);
      } else {
        const descAttrs = parseAttrs(descMatch[1]);
        const descText = decodeEntities(descMatch[2]).trim();
        if (!descText) findings.push(`${label}: <desc> is empty`);
        if (!descAttrs.id || descAttrs.id === "desc") {
          findings.push(`${label}: <desc> needs a unique prefixed id (not bare "desc")`);
        } else if (labelledBy.length > 0 && !labelledBy.includes(descAttrs.id)) {
          findings.push(`${label}: aria-labelledby does not reference <desc> id="${descAttrs.id}"`);
        }
      }
    }

    // ViewBox
    const vbParts = (svg.attrs.viewbox ?? "").trim().split(/[\s,]+/).map(Number);
    let vb = null;
    if (vbParts.length !== 4 || vbParts.some((n) => !Number.isFinite(n)) || vbParts[2] <= 0 || vbParts[3] <= 0) {
      findings.push(`${label}: invalid or missing viewBox`);
    } else {
      vb = { x: vbParts[0], y: vbParts[1], w: vbParts[2], h: vbParts[3] };
      if (svg.attrs["aria-hidden"] !== "true" && vb.w > 360) {
        const minWidth = svg.attrs["min-width"]?.match(/^([\d.]+)px$/i);
        if (!(Number(minWidth?.[1]) >= vb.w)) {
          findings.push(`${label}: prevent label shrinkage with style="min-width:${vb.w}px" and a scrollable wrapper`);
        }
      }
    }

    // Tokenize SVG inner markup to track def-container depth and group translates
    const rects = [];
    const texts = [];
    const connectors = [];
    const calloutLeaders = [];
    const circles = [];

    const stack = [];
    let defDepth = 0;
    let paintOrder = 0;

    const currentOffset = () => {
      let dx = 0;
      let dy = 0;
      for (const s of stack) {
        dx += s.dx;
        dy += s.dy;
      }
      return { dx, dy };
    };

    const tagRe = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
    let tm;
    while ((tm = tagRe.exec(svg.inner)) !== null) {
      const isClose = tm[1] === "/";
      const tag = tm[2].toLowerCase();
      const attrStr = tm[3];
      const selfClose = tm[4] === "/";
      const absLine = lineAt(clean, svg.innerOffset + tm.index);

      if (isClose) {
        for (let si = stack.length - 1; si >= 0; si--) {
          if (stack[si].tag === tag) {
            if (DEF_TAGS.has(tag)) defDepth = Math.max(0, defDepth - 1);
            stack.splice(si, 1);
            break;
          }
        }
        continue;
      }

      const attrs = parseAttrs(attrStr);
      const t = parseTranslate(attrs.transform);

      if (!selfClose) {
        if (DEF_TAGS.has(tag)) defDepth++;
        stack.push({ tag, dx: t.dx, dy: t.dy });
      }
      if (defDepth > 0 || DEF_TAGS.has(tag)) continue;

      const base = currentOffset();
      const ox = selfClose ? base.dx + t.dx : base.dx;
      const oy = selfClose ? base.dy + t.dy : base.dy;

      if (tag === "rect") {
        const x = (num(attrs.x) ?? 0) + ox;
        const y = (num(attrs.y) ?? 0) + oy;
        const w = num(attrs.width);
        const h = num(attrs.height);
        if (w === null || h === null) continue; // e.g. width="100%" background rect
        const isFullBg = vb && Math.abs(w - vb.w) <= 2 && Math.abs(h - vb.h) <= 2 && Math.abs(x - vb.x) <= 2 && Math.abs(y - vb.y) <= 2;
        rects.push({
          x,
          y,
          w,
          h,
          rx: num(attrs.rx) ?? 0,
          fill: normColor(attrs.fill),
          stroked: hasVisibleStroke(attrs),
          dashed: Boolean(attrs["stroke-dasharray"]),
          isFullBg: Boolean(isFullBg),
          order: paintOrder++,
          line: absLine,
          name: "",
        });
      } else if (tag === "circle") {
        const cx = (num(attrs.cx) ?? 0) + ox;
        const cy = (num(attrs.cy) ?? 0) + oy;
        const r = num(attrs.r) ?? 0;
        circles.push({ cx, cy, r, line: absLine });
      } else if (tag === "line") {
        const x1 = (num(attrs.x1) ?? 0) + ox;
        const y1 = (num(attrs.y1) ?? 0) + oy;
        const x2 = (num(attrs.x2) ?? 0) + ox;
        const y2 = (num(attrs.y2) ?? 0) + oy;
        const hasMarker = Boolean(attrs["marker-end"] || attrs["marker-start"]);
        if (hasMarker) {
          connectors.push({
            segments: [{ kind: "line", x1, y1, x2, y2 }],
            line: absLine,
            order: paintOrder++,
          });
        } else if (vb) {
          if (
            Math.min(x1, x2) < vb.x - 2 ||
            Math.max(x1, x2) > vb.x + vb.w + 2 ||
            Math.min(y1, y2) < vb.y - 2 ||
            Math.max(y1, y2) > vb.y + vb.h + 2
          ) {
            findings.push(`${label} line ${absLine}: <line> extends outside viewBox`);
          }
        }
      } else if (tag === "path" && attrs.d) {
        const rawSegs = parsePathSegments(attrs.d);
        if (!rawSegs || rawSegs.length === 0) continue;
        const segs = rawSegs.map((s) => ({
          ...s,
          x1: s.x1 + ox,
          y1: s.y1 + oy,
          x2: s.x2 + ox,
          y2: s.y2 + oy,
        }));
        const hasMarker = Boolean(attrs["marker-end"] || attrs["marker-start"]);
        if (hasMarker) {
          connectors.push({ segments: segs, line: absLine, order: paintOrder++ });
        } else if (attrs["stroke-dasharray"] && segs.some((s) => s.kind === "curve")) {
          calloutLeaders.push({ segments: segs, line: absLine });
        }
      } else if (tag === "text" && !selfClose) {
        const closeIdx = svg.inner.indexOf("</text>", tagRe.lastIndex);
        if (closeIdx !== -1) {
          const innerText = svg.inner.slice(tagRe.lastIndex, closeIdx);
          const plain = decodeEntities(innerText.replace(/<[^>]+>/g, " "))
            .replace(/\s+/g, " ")
            .trim();
          const x = (num(attrs.x) ?? 0) + ox;
          const y = (num(attrs.y) ?? 0) + oy;
          if (plain) {
            texts.push({ x, y, text: plain, attrs, line: absLine, order: paintOrder++ });
          }
        }
      }
    }

    // Report small type once per figure, not once per label.
    const small = texts.filter((t) => {
      const size = t.attrs["font-size"];
      return size && /^[\d.]+(px)?$/i.test(size) && Number.parseFloat(size) < 12;
    });
    if (small.length) {
      findings.push(`${label}: ${small.length} labels below 12px, starting at line ${small[0].line} ("${small[0].text}"); shorten or remove secondary labels`);
    }

    // ViewBox containment
    if (vb) {
      const tol = 2;
      for (const r of rects) {
        if (r.isFullBg) continue;
        if (r.x < vb.x - tol || r.y < vb.y - tol || r.x + r.w > vb.x + vb.w + tol || r.y + r.h > vb.y + vb.h + tol) {
          findings.push(`${label} line ${r.line}: <rect> (${r.x},${r.y} ${r.w}×${r.h}) extends outside viewBox`);
        }
      }
      for (const c of circles) {
        if (c.cx - c.r < vb.x - tol || c.cy - c.r < vb.y - tol || c.cx + c.r > vb.x + vb.w + tol || c.cy + c.r > vb.y + vb.h + tol) {
          findings.push(`${label} line ${c.line}: <circle> extends outside viewBox`);
        }
      }
      for (const t of texts) {
        const { width, fontSize } = estimateTextWidth(t.text, t.attrs);
        const anchor = (t.attrs["text-anchor"] ?? "start").toLowerCase();
        const left = anchor === "middle" ? t.x - width / 2 : anchor === "end" ? t.x - width : t.x;
        const right = left + width;
        if (left < vb.x - 4 || right > vb.x + vb.w + 4 || t.y - fontSize < vb.y - 4 || t.y > vb.y + vb.h + 4) {
          findings.push(`${label} line ${t.line}: text "${t.text}" extends outside viewBox`);
        }
      }
    }

    // Classify rects: stroked boxes vs zones vs badges vs arrow-label masks
    const strokedAll = rects.filter((r) => r.stroked && !r.isFullBg);
    // Zones are large containers that strictly enclose at least 2 other stroked boxes (not tiny badges)
    const nonTinyStroked = strokedAll.filter((r) => r.w >= 48 && r.h >= 24);
    const zones = new Set(
      nonTinyStroked.filter((outer) => {
        const kids = nonTinyStroked.filter((inner) => inner !== outer && rectContains(outer, inner, 0));
        return kids.length >= 2;
      })
    );
    // Badges are small rx<=3 rects strictly inside a non-zone stroked box
    const candidateNodes = nonTinyStroked.filter((r) => !zones.has(r));
    const nodes = candidateNodes.filter((r) => {
      if (r.h <= 20 && r.w <= 96) {
        const insideParent = candidateNodes.some((p) => p !== r && rectContains(p, r, 0));
        if (insideParent) return false;
      }
      return true;
    });

    // Attach readable names to nodes from their largest/first text inside
    for (const n of nodes) {
      const inside = texts.filter((t) => pointInRect(t.x, t.y, n, 2));
      if (inside.length > 0) {
        inside.sort((a, b) => (num(b.attrs["font-size"]) ?? 12) - (num(a.attrs["font-size"]) ?? 12));
        n.name = inside[0].text;
      } else {
        n.name = `rect@${n.x},${n.y}`;
      }
    }

    // Arrow-label masks: unstroked paper-filled rects not matching any node's exact bounds and not full bg
    const labelMasks = rects.filter(
      (r) =>
        !r.stroked &&
        !r.isFullBg &&
        PAPER_FILLS.has(r.fill) &&
        !nodes.some((n) => sameRect(r, n, 2)) &&
        !Array.from(zones).some((z) => sameRect(r, z, 2))
    );

    // 4a. Node overlaps (non-nested nodes)
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        if (rectContains(a, b, 1) || rectContains(b, a, 1)) continue;
        const { ox, oy } = rectOverlap(a, b);
        if (ox > 2 && oy > 2) {
          findings.push(
            `${label}: nodes "${a.name}" (line ${a.line}) and "${b.name}" (line ${b.line}) overlap by ${Math.round(ox)}×${Math.round(oy)}px`
          );
        }
      }
    }

    // A paper mask that straddles a zone edge erases part of the boundary.
    for (const m of labelMasks) {
      for (const zone of zones) {
        if (zone.order >= m.order || rectContains(zone, m, 0)) continue;
        const { ox, oy } = rectOverlap(m, zone);
        if (ox > 0 && oy > 0) {
          findings.push(`${label} line ${m.line}: label mask crosses the zone border on line ${zone.line}; move it into open space`);
        }
      }
      for (const n of nodes) {
        if (n.order <= m.order) continue;
        // Badge chip completely inside a node is fine
        if (rectContains(n, m, 1)) continue;
        const { ox, oy } = rectOverlap(m, n);
        if (ox > 1 && oy > 1) {
          findings.push(
            `${label} line ${m.line}: arrow-label mask overlaps later-painted node "${n.name}" (line ${n.line}) by ${Math.round(ox)}×${Math.round(oy)}px`
          );
        }
      }
    }

    // 4c. Connector checks: diagonal segments, border-riding, corner ports, mask stroke clearance
    for (const conn of connectors) {
      for (const s of conn.segments) {
        if (s.kind === "line") {
          const dx = Math.abs(s.x2 - s.x1);
          const dy = Math.abs(s.y2 - s.y1);
          if (dx > 1.5 && dy > 1.5) {
            findings.push(
              `${label} line ${conn.line}: diagonal connector segment (${Math.round(s.x1)},${Math.round(s.y1)})→(${Math.round(s.x2)},${Math.round(s.y2)}) — use orthogonal r=8 elbow`
            );
          }
          // Check arrow-label mask clearance (mask must not sit on top of connector stroke)
          for (const m of labelMasks) {
            if (segmentIntersectsRectInterior(s, m)) {
              findings.push(
                `${label} line ${m.line}: arrow-label mask covers connector stroke from line ${conn.line} — offset mask 6–10px from the line`
              );
            }
          }
        }
      }

      // Check start & end ports against attached node boxes
      const endpoints = [
        { px: conn.segments[0].x1, py: conn.segments[0].y1, seg: conn.segments[0], which: "start" },
        {
          px: conn.segments[conn.segments.length - 1].x2,
          py: conn.segments[conn.segments.length - 1].y2,
          seg: conn.segments[conn.segments.length - 1],
          which: "end",
        },
      ];
      for (const ep of endpoints) {
        if (ep.seg.kind !== "line") continue;
        const isHoriz = Math.abs(ep.seg.y2 - ep.seg.y1) <= 1.5;
        const isVert = Math.abs(ep.seg.x2 - ep.seg.x1) <= 1.5;
        if (!isHoriz && !isVert) continue;

        for (const n of nodes) {
          const onLeft = Math.abs(ep.px - n.x) <= 3 && ep.py >= n.y - 2 && ep.py <= n.y + n.h + 2;
          const onRight = Math.abs(ep.px - (n.x + n.w)) <= 3 && ep.py >= n.y - 2 && ep.py <= n.y + n.h + 2;
          const onTop = Math.abs(ep.py - n.y) <= 3 && ep.px >= n.x - 2 && ep.px <= n.x + n.w + 2;
          const onBottom = Math.abs(ep.py - (n.y + n.h)) <= 3 && ep.px >= n.x - 2 && ep.px <= n.x + n.w + 2;

          if ((onLeft || onRight) && isVert && Math.abs(ep.seg.y2 - ep.seg.y1) > 4) {
            findings.push(
              `${label} line ${conn.line}: connector ${ep.which} rides along vertical border of "${n.name}"`
            );
          } else if ((onTop || onBottom) && isHoriz && Math.abs(ep.seg.x2 - ep.seg.x1) > 4) {
            findings.push(
              `${label} line ${conn.line}: connector ${ep.which} rides along horizontal border of "${n.name}"`
            );
          } else if (onLeft || onRight) {
            const distCorner = Math.min(Math.abs(ep.py - n.y), Math.abs(ep.py - (n.y + n.h)));
            if (distCorner < 6) {
              findings.push(
                `${label} line ${conn.line}: connector ${ep.which} attaches ${Math.round(distCorner)}px from corner of "${n.name}" (need ≥8px)`
              );
            }
          } else if (onTop || onBottom) {
            const distCorner = Math.min(Math.abs(ep.px - n.x), Math.abs(ep.px - (n.x + n.w)));
            if (distCorner < 6) {
              findings.push(
                `${label} line ${conn.line}: connector ${ep.which} attaches ${Math.round(distCorner)}px from corner of "${n.name}" (need ≥8px)`
              );
            }
          }
        }
      }
    }

    // 4d. Callout-leader vs. arrow-label mask collision
    for (const leader of calloutLeaders) {
      const start = { x: leader.segments[0].x1, y: leader.segments[0].y1 };
      const end = {
        x: leader.segments[leader.segments.length - 1].x2,
        y: leader.segments[leader.segments.length - 1].y2,
      };
      for (const m of labelMasks) {
        if (pointInRect(start.x, start.y, m, 2) || pointInRect(end.x, end.y, m, 2)) {
          findings.push(
            `${label} line ${leader.line}: callout leader endpoint collides with arrow-label mask (line ${m.line})`
          );
        }
      }
    }

    // 4e. Text-width fit against enclosing node boxes AND arrow-label masks
    const fitTargets = [
      ...nodes.map((r) => ({ rect: r, kind: `node "${r.name}"` })),
      ...labelMasks.map((r) => ({ rect: r, kind: `arrow-label mask (line ${r.line})` })),
    ];
    for (const t of texts) {
      // Find smallest enclosing target rect whose y-band contains the text baseline
      const enclosing = fitTargets
        .filter(({ rect: r }) => t.x >= r.x && t.x <= r.x + r.w && t.y >= r.y && t.y <= r.y + r.h + 2)
        .sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h);
      if (enclosing.length === 0) continue;

      const { rect: r, kind } = enclosing[0];
      const { width, fontSize } = estimateTextWidth(t.text, t.attrs);
      const anchor = (t.attrs["text-anchor"] ?? "start").toLowerCase();
      const left = anchor === "middle" ? t.x - width / 2 : anchor === "end" ? t.x - width : t.x;
      const right = left + width;
      const margin = fontSize * 0.3;

      if (left < r.x - margin || right > r.x + r.w + margin) {
        const overflow = Math.max(r.x - left, right - (r.x + r.w));
        findings.push(
          `${label} line ${t.line}: text "${t.text}" (est ${Math.round(width)}px) overflows ${kind} (width ${Math.round(r.w)}px) by ~${Math.round(overflow)}px`
        );
      } else if (Math.min(left - r.x, r.x + r.w - right) < 6) {
        findings.push(`${label} line ${t.line}: "${t.text}" has less than 6px estimated side padding in ${kind}; widen or shorten`);
      }
    }
  });

  return findings;
}

// CLI entry point
const args = process.argv.slice(2);
const offline = args.includes("--offline");
const files = args.filter((a) => !a.startsWith("-"));

if (files.length === 0) {
  console.error("Usage: node check.mjs [--offline] <file.html> [...]");
  process.exit(2);
}

let totalFindings = 0;
for (const f of files) {
  const full = resolve(f);
  const findings = checkFile(full, { offline });
  if (findings.length === 0) {
    console.log(`OK ${f}`);
  } else {
    totalFindings += findings.length;
    console.error(`FAIL ${f} (${findings.length} finding${findings.length === 1 ? "" : "s"}):`);
    for (const msg of findings) {
      console.error(`  - ${msg}`);
    }
  }
}

process.exit(totalFindings === 0 ? 0 : 1);
