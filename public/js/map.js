/* Mapa SVG del dominio Rovers: waypoints, rutas, visibilidad, lander, rovers, muestras y objetivos.
 * Lee directamente los hechos del estado, así que cualquier cambio en el problema se ve aquí.
 * Los nodos se pueden arrastrar; la posición se guarda por problema.
 */
(function (PV) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const W = 1000, H = 640, R = 28;
  const COLORS = ['#ff8a3d', '#4fc3f7', '#c792ea', '#9ccc65', '#ffd54f', '#f06292'];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = n => n.replace(/^waypoint/, 'wp').replace(/^objective/, 'obj');

  function battLevels(task, S) {
    const pairs = [];
    for (const k of S) { const p = k.split(' '); if (p[0] === 'lower' && p.length === 3) pairs.push([p[1], p[2]]); }
    const all = new Set(task.objectsOfType('blevel'));
    pairs.forEach(([a, b]) => { all.add(a); all.add(b); });
    const below = new Map([...all].map(x => [x, 0]));
    // rango = longitud de la cadena más larga por debajo (lower no tiene por qué ser transitivo)
    for (let it = 0; it < all.size; it++) pairs.forEach(([a, b]) => { below.set(b, Math.max(below.get(b), below.get(a) + 1)); });
    return { rank: x => (below.has(x) ? below.get(x) : 0), top: Math.max(0, ...below.values()) };
  }

  class MapView {
    constructor(el, opts = {}) {
      this.el = el;
      this.opts = opts;
      this.layout = {};
      this.layoutKey = null;
      this.dyn = new Map();
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem('pv-map-show') || '{}'); } catch (e) { /* nada */ }
      this.show = Object.assign({ visible: true, traverse: true, visibleFrom: true, legend: false }, saved);
      el.innerHTML = `
        <div class="map-toolbar">
          <label title="(visible ?a ?b): desde ?a se ve ?b"><input type="checkbox" data-show="visible"> visible</label>
          <label title="(can_traverse ?r ?a ?b): el rover puede ir de ?a a ?b"><input type="checkbox" data-show="traverse"> can_traverse</label>
          <label title="(visible_from ?o ?w): el objetivo ?o se ve desde ?w"><input type="checkbox" data-show="visibleFrom"> visible_from</label>
          <label><input type="checkbox" data-show="legend"> leyenda</label>
          <button data-act="relayout" title="Volver a colocar los nodos automáticamente">Recolocar</button>
          <span class="zoom-btns">
            <button data-act="zin" title="Acercar (también con la rueda del ratón)">+</button>
            <button data-act="zout" title="Alejar (también con la rueda del ratón)">−</button>
            <button data-act="zfit" title="Encuadrar todo (también con doble clic en el fondo)">Encuadrar</button>
          </span>
        </div>
        <svg class="map-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
          <defs>
            ${['#7a8494', ...COLORS, '#b48ead'].map((c, i) => `<marker id="arr${i}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`).join('')}
            <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
          </defs>
          <g class="l-edges"></g><g class="l-under"></g><g class="l-nodes"></g><g class="l-dyn"></g><g class="l-fx"></g>
        </svg>
        <div class="map-legend"></div>
        <div class="map-msg" hidden></div>`;
      this.svg = el.querySelector('svg');
      this.gEdges = el.querySelector('.l-edges');
      this.gUnder = el.querySelector('.l-under');
      this.gNodes = el.querySelector('.l-nodes');
      this.gDyn = el.querySelector('.l-dyn');
      this.gFx = el.querySelector('.l-fx');
      this.legend = el.querySelector('.map-legend');
      this.msg = el.querySelector('.map-msg');

      el.querySelectorAll('[data-show]').forEach(cb => {
        cb.checked = !!this.show[cb.dataset.show];
        cb.addEventListener('change', () => {
          this.show[cb.dataset.show] = cb.checked;
          localStorage.setItem('pv-map-show', JSON.stringify(this.show));
          if (this.ctx) this.render(this.ctx);
        });
      });
      el.querySelector('[data-act=relayout]').addEventListener('click', () => {
        this.layout = {};
        this.ensureLayout();
        this.saveLayout();
        if (this.ctx) this.render(this.ctx);
      });
      el.querySelector('[data-act=zin]').addEventListener('click', () => this.zoomAt(1 / 1.25));
      el.querySelector('[data-act=zout]').addEventListener('click', () => this.zoomAt(1.25));
      el.querySelector('[data-act=zfit]').addEventListener('click', () => this.resetView());
      this.view = null; // encuadre elegido por el usuario (null = automático)
      this.auto = null; // encuadre automático
      this.initDrag();
      this.initZoom();
      this.renderLegend();
    }

    // ------------------------------------------------------------ disposición
    setTask(task, layoutKey) {
      this.task = task;
      if (layoutKey !== this.layoutKey) {
        this.layoutKey = layoutKey;
        this.view = null;
        try { this.layout = JSON.parse(localStorage.getItem('pv-layout:' + layoutKey) || '{}'); } catch (e) { this.layout = {}; }
        this.dyn.forEach(g => g.remove());
        this.dyn.clear();
      }
      this.ensureLayout();
    }

    saveLayout() { if (this.layoutKey) localStorage.setItem('pv-layout:' + this.layoutKey, JSON.stringify(this.layout)); }

    ensureLayout() {
      const t = this.task;
      if (!t) return;
      const wps = t.objectsOfType('waypoint');
      const objs = t.objectsOfType('objective');
      if (wps.some(w => !this.layout[w])) {
        // orden: recorrer el grafo de can_traverse para que los vecinos queden juntos en el círculo
        const adj = new Map(wps.map(w => [w, new Set()]));
        const link = (a, b) => { if (adj.has(a) && adj.has(b) && a !== b) { adj.get(a).add(b); adj.get(b).add(a); } };
        for (const k of t.init) {
          const p = k.split(' ');
          if (p[0] === 'can_traverse') link(p[2], p[3]);
        }
        const order = [];
        const seen = new Set();
        const byDeg = [...wps].sort((a, b) => (adj.get(a).size || 99) - (adj.get(b).size || 99) || a.localeCompare(b));
        for (const start of byDeg) {
          if (seen.has(start)) continue;
          const stack = [start];
          while (stack.length) {
            const n = stack.pop();
            if (seen.has(n)) continue;
            seen.add(n);
            order.push(n);
            [...adj.get(n)].sort().reverse().forEach(m => { if (!seen.has(m)) stack.push(m); });
          }
        }
        const nW = order.length;
        const rx = nW <= 2 ? 200 : 290, ry = nW <= 2 ? 0 : 205;
        order.forEach((w, i) => {
          if (this.layout[w]) return;
          const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(nW, 1) + (nW === 4 ? Math.PI / 4 : 0);
          this.layout[w] = { x: Math.round(500 + rx * Math.cos(a)), y: Math.round(335 + ry * Math.sin(a)) };
        });
      }
      const nO = objs.length;
      objs.forEach((o, i) => {
        if (this.layout[o]) return;
        const a = -Math.PI / 2 + (2 * Math.PI * (i + 0.5)) / Math.max(nO, 1);
        this.layout[o] = { x: Math.round(500 + 430 * Math.cos(a)), y: Math.round(330 + 275 * Math.sin(a)) };
      });
    }

    toSvg(e) {
      const p = this.svg.createSVGPoint();
      p.x = e.clientX; p.y = e.clientY;
      return p.matrixTransform(this.svg.getScreenCTM().inverse());
    }

    // ------------------------------------------------------------ zoom y desplazamiento

    applyView() {
      const v = this.view || this.auto;
      if (v) this.svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
      this.el.querySelector('[data-act=zfit]').classList.toggle('on', !!this.view);
    }

    currentView() {
      const vb = this.svg.viewBox.baseVal;
      return { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
    }

    /** Escala el encuadre por k (k < 1 acerca) manteniendo fijo el punto (px, py) del SVG. */
    zoomAt(k, px, py) {
      const v = this.currentView();
      const nw = Math.max(160, Math.min(5000, v.w * k));
      k = nw / v.w;
      if (px === undefined) { px = v.x + v.w / 2; py = v.y + v.h / 2; }
      this.view = { x: px - (px - v.x) * k, y: py - (py - v.y) * k, w: v.w * k, h: v.h * k };
      this.applyView();
    }

    resetView() { this.view = null; this.applyView(); }

    initZoom() {
      this.svg.addEventListener('wheel', e => {
        e.preventDefault();
        const p = this.toSvg(e);
        this.zoomAt(Math.pow(1.0015, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY), p.x, p.y);
      }, { passive: false });
      this.svg.addEventListener('dblclick', e => {
        if (e.target.closest('[data-drag], [data-select]')) return;
        this.resetView();
      });
    }

    initDrag() {
      this.svg.addEventListener('pointerdown', e => {
        const g = e.target.closest('[data-drag]');
        const sel = e.target.closest('[data-select]');
        if (!g && !sel) {
          if (e.button !== 0 && e.pointerType === 'mouse' && e.button !== 1) return;
          // arrastrar el fondo desplaza el mapa
          this.pan = { x: e.clientX, y: e.clientY, v: this.currentView(), scale: this.svg.getScreenCTM().a };
          this.svg.setPointerCapture(e.pointerId);
          this.svg.classList.add('panning');
          e.preventDefault();
          return;
        }
        this.drag = { name: g ? g.dataset.drag : null, select: (sel || g).dataset.select || (g && g.dataset.drag), x: e.clientX, y: e.clientY, moved: false };
        this.svg.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      this.svg.addEventListener('pointermove', e => {
        if (this.pan) {
          const { v, scale } = this.pan;
          this.view = { x: v.x - (e.clientX - this.pan.x) / scale, y: v.y - (e.clientY - this.pan.y) / scale, w: v.w, h: v.h };
          this.applyView();
          return;
        }
        if (!this.drag) return;
        if (!this.drag.moved && Math.hypot(e.clientX - this.drag.x, e.clientY - this.drag.y) < 4) return;
        if (!this.drag.name) return;
        this.drag.moved = true;
        this.svg.classList.add('dragging');
        const p = this.toSvg(e);
        const vb = this.svg.viewBox.baseVal;
        this.layout[this.drag.name] = {
          x: Math.round(Math.max(vb.x + 25, Math.min(vb.x + vb.width - 25, p.x))),
          y: Math.round(Math.max(vb.y + 25, Math.min(vb.y + vb.height - 25, p.y))),
        };
        if (this.ctx) this.render(this.ctx);
      });
      const end = () => {
        if (this.pan) { this.pan = null; this.svg.classList.remove('panning'); return; }
        if (!this.drag) return;
        const moved = this.drag.moved;
        if (moved) this.saveLayout();
        else if (this.drag.select && this.opts.onSelect) this.opts.onSelect(this.drag.select);
        this.drag = null;
        this.svg.classList.remove('dragging');
        if (moved && this.ctx) this.render(this.ctx); // reencuadrar
      };
      this.svg.addEventListener('pointerup', end);
      this.svg.addEventListener('pointercancel', end);
    }

    /** Ajusta el encuadre al contenido (deja sitio para el lander arriba y los rovers abajo). */
    fitView(names) {
      const pts = names.map(n => this.layout[n]).filter(Boolean);
      if (!pts.length) return;
      const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
      let x0 = Math.min(...xs) - 145, x1 = Math.max(...xs) + 145;
      // abajo cabe el rover con su nombre y su batería (llega a unas 125 unidades bajo el waypoint)
      let y0 = Math.min(...ys) - 112, y1 = Math.max(...ys) + 140;
      const minW = 520, minH = 360;
      if (x1 - x0 < minW) { const c = (x0 + x1) / 2; x0 = c - minW / 2; x1 = c + minW / 2; }
      if (y1 - y0 < minH) { const c = (y0 + y1) / 2; y0 = c - minH / 2; y1 = c + minH / 2; }
      this.auto = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      this.applyView();
    }

    // ------------------------------------------------------------ dibujo
    render(ctx) {
      this.ctx = ctx;
      const { task, S, prevS, insp } = ctx;
      this.legend.hidden = !this.show.legend;
      const wps = task.objectsOfType('waypoint');
      if (!wps.length) {
        this.msg.hidden = false;
        this.msg.textContent = 'Este dominio no tiene objetos de tipo waypoint: el mapa está pensado para el dominio Rovers. El resto de paneles (estado, acción, hacia delante/atrás) sí funciona con cualquier dominio STRIPS.';
        [this.gEdges, this.gUnder, this.gNodes, this.gFx].forEach(g => { g.innerHTML = ''; });
        this.dyn.forEach(g => g.remove());
        this.dyn.clear();
        return;
      }
      this.msg.hidden = true;
      this.ensureLayout();
      if (!this.drag || !this.drag.moved) this.fitView([...wps, ...task.objectsOfType('objective')]);

      const idx = PV.sim.indexState(S);
      const F = p => idx.get(p) || [];
      const P = n => this.layout[n];
      const rovers = task.objectsOfType('rover');
      const landers = task.objectsOfType('lander');
      const objs = task.objectsOfType('objective');
      const color = r => COLORS[Math.max(0, rovers.indexOf(r)) % COLORS.length];
      const hl = new Set(insp && insp.args ? insp.args : []);
      const failed = insp && insp.status === 'error';
      const isWp = n => !!P(n) && wps.includes(n);

      const goalKeys = new Set(PV.sim.conditionItems(task.goal, S, {}, task).filter(i => i.key && !i.negated).map(i => i.key));
      const goalOf = (pred, ...a) => goalKeys.has(PV.key(pred, a));

      // --- aristas
      let edges = '';
      const seg = (a, b, ra, rb, off) => {
        const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
        const ux = dx / L, uy = dy / L, nx = -uy * off, ny = ux * off;
        return { x1: a.x + ux * ra + nx, y1: a.y + uy * ra + ny, x2: b.x - ux * rb + nx, y2: b.y - uy * rb + ny };
      };
      const line = (s, cls, extra = '') => `<line x1="${s.x1.toFixed(1)}" y1="${s.y1.toFixed(1)}" x2="${s.x2.toFixed(1)}" y2="${s.y2.toFixed(1)}" class="${cls}" ${extra}/>`;

      if (this.show.visible) {
        const vis = new Set(F('visible').filter(([a, b]) => isWp(a) && isWp(b) && a !== b).map(([a, b]) => a + '|' + b));
        const done = new Set();
        for (const ab of vis) {
          const [a, b] = ab.split('|');
          const pair = [a, b].sort().join('|');
          if (done.has(pair)) continue;
          done.add(pair);
          const both = vis.has(b + '|' + a);
          edges += line(seg(P(a), P(b), R + 2, R + 2, 0), 'e-visible', both ? '' : 'marker-end="url(#arr0)"') +
            `<title>(visible ${a} ${b})${both ? ` y (visible ${b} ${a})` : ''}</title>`;
        }
      }
      if (this.show.traverse) {
        const nR = Math.max(rovers.length, 1);
        rovers.forEach((r, ri) => {
          const tr = new Set(F('can_traverse').filter(f => f[0] === r && isWp(f[1]) && isWp(f[2])).map(f => f[1] + '|' + f[2]));
          const done = new Set();
          const off = (ri - (nR - 1) / 2) * 7;
          for (const ab of tr) {
            const [a, b] = ab.split('|');
            const pair = [a, b].sort().join('|');
            if (done.has(pair)) continue;
            done.add(pair);
            const both = tr.has(b + '|' + a);
            const [p1, p2] = both ? [a, b].sort() : [a, b];
            edges += `<g class="e-trav-g">${line(seg(P(p1), P(p2), R + 3, R + 3, off), 'e-trav', `stroke="${color(r)}" ${both ? '' : `marker-end="url(#arr${1 + (ri % COLORS.length)})"`}`)}<title>${r}: (can_traverse ${a} ${b})${both ? ' en los dos sentidos' : ' (solo en este sentido)'}</title></g>`;
          }
        });
      }
      if (this.show.visibleFrom) {
        F('visible_from').forEach(([o, w]) => {
          if (!P(o) || !isWp(w)) return;
          edges += `<g>${line(seg(P(o), P(w), 20, R + 2, 0), 'e-vfrom')}<title>(visible_from ${o} ${w})</title></g>`;
        });
      }
      this.gEdges.innerHTML = edges;

      // --- nodos: waypoints
      const prevIdx = prevS ? PV.sim.indexState(prevS) : null;
      const had = (k) => prevS && prevS.has(k);
      let nodes = '';
      const sites = new Set(F('lander_site').map(f => f[0]));
      const soil = new Set(F('at_soil_sample').map(f => f[0]));
      const rock = new Set(F('at_rock_sample').map(f => f[0]));
      const commSoil = new Set(F('communicated_soil_data').map(f => f[0]));
      const commRock = new Set(F('communicated_rock_data').map(f => f[0]));
      const pill = (txt, cls, title) => ({ txt, cls, title });
      const pills = (list, y) => {
        const wTot = list.reduce((s, p) => s + p.txt.length * 7 + 14, 0) + (list.length - 1) * 4;
        let x = -wTot / 2, out = '';
        list.forEach(p => {
          const w = p.txt.length * 7 + 14;
          out += `<g class="pill ${p.cls}" transform="translate(${x.toFixed(1)},${y})"><rect width="${w}" height="16" rx="8"/><text x="${w / 2}" y="12">${esc(p.txt)}</text><title>${esc(p.title)}</title></g>`;
          x += w + 4;
        });
        return out;
      };

      wps.forEach(w => {
        const p = P(w);
        const cls = ['wp'];
        if (hl.has(w)) cls.push(failed ? 'hl-bad' : 'hl');
        let inner = '';
        if (sites.has(w)) inner += `<circle r="${R + 9}" class="site"><title>(lander_site ${w}): lugar apto para el lander</title></circle>`;
        inner += `<circle r="${R}" class="wp-c"/><text class="wp-t" y="5">${esc(short(w))}</text><title>${esc(w)}</title>`;
        if (soil.has(w)) inner += `<g class="smp soil" transform="translate(-30,-25)"><circle r="10"/><text y="4">S</text><title>(at_soil_sample ${w}): hay muestra de suelo</title></g>`;
        else if (had('at_soil_sample ' + w)) inner += `<g class="smp soil gone" transform="translate(-30,-25)"><circle r="10"/><text y="4">S</text></g>`;
        if (rock.has(w)) inner += `<g class="smp rock" transform="translate(30,-25)"><rect x="-10" y="-10" width="20" height="20" rx="4"/><text y="4">R</text><title>(at_rock_sample ${w}): hay muestra de roca</title></g>`;
        else if (had('at_rock_sample ' + w)) inner += `<g class="smp rock gone" transform="translate(30,-25)"><rect x="-10" y="-10" width="20" height="20" rx="4"/><text y="4">R</text></g>`;
        const pl = [];
        if (commSoil.has(w)) pl.push(pill('suelo ✓', goalOf('communicated_soil_data', w) ? 'done goal' : 'done', `(communicated_soil_data ${w}): ya comunicado`));
        else if (goalOf('communicated_soil_data', w)) pl.push(pill('suelo ?', 'pending', `Meta pendiente: (communicated_soil_data ${w})`));
        if (commRock.has(w)) pl.push(pill('roca ✓', goalOf('communicated_rock_data', w) ? 'done goal' : 'done', `(communicated_rock_data ${w}): ya comunicado`));
        else if (goalOf('communicated_rock_data', w)) pl.push(pill('roca ?', 'pending', `Meta pendiente: (communicated_rock_data ${w})`));
        if (pl.length) inner += pills(pl, R + 6);
        nodes += `<g class="${cls.join(' ')}" data-drag="${esc(w)}" transform="translate(${p.x},${p.y})">${inner}</g>`;
      });

      // --- objetivos
      const calib = F('calibration_target');
      const commImg = F('communicated_image_data');
      objs.forEach(o => {
        const p = P(o);
        if (!p) return;
        const cls = ['obj'];
        if (hl.has(o)) cls.push(failed ? 'hl-bad' : 'hl');
        let inner = `<path class="obj-c" d="${star(17, 8)}"/><text class="obj-t" y="34">${esc(o)}</text><title>${esc(o)} (objective)</title>`;
        const cams = calib.filter(f => f[1] === o).map(f => f[0]);
        if (cams.length) inner += `<text class="obj-sub" y="48">calibra ${esc(cams.join(', '))}</text>`;
        const modes = new Set([...commImg.filter(f => f[0] === o).map(f => f[1])]);
        const pl = [];
        task.objectsOfType('mode').forEach(m => {
          const g = goalOf('communicated_image_data', o, m);
          if (modes.has(m)) pl.push(pill(m + ' ✓', g ? 'done goal' : 'done', `(communicated_image_data ${o} ${m}): imagen comunicada`));
          else if (g) pl.push(pill(m + ' ?', 'pending', `Meta pendiente: (communicated_image_data ${o} ${m})`));
        });
        if (pl.length) inner += pills(pl, cams.length ? 56 : 42);
        nodes += `<g class="${cls.join(' ')}" data-drag="${esc(o)}" transform="translate(${p.x},${p.y})">${inner}</g>`;
      });
      this.gNodes.innerHTML = nodes;

      // --- elementos móviles: rovers y landers (con animación)
      const pos = new Map();
      const place = (kind, name, x, y, html, cls) => {
        const id = kind + ':' + name;
        let g = this.dyn.get(id);
        const fresh = !g;
        if (fresh) {
          g = document.createElementNS(NS, 'g');
          g.dataset.select = name;
          this.gDyn.appendChild(g);
          this.dyn.set(id, g);
          g.style.transition = 'none';
        }
        g.setAttribute('class', cls);
        g.style.display = '';
        g.style.transform = `translate(${x}px, ${y}px)`;
        g.innerHTML = html;
        if (fresh) requestAnimationFrame(() => requestAnimationFrame(() => { g.style.transition = ''; }));
        pos.set(name, { x, y });
      };
      const hide = (kind, name) => { const g = this.dyn.get(kind + ':' + name); if (g) g.style.display = 'none'; };

      const lv = battLevels(task, S);
      const atByWp = new Map();
      F('at').forEach(([r, w]) => { if (!atByWp.has(w)) atByWp.set(w, []); atByWp.get(w).push(r); });
      rovers.forEach(r => {
        const f = F('at').find(x => x[0] === r);
        if (!f || !isWp(f[1])) { hide('r', r); return; }
        const list = atByWp.get(f[1]);
        const j = list.indexOf(r);
        const x = P(f[1]).x + (j - (list.length - 1) / 2) * 50;
        const y = P(f[1]).y + R + (F('communicated_soil_data').length || F('communicated_rock_data').length || goalKeys.size ? 52 : 34);
        const bat = F('battery_installed').find(b => b[0] === r);
        const ratio = bat ? lv.rank(bat[3]) / Math.max(1, lv.top) : null;
        const maxRatio = bat ? lv.rank(bat[2]) / Math.max(1, lv.top) : null;
        const stores = F('store_of').filter(s => s[1] === r).map(s => s[0]);
        const full = stores.some(s => S.has('full ' + s));
        const cams = F('on_board').filter(c => c[1] === r).map(c => c[0]);
        const cal = cams.some(c => S.has(`calibrated ${c} ${r}`));
        const avail = S.has('available ' + r) || !task.predicates.has('available');
        const cls = ['rover'];
        if (hl.has(r)) cls.push(failed ? 'hl-bad' : 'hl');
        if (!avail) cls.push('unavail');
        const c = color(r);
        let html = `<g class="rv-icon">
          <line x1="9" y1="-12" x2="13" y2="-24" class="rv-mast"/><circle cx="13" cy="-25" r="3.5" class="rv-cam ${cal ? 'cal' : ''}"><title>${cams.length ? (cal ? 'cámara calibrada' : 'cámara sin calibrar') : 'sin cámara'}</title></circle>
          <rect x="-19" y="-12" width="38" height="18" rx="5" fill="${c}" class="rv-body"/>
          ${stores.length ? `<rect x="-14" y="-8" width="10" height="10" rx="2" class="rv-store ${full ? 'full' : ''}"><title>almacén ${full ? 'lleno' : 'vacío'}</title></rect>` : ''}
          <circle cx="-12" cy="9" r="5" class="rv-wheel"/><circle cx="0" cy="9" r="5" class="rv-wheel"/><circle cx="12" cy="9" r="5" class="rv-wheel"/>
        </g>
        <text class="rv-t" y="29">${esc(r)}</text>`;
        if (ratio !== null) {
          const bw = 40, fill = Math.max(0, ratio) * bw;
          html += `<g class="rv-bat" transform="translate(${-bw / 2},35)"><rect width="${bw}" height="6" rx="2" class="bat-bg"/><rect width="${(maxRatio * bw).toFixed(1)}" height="6" rx="2" class="bat-cap"/><rect width="${fill.toFixed(1)}" height="6" rx="2" class="bat-fill ${ratio <= 0.2 ? 'low' : ratio <= 0.4 ? 'mid' : ''}"/><title>batería ${bat[3]} (máx ${bat[2]})</title></g>`;
        }
        html += `<title>${esc(r)}</title>`;
        place('r', r, x, y, html, cls.join(' '));
      });

      const ldByWp = new Map();
      F('at_lander').forEach(([l, w]) => { if (!ldByWp.has(w)) ldByWp.set(w, []); ldByWp.get(w).push(l); });
      landers.forEach(l => {
        const f = F('at_lander').find(x => x[0] === l);
        if (!f || !isWp(f[1])) { hide('l', l); return; }
        const list = ldByWp.get(f[1]);
        const j = list.indexOf(l);
        const x = P(f[1]).x + (j - (list.length - 1) / 2) * 48;
        const y = P(f[1]).y - R - 38;
        const free = S.has('channel_free ' + l);
        const cls = ['lander'];
        if (hl.has(l)) cls.push(failed ? 'hl-bad' : 'hl');
        const html = `<path class="ld-leg" d="M-14,12 L-8,2 M14,12 L8,2"/><path class="ld-body" d="M-15,4 L0,-14 L15,4 Z"/>
          <path class="ld-dish" d="M-7,-16 A9,9 0 0 1 7,-16"/>
          <circle cx="18" cy="-12" r="4" class="ld-ch ${free ? 'free' : 'busy'}"><title>canal ${free ? 'libre' : 'ocupado'}</title></circle>
          <text class="ld-t" y="-24">${esc(l)}</text><title>lander ${esc(l)} en ${esc(f[1])}</title>`;
        place('l', l, x, y, html, cls.join(' '));
      });
      // quitar los que ya no existen
      for (const [id, g] of this.dyn) {
        const [kind, name] = [id.slice(0, 1), id.slice(2)];
        if ((kind === 'r' && !rovers.includes(name)) || (kind === 'l' && !landers.includes(name))) { g.remove(); this.dyn.delete(id); }
      }

      // --- efectos de la acción del paso
      let under = '', fx = '';
      if (insp && insp.act) {
        const name = insp.act.name;
        const args = insp.args || [];
        const ofType = t => args.filter(a => { const o = task.objects.get(a); return o && task.isOfType(o.type, t); });
        const rv = ofType('rover');
        const r0 = rv[0];
        const rp = r0 && pos.get(r0);
        // estelas de movimiento (rover o lander que cambió de sitio)
        if (prevIdx) {
          const prevAt = new Map((prevIdx.get('at') || []).map(f => [f[0], f[1]]));
          const prevLd = new Map((prevIdx.get('at_lander') || []).map(f => [f[0], f[1]]));
          F('at').forEach(([r, w]) => {
            const before = prevAt.get(r);
            if (before && before !== w && isWp(before) && isWp(w)) under += line(seg(P(before), P(w), R + 4, R + 4, 0), 'fx-trail', `stroke="${color(r)}" marker-end="url(#arr${1 + (rovers.indexOf(r) % COLORS.length)})"`);
          });
          F('at_lander').forEach(([l, w]) => {
            const before = prevLd.get(l);
            if (before && before !== w && isWp(before) && isWp(w)) under += line(seg(P(before), P(w), R + 4, R + 4, -12), 'fx-trail lander-trail', 'marker-end="url(#arr0)"');
          });
        }
        if (rp) {
          if (/communic/.test(name)) {
            const l = ofType('lander')[0];
            const lp = l && pos.get(l);
            if (lp) under += `<line x1="${rp.x}" y1="${rp.y - 20}" x2="${lp.x}" y2="${lp.y}" class="fx-signal ${failed ? 'bad' : ''}"/>`;
          }
          if (/calibrat|image|photo|picture/.test(name)) {
            const o = ofType('objective')[0];
            if (o && P(o)) under += `<line x1="${rp.x + 13}" y1="${rp.y - 25}" x2="${P(o).x}" y2="${P(o).y}" class="fx-beam ${failed ? 'bad' : ''}"/>`;
          }
          if (/sample/.test(name)) {
            const w = ofType('waypoint')[0];
            if (w && P(w)) fx += `<circle cx="${P(w).x}" cy="${P(w).y}" r="${R}" class="fx-pulse"/>`;
          }
          if (/recharg/.test(name)) fx += `<text x="${rp.x + 26}" y="${rp.y + 2}" class="fx-icon">⚡</text>`;
          if (/drop/.test(name)) fx += `<text x="${rp.x - 34}" y="${rp.y + 4}" class="fx-icon">⇣</text>`;
          if (failed) fx += `<text x="${rp.x}" y="${rp.y - 34}" class="fx-fail">✗</text>`;
        }
      }
      this.gUnder.innerHTML = under;
      this.gFx.innerHTML = fx;
    }

    renderLegend() {
      this.legend.innerHTML = `
        <div><svg width="26" height="10"><line x1="0" y1="5" x2="26" y2="5" class="e-visible"/></svg> visible</div>
        <div><svg width="26" height="10"><line x1="0" y1="5" x2="26" y2="5" class="e-trav" stroke="${COLORS[0]}"/></svg> can_traverse (color del rover)</div>
        <div><svg width="26" height="10"><line x1="0" y1="5" x2="26" y2="5" class="e-vfrom"/></svg> visible_from</div>
        <div><span class="lg soil">S</span> muestra de suelo · <span class="lg rock">R</span> muestra de roca</div>
        <div><span class="lg pill done">✓</span> comunicado · <span class="lg pill pending">?</span> meta pendiente</div>
        <div><span class="lg site"></span> lander_site (parte 4)</div>
        <div class="muted">Rover: barra = batería · cuadrado = almacén · punto = cámara calibrada</div>
        <div class="muted">Arrastra los nodos para recolocarlos. Clic = filtrar el estado.</div>`;
    }
  }

  function star(ro, ri) {
    let d = '';
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? ri : ro;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      d += (i ? 'L' : 'M') + (r * Math.cos(a)).toFixed(1) + ',' + (r * Math.sin(a)).toFixed(1);
    }
    return d + 'Z';
  }

  PV.MapView = MapView;
  PV.battLevels = battLevels;
  PV.COLORS = COLORS;
})(window.PV = window.PV || {});
