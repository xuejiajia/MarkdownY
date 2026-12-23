/* MarkdownY 纯离线 Mermaid 图表 SVG 渲染引擎 */
(function (global) {
  'use strict';

  function escXml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function measureTextWidth(text, fontSize) {
    const fs = fontSize || 13;
    let w = 0;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      w += code > 127 ? fs * 1.02 : fs * 0.62;
    }
    return Math.max(24, w);
  }

  function detectType(code) {
    const lines = String(code || '').replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith('%%')) continue;
      if (/^(?:flowchart|graph)\s+(?:TD|TB|LR|RL|BT)/i.test(t)) return 'flowchart';
      if (/^sequenceDiagram\b/i.test(t)) return 'sequence';
      if (/^pie\b/i.test(t)) return 'pie';
      return null;
    }
    return null;
  }

  function canRender(code) {
    return detectType(code) !== null;
  }

  // ===== 流程图 (flowchart / graph) =====
  function parseNodeToken(raw) {
    const t = raw.trim();
    const patterns = [
      { re: /^([A-Za-z0-9_.-]+)\(\[([^\]]*)\]\)$/, shape: 'stadium' },
      { re: /^([A-Za-z0-9_.-]+)\(\(([^)]*)\)\)$/, shape: 'circle' },
      { re: /^([A-Za-z0-9_.-]+)\[\(([^)]*)\)\]$/, shape: 'cylinder' },
      { re: /^([A-Za-z0-9_.-]+)\[([^\]]*)\]$/, shape: 'rect' },
      { re: /^([A-Za-z0-9_.-]+)\(([^)]*)\)$/, shape: 'round' },
      { re: /^([A-Za-z0-9_.-]+)\{([^}]*)\}$/, shape: 'diamond' },
      { re: /^([A-Za-z0-9_.-]+)$/, shape: null }
    ];
    for (let i = 0; i < patterns.length; i++) {
      const m = t.match(patterns[i].re);
      if (m) {
        return {
          id: m[1],
          label: m[2] !== undefined ? m[2].replace(/^["']|["']$/g, '').trim() : null,
          shape: patterns[i].shape
        };
      }
    }
    return null;
  }

  function parseEdgeLine(line) {
    // 支持 A -->|label| B, A -- label --> B, A --> B, A -.-> B, A ==> B, A --- B
    let m = line.match(/^(.+?)\s*(-->|---|-\.->|==>)\|([^|]*)\|\s*(.+)$/);
    if (m) {
      return { from: m[1].trim(), arrow: m[2], label: m[3].trim(), to: m[4].trim() };
    }
    m = line.match(/^(.+?)\s*--\s+(.+?)\s+-->\s*(.+)$/);
    if (m) {
      return { from: m[1].trim(), arrow: '-->', label: m[2].trim(), to: m[3].trim() };
    }
    m = line.match(/^(.+?)\s*(-->|---|-\.->|==>)\s*(.+)$/);
    if (m) {
      return { from: m[1].trim(), arrow: m[2], label: '', to: m[3].trim() };
    }
    return null;
  }

  function renderFlowchart(code) {
    const lines = String(code || '').replace(/\r\n/g, '\n').split('\n');
    let dir = 'TD';
    const nodes = new Map();
    const nodeOrder = [];
    const edges = [];

    function ensureNode(tok) {
      if (!tok || !tok.id) return null;
      if (!nodes.has(tok.id)) {
        const node = {
          id: tok.id,
          label: tok.label || tok.id,
          shape: tok.shape || 'rect',
          layer: 0,
          w: 0,
          h: 0,
          x: 0,
          y: 0
        };
        nodes.set(tok.id, node);
        nodeOrder.push(node);
      } else {
        const n = nodes.get(tok.id);
        if (tok.label !== null) n.label = tok.label;
        if (tok.shape !== null) n.shape = tok.shape;
      }
      return nodes.get(tok.id);
    }

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i].trim();
      if (!line || line.startsWith('%%')) continue;
      if (/^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)/i.test(line)) {
        dir = line.match(/(TD|TB|LR|RL|BT)/i)[1].toUpperCase();
        continue;
      }
      if (/^(?:subgraph|end|style|classDef|class|linkStyle|click)\b/i.test(line)) continue;
      line = line.replace(/;+$/, '').trim();
      const edge = parseEdgeLine(line);
      if (edge) {
        const fn = ensureNode(parseNodeToken(edge.from));
        const tn = ensureNode(parseNodeToken(edge.to));
        if (fn && tn) {
          edges.push({ from: fn.id, to: tn.id, arrow: edge.arrow, label: edge.label });
        }
      } else {
        const solo = parseNodeToken(line);
        if (solo) ensureNode(solo);
      }
    }

    if (!nodeOrder.length) return null;

    // 尺寸计算
    nodeOrder.forEach((n) => {
      const tw = measureTextWidth(n.label, 13);
      if (n.shape === 'diamond') {
        n.w = Math.max(96, tw + 44);
        n.h = Math.max(64, 52 + (tw > 80 ? 18 : 0));
      } else if (n.shape === 'circle') {
        const r = Math.max(30, tw / 2 + 16);
        n.w = r * 2;
        n.h = r * 2;
      } else if (n.shape === 'cylinder') {
        n.w = Math.max(92, tw + 34);
        n.h = 54;
      } else {
        n.w = Math.max(88, tw + 34);
        n.h = 44;
      }
    });

    // 拓扑分层（防环）
    const indeg = new Map();
    const adj = new Map();
    nodeOrder.forEach((n) => {
      indeg.set(n.id, 0);
      adj.set(n.id, []);
    });
    edges.forEach((e) => {
      if (e.from === e.to) return;
      adj.get(e.from).push(e.to);
      indeg.set(e.to, indeg.get(e.to) + 1);
    });

    const queue = [];
    const visited = new Set();
    nodeOrder.forEach((n) => {
      if (indeg.get(n.id) === 0) {
        queue.push(n.id);
        visited.add(n.id);
      }
    });
    if (!queue.length) {
      queue.push(nodeOrder[0].id);
      visited.add(nodeOrder[0].id);
    }

    let safety = 0;
    while (queue.length && safety++ < nodeOrder.length * 6) {
      const u = queue.shift();
      const uNode = nodes.get(u);
      adj.get(u).forEach((v) => {
        const vNode = nodes.get(v);
        if (vNode.layer <= uNode.layer && vNode.layer < nodeOrder.length) {
          vNode.layer = uNode.layer + 1;
        }
        if (!visited.has(v)) {
          visited.add(v);
          queue.push(v);
        }
      });
    }
    nodeOrder.forEach((n) => {
      if (!visited.has(n.id)) n.layer = 0;
    });

    const layers = [];
    nodeOrder.forEach((n) => {
      if (!layers[n.layer]) layers[n.layer] = [];
      layers[n.layer].push(n);
    });
    const compactLayers = layers.filter(Boolean);

    const isHoriz = dir === 'LR' || dir === 'RL';
    const isRev = dir === 'RL' || dir === 'BT';
    if (isRev) compactLayers.reverse();

    const gapMain = isHoriz ? 72 : 58;
    const gapCross = isHoriz ? 34 : 38;
    const pad = 28;

    let maxCross = 0;
    const layerSizes = compactLayers.map((grp) => {
      const cross = grp.reduce((sum, n) => sum + (isHoriz ? n.h : n.w), 0) + gapCross * (grp.length - 1);
      const main = grp.reduce((mx, n) => Math.max(mx, isHoriz ? n.w : n.h), 0);
      if (cross > maxCross) maxCross = cross;
      return { cross, main };
    });

    let cursorMain = pad;
    compactLayers.forEach((grp, idx) => {
      const sz = layerSizes[idx];
      let cursorCross = pad + (maxCross - sz.cross) / 2;
      grp.forEach((n) => {
        if (isHoriz) {
          n.x = cursorMain + (sz.main - n.w) / 2;
          n.y = cursorCross;
          cursorCross += n.h + gapCross;
        } else {
          n.x = cursorCross;
          n.y = cursorMain + (sz.main - n.h) / 2;
          cursorCross += n.w + gapCross;
        }
      });
      cursorMain += sz.main + gapMain;
    });

    const totalW = Math.ceil(isHoriz ? cursorMain - gapMain + pad : maxCross + pad * 2);
    const totalH = Math.ceil(isHoriz ? maxCross + pad * 2 : cursorMain - gapMain + pad);

    const markerId = 'mdy-arrow-' + Math.abs(hashStr(code));
    const edgeSvg = edges.map((e) => {
      const a = nodes.get(e.from);
      const b = nodes.get(e.to);
      if (!a || !b) return '';
      let x1, y1, x2, y2, cx1, cy1, cx2, cy2;
      const acx = a.x + a.w / 2;
      const acy = a.y + a.h / 2;
      const bcx = b.x + b.w / 2;
      const bcy = b.y + b.h / 2;

      if (isHoriz) {
        if (acx <= bcx) {
          x1 = a.x + a.w; y1 = acy;
          x2 = b.x; y2 = bcy;
        } else {
          x1 = a.x; y1 = acy;
          x2 = b.x + b.w; y2 = bcy;
        }
        const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
        cx1 = x1 + (x2 >= x1 ? dx : -dx); cy1 = y1;
        cx2 = x2 + (x2 >= x1 ? -dx : dx); cy2 = y2;
      } else {
        if (acy <= bcy) {
          x1 = acx; y1 = a.y + a.h;
          x2 = bcx; y2 = b.y;
        } else {
          x1 = acx; y1 = a.y;
          x2 = bcx; y2 = b.y + b.h;
        }
        const dy = Math.max(24, Math.abs(y2 - y1) * 0.45);
        cx1 = x1; cy1 = y1 + (y2 >= y1 ? dy : -dy);
        cx2 = x2; cy2 = y2 + (y2 >= y1 ? -dy : dy);
      }

      const dashed = e.arrow === '-.->' ? ' stroke-dasharray="5,4"' : '';
      const sw = e.arrow === '==>' ? '2.6' : '1.6';
      const marker = e.arrow === '---' ? '' : ` marker-end="url(#${markerId})"`;
      const pathD = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      let labelSvg = '';
      if (e.label) {
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const lw = measureTextWidth(e.label, 11.5) + 12;
        labelSvg =
          `<rect x="${(mx - lw / 2).toFixed(1)}" y="${(my - 10).toFixed(1)}" width="${lw.toFixed(1)}" height="20" rx="4" class="dg-edge-label-bg"/>` +
          `<text x="${mx.toFixed(1)}" y="${(my + 4).toFixed(1)}" text-anchor="middle" class="dg-edge-label">${escXml(e.label)}</text>`;
      }
      return `<path d="${pathD}" fill="none" stroke-width="${sw}"${dashed}${marker} class="dg-edge"/>${labelSvg}`;
    }).join('');

    const nodeSvg = nodeOrder.map((n) => {
      const cx = n.x + n.w / 2;
      const cy = n.y + n.h / 2;
      let shapeEl;
      if (n.shape === 'diamond') {
        const pts = `${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}`;
        shapeEl = `<polygon points="${pts}" class="dg-node-shape dg-diamond"/>`;
      } else if (n.shape === 'circle') {
        shapeEl = `<circle cx="${cx}" cy="${cy}" r="${n.w / 2}" class="dg-node-shape"/>`;
      } else if (n.shape === 'stadium') {
        shapeEl = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${n.h / 2}" class="dg-node-shape"/>`;
      } else if (n.shape === 'round') {
        shapeEl = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="12" class="dg-node-shape"/>`;
      } else if (n.shape === 'cylinder') {
        const rx = n.w / 2;
        const ry = 8;
        shapeEl =
          `<path d="M ${n.x} ${n.y + ry} v ${n.h - ry * 2} a ${rx} ${ry} 0 0 0 ${n.w} 0 v -${n.h - ry * 2} Z" class="dg-node-shape"/>` +
          `<ellipse cx="${cx}" cy="${n.y + ry}" rx="${rx}" ry="${ry}" class="dg-node-shape"/>`;
      } else {
        shapeEl = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" class="dg-node-shape"/>`;
      }
      return `${shapeEl}<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" class="dg-node-text">${escXml(n.label)}</text>`;
    }).join('');

    return (
      `<svg class="md-diagram-svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" xmlns="http://www.w3.org/2000/svg">` +
        `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">` +
        `<path d="M 0 1 L 10 5 L 0 9 z" class="dg-arrow-head"/></marker></defs>` +
        edgeSvg + nodeSvg +
      `</svg>`
    );
  }

  // ===== 时序图 (sequenceDiagram) =====
  function renderSequence(code) {
    const lines = String(code || '').replace(/\r\n/g, '\n').split('\n');
    const participants = [];
    const pMap = new Map();
    const events = [];

    function ensureP(id, alias, isActor) {
      const key = id.trim();
      if (!key) return null;
      if (!pMap.has(key)) {
        const p = { id: key, label: alias ? alias.trim() : key, isActor: Boolean(isActor), cx: 0 };
        pMap.set(key, p);
        participants.push(p);
      } else if (alias) {
        pMap.get(key).label = alias.trim();
      }
      return pMap.get(key);
    }

    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith('%%') || /^sequenceDiagram\b/i.test(t)) continue;
      let m = t.match(/^(participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i);
      if (m) {
        ensureP(m[2], m[3], m[1].toLowerCase() === 'actor');
        continue;
      }
      m = t.match(/^Note\s+(over|right of|left of)\s+([^:]+):\s*(.*)$/i);
      if (m) {
        const who = m[2].split(',').map((s) => s.trim());
        who.forEach((w) => ensureP(w));
        events.push({ type: 'note', pos: m[1].toLowerCase(), targets: who, text: m[3].trim() });
        continue;
      }
      m = t.match(/^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
      if (m) {
        ensureP(m[1]);
        ensureP(m[3]);
        events.push({
          type: 'msg',
          from: m[1],
          to: m[3],
          dashed: m[2].startsWith('--'),
          text: m[4].trim()
        });
      }
    }

    if (!participants.length) return null;

    const boxH = 38;
    const gapX = 148;
    const padX = 48;
    const padTop = 24;
    const rowH = 52;

    participants.forEach((p, idx) => {
      p.w = Math.max(92, measureTextWidth(p.label, 13) + 26);
      p.cx = padX + 54 + idx * gapX;
    });

    const totalW = Math.max(320, participants[participants.length - 1].cx + participants[participants.length - 1].w / 2 + padX);
    const bodyStart = padTop + boxH + 20;
    const bodyEnd = bodyStart + Math.max(1, events.length) * rowH + 16;
    const totalH = bodyEnd + boxH + padTop;

    const markerId = 'mdy-seq-' + Math.abs(hashStr(code));
    const linesSvg = participants.map((p) =>
      `<line x1="${p.cx}" y1="${padTop + boxH}" x2="${p.cx}" y2="${bodyEnd}" stroke-dasharray="4,4" class="dg-lifeline"/>` +
      `<rect x="${p.cx - p.w / 2}" y="${padTop}" width="${p.w}" height="${boxH}" rx="6" class="dg-node-shape"/>` +
      `<text x="${p.cx}" y="${padTop + boxH / 2 + 4.5}" text-anchor="middle" class="dg-node-text">${escXml(p.label)}</text>` +
      `<rect x="${p.cx - p.w / 2}" y="${bodyEnd}" width="${p.w}" height="${boxH}" rx="6" class="dg-node-shape"/>` +
      `<text x="${p.cx}" y="${bodyEnd + boxH / 2 + 4.5}" text-anchor="middle" class="dg-node-text">${escXml(p.label)}</text>`
    ).join('');

    const evSvg = events.map((ev, idx) => {
      const y = bodyStart + idx * rowH + 26;
      if (ev.type === 'msg') {
        const a = pMap.get(ev.from);
        const b = pMap.get(ev.to);
        const dash = ev.dashed ? ' stroke-dasharray="5,4"' : '';
        if (a.id === b.id) {
          const d = `M ${a.cx} ${y - 8} H ${a.cx + 38} V ${y + 12} H ${a.cx}`;
          return (
            `<path d="${d}" fill="none" stroke-width="1.6"${dash} marker-end="url(#${markerId})" class="dg-edge"/>` +
            `<text x="${a.cx + 44}" y="${y + 6}" class="dg-edge-label">${escXml(ev.text)}</text>`
          );
        }
        const mx = (a.cx + b.cx) / 2;
        return (
          `<line x1="${a.cx}" y1="${y}" x2="${b.cx}" y2="${y}" stroke-width="1.6"${dash} marker-end="url(#${markerId})" class="dg-edge"/>` +
          `<text x="${mx}" y="${y - 8}" text-anchor="middle" class="dg-edge-label">${escXml(ev.text)}</text>`
        );
      }
      const p0 = pMap.get(ev.targets[0]);
      const p1 = pMap.get(ev.targets[ev.targets.length - 1]);
      const nw = Math.max(96, measureTextWidth(ev.text, 12) + 22);
      let nx = (p0.cx + p1.cx) / 2 - nw / 2;
      if (ev.pos === 'right of') nx = p0.cx + 14;
      else if (ev.pos === 'left of') nx = p0.cx - nw - 14;
      return (
        `<rect x="${nx}" y="${y - 16}" width="${nw}" height="28" rx="4" class="dg-note-box"/>` +
        `<text x="${nx + nw / 2}" y="${y + 2}" text-anchor="middle" class="dg-note-text">${escXml(ev.text)}</text>`
      );
    }).join('');

    return (
      `<svg class="md-diagram-svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" xmlns="http://www.w3.org/2000/svg">` +
        `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">` +
        `<path d="M 0 1 L 10 5 L 0 9 z" class="dg-arrow-head"/></marker></defs>` +
        linesSvg + evSvg +
      `</svg>`
    );
  }

  // ===== 饼图 (pie) =====
  const PIE_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16'];

  function renderPie(code) {
    const lines = String(code || '').replace(/\r\n/g, '\n').split('\n');
    let title = '';
    const items = [];
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith('%%')) continue;
      if (/^pie\b/i.test(t)) {
        const tm = t.match(/title\s+(.+)$/i);
        if (tm) title = tm[1].trim();
        continue;
      }
      const tm = t.match(/^title\s+(.+)$/i);
      if (tm) {
        title = tm[1].trim();
        continue;
      }
      const im = t.match(/^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/);
      if (im) {
        items.push({ label: im[1], value: Number(im[2]) });
      }
    }
    const total = items.reduce((s, x) => s + x.value, 0);
    if (!items.length || total <= 0) return null;

    const r = 92;
    const cx = 130;
    const cy = title ? 140 : 118;
    const totalW = 460;
    const totalH = Math.max(cy + r + 32, items.length * 28 + (title ? 72 : 42));

    let angle = -Math.PI / 2;
    const slices = items.map((it, idx) => {
      const frac = it.value / total;
      const sweep = frac * Math.PI * 2;
      const color = PIE_COLORS[idx % PIE_COLORS.length];
      let sliceEl;
      if (frac >= 0.9999) {
        sliceEl = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" class="dg-pie-slice"/>`;
      } else {
        const x1 = cx + r * Math.cos(angle);
        const y1 = cy + r * Math.sin(angle);
        const x2 = cx + r * Math.cos(angle + sweep);
        const y2 = cy + r * Math.sin(angle + sweep);
        const large = sweep > Math.PI ? 1 : 0;
        const d = `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
        sliceEl = `<path d="${d}" fill="${color}" class="dg-pie-slice"/>`;
      }
      angle += sweep;
      return sliceEl;
    }).join('');

    const legendTop = title ? 72 : 42;
    const legend = items.map((it, idx) => {
      const ly = legendTop + idx * 28;
      const pct = ((it.value / total) * 100).toFixed(1);
      const color = PIE_COLORS[idx % PIE_COLORS.length];
      return (
        `<rect x="256" y="${ly}" width="14" height="14" rx="3" fill="${color}"/>` +
        `<text x="278" y="${ly + 11.5}" class="dg-node-text">${escXml(it.label)} (${pct}%)</text>`
      );
    }).join('');

    const titleEl = title
      ? `<text x="${totalW / 2}" y="28" text-anchor="middle" class="dg-pie-title">${escXml(title)}</text>`
      : '';

    return (
      `<svg class="md-diagram-svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" xmlns="http://www.w3.org/2000/svg">` +
        titleEl + slices + legend +
      `</svg>`
    );
  }

  function hashStr(str) {
    let h = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    }
    return h;
  }

  function render(code) {
    const type = detectType(code);
    if (type === 'flowchart') return renderFlowchart(code);
    if (type === 'sequence') return renderSequence(code);
    if (type === 'pie') return renderPie(code);
    return null;
  }

  global.MarkdownYDiagram = {
    render,
    canRender
  };
})(window);
