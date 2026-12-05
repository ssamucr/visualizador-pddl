/* Vista del código PDDL con resaltado de lo que pasa en el paso actual:
 * - dominio: la acción del paso, sus precondiciones (✓/✗) y sus efectos (+/−);
 * - problema: los hechos de :init que siguen siendo verdad o ya se borraron, y las metas.
 * También permite editar un BORRADOR que nunca se escribe en disco.
 */
(function (PV) {
  'use strict';
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  class SourceView {
    constructor(el, opts) {
      this.el = el;
      this.opts = opts; // { onEdit(which, text), onDiscard(which), onCopy(which) }
      this.tab = localStorage.getItem('pv-code-tab') || 'domain';
      this.files = { domain: null, problem: null };
      this.hl = { domain: [], problem: [] };
      this.editing = false;
      this.errorLoc = { domain: null, problem: null };
      el.innerHTML = `
        <div class="code-tabs">
          <button data-ctab="domain"></button><button data-ctab="problem"></button>
          <span class="sp"></span>
          <button class="mini" data-cedit>Editar borrador</button>
        </div>
        <div class="draftbar" hidden></div>
        <div class="code-body"></div>
        <textarea class="code-edit" spellcheck="false" hidden></textarea>`;
      this.body = el.querySelector('.code-body');
      this.ta = el.querySelector('.code-edit');
      this.bar = el.querySelector('.draftbar');
      el.querySelectorAll('[data-ctab]').forEach(b => b.addEventListener('click', () => { this.tab = b.dataset.ctab; localStorage.setItem('pv-code-tab', this.tab); this.setEditing(false); this.render(); }));
      el.querySelector('[data-cedit]').addEventListener('click', () => this.setEditing(!this.editing));
      this.bar.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.act === 'copy') this.opts.onCopy(this.tab);
        if (b.dataset.act === 'discard') { this.setEditing(false); this.opts.onDiscard(this.tab); }
        if (b.dataset.act === 'edit') this.setEditing(true);
        if (b.dataset.act === 'close') this.setEditing(false);
      });
      let timer = null;
      this.ta.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => this.opts.onEdit(this.tab, this.ta.value), 350);
      });
      this.ta.addEventListener('keydown', e => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = this.ta.selectionStart, en = this.ta.selectionEnd;
          this.ta.value = this.ta.value.slice(0, s) + '  ' + this.ta.value.slice(en);
          this.ta.selectionStart = this.ta.selectionEnd = s + 2;
          this.ta.dispatchEvent(new Event('input'));
        }
      });
    }

    setFiles(files) { this.files = files; this.render(); }
    setHighlights(hl) { this.hl = hl; if (!this.editing) this.renderBody(); }
    setErrors(err) { this.errorLoc = err; this.render(); }

    setEditing(on) {
      const f = this.files[this.tab];
      this.editing = on && !!f;
      this.ta.hidden = !this.editing;
      this.body.hidden = this.editing;
      if (this.editing) { this.ta.value = f.text; this.ta.focus(); }
      this.render();
    }

    show(which, loc) {
      if (this.editing) this.setEditing(false);
      this.tab = which;
      localStorage.setItem('pv-code-tab', which);
      this.render();
      if (!loc) return;
      const ln = this.body.querySelector(`[data-ln="${loc.line}"]`);
      if (ln) {
        ln.scrollIntoView({ block: 'center', behavior: 'smooth' });
        for (let i = loc.line; i <= (loc.endLine || loc.line); i++) {
          const x = this.body.querySelector(`[data-ln="${i}"]`);
          if (x) { x.classList.remove('flash'); void x.offsetWidth; x.classList.add('flash'); }
        }
      }
    }

    /** Desplaza la vista hasta el bloque indicado si no está ya visible (como un depurador). */
    reveal(which, loc) {
      if (this.editing || this.tab !== which || !loc) return;
      const first = this.body.querySelector(`[data-ln="${loc.line}"]`);
      const last = this.body.querySelector(`[data-ln="${loc.endLine || loc.line}"]`) || first;
      if (!first) return;
      const box = this.body.getBoundingClientRect();
      const a = first.getBoundingClientRect(), b = last.getBoundingClientRect();
      if (a.top >= box.top && b.bottom <= box.bottom) return;
      const target = this.body.scrollTop + (a.top - box.top) - Math.max(8, (box.height - (b.bottom - a.top)) / 2);
      this.body.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    }

    render() {
      this.el.querySelectorAll('[data-ctab]').forEach(b => {
        const f = this.files[b.dataset.ctab];
        b.classList.toggle('on', b.dataset.ctab === this.tab);
        b.innerHTML = `${b.dataset.ctab === 'domain' ? 'Dominio' : 'Problema'}${f ? `: <span class="fname">${esc(f.name)}</span>${f.draft ? ' <span class="tag warn">borrador</span>' : ''}${this.errorLoc[b.dataset.ctab] ? ' <span class="tag bad">error</span>' : ''}` : ''}`;
      });
      const f = this.files[this.tab];
      this.el.querySelector('[data-cedit]').textContent = this.editing ? 'Cerrar editor' : 'Editar borrador';
      if (this.editing) {
        this.bar.hidden = false;
        this.bar.innerHTML = '✏️ Editando un <b>borrador</b>: los cambios se ven al momento, pero <b>no se guardan en tu archivo</b>. <span class="sp"></span><button class="mini" data-act="copy">Copiar texto</button><button class="mini" data-act="discard">Descartar borrador</button><button class="mini" data-act="close">Cerrar editor</button>';
      } else if (f && f.draft) {
        this.bar.hidden = false;
        this.bar.innerHTML = '⚠️ Estás viendo un <b>borrador</b> (no es lo que hay en el archivo). <span class="sp"></span><button class="mini" data-act="edit">Seguir editando</button><button class="mini" data-act="copy">Copiar texto</button><button class="mini" data-act="discard">Descartar</button>';
      } else {
        this.bar.hidden = true;
      }
      if (!this.editing) this.renderBody();
    }

    renderBody() {
      const f = this.files[this.tab];
      if (!f) { this.body.innerHTML = '<div class="empty">Sin archivo.</div>'; return; }
      const lines = f.text.split(/\r?\n/);
      const ranges = (this.hl[this.tab] || []).slice();
      const err = this.errorLoc[this.tab];
      if (err) ranges.push({ loc: err, cls: 'h-err', mark: '⛔', lineCls: 'l-err' });
      const lineCls = new Map();
      const marks = new Map();
      const perLine = new Map();
      ranges.forEach(r => {
        const L = r.loc;
        if (!L) return;
        const end = L.endLine || L.line;
        for (let i = L.line; i <= end; i++) {
          if (r.lineCls) lineCls.set(i, (lineCls.get(i) ? lineCls.get(i) + ' ' : '') + r.lineCls);
          if (!r.cls) continue;
          if (!perLine.has(i)) perLine.set(i, []);
          perLine.get(i).push({ from: i === L.line ? L.col : 0, to: i === end && L.endCol !== undefined ? L.endCol : Infinity, cls: r.cls });
        }
        if (r.mark) {
          const prev = marks.get(L.line);
          const rank = m => ({ '⛔': 5, '✗': 4, '−': 3, '+': 2, '✓': 1 }[m] || 0);
          if (!prev || rank(r.mark) > rank(prev)) marks.set(L.line, r.mark);
        }
      });
      let html = '';
      lines.forEach((text, i0) => {
        const ln = i0 + 1;
        html += `<div class="ln ${lineCls.get(ln) || ''}" data-ln="${ln}"><span class="gut">${ln}</span><span class="mk">${marks.get(ln) || ''}</span><span class="src">${paint(text, perLine.get(ln) || [])}</span></div>`;
      });
      const scroll = this.body.scrollTop;
      this.body.innerHTML = html;
      this.body.scrollTop = scroll;
    }
  }

  /** Colorea la sintaxis y aplica los rangos resaltados carácter a carácter. */
  function paint(text, ranges) {
    const n = text.length;
    if (!n) return ' ';
    const syn = new Array(n).fill('');
    let i = 0;
    while (i < n) {
      const c = text[i];
      if (c === ';') { for (let j = i; j < n; j++) syn[j] = 's-com'; break; }
      if (c === '(' || c === ')') { syn[i] = 's-par'; i++; continue; }
      if (/\s/.test(c)) { i++; continue; }
      let j = i;
      while (j < n && !/[\s();]/.test(text[j])) j++;
      const w = text.slice(i, j);
      const cls = w[0] === ':' ? 's-kw' : w[0] === '?' ? 's-var' : w === '-' ? 's-par' : /^(and|not|or|define|domain|problem|either|forall|exists|when|imply)$/i.test(w) ? 's-op' : '';
      for (let k = i; k < j; k++) syn[k] = cls;
      i = j;
    }
    const hi = new Array(n).fill('');
    ranges.forEach(r => { for (let k = Math.max(0, r.from); k < Math.min(n, r.to); k++) hi[k] = r.cls; });
    let out = '', start = 0;
    for (let k = 1; k <= n; k++) {
      if (k === n || syn[k] !== syn[start] || hi[k] !== hi[start]) {
        const cls = (syn[start] + ' ' + hi[start]).trim();
        const t = esc(text.slice(start, k));
        out += cls ? `<span class="${cls}">${t}</span>` : t;
        start = k;
      }
    }
    return out;
  }

  PV.SourceView = SourceView;
})(window.PV = window.PV || {});
