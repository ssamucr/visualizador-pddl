/* Simulador: aplica acciones sobre estados, valida planes, calcula acciones aplicables
 * (encadenamiento hacia delante) y acciones relevantes con regresión (hacia atrás).
 * Un estado es un Set de claves "pred arg1 arg2".
 */
(function (PV) {
  'use strict';
  const key = PV.key;
  const fmt = PV.fmt;

  const subst = (a, b) => (a[0] === '?' && b && b[a] !== undefined ? b[a] : a);
  const groundAtom = (f, b) => key(f.pred, f.args.map(x => subst(x, b)));

  // ------------------------------------------------------------------ evaluación
  function* bindingsFor(vars, task, base, cap = 200000) {
    const doms = vars.map(v => task.objectsOfType(v.type));
    const idx = vars.map(() => 0);
    if (doms.some(dm => !dm.length)) return;
    let count = 0;
    for (;;) {
      const b = Object.assign({}, base);
      vars.forEach((v, i) => { b[v.name] = doms[i][idx[i]]; });
      yield b;
      if (++count >= cap) return;
      let i = vars.length - 1;
      while (i >= 0 && ++idx[i] >= doms[i].length) { idx[i] = 0; i--; }
      if (i < 0) return;
    }
  }

  function holds(f, S, b, task) {
    switch (f.op) {
      case 'and': return f.args.every(x => holds(x, S, b, task));
      case 'or': return f.args.some(x => holds(x, S, b, task));
      case 'not': return !holds(f.arg, S, b, task);
      case 'imply': return !holds(f.args[0], S, b, task) || holds(f.args[1], S, b, task);
      case '=': return subst(f.args[0], b) === subst(f.args[1], b);
      case 'atom': return S.has(groundAtom(f, b));
      case 'forall': for (const b2 of bindingsFor(f.vars, task, b)) if (!holds(f.body, S, b2, task)) return false; return true;
      case 'exists': for (const b2 of bindingsFor(f.vars, task, b)) if (holds(f.body, S, b2, task)) return true; return false;
      default: return true;
    }
  }

  function toStr(f, b) {
    switch (f.op) {
      case 'and': case 'or': case 'imply': return `(${f.op} ${f.args.map(x => toStr(x, b)).join(' ')})`;
      case 'not': return `(not ${toStr(f.arg, b)})`;
      case '=': return `(= ${f.args.map(x => subst(x, b)).join(' ')})`;
      case 'atom': return fmt(groundAtom(f, b));
      case 'forall': case 'exists': return `(${f.op} (${f.vars.map(v => v.name + ' - ' + PV.pddl.typeStr(v.type)).join(' ')}) ${toStr(f.body, b)})`;
      case 'when': return `(when ${toStr(f.cond, b)} ${toStr(f.eff, b)})`;
      default: return '(…)';
    }
  }

  /** Lista plana de condiciones (se abre el and de arriba) con su valor en el estado S. */
  function conditionItems(f, S, b, task, out = []) {
    if (f.op === 'and') { f.args.forEach(x => conditionItems(x, S, b, task, out)); return out; }
    let isStatic = false, atomKey = null, negated = false;
    if (f.op === 'atom') { atomKey = groundAtom(f, b); isStatic = task.staticPreds.has(f.pred); }
    else if (f.op === 'not' && f.arg.op === 'atom') { atomKey = groundAtom(f.arg, b); isStatic = task.staticPreds.has(f.arg.pred); negated = true; }
    else if (f.op === '=') isStatic = true;
    out.push({ text: toStr(f, b), ok: holds(f, S, b, task), loc: f.loc, static: isStatic, key: atomKey, negated, op: f.op });
    return out;
  }

  /** Efectos instanciados: listas add/del y detalle por línea (para resaltar). */
  function collectEffects(e, S, b, task, out) {
    out = out || { add: [], del: [], items: [], ignored: 0 };
    switch (e.op) {
      case 'and': e.args.forEach(x => collectEffects(x, S, b, task, out)); break;
      case 'atom': { const k = groundAtom(e, b); out.add.push(k); out.items.push({ sign: '+', key: k, loc: e.loc }); break; }
      case 'not': { const k = groundAtom(e.arg, b); out.del.push(k); out.items.push({ sign: '-', key: k, loc: e.loc }); break; }
      case 'forall': for (const b2 of bindingsFor(e.vars, task, b)) collectEffects(e.body, S, b2, task, out); break;
      case 'when':
        if (holds(e.cond, S, b, task)) collectEffects(e.eff, S, b, task, out);
        else out.items.push({ sign: '?', key: null, text: `${toStr(e.cond, b)} es falso: no se aplica`, loc: e.loc });
        break;
      case 'numeric': out.ignored++; break;
      default: break;
    }
    return out;
  }

  function annotateEffects(eff, S) {
    const addSet = new Set(eff.add);
    const delSet = new Set(eff.del);
    eff.items.forEach(it => {
      if (!it.key) return;
      if (it.sign === '+') {
        it.note = delSet.has(it.key) ? 'se borra y se vuelve a añadir: queda igual' : S.has(it.key) ? 'ya era verdad' : '';
      } else {
        it.note = addSet.has(it.key) ? 'se vuelve a añadir: queda igual' : !S.has(it.key) ? 'ya era falso' : '';
      }
    });
    return eff;
  }

  /** Semántica PDDL: primero se borra, luego se añade (si un hecho se borra y se añade, queda). */
  function applyEffects(S, eff) {
    const N = new Set(S);
    eff.del.forEach(k => N.delete(k));
    eff.add.forEach(k => N.add(k));
    return N;
  }

  // ------------------------------------------------------------------ pasos del plan
  function groundStep(task, step) {
    const act = task.actionsByName.get(step.name);
    if (!act) return { error: `La acción «${step.name}» no existe en el dominio` };
    if (step.args.length !== act.params.length) {
      return { act, b: {}, error: `«${step.name}» tiene ${act.params.length} parámetros y aquí recibe ${step.args.length}`, fatal: true };
    }
    const b = {};
    const errs = [];
    act.params.forEach((p, i) => {
      const o = step.args[i];
      b[p.name] = o;
      const obj = task.objects.get(o);
      if (!obj) errs.push(`el objeto «${o}» no existe`);
      else if (!task.isOfType(obj.type, p.type)) errs.push(`«${o}» es de tipo ${task.typeStr(obj.type)} pero ${p.name} debe ser ${task.typeStr(p.type)}`);
    });
    return { act, b, error: errs.length ? 'Argumentos no válidos: ' + errs.join('; ') : null };
  }

  function inspect(task, S, act, b) {
    const pre = conditionItems(act.pre, S, b, task);
    const eff = annotateEffects(collectEffects(act.eff, S, b, task), S);
    return { pre, eff, ok: pre.every(x => x.ok) };
  }

  /** Ejecuta el plan desde el estado inicial. Se detiene en el primer paso que no se puede aplicar. */
  function simulate(task, steps) {
    const states = [task.init];
    const results = [];
    let S = task.init;
    let failedAt = -1;
    steps.forEach((st, i) => {
      if (failedAt >= 0) { results.push(Object.assign({}, st, { status: 'skipped' })); return; }
      const g = groundStep(task, st);
      if (!g.act || g.fatal) { results.push(Object.assign({}, st, { status: 'error', error: g.error, act: g.act || null })); failedAt = i; return; }
      const ins = inspect(task, S, g.act, g.b);
      const r = Object.assign({}, st, { act: g.act, b: g.b, pre: ins.pre, eff: ins.eff });
      if (!ins.ok || g.error) {
        const failing = ins.pre.filter(x => !x.ok).map(x => x.text);
        r.status = 'error';
        r.error = g.error || `No se cumple${failing.length > 1 ? 'n' : ''}: ${failing.join(', ')}`;
        failedAt = i;
        results.push(r);
        return;
      }
      S = applyEffects(S, ins.eff);
      states.push(S);
      r.status = 'ok';
      results.push(r);
    });
    const final = states[states.length - 1];
    const goalOk = holds(task.goal, final, {}, task);
    let goalAt = -1;
    if (goalOk) { for (let k = 0; k < states.length; k++) if (holds(task.goal, states[k], {}, task)) { goalAt = k; break; } }
    return { states, steps: results, failedAt, goalOk, goalAt };
  }

  // ------------------------------------------------------------------ encadenamiento hacia delante
  function indexState(S) {
    const idx = new Map();
    for (const k of S) {
      const parts = k.split(' ');
      const p = parts[0];
      if (!idx.has(p)) idx.set(p, []);
      idx.get(p).push(parts.slice(1));
    }
    return idx;
  }

  function positiveConjuncts(f, out = []) {
    if (f.op === 'and') f.args.forEach(x => positiveConjuncts(x, out));
    else if (f.op === 'atom') out.push(f);
    return out;
  }

  function unify(pat, vals, b, act, task) {
    if (pat.length !== vals.length) return null;
    let nb = null;
    for (let i = 0; i < pat.length; i++) {
      const p = pat[i], v = vals[i];
      if (p[0] === '?') {
        const cur = (nb || b)[p];
        if (cur !== undefined) { if (cur !== v) return null; continue; }
        const obj = task.objects.get(v);
        const want = act.paramType[p];
        if (!obj || (want && !task.isOfType(obj.type, want))) return null;
        if (!nb) nb = Object.assign({}, b);
        nb[p] = v;
      } else if (p !== v) return null;
    }
    return nb || b;
  }

  /** Instancias de `act` que hacen verdad los átomos `atoms` en el índice dado; luego completa por tipo. */
  function joinGroundings(task, act, atoms, idx, base, cap, finalCheck) {
    const found = [];
    let truncated = false;
    function rec(rem, b) {
      if (found.length >= cap) { truncated = true; return; }
      if (!rem.length) {
        const free = act.params.filter(p => b[p.name] === undefined);
        for (const full of bindingsFor(free, task, b, 50000)) {
          if (found.length >= cap) { truncated = true; return; }
          if (!finalCheck || finalCheck(full)) found.push(full);
        }
        return;
      }
      let bi = 0, best = -Infinity;
      rem.forEach((a, i) => {
        const bound = a.args.filter(x => x[0] !== '?' || b[x] !== undefined).length;
        const score = bound * 1000 - ((idx.get(a.pred) || []).length);
        if (score > best) { best = score; bi = i; }
      });
      const a = rem[bi];
      const rest = rem.filter((_, i) => i !== bi);
      for (const fa of idx.get(a.pred) || []) {
        const nb = unify(a.args, fa, b, act, task);
        if (nb) rec(rest, nb);
      }
    }
    rec(atoms, base || {});
    return { found, truncated };
  }

  const argsOf = (act, b) => act.params.map(p => b[p.name]);
  const stepText = (act, b) => `(${act.name}${act.params.length ? ' ' + argsOf(act, b).join(' ') : ''})`;

  function applicable(task, S, capPerAction = 400) {
    const idx = indexState(S);
    return task.actions.map(act => {
      const { found, truncated } = joinGroundings(task, act, positiveConjuncts(act.pre), idx, {}, capPerAction,
        b => holds(act.pre, S, b, task));
      return { act, groundings: found.map(b => ({ b, args: argsOf(act, b), text: stepText(act, b) })), truncated };
    });
  }

  /** «¿Por qué no?»: recorre instancias (por tipo) y devuelve las que menos precondiciones incumplen. */
  function explain(task, S, act, fixed, opts = {}) {
    const cap = opts.cap || 300000;
    const top = opts.top || 25;
    const free = act.params.filter(p => !fixed[p.name]);
    const total = free.reduce((n, p) => n * task.objectsOfType(p.type).length, 1);
    if (total > cap) return { total, tooMany: true, best: [] };
    const best = [];
    let examined = 0;
    for (const b of bindingsFor(free, task, fixed, cap)) {
      examined++;
      const items = conditionItems(act.pre, S, b, task);
      const failing = items.filter(x => !x.ok);
      const entry = { b, args: argsOf(act, b), text: stepText(act, b), failing, nOk: items.length - failing.length, n: items.length };
      if (best.length < top || failing.length < best[best.length - 1].failing.length) {
        best.push(entry);
        best.sort((x, y) => x.failing.length - y.failing.length);
        if (best.length > top) best.pop();
      }
    }
    return { total, examined, best };
  }

  // ------------------------------------------------------------------ encadenamiento hacia atrás
  /** Acciones relevantes para un conjunto de metas (claves de átomos instanciados).
   *  Relevante = añade algún átomo de la meta y no borra ninguno.
   *  Los parámetros libres se completan con los hechos ESTÁTICOS del estado inicial y por tipo. */
  function relevant(task, goalKeys, opts = {}) {
    const cap = opts.cap || 300;
    const goalSet = new Set(goalKeys);
    const staticIdx = indexState(new Set([...task.init].filter(k => task.staticPreds.has(k.split(' ')[0]))));
    const groups = [];
    for (const gk of goalKeys) {
      const parts = gk.split(' ');
      const gpred = parts[0], gargs = parts.slice(1);
      const group = { goal: gk, static: task.staticPreds.has(gpred), inInit: task.init.has(gk), options: [] };
      groups.push(group);
      if (group.static) continue;
      for (const act of task.actions) {
        const adds = [];
        (function rec(e) {
          if (e.op === 'and') e.args.forEach(rec);
          else if (e.op === 'atom') adds.push(e);
        })(act.eff);
        for (const e of adds) {
          if (e.pred !== gpred) continue;
          const b0 = unify(e.args, gargs, {}, act, task);
          if (!b0) continue;
          const staticAtoms = positiveConjuncts(act.pre).filter(a => task.staticPreds.has(a.pred));
          const { found, truncated } = joinGroundings(task, act, staticAtoms, staticIdx, b0, cap, b => {
            // también deben cumplirse las igualdades / negaciones estáticas
            return conditionItems(act.pre, task.init, b, task).every(it => !it.static || it.ok);
          });
          const lifted = `(${act.name} ${act.params.map(p => b0[p.name] || p.name).join(' ')})`;
          const options = found.map(b => {
            const eff = collectEffects(act.eff, task.init, b, task);
            const addSet = new Set(eff.add);
            const breaks = eff.del.filter(k => goalSet.has(k) && !addSet.has(k));
            const preKeys = conditionItems(act.pre, task.init, b, task).filter(it => it.op === 'atom').map(it => it.key);
            const regressed = [...new Set([...goalKeys.filter(k => !addSet.has(k)), ...preKeys])];
            return { b, args: argsOf(act, b), text: stepText(act, b), consistent: !breaks.length, breaks, achieves: eff.add.filter(k => goalSet.has(k)), regressed };
          });
          options.sort((x, y) => (y.consistent - x.consistent));
          group.options.push({ act, lifted, bound: b0, groundings: options, truncated });
        }
      }
    }
    return groups;
  }

  // ------------------------------------------------------------------ texto de planes
  /** Acepta: "(accion a b)", "accion a b (1)", "0.000: (accion a b) [1.000]", o el log completo del planificador. */
  function parsePlanText(text, task) {
    const steps = [];
    const ignored = [];
    const actionNames = task ? new Set(task.actions.map(a => a.name)) : null;
    text.split(/\r?\n/).forEach((raw, i) => {
      let line = raw.replace(/;.*$/, '').trim();
      if (!line) return;
      line = line.replace(/^\d+(\.\d+)?\s*:\s*/, '').replace(/\s*\[[^\]]*\]\s*$/, '');
      const m = line.match(/^\(\s*([^()]*?)\s*\)/);
      const content = m ? m[1] : line.replace(/\s*\(\d+(\.\d+)?\)\s*$/, '');
      const toks = content.trim().split(/\s+/).filter(Boolean).map(t => t.toLowerCase());
      if (!toks.length) return;
      if (actionNames && !actionNames.has(toks[0])) {
        if (/^[a-z][\w-]*$/.test(toks[0]) && toks.length <= 30 && m) steps.push({ name: toks[0], args: toks.slice(1), line: i + 1 });
        else ignored.push(raw);
        return;
      }
      steps.push({ name: toks[0], args: toks.slice(1), line: i + 1 });
    });
    return { steps, ignored };
  }

  function planToText(steps) {
    return steps.map(s => `(${s.name}${s.args.length ? ' ' + s.args.join(' ') : ''})`).join('\n');
  }

  function parseStats(output) {
    if (!output) return {};
    const num = re => { const m = output.match(re); return m ? m[1] : null; };
    const st = {
      coste: num(/Plan cost:\s*([\d.]+)/i) || num(/Plan found with cost:\s*([\d.]+)/i),
      longitud: num(/Plan length:\s*(\d+)/i),
      expandidos: num(/Expanded\s+(\d+)\s+state/i) || num(/Nodes expanded during search:\s*(\d+)/i),
      generados: num(/Generated\s+(\d+)\s+state/i) || num(/Nodes generated during search:\s*(\d+)/i),
      evaluados: num(/Evaluated\s+(\d+)\s+state/i),
      'callejones sin salida': num(/Dead ends:\s*(\d+)/i),
      'tiempo de búsqueda (s)': num(/Search time:\s*([\d.]+)s/i),
      'tiempo total (s)': num(/Total time:\s*([\d.]+)s/i) || num(/Total time:\s*([\d.]+)/i),
    };
    Object.keys(st).forEach(k => { if (st[k] === null) delete st[k]; });
    return st;
  }

  PV.sim = {
    holds, toStr, conditionItems, collectEffects, applyEffects, inspect, groundStep, simulate,
    indexState, applicable, explain, relevant, parsePlanText, planToText, parseStats, stepText, groundAtom,
  };
})(window.PV = window.PV || {});
