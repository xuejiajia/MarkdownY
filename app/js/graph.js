/* MarkdownY 纯离线力导向知识图谱引擎 (Canvas 2D) */
(function (global) {
  'use strict';

  function normKey(s) {
    return String(s || '').trim().toLowerCase().replace(/\\/g, '/').replace(/\.(?:md|markdown|mdown|mkd|txt)$/i, '');
  }

  function buildGraphData(indexFiles, currentPath, mode, showOrphans) {
    const files = Array.isArray(indexFiles) ? indexFiles : [];
    const nodeMap = new Map();
    const stemToId = new Map();
    const relToId = new Map();

    files.forEach((f) => {
      const id = String(f.path || f.relPath || f.name).toLowerCase();
      const label = f.stem || String(f.name || '').replace(/\.[^.]+$/, '');
      const node = {
        id,
        label,
        path: f.path || '',
        exists: true,
        degree: 0,
        tags: Array.isArray(f.tags) ? f.tags : []
      };
      nodeMap.set(id, node);
      if (f.stem) stemToId.set(normKey(f.stem), id);
      if (f.relPath) relToId.set(normKey(f.relPath), id);
    });

    const edgeSet = new Set();
    const edges = [];

    function addEdge(srcId, dstId) {
      if (!srcId || !dstId || srcId === dstId) return;
      const key = srcId < dstId ? `${srcId}||${dstId}` : `${dstId}||${srcId}`;
      if (edgeSet.has(key)) return;
      edgeSet.add(key);
      edges.push({ source: srcId, target: dstId });
      const sn = nodeMap.get(srcId);
      const dn = nodeMap.get(dstId);
      if (sn) sn.degree++;
      if (dn) dn.degree++;
    }

    files.forEach((f) => {
      const srcId = String(f.path || f.relPath || f.name).toLowerCase();
      const wLinks = Array.isArray(f.wikiLinks) ? f.wikiLinks : [];
      wLinks.forEach((wl) => {
        const rawTarget = typeof wl === 'string' ? wl : (wl && wl.target ? wl.target : '');
        const clean = rawTarget.split('#')[0].split('|')[0].trim();
        if (!clean) return;
        const key = normKey(clean);
        let dstId = relToId.get(key) || stemToId.get(key);
        if (!dstId) {
          dstId = 'missing::' + key;
          if (!nodeMap.has(dstId)) {
            nodeMap.set(dstId, {
              id: dstId,
              label: clean,
              path: '',
              exists: false,
              degree: 0,
              tags: []
            });
          }
        }
        addEdge(srcId, dstId);
      });

      const mLinks = Array.isArray(f.mdLinks) ? f.mdLinks : [];
      mLinks.forEach((ml) => {
        const clean = String(ml || '').split('#')[0].replace(/^\.\//, '').trim();
        if (!clean) return;
        const key = normKey(clean);
        const dstId = relToId.get(key) || stemToId.get(key.split('/').pop());
        if (dstId) addEdge(srcId, dstId);
      });
    });

    let nodes = Array.from(nodeMap.values());
    let finalEdges = edges;

    if (mode === 'local' && currentPath) {
      const curId = String(currentPath).toLowerCase();
      const adj = new Map();
      edges.forEach((e) => {
        if (!adj.has(e.source)) adj.set(e.source, new Set());
        if (!adj.has(e.target)) adj.set(e.target, new Set());
        adj.get(e.source).add(e.target);
        adj.get(e.target).add(e.source);
      });
      const keep = new Set([curId]);
      // 最多 2 跳局部邻居
      const oneHop = adj.get(curId) || new Set();
      oneHop.forEach((n1) => {
        keep.add(n1);
        const twoHop = adj.get(n1) || new Set();
        twoHop.forEach((n2) => keep.add(n2));
      });
      nodes = nodes.filter((n) => keep.has(n.id));
      finalEdges = edges.filter((e) => keep.has(e.source) && keep.has(e.target));
    } else if (!showOrphans) {
      nodes = nodes.filter((n) => n.degree > 0);
      const validIds = new Set(nodes.map((n) => n.id));
      finalEdges = finalEdges.filter((e) => validIds.has(e.source) && validIds.has(e.target));
    }

    return { nodes, edges: finalEdges };
  }

  function stepSimulation(nodes, edges, nodeById, damping) {
    const n = nodes.length;
    if (!n) return 0;
    const repulse = 2600;
    const springLen = 105;
    const springK = 0.045;
    const gravity = 0.018;
    const damp = damping || 0.84;

    // 库仑斥力
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = (i % 2 === 0 ? 1 : -1) * 0.5;
          dy = (j % 2 === 0 ? 1 : -1) * 0.5;
          distSq = 1;
        }
        const dist = Math.sqrt(distSq);
        const force = repulse / distSq;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    }

    // 弹簧引力
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const a = nodeById.get(e.source);
      const b = nodeById.get(e.target);
      if (!a || !b) continue;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const diff = dist - springLen;
      const fx = (dx / dist) * diff * springK;
      const fy = (dy / dist) * diff * springK;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }

    // 中心引力与积分
    let energy = 0;
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      if (node.fixed) {
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      node.vx = (node.vx - node.x * gravity) * damp;
      node.vy = (node.vy - node.y * gravity) * damp;
      // 限速防发散
      const spd = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
      if (spd > 28) {
        node.vx = (node.vx / spd) * 28;
        node.vy = (node.vy / spd) * 28;
      }
      node.x += node.vx;
      node.y += node.vy;
      energy += spd;
    }
    return energy;
  }

  class KnowledgeGraph {
    constructor(canvas, options) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.opts = options || {};
      this.nodes = [];
      this.edges = [];
      this.nodeById = new Map();
      this.adj = new Map();
      this.cam = { x: 0, y: 0, zoom: 1 };
      this.hoverNode = null;
      this.dragNode = null;
      this.panning = false;
      this.dragMoved = false;
      this.lastMouse = { x: 0, y: 0 };
      this.filterText = '';
      this.currentId = '';
      this.rafId = null;
      this.ticksLeft = 0;
      this._bindEvents();
    }

    setData(data, currentPath) {
      const srcNodes = (data && data.nodes) || [];
      const srcEdges = (data && data.edges) || [];
      this.currentId = currentPath ? String(currentPath).toLowerCase() : '';
      this.nodes = srcNodes.map((n, idx) => {
        const angle = (idx / Math.max(1, srcNodes.length)) * Math.PI * 2;
        const radius = Math.min(220, 40 + srcNodes.length * 10);
        return Object.assign({}, n, {
          x: Math.cos(angle) * radius,
          y: Math.sin(angle) * radius,
          vx: 0,
          vy: 0,
          fixed: false,
          r: Math.min(18, 6 + Math.sqrt(n.degree || 0) * 3)
        });
      });
      this.edges = srcEdges.slice();
      this.nodeById = new Map();
      this.adj = new Map();
      this.nodes.forEach((n) => {
        this.nodeById.set(n.id, n);
        this.adj.set(n.id, new Set());
      });
      this.edges.forEach((e) => {
        if (this.adj.has(e.source)) this.adj.get(e.source).add(e.target);
        if (this.adj.has(e.target)) this.adj.get(e.target).add(e.source);
      });
      this.ticksLeft = 220;
      this.startLoop();
    }

    setFilter(text) {
      this.filterText = String(text || '').trim().toLowerCase();
      this.draw();
    }

    resetView() {
      this.cam = { x: 0, y: 0, zoom: 1 };
      this.draw();
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.min(2, global.devicePixelRatio || 1);
      const w = Math.max(200, Math.floor(rect.width));
      const h = Math.max(200, Math.floor(rect.height));
      if (this.canvas.width !== w * dpr || this.canvas.height !== h * dpr) {
        this.canvas.width = w * dpr;
        this.canvas.height = h * dpr;
      }
      this.w = w;
      this.h = h;
      this.dpr = dpr;
      this.draw();
    }

    screenToWorld(sx, sy) {
      return {
        x: (sx - this.w / 2 - this.cam.x) / this.cam.zoom,
        y: (sy - this.h / 2 - this.cam.y) / this.cam.zoom
      };
    }

    hitTest(sx, sy) {
      const pt = this.screenToWorld(sx, sy);
      for (let i = this.nodes.length - 1; i >= 0; i--) {
        const n = this.nodes[i];
        const dx = pt.x - n.x;
        const dy = pt.y - n.y;
        const hitR = Math.max(10, n.r + 4);
        if (dx * dx + dy * dy <= hitR * hitR) return n;
      }
      return null;
    }

    _readThemeColors() {
      const cs = getComputedStyle(document.documentElement);
      return {
        bg: cs.getPropertyValue('--bg-preview').trim() || '#ffffff',
        accent: cs.getPropertyValue('--accent').trim() || '#2563eb',
        text: cs.getPropertyValue('--text-main').trim() || '#1e293b',
        muted: cs.getPropertyValue('--text-muted').trim() || '#64748b',
        line: cs.getPropertyValue('--border-strong').trim() || '#cbd5e1'
      };
    }

    draw() {
      if (!this.w || !this.h) return;
      const ctx = this.ctx;
      const c = this._readThemeColors();
      ctx.save();
      ctx.scale(this.dpr, this.dpr);
      ctx.fillStyle = c.bg;
      ctx.fillRect(0, 0, this.w, this.h);

      if (!this.nodes.length) {
        ctx.fillStyle = c.muted;
        ctx.font = '14px "Segoe UI", "Microsoft YaHei UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('当前工作区暂无可展示的笔记节点', this.w / 2, this.h / 2);
        ctx.restore();
        return;
      }

      ctx.translate(this.w / 2 + this.cam.x, this.h / 2 + this.cam.y);
      ctx.scale(this.cam.zoom, this.cam.zoom);

      const hoverId = this.hoverNode ? this.hoverNode.id : null;
      const hoverNeighbors = hoverId ? (this.adj.get(hoverId) || new Set()) : null;
      const kw = this.filterText;

      // 连线
      for (let i = 0; i < this.edges.length; i++) {
        const e = this.edges[i];
        const a = this.nodeById.get(e.source);
        const b = this.nodeById.get(e.target);
        if (!a || !b) continue;
        const isHi = hoverId && (e.source === hoverId || e.target === hoverId);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = isHi ? c.accent : c.line;
        ctx.globalAlpha = hoverId ? (isHi ? 0.95 : 0.16) : 0.6;
        ctx.lineWidth = isHi ? 1.8 / this.cam.zoom : 1.0 / this.cam.zoom;
        ctx.stroke();
      }

      // 节点与文字
      const showAllLabels = this.nodes.length <= 80 || this.cam.zoom >= 1.15;
      ctx.font = `${Math.max(10, 12 / Math.sqrt(this.cam.zoom))}px "Segoe UI", "Microsoft YaHei UI", sans-serif`;
      ctx.textAlign = 'center';

      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        const isCurrent = n.id === this.currentId;
        const isHover = n.id === hoverId;
        const isNeighbor = hoverNeighbors && hoverNeighbors.has(n.id);
        const matchKw = !kw || n.label.toLowerCase().includes(kw) || n.tags.some((t) => String(t).toLowerCase().includes(kw));

        let alpha = 1;
        if (hoverId && !isHover && !isNeighbor) alpha = 0.2;
        if (kw && !matchKw && !isHover) alpha = Math.min(alpha, 0.22);

        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        if (!n.exists) {
          ctx.fillStyle = c.bg;
          ctx.fill();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = c.muted;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = (isCurrent || isHover) ? c.accent : (matchKw && kw ? '#f59e0b' : c.muted);
          ctx.fill();
          if (isCurrent || isHover) {
            ctx.strokeStyle = c.text;
            ctx.lineWidth = 2;
            ctx.stroke();
          }
        }

        if (showAllLabels || isHover || isCurrent || (kw && matchKw)) {
          ctx.fillStyle = c.text;
          ctx.fillText(n.label, n.x, n.y + n.r + 14);
        }
      }

      ctx.restore();
    }

    startLoop() {
      if (this.rafId !== null) return;
      const tick = () => {
        if (this.ticksLeft > 0) {
          const energy = stepSimulation(this.nodes, this.edges, this.nodeById, 0.84);
          this.ticksLeft--;
          if (energy < 0.08 && !this.dragNode) this.ticksLeft = 0;
          this.draw();
          this.rafId = requestAnimationFrame(tick);
        } else {
          this.rafId = null;
          this.draw();
        }
      };
      this.rafId = requestAnimationFrame(tick);
    }

    destroy() {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _bindEvents() {
      this.canvas.addEventListener('mousedown', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        this.lastMouse = { x: sx, y: sy };
        this.dragMoved = false;
        const hit = this.hitTest(sx, sy);
        if (hit) {
          this.dragNode = hit;
          hit.fixed = true;
        } else {
          this.panning = true;
        }
      });

      window.addEventListener('mousemove', (e) => {
        if (!this.canvas.offsetParent) return;
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (this.dragNode) {
          this.dragMoved = true;
          const pt = this.screenToWorld(sx, sy);
          this.dragNode.x = pt.x;
          this.dragNode.y = pt.y;
          this.ticksLeft = Math.max(this.ticksLeft, 40);
          this.startLoop();
          return;
        }
        if (this.panning) {
          this.dragMoved = true;
          this.cam.x += sx - this.lastMouse.x;
          this.cam.y += sy - this.lastMouse.y;
          this.lastMouse = { x: sx, y: sy };
          this.draw();
          return;
        }
        if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
          const hit = this.hitTest(sx, sy);
          if (hit !== this.hoverNode) {
            this.hoverNode = hit;
            this.canvas.style.cursor = hit ? 'pointer' : 'grab';
            this.draw();
          }
        }
      });

      window.addEventListener('mouseup', () => {
        if (this.dragNode) {
          const node = this.dragNode;
          node.fixed = false;
          this.dragNode = null;
          if (!this.dragMoved && typeof this.opts.onNodeClick === 'function') {
            this.opts.onNodeClick(node);
          }
        }
        this.panning = false;
      });

      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        this.cam.zoom = Math.max(0.25, Math.min(4.0, this.cam.zoom * factor));
        this.draw();
      }, { passive: false });
    }
  }

  global.MarkdownYGraph = {
    KnowledgeGraph,
    buildGraphData,
    stepSimulation
  };
})(window);
