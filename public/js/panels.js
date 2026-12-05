/* Paneles HTML: agentes, metas, inspector de acción, estado, hacia delante, hacia atrás,
 * diagnóstico y salida del planificador. Solo generan HTML; app.js gestiona los clics
 * mediante atributos data-*.
 */
(function (PV) {
  'use strict';
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const locAttr = (which, l) => (l ? ` data-loc="${which}:${l.line}:${l.col}:${l.endLine}:${l.endCol}"` : '');
  const fmt = PV.fmt;

  // ------------------------------------------------------------------ agentes
  const KNOWN = new Set(['at', 'available', 'battery_installed', 'equipped_for_soil_analysis', 'equipped_for_rock_analysis',
    'equipped_for_imaging', 'store_of', 'on_board', 'calibrated', 'have_soil_analysis', 'have_rock_analysis', 'have_image',
    'can_traverse', 'empty', 'full', 'supports', 'calibration_target']);

  function agents(task, S, prevS) {
    const idx = PV.sim.indexState(S);
    const F = p => idx.get(p) || [];
    const chg = k => (prevS && k && prevS.has(k) !== S.has(k) ? ' changed' : '');
    const rovers = task.objectsOfType('rover');
    const landers = task.objectsOfType('lander');
    if (!rovers.length && !landers.length) {
      return '<div class="empty">Este dominio no tiene rovers ni landers. Mira la pestaña «Estado» para ver todos los hechos.</div>';
    }
    const lv = PV.battLevels(task, S);
    const chip = (txt, k, cls = '') => `<span class="chip ${cls}${chg(k)}"${k ? ` data-fact="${esc(k)}"` : ''} title="${k ? esc(fmt(k)) : ''}">${esc(txt)}</span>`;
    const row = (lbl, body) => `<div class="row"><span class="lbl">${lbl}</span><span class="val">${body}</span></div>`;
    let h = '';

    rovers.forEach((r, i) => {
      const color = PV.COLORS[i % PV.COLORS.length];
      const at = F('at').find(f => f[0] === r);
      const atK = at ? PV.key('at', at) : null;
      const avK = 'available ' + r;
      h += `<div class="card" style="--c:${color}"><div class="card-h"><span class="dot"></span><b data-fact-filter="${esc(r)}">${esc(r)}</b>`;
      h += at ? ` en ${chip(at[1], atK, 'obj')}` : ' <span class="muted">sin posición</span>';
      if (task.predicates.has('available')) h += ` <span class="tag ${S.has(avK) ? 'ok' : 'bad'}${chg(avK)}" title="(available ${r})">${S.has(avK) ? 'disponible' : 'no disponible'}</span>`;
      h += '</div>';

      const bat = F('battery_installed').find(b => b[0] === r);
      if (bat) {
        const k = PV.key('battery_installed', bat);
        const cur = lv.rank(bat[3]), max = lv.rank(bat[2]);
        let cells = '';
        for (let c = 1; c <= lv.top; c++) cells += `<i class="${c <= cur ? 'on' : c <= max ? 'off' : 'na'}${cur / Math.max(1, max) <= 0.25 ? ' low' : ''}"></i>`;
        h += row('Batería', `<span class="gauge${chg(k)}" data-fact="${esc(k)}" title="${esc(fmt(k))}">${cells}</span> <b>${esc(bat[3])}</b> <span class="muted">de máx. ${esc(bat[2])}</span>`);
      }
      const eq = [['soil', 'equipped_for_soil_analysis', 'suelo'], ['rock', 'equipped_for_rock_analysis', 'roca'], ['img', 'equipped_for_imaging', 'imagen']]
        .filter(([, p]) => task.predicates.has(p))
        .map(([, p, t]) => { const k = p + ' ' + r; return chip((S.has(k) ? '✓ ' : '✗ ') + t, k, S.has(k) ? 'ok' : 'off'); });
      if (eq.length) h += row('Equipo', eq.join(' '));
      const stores = F('store_of').filter(s => s[1] === r).map(s => s[0]);
      if (stores.length) {
        h += row('Almacén', stores.map(s => {
          const full = S.has('full ' + s);
          return chip(`${s}: ${full ? 'lleno' : S.has('empty ' + s) ? 'vacío' : '?'}`, (full ? 'full ' : 'empty ') + s, full ? 'warn' : 'ok');
        }).join(' '));
      }
      const cams = F('on_board').filter(c => c[1] === r).map(c => c[0]);
      cams.forEach(c => {
        const ck = `calibrated ${c} ${r}`;
        const modes = F('supports').filter(s => s[0] === c).map(s => s[1]);
        const tgt = F('calibration_target').filter(s => s[0] === c).map(s => s[1]);
        h += row('Cámara', `<b>${esc(c)}</b> ${chip(S.has(ck) ? '✓ calibrada' : '✗ sin calibrar', ck, S.has(ck) ? 'ok' : 'off')}` +
          `<span class="muted"> · modos: ${esc(modes.join(', ') || '—')}${tgt.length ? ' · se calibra con ' + esc(tgt.join(', ')) : ''}</span>`);
      });
      const data = [
        ...F('have_soil_analysis').filter(f => f[0] === r).map(f => chip('suelo ' + f[1], PV.key('have_soil_analysis', f), 'data')),
        ...F('have_rock_analysis').filter(f => f[0] === r).map(f => chip('roca ' + f[1], PV.key('have_rock_analysis', f), 'data')),
        ...F('have_image').filter(f => f[0] === r).map(f => chip(`imagen ${f[1]} · ${f[2]}`, PV.key('have_image', f), 'data')),
      ];
      const lost = prevS ? [...prevS].filter(k => !S.has(k) && /^have_/.test(k) && k.split(' ')[1] === r) : [];
      h += row('Datos', data.length ? data.join(' ') : '<span class="muted">ninguno todavía</span>');
      if (lost.length) h += row('', lost.map(k => `<span class="chip removed">${esc(fmt(k))}</span>`).join(' '));
      const other = [...S].filter(k => { const p = k.split(' '); return !KNOWN.has(p[0]) && p.slice(1).includes(r) && !task.staticPreds.has(p[0]); });
      if (other.length) h += row('Otros', other.map(k => chip(fmt(k), k)).join(' '));
      h += '</div>';
    });

    landers.forEach(l => {
      const at = F('at_lander').find(f => f[0] === l);
      const atK = at ? PV.key('at_lander', at) : null;
      const chK = 'channel_free ' + l;
      h += `<div class="card lander-card"><div class="card-h"><span class="dot lander"></span><b data-fact-filter="${esc(l)}">${esc(l)}</b> <span class="muted">(lander)</span>`;
      h += at ? ` en ${chip(at[1], atK, 'obj')}` : '';
      if (task.predicates.has('channel_free')) h += ` <span class="tag ${S.has(chK) ? 'ok' : 'bad'}${chg(chK)}">${S.has(chK) ? 'canal libre' : 'canal ocupado'}</span>`;
      h += '</div>';
      if (at && task.predicates.has('lander_site')) {
        const sk = 'lander_site ' + at[1];
        h += row('Lugar', S.has(sk) ? chip('✓ apto (lander_site)', sk, 'ok') : `<span class="chip off" title="(lander_site ${esc(at[1])}) es falso">✗ no apto: no puede recargar ni comunicar</span>`);
      }
      h += '</div>';
    });

    const comm = [
      ...F('communicated_soil_data').map(f => chip('suelo ' + f[0], PV.key('communicated_soil_data', f), 'data')),
      ...F('communicated_rock_data').map(f => chip('roca ' + f[0], PV.key('communicated_rock_data', f), 'data')),
      ...F('communicated_image_data').map(f => chip(`imagen ${f[0]} · ${f[1]}`, PV.key('communicated_image_data', f), 'data')),
    ];
    if (task.predicates.has('communicated_soil_data') || task.predicates.has('communicated_image_data')) {
      h += `<div class="card comm-card"><div class="card-h">📡 <b>Recibido en la Tierra</b></div>${row('', comm.length ? comm.join(' ') : '<span class="muted">nada todavía</span>')}</div>`;
    }
    return h;
  }

  // ------------------------------------------------------------------ metas
  function goals(task, sim, S) {
    const items = PV.sim.conditionItems(task.goal, S, {}, task);
    const done = items.filter(i => i.ok).length;
    const firstAt = it => {
      if (!it.key || !sim) return null;
      for (let j = 0; j < sim.states.length; j++) {
        const v = sim.states[j].has(it.key);
        if (it.negated ? !v : v) return j;
      }
      return null;
    };
    let h = `<div class="goal-sum ${done === items.length ? 'ok' : ''}">${done} de ${items.length} metas cumplidas en este paso</div>`;
    items.forEach(it => {
      const j = firstAt(it);
      h += `<div class="goal ${it.ok ? 'ok' : ''}"${locAttr('problem', it.loc)}><span class="mk">${it.ok ? '✓' : '○'}</span><code>${esc(it.text)}</code>` +
        `${j !== null ? `<span class="muted"> · ${j === 0 ? 'ya en el inicio' : 'se logra en el paso ' + j}</span>` : sim ? '<span class="muted"> · el plan no la logra</span>' : ''}</div>`;
    });
    return h;
  }

  // ------------------------------------------------------------------ inspector de acción
  function action(task, insp) {
    if (!insp) {
      return '<div class="empty">No hay plan cargado. Pulsa <b>Resolver</b> o <b>Pegar plan</b>, o ve a <b>Hacia delante</b> y aplica acciones a mano.</div>';
    }
    if (insp.mode === 'init-only') {
      return `<div class="empty">Estás en el <b>estado inicial</b> y el plan está vacío. En <b>Hacia delante</b> puedes ver qué acciones son aplicables y aplicarlas a mano.</div>`;
    }
    const st = insp.step;
    const head = insp.mode === 'next' ? `Siguiente acción · paso ${insp.no} de ${insp.total}` : `Paso ${insp.no} de ${insp.total}`;
    const tag = st.status === 'ok'
      ? (insp.mode === 'next' ? '<span class="tag ok">aplicable</span>' : '<span class="tag ok">aplicada</span>')
      : '<span class="tag bad">no se puede aplicar</span>';
    let h = `<div class="insp-h"><span class="muted">${head}</span> <code class="big">${esc(PV.sim.planToText([st]))}</code> ${tag}</div>`;
    if (insp.mode === 'next') h += '<div class="note">Estás en el estado inicial. Esto es lo que hará el primer paso del plan (avanza con ▶ o →).</div>';
    if (!st.act) {
      return h + `<div class="errbox">${esc(st.error)}</div>`;
    }
    if (st.status === 'error') {
      h += `<div class="errbox"><b>El plan se detiene aquí.</b> ${esc(st.error)}<br><span class="muted">El mapa muestra el estado anterior a esta acción. En «Hacia delante» verás qué sí se puede hacer y, con «¿Por qué no?», qué falla en cada alternativa.</span></div>`;
    }
    if (insp.comment) h += `<div class="comment">💬 ${esc(insp.comment)}</div>`;
    h += '<div class="insp-cols">';
    // parámetros
    h += `<div><h4${locAttr('domain', st.act.paramsLoc)}>Parámetros</h4><table class="params">`;
    st.act.params.forEach(p => {
      h += `<tr><td><code>${esc(p.name)}</code></td><td>→</td><td><b>${esc(st.b[p.name])}</b></td><td class="muted">${esc(task.typeStr(p.type))}</td></tr>`;
    });
    h += '</table></div>';
    // precondiciones
    const nOk = st.pre.filter(x => x.ok).length;
    h += `<div><h4${locAttr('domain', st.act.pre.loc)}>Precondiciones <span class="muted">${nOk}/${st.pre.length} se cumplen en el estado anterior</span></h4><ul class="conds">`;
    st.pre.forEach(it => {
      h += `<li class="${it.ok ? 'ok' : 'bad'}"${locAttr('domain', it.loc)}><span class="mk">${it.ok ? '✓' : '✗'}</span><code>${esc(it.text)}</code>${it.static ? '<span class="tag st" title="predicado estático: ninguna acción lo cambia, viene del :init">estático</span>' : ''}</li>`;
    });
    h += '</ul></div>';
    // efectos
    const net = st.eff.items.filter(i => i.key && !i.note);
    h += `<div><h4${locAttr('domain', st.act.eff.loc)}>Efectos <span class="muted">cambio neto: +${net.filter(i => i.sign === '+').length} / −${net.filter(i => i.sign === '-').length}</span></h4><ul class="effs">`;
    st.eff.items.forEach(it => {
      if (it.sign === '?') { h += `<li class="cond"${locAttr('domain', it.loc)}><span class="mk">⋯</span>${esc(it.text)}</li>`; return; }
      h += `<li class="${it.sign === '+' ? 'add' : 'del'}${it.note ? ' noop' : ''}"${locAttr('domain', it.loc)}><span class="mk">${it.sign === '+' ? '+' : '−'}</span><code>${esc(fmt(it.key))}</code>${it.note ? `<span class="muted"> · ${esc(it.note)}</span>` : ''}</li>`;
    });
    if (st.eff.ignored) h += `<li class="muted">${st.eff.ignored} efecto(s) numérico(s) ignorado(s)</li>`;
    h += '</ul></div></div>';
    return h;
  }

  // ------------------------------------------------------------------ estado
  function stateList(task, S, prevS, filter, staticOpen) {
    const f = (filter || '').trim().toLowerCase();
    const match = k => !f || k.includes(f);
    const removed = prevS ? [...prevS].filter(k => !S.has(k)) : [];
    const groups = new Map();
    const push = (k, cls) => {
      if (!match(k)) return;
      const p = k.split(' ')[0];
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push({ k, cls });
    };
    [...S].sort().forEach(k => push(k, prevS && !prevS.has(k) ? 'added' : ''));
    removed.sort().forEach(k => push(k, 'removed'));
    const order = [...task.predicates.keys()];
    const preds = [...groups.keys()].sort((a, b) => (order.indexOf(a) - order.indexOf(b)) || a.localeCompare(b));
    const nStatic = [...S].filter(k => task.staticPreds.has(k.split(' ')[0])).length;
    const added = prevS ? [...S].filter(k => !prevS.has(k)).length : 0;
    let h = `<div class="muted small">${S.size} hechos verdaderos (${S.size - nStatic} fluentes, ${nStatic} estáticos)` +
      (prevS ? ` · en este paso: <span class="add">+${added}</span> <span class="del">−${removed.length}</span>` : '') +
      ' · lo que no aparece es falso (supuesto de mundo cerrado)</div>';
    const block = p => {
      const items = groups.get(p);
      return `<div class="pg"><div class="pg-h">${esc(p)} <span class="muted">(${items.filter(x => x.cls !== 'removed').length})</span></div><div class="pg-b">${items.map(x => `<span class="chip fact ${x.cls}" data-fact="${esc(x.k)}" title="${x.cls === 'added' ? 'añadido en este paso' : x.cls === 'removed' ? 'borrado en este paso' : ''}">${esc(fmt(x.k))}</span>`).join(' ')}</div></div>`;
    };
    const fl = preds.filter(p => !task.staticPreds.has(p));
    const stc = preds.filter(p => task.staticPreds.has(p));
    h += '<h4>Fluentes <span class="muted">(pueden cambiar con las acciones)</span></h4>' + (fl.map(block).join('') || '<div class="muted">—</div>');
    h += `<details class="static-block" ${staticOpen || f ? 'open' : ''}><summary><h4>Estáticos <span class="muted">(ninguna acción los cambia: describen el mapa y los equipos)</span></h4></summary>${stc.map(block).join('') || '<div class="muted">—</div>'}</details>`;
    return h;
  }

  // ------------------------------------------------------------------ hacia delante
  function forward(task, S, apps, o) {
    const total = apps.reduce((n, a) => n + a.groundings.length, 0);
    let h = `<div class="fw-h"><b>${total}</b> acción(es) aplicable(s) en el estado del <b>paso ${o.k}</b>.` +
      ' <span class="muted">Así genera sucesores una búsqueda hacia delante: se prueban todas las instancias y se quedan las que cumplen la precondición.</span></div>';
    if (o.blocked) h += `<div class="note">${o.blocked}</div>`;
    apps.forEach((a, ai) => {
      if (!a.groundings.length) return;
      h += `<div class="fw-act"><div class="fw-name">${esc(a.act.name)} <span class="muted">(${a.groundings.length}${a.truncated ? '+' : ''})</span> <button class="link" data-why="${esc(a.act.name)}">explorar</button></div>`;
      a.groundings.forEach((g, gi) => {
        const isPeek = o.peek && o.peek.ai === ai && o.peek.gi === gi;
        const inPlan = o.nextText === g.text;
        h += `<div class="fw-row${inPlan ? ' inplan' : ''}"><code>${esc(g.text)}</code>${inPlan ? '<span class="tag ok" title="es la siguiente acción del plan">siguiente en el plan</span>' : ''}` +
          `<span class="sp"></span><button class="mini" data-peek="${ai}:${gi}">${isPeek ? 'ocultar' : 'ver'}</button>` +
          `${o.canApply ? `<button class="mini primary" data-apply="${ai}:${gi}" title="Aplicar a mano: el plan se corta aquí y sigue con esta acción">Aplicar</button>` : ''}</div>`;
        if (isPeek && o.peekInfo) h += `<div class="fw-peek">${peekHtml(o.peekInfo)}</div>`;
      });
      h += '</div>';
    });
    const none = apps.filter(a => !a.groundings.length);
    if (none.length) {
      h += `<div class="fw-none"><h4>Sin ninguna instancia aplicable</h4>${none.map(a => `<button class="chip btn" data-why="${esc(a.act.name)}" title="Ver qué precondiciones fallan">${esc(a.act.name)} · ¿por qué no?</button>`).join(' ')}</div>`;
    }
    h += explorer(task, o.explorer, o.canApply);
    return h;
  }

  function peekHtml(info) {
    return `<div class="peek-cols"><ul class="conds">${info.pre.map(it => `<li class="${it.ok ? 'ok' : 'bad'}"${locAttr('domain', it.loc)}><span class="mk">${it.ok ? '✓' : '✗'}</span><code>${esc(it.text)}</code></li>`).join('')}</ul>` +
      `<ul class="effs">${info.eff.items.filter(i => i.key).map(it => `<li class="${it.sign === '+' ? 'add' : 'del'}${it.note ? ' noop' : ''}"${locAttr('domain', it.loc)}><span class="mk">${it.sign === '+' ? '+' : '−'}</span><code>${esc(fmt(it.key))}</code>${it.note ? `<span class="muted"> · ${esc(it.note)}</span>` : ''}</li>`).join('')}</ul></div>`;
  }

  function explorer(task, ex, canApply) {
    let h = '<div class="explorer" id="explorer"><h4>¿Por qué no? · explorar una acción</h4>' +
      '<div class="muted small">Elige una acción y, si quieres, fija algunos parámetros. Se prueban todas las combinaciones por tipo y se muestran las que menos precondiciones incumplen.</div><div class="ex-form">';
    h += `<select data-ex-action><option value="">— acción —</option>${task.actions.map(a => `<option ${ex && ex.action === a.name ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>`;
    const act = ex && ex.action && task.actionsByName.get(ex.action);
    if (act) {
      act.params.forEach(p => {
        const v = (ex.fixed || {})[p.name] || '';
        h += `<label class="ex-p"><code>${esc(p.name)}</code><select data-ex-param="${esc(p.name)}"><option value="">cualquiera</option>${task.objectsOfType(p.type).map(o => `<option ${v === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
      });
      h += '<button class="primary" data-ex-run>Analizar</button>';
    }
    h += '</div>';
    const r = ex && ex.result;
    if (r) {
      if (r.tooMany) {
        h += `<div class="note">Hay ${r.total.toLocaleString('es')} combinaciones posibles: fija algún parámetro para reducirlas.</div>`;
      } else if (!r.best.length) {
        h += '<div class="note">No hay objetos de los tipos necesarios para esta acción.</div>';
      } else {
        const nApplicable = r.best.filter(b => !b.failing.length).length;
        h += `<div class="muted small">${r.examined.toLocaleString('es')} combinaciones probadas · ${nApplicable ? `<b class="add">${nApplicable} aplicable(s)</b> entre las mostradas` : '<b class="del">ninguna es aplicable</b>'}</div><table class="ex-table"><tr><th>Instancia</th><th>Cumple</th><th>Falla</th></tr>`;
        r.best.forEach((b, i) => {
          h += `<tr class="${b.failing.length ? '' : 'okrow'}"><td><code>${esc(b.text)}</code></td><td>${b.nOk}/${b.n}</td><td>${b.failing.length ? b.failing.map(f => `<span class="chip bad"${locAttr('domain', f.loc)}>${esc(f.text)}</span>`).join(' ') : `<span class="tag ok">aplicable</span>${canApply ? ` <button class="mini primary" data-ex-apply="${i}">Aplicar</button>` : ''}`}</td></tr>`;
        });
        h += '</table>';
      }
    }
    return h + '</div>';
  }

  // ------------------------------------------------------------------ hacia atrás
  function backward(task, stack, groups, o) {
    const level = stack[stack.length - 1];
    let h = '<div class="crumbs">';
    stack.forEach((lv, i) => {
      h += `${i ? '<span class="sep">↶</span>' : ''}<button class="crumb ${i === stack.length - 1 ? 'on' : ''}" data-bk-level="${i}" title="${esc(lv.via || 'meta del problema')}">${i === 0 ? 'Meta del problema' : esc(lv.via)}</button>`;
    });
    h += '</div>';
    const atoms = level.goals;
    const inInit = atoms.filter(k => task.init.has(k));
    const impossible = atoms.filter(k => task.staticPreds.has(k.split(' ')[0]) && !task.init.has(k));
    h += `<div class="bk-goals"><div class="muted small">${stack.length === 1 ? 'Conjunto de metas' : `Submetas tras regresar por <code>${esc(level.via)}</code>`}: ${atoms.length} átomos · ${inInit.length} ya son verdad en el estado inicial</div>`;
    h += atoms.map(k => {
      const st = task.staticPreds.has(k.split(' ')[0]);
      const ok = task.init.has(k);
      const cls = ok ? 'ok' : st ? 'bad' : 'pending';
      const t = ok ? 'verdadero en el estado inicial' : st ? 'estático y falso: imposible de conseguir' : 'hay que conseguirlo';
      return `<span class="chip ${cls}" title="${t}" data-fact="${esc(k)}">${ok ? '✓' : st ? '✗' : '○'} ${esc(fmt(k))}</span>`;
    }).join(' ') + '</div>';
    if (impossible.length) h += `<div class="errbox">Este conjunto contiene ${impossible.length} hecho(s) estático(s) falso(s): ninguna acción puede hacerlos verdad. Por este camino la búsqueda hacia atrás no tiene salida.</div>`;
    else if (inInit.length === atoms.length) h += '<div class="okbox">🎉 Todas estas submetas se cumplen en el estado inicial: la búsqueda hacia atrás ha llegado al inicio. Leyendo las acciones de la ruta (de derecha a izquierda) tienes un plan.</div>';
    h += '<div class="muted small">Acción relevante = añade algún átomo de la meta y no borra ninguno. Los parámetros que no fija la meta se completan con los hechos estáticos del estado inicial (y por tipo).</div>';
    groups.forEach((g, gi) => {
      if (g.static) return;
      const open = !g.inInit;
      const nOpts = g.options.reduce((n, op) => n + op.groundings.length, 0);
      h += `<details class="bk-group" ${open ? 'open' : ''}><summary><code>${esc(fmt(g.goal))}</code> <span class="muted">${nOpts} instancia(s) relevante(s)${g.inInit ? ' · ya es verdad en el estado inicial' : ''}</span></summary>`;
      if (!g.options.length) h += '<div class="note">Ninguna acción añade este hecho.</div>';
      g.options.forEach((op, oi) => {
        const expanded = o.expanded.has(gi + ':' + oi);
        const shown = expanded ? op.groundings : op.groundings.slice(0, 8);
        h += `<div class="bk-opt"><div><b>${esc(op.act.name)}</b> <code class="muted">${esc(op.lifted)}</code></div>`;
        shown.forEach((gr, ii) => {
          h += `<div class="fw-row ${gr.consistent ? '' : 'incons'}"><code>${esc(gr.text)}</code>` +
            (gr.consistent ? '' : `<span class="tag bad" title="borraría parte de la meta">borra ${esc(gr.breaks.map(fmt).join(', '))}</span>`) +
            `<span class="sp"></span>${gr.consistent ? `<button class="mini primary" data-regress="${gi}:${oi}:${ii}" title="Calcular la regresión: (meta − efectos añadidos) ∪ precondiciones">Regresar</button>` : ''}</div>`;
        });
        if (op.groundings.length > shown.length) h += `<button class="link" data-bk-more="${gi}:${oi}">mostrar las ${op.groundings.length} instancias</button>`;
        if (op.truncated) h += '<div class="muted small">(lista recortada)</div>';
        h += '</div>';
      });
      h += '</details>';
    });
    return h;
  }

  // ------------------------------------------------------------------ diagnóstico
  function diagnostics(list) {
    if (!list.length) return '<div class="okbox">Sin problemas: el dominio y el problema se leen bien y el plan (si lo hay) es válido.</div>';
    const icon = { error: '⛔', warning: '⚠️', info: 'ℹ️', ok: '✅' };
    return list.map(d => `<div class="diag ${d.severity}"${d.loc && d.which ? locAttr(d.which, d.loc) : ''}><span>${icon[d.severity] || '·'}</span><div><div>${esc(d.msg)}</div>${d.file ? `<div class="muted small">${esc(d.file)}${d.loc ? ' · línea ' + d.loc.line : ''}</div>` : ''}</div></div>`).join('');
  }

  // ------------------------------------------------------------------ salida del planificador
  function output(plan) {
    if (!plan) return '<div class="empty">Todavía no se ha llamado al planificador.</div>';
    let h = `<div class="out-h"><b>${esc(plan.sourceLabel || plan.source)}</b>${plan.when ? ` <span class="muted">· ${new Date(plan.when).toLocaleString('es')}</span>` : ''}` +
      ` <button class="mini" data-copy-plan>Copiar plan</button></div>`;
    const st = plan.stats || {};
    if (Object.keys(st).length) h += `<table class="stats">${Object.entries(st).map(([k, v]) => `<tr><td>${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join('')}</table>`;
    if (plan.output) h += `<details open><summary>Log completo del planificador</summary><pre class="log">${esc(plan.output)}</pre></details>`;
    else h += '<div class="muted small">Este plan no viene del planificador (pegado, de archivo o hecho a mano): no hay log.</div>';
    return h;
  }

  PV.panels = { agents, goals, action, stateList, forward, backward, diagnostics, output, peekHtml, esc, locAttr };
})(window.PV = window.PV || {});
