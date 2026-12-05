/* Lector de PDDL.
 * Soporta: :strips :typing :equality :negative-preconditions y lo básico de :adl
 * (or, imply, forall, exists, when). Los nombres se pasan a minúsculas (PDDL no distingue).
 * Cada nodo guarda su posición (loc) para poder resaltarlo luego en el código.
 */
(function (PV) {
  'use strict';

  class PDDLError extends Error {
    constructor(msg, loc, file) { super(msg); this.loc = loc || null; this.file = file || null; }
  }

  // ------------------------------------------------------------------ léxico
  function tokenize(text) {
    const toks = [];
    let line = 1, lineStart = 0, i = 0;
    const n = text.length;
    while (i < n) {
      const c = text[i];
      if (c === '\n') { line++; i++; lineStart = i; continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === ' ' || c === '﻿') { i++; continue; }
      if (c === ';') { while (i < n && text[i] !== '\n') i++; continue; }
      if (c === '(' || c === ')') { toks.push({ t: c, line, col: i - lineStart }); i++; continue; }
      let j = i;
      while (j < n && !/[\s();]/.test(text[j])) j++;
      toks.push({ t: text.slice(i, j), line, col: i - lineStart });
      i = j;
    }
    return toks;
  }

  // ------------------------------------------------------------------ expresiones S
  // Palabras que sí pueden llevar listas dentro. Cualquier otra cabeza es un hecho (pred a b)
  // y no puede contener listas: si las contiene, casi seguro falta un «)» justo ahí.
  const CONTAINERS = new Set(['define', 'and', 'or', 'not', 'imply', 'forall', 'exists', 'when', '=', 'either',
    'increase', 'decrease', 'assign', 'scale-up', 'scale-down', 'preference', 'sometime', 'always']);

  function readSexp(toks, file) {
    let pos = 0;
    let suspect = null;
    function missingClose(openTok, node) {
      if (suspect) {
        const s = suspect;
        const why = s.head === 'not' ? '(not …) solo lleva una condición' : 'un hecho no puede contener otros hechos entre paréntesis';
        return new PDDLError(`Falta un «)». Lo más probable: «(${s.head} …» en la línea ${s.loc.line} no se cierra (${why}).`,
          { line: s.loc.line, col: s.loc.col, endLine: s.loc.line, endCol: 999 }, file);
      }
      return new PDDLError(`Falta cerrar el paréntesis abierto en la línea ${openTok.line}`, node.loc, file);
    }
    function read() {
      const tok = toks[pos];
      if (tok.t === '(') {
        pos++;
        const node = { list: [], loc: { line: tok.line, col: tok.col, endLine: tok.line, endCol: tok.col + 1 } };
        for (;;) {
          const t = toks[pos];
          if (!t) throw missingClose(tok, node);
          if (t.t === ')') { node.loc.endLine = t.line; node.loc.endCol = t.col + 1; pos++; break; }
          const child = read();
          const h = node.list[0];
          if (child.list && !suspect && h && h.atom !== undefined && h.atom[0] !== ':' && h.atom[0] !== '?' && !CONTAINERS.has(h.atom)) {
            suspect = { head: h.raw, loc: node.loc };
          }
          if (!suspect && h && h.atom === 'not' && node.list.length >= 2) suspect = { head: 'not', loc: node.loc };
          node.list.push(child);
        }
        return node;
      }
      if (tok.t === ')') throw new PDDLError('Paréntesis de cierre que sobra', { line: tok.line, col: tok.col, endLine: tok.line, endCol: tok.col + 1 }, file);
      pos++;
      return { atom: tok.t.toLowerCase(), raw: tok.t, loc: { line: tok.line, col: tok.col, endLine: tok.line, endCol: tok.col + tok.t.length } };
    }
    const root = read();
    if (pos < toks.length) {
      const t = toks[pos];
      // Sobra un «)»: se busca la primera línea de un hecho simple que cierra más de lo que abre
      let hint = '', hintLine = null;
      if (root.list) {
        for (const sec of root.list) {
          if (!sec.list) continue;
          const last = sec.list[sec.list.length - 1];
          if (last && last.list && last.list.every(x => x.atom !== undefined) && last.loc.endLine === sec.loc.endLine && sec.loc.endLine < t.line) {
            const name = sec.list[0] && sec.list[0].atom !== undefined ? sec.list[0].raw : '…';
            hint = ` Probablemente en la línea ${sec.loc.endLine}: ahí se cierra antes de tiempo la sección (${name} …) que empieza en la línea ${sec.loc.line}.`;
            hintLine = sec.loc.endLine;
            break;
          }
        }
      }
      const loc = hintLine ? { line: hintLine, col: 0, endLine: hintLine, endCol: 999 } : { line: t.line, col: t.col, endLine: t.line, endCol: t.col + t.t.length };
      throw new PDDLError('Sobra un «)»: hay texto después del cierre de (define …).' + hint, loc, file);
    }
    return root;
  }

  const head = n => (n && n.list && n.list[0] && n.list[0].atom) || null;
  const nameOf = n => (n && n.atom !== undefined ? n.atom : null);

  // ------------------------------------------------------------------ listas tipadas  a b - tipo c - otro
  function parseTypedList(nodes, file, what) {
    const out = [];
    let pend = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.atom === '-') {
        const tn = nodes[++i];
        if (!tn) throw new PDDLError(`Falta el tipo después de «-» en ${what}`, n.loc, file);
        let type;
        if (tn.atom !== undefined) type = tn.atom;
        else if (head(tn) === 'either') type = tn.list.slice(1).map(x => x.atom);
        else throw new PDDLError(`Tipo no válido en ${what}`, tn.loc, file);
        if (!pend.length) throw new PDDLError(`«- ${typeof type === 'string' ? type : 'either'}» sin nombres delante en ${what}`, n.loc, file);
        pend.forEach(p => out.push({ name: p.atom, type, loc: p.loc }));
        pend = [];
      } else if (n.atom !== undefined) {
        pend.push(n);
      } else {
        throw new PDDLError(`Se esperaba un nombre en ${what}, no una lista entre paréntesis`, n.loc, file);
      }
    }
    pend.forEach(p => out.push({ name: p.atom, type: 'object', loc: p.loc, untyped: true }));
    return out;
  }

  // ------------------------------------------------------------------ fórmulas (precondiciones y metas)
  function parseFormula(n, file) {
    if (n.atom !== undefined) throw new PDDLError(`Se esperaba una condición entre paréntesis y aparece «${n.raw}»`, n.loc, file);
    if (!n.list.length) return { op: 'and', args: [], loc: n.loc };
    const h = head(n);
    if (!h) throw new PDDLError('Una condición debe empezar por un nombre de predicado o por and/not/or…', n.loc, file);
    const args = n.list.slice(1);
    switch (h) {
      case 'and':
      case 'or':
        return { op: h, args: args.map(a => parseFormula(a, file)), loc: n.loc };
      case 'not':
        if (args.length !== 1) throw new PDDLError('(not ...) lleva exactamente una condición', n.loc, file);
        return { op: 'not', arg: parseFormula(args[0], file), loc: n.loc };
      case 'imply':
        if (args.length !== 2) throw new PDDLError('(imply A B) lleva dos condiciones', n.loc, file);
        return { op: 'imply', args: args.map(a => parseFormula(a, file)), loc: n.loc };
      case 'forall':
      case 'exists':
        if (args.length !== 2 || !args[0].list) throw new PDDLError(`(${h} (?v - tipo) condición) mal formado`, n.loc, file);
        return { op: h, vars: parseTypedList(args[0].list, file, h), body: parseFormula(args[1], file), loc: n.loc };
      case '=':
        if (args.length !== 2 || args.some(a => a.atom === undefined)) throw new PDDLError('(= a b) compara dos objetos o variables', n.loc, file);
        return { op: '=', args: args.map(a => a.atom), loc: n.loc };
      default:
        args.forEach(a => { if (a.atom === undefined) throw new PDDLError(`Los argumentos de (${h} ...) deben ser objetos o variables`, a.loc, file); });
        return { op: 'atom', pred: h, args: args.map(a => a.atom), loc: n.loc };
    }
  }

  // ------------------------------------------------------------------ efectos
  function parseEffect(n, file) {
    if (n.atom !== undefined) throw new PDDLError(`Se esperaba un efecto entre paréntesis y aparece «${n.raw}»`, n.loc, file);
    if (!n.list.length) return { op: 'and', args: [], loc: n.loc };
    const h = head(n);
    const args = n.list.slice(1);
    switch (h) {
      case 'and':
        return { op: 'and', args: args.map(a => parseEffect(a, file)), loc: n.loc };
      case 'not': {
        if (args.length !== 1) throw new PDDLError('(not ...) lleva exactamente un hecho', n.loc, file);
        const f = parseFormula(args[0], file);
        if (f.op !== 'atom') throw new PDDLError('En un efecto, (not ...) solo puede borrar un hecho simple', n.loc, file);
        return { op: 'not', arg: f, loc: n.loc };
      }
      case 'forall':
        if (args.length !== 2 || !args[0].list) throw new PDDLError('(forall (?v - tipo) efecto) mal formado', n.loc, file);
        return { op: 'forall', vars: parseTypedList(args[0].list, file, 'forall'), body: parseEffect(args[1], file), loc: n.loc };
      case 'when':
        if (args.length !== 2) throw new PDDLError('(when condición efecto) mal formado', n.loc, file);
        return { op: 'when', cond: parseFormula(args[0], file), eff: parseEffect(args[1], file), loc: n.loc };
      case 'increase': case 'decrease': case 'assign': case 'scale-up': case 'scale-down':
        return { op: 'numeric', loc: n.loc };
      default: {
        const f = parseFormula(n, file);
        if (f.op !== 'atom') throw new PDDLError(`«${h}» no es válido dentro de un efecto`, n.loc, file);
        return f;
      }
    }
  }

  // ------------------------------------------------------------------ (define ...)
  function parseDefine(text, file, expected) {
    const toks = tokenize(text);
    if (!toks.length) throw new PDDLError('El archivo está vacío', null, file);
    const root = readSexp(toks, file);
    if (!root.list || head(root) !== 'define') throw new PDDLError('El archivo debe empezar por (define ...)', root.loc, file);
    const hdr = root.list[1];
    if (!hdr || !hdr.list || hdr.list.length < 2 || nameOf(hdr.list[1]) === null) {
      throw new PDDLError('Después de define va (domain NOMBRE) o (problem NOMBRE)', (hdr || root).loc, file);
    }
    const kind = head(hdr);
    if (kind !== expected) {
      throw new PDDLError(`Se esperaba un ${expected === 'domain' ? 'dominio' : 'problema'}, pero este archivo define un «${kind}»`, hdr.loc, file);
    }
    return { root, name: hdr.list[1].atom, sections: root.list.slice(2) };
  }

  function sectionKey(sec, file) {
    if (!sec.list || !sec.list.length || nameOf(sec.list[0]) === null) {
      throw new PDDLError('Sección mal formada: se esperaba (:nombre ...)', sec.loc, file);
    }
    return sec.list[0].atom;
  }

  function parseDomain(text, file) {
    const { root, name, sections } = parseDefine(text, file, 'domain');
    const d = {
      kind: 'domain', name, file, loc: root.loc,
      requirements: [], types: new Map([['object', null]]), typeDecl: [],
      constants: [], predicates: new Map(), actions: [], warnings: [], sectionLocs: {},
    };
    for (const sec of sections) {
      const key = sectionKey(sec, file);
      const rest = sec.list.slice(1);
      d.sectionLocs[key] = sec.loc;
      switch (key) {
        case ':requirements':
          d.requirements = rest.map(x => x.atom);
          break;
        case ':types':
          for (const t of parseTypedList(rest, file, ':types')) {
            if (t.name === 'object') continue;
            d.types.set(t.name, Array.isArray(t.type) ? 'object' : t.type);
            d.typeDecl.push(t);
          }
          break;
        case ':constants':
          d.constants = parseTypedList(rest, file, ':constants');
          break;
        case ':predicates':
          for (const p of rest) {
            if (!p.list || nameOf(p.list[0]) === null) throw new PDDLError('Cada predicado va entre paréntesis: (nombre ?x - tipo ...)', p.loc, file);
            const pname = p.list[0].atom;
            if (d.predicates.has(pname)) d.warnings.push({ loc: p.loc, msg: `El predicado «${pname}» está declarado dos veces` });
            d.predicates.set(pname, { name: pname, params: parseTypedList(p.list.slice(1), file, `el predicado ${pname}`), loc: p.loc });
          }
          break;
        case ':action':
          d.actions.push(parseAction(sec, file));
          break;
        case ':functions':
          d.warnings.push({ loc: sec.loc, msg: 'Las funciones numéricas (:functions) no se simulan: se ignoran.' });
          break;
        case ':durative-action':
        case ':derived':
          d.warnings.push({ loc: sec.loc, msg: `${key} no está soportado por el visualizador: se ignora.` });
          break;
        default:
          d.warnings.push({ loc: sec.loc, msg: `Sección desconocida ${key}: se ignora.` });
      }
    }
    for (const [, parent] of [...d.types]) if (parent && !d.types.has(parent)) d.types.set(parent, 'object');
    const seen = new Set();
    for (const a of d.actions) {
      if (seen.has(a.name)) d.warnings.push({ loc: a.loc, msg: `La acción «${a.name}» está definida dos veces` });
      seen.add(a.name);
    }
    return d;
  }

  function parseAction(sec, file) {
    const nameNode = sec.list[1];
    if (!nameNode || nameNode.atom === undefined) throw new PDDLError('La acción no tiene nombre', sec.loc, file);
    const a = {
      name: nameNode.atom, params: [], loc: sec.loc, nameLoc: nameNode.loc,
      pre: { op: 'and', args: [], loc: sec.loc }, eff: { op: 'and', args: [], loc: sec.loc },
    };
    for (let i = 2; i < sec.list.length; i += 2) {
      const k = sec.list[i];
      const v = sec.list[i + 1];
      if (k.atom === undefined || k.atom[0] !== ':') throw new PDDLError(`En la acción «${a.name}» se esperaba :parameters, :precondition o :effect`, k.loc, file);
      if (!v) throw new PDDLError(`Falta el contenido de ${k.atom} en la acción «${a.name}»`, k.loc, file);
      if (k.atom === ':parameters') {
        if (!v.list) throw new PDDLError(':parameters va seguido de una lista entre paréntesis', v.loc, file);
        a.params = parseTypedList(v.list, file, `los parámetros de ${a.name}`);
        a.paramsLoc = v.loc;
      } else if (k.atom === ':precondition') {
        a.pre = parseFormula(v, file);
      } else if (k.atom === ':effect') {
        a.eff = parseEffect(v, file);
      } else {
        throw new PDDLError(`Clave desconocida ${k.atom} en la acción «${a.name}»`, k.loc, file);
      }
    }
    a.paramType = Object.fromEntries(a.params.map(p => [p.name, p.type]));
    return a;
  }

  function parseProblem(text, file) {
    const { root, name, sections } = parseDefine(text, file, 'problem');
    const p = {
      kind: 'problem', name, file, loc: root.loc, domainName: null, domainLoc: null,
      requirements: [], objects: [], init: [], goal: { op: 'and', args: [] }, warnings: [], sectionLocs: {},
    };
    for (const sec of sections) {
      const key = sectionKey(sec, file);
      const rest = sec.list.slice(1);
      p.sectionLocs[key] = sec.loc;
      switch (key) {
        case ':domain':
          p.domainName = nameOf(rest[0]);
          p.domainLoc = sec.loc;
          break;
        case ':requirements':
          p.requirements = rest.map(x => x.atom);
          break;
        case ':objects':
          p.objects = parseTypedList(rest, file, ':objects');
          break;
        case ':init':
          for (const f of rest) {
            const h = head(f);
            if (h === '=') { p.warnings.push({ loc: f.loc, msg: 'Los valores numéricos (= ...) del estado inicial se ignoran.' }); continue; }
            if (h === 'not') { p.warnings.push({ loc: f.loc, msg: '(not ...) en :init no tiene efecto: lo que no se escribe ya es falso.' }); continue; }
            const atom = parseFormula(f, file);
            if (atom.op !== 'atom') throw new PDDLError('En :init solo van hechos simples', f.loc, file);
            p.init.push(atom);
          }
          break;
        case ':goal':
          if (!rest[0]) throw new PDDLError(':goal está vacío', sec.loc, file);
          p.goal = parseFormula(rest[0], file);
          break;
        case ':metric':
          p.warnings.push({ loc: sec.loc, msg: ':metric se ignora (el visualizador cuenta cada acción con coste 1).', severity: 'info' });
          break;
        default:
          p.warnings.push({ loc: sec.loc, msg: `Sección desconocida ${key}: se ignora.` });
      }
    }
    if (!p.domainName) p.warnings.push({ loc: root.loc, msg: 'Falta (:domain NOMBRE) en el problema.' });
    return p;
  }

  // ------------------------------------------------------------------ tarea = dominio + problema
  function typeStr(t) { return Array.isArray(t) ? `(either ${t.join(' ')})` : t; }

  function buildTask(d, p) {
    const diags = [];
    const add = (severity, file, loc, msg) => diags.push({ severity, file, loc: loc || null, msg });
    d.warnings.forEach(w => add(w.severity || 'warning', d.file, w.loc, w.msg));
    p.warnings.forEach(w => add(w.severity || 'warning', p.file, w.loc, w.msg));

    if (p.domainName && p.domainName !== d.name) {
      add('error', p.file, p.domainLoc, `El problema usa (:domain ${p.domainName}) pero el dominio cargado se llama «${d.name}»`);
    }

    // --- tipos
    const ancCache = new Map();
    function ancestors(t) {
      if (ancCache.has(t)) return ancCache.get(t);
      const out = new Set();
      let cur = t, guard = 0;
      while (cur && !out.has(cur) && guard++ < 200) {
        out.add(cur);
        cur = d.types.has(cur) ? d.types.get(cur) : (cur === 'object' ? null : 'object');
      }
      out.add('object');
      ancCache.set(t, out);
      return out;
    }
    function isOfType(objType, want) {
      if (Array.isArray(want)) return want.some(w => isOfType(objType, w));
      if (Array.isArray(objType)) return objType.some(o => isOfType(o, want));
      return ancestors(objType).has(want);
    }
    const typeCompatible = (a, b) => isOfType(a, b) || isOfType(b, a);
    const declaredType = t => (Array.isArray(t) ? t.every(x => d.types.has(x)) : d.types.has(t));

    d.typeDecl.forEach(t => { if (!declaredType(t.type)) add('warning', d.file, t.loc, `El tipo padre «${typeStr(t.type)}» no está declarado`); });

    // --- objetos (constantes del dominio + objetos del problema)
    const objects = new Map();
    for (const c of d.constants) {
      objects.set(c.name, { name: c.name, type: c.type, loc: c.loc, file: d.file, constant: true });
    }
    for (const o of p.objects) {
      if (objects.has(o.name)) add('warning', p.file, o.loc, `El objeto «${o.name}» está declarado dos veces`);
      if (!declaredType(o.type)) add('error', p.file, o.loc, `El tipo «${typeStr(o.type)}» del objeto «${o.name}» no está declarado en :types del dominio`);
      objects.set(o.name, { name: o.name, type: o.type, loc: o.loc, file: p.file });
    }
    const byType = new Map();
    function objectsOfType(t) {
      const key = typeStr(t);
      if (!byType.has(key)) byType.set(key, [...objects.values()].filter(o => isOfType(o.type, t)).map(o => o.name));
      return byType.get(key);
    }

    // --- comprobación de átomos
    function checkAtom(pred, args, file, loc, vars, where) {
      const decl = d.predicates.get(pred);
      if (!decl) { add('error', file, loc, `El predicado «${pred}» no está declarado en :predicates (${where})`); return; }
      if (decl.params.length !== args.length) {
        add('error', file, loc, `«${pred}» se declaró con ${decl.params.length} argumento(s) y aquí se usa con ${args.length} (${where})`);
        return;
      }
      args.forEach((a, i) => {
        const want = decl.params[i].type;
        let t;
        if (a[0] === '?') {
          if (!vars || !(a in vars)) { add('error', file, loc, `La variable ${a} no está declarada en los parámetros (${where})`); return; }
          t = vars[a];
          if (!typeCompatible(t, want)) add('warning', file, loc, `${a} es de tipo ${typeStr(t)} pero (${pred} ...) espera ${typeStr(want)} en la posición ${i + 1} (${where})`);
        } else {
          const o = objects.get(a);
          if (!o) { add('error', file, loc, `El objeto «${a}» no está declarado (${where})`); return; }
          t = o.type;
          if (!isOfType(t, want)) add('warning', file, loc, `«${a}» es de tipo ${typeStr(t)} pero (${pred} ...) espera ${typeStr(want)} en la posición ${i + 1} (${where})`);
        }
      });
    }

    const uses = { not: false, eq: false, adl: false };
    function walkF(f, file, vars, where, inPre) {
      switch (f.op) {
        case 'and': f.args.forEach(x => walkF(x, file, vars, where, inPre)); break;
        case 'or': case 'imply': uses.adl = true; f.args.forEach(x => walkF(x, file, vars, where, inPre)); break;
        case 'not': if (inPre && f.arg.op !== '=') uses.not = true; walkF(f.arg, file, vars, where, inPre); break;
        case 'forall': case 'exists': {
          uses.adl = true;
          const v2 = Object.assign({}, vars);
          f.vars.forEach(v => { v2[v.name] = v.type; });
          walkF(f.body, file, v2, where, inPre);
          break;
        }
        case '=':
          if (inPre) uses.eq = true;
          f.args.forEach(a => {
            if (a[0] === '?' && !(vars && a in vars)) add('error', file, f.loc, `La variable ${a} no está declarada (${where})`);
            if (a[0] !== '?' && !objects.has(a)) add('error', file, f.loc, `El objeto «${a}» no está declarado (${where})`);
          });
          break;
        case 'atom': checkAtom(f.pred, f.args, file, f.loc, vars, where); break;
        default: break;
      }
    }
    function walkE(e, file, vars, where) {
      switch (e.op) {
        case 'and': e.args.forEach(x => walkE(x, file, vars, where)); break;
        case 'not': walkF(e.arg, file, vars, where, false); break;
        case 'atom': walkF(e, file, vars, where, false); break;
        case 'forall': {
          uses.adl = true;
          const v2 = Object.assign({}, vars);
          e.vars.forEach(v => { v2[v.name] = v.type; });
          walkE(e.body, file, v2, where);
          break;
        }
        case 'when': uses.adl = true; walkF(e.cond, file, vars, where, true); walkE(e.eff, file, vars, where); break;
        case 'numeric': add('warning', file, e.loc, `Efecto numérico ignorado (${where})`); break;
        default: break;
      }
    }

    for (const a of d.actions) {
      const vars = {};
      a.params.forEach(pr => {
        if (vars[pr.name]) add('error', d.file, pr.loc, `El parámetro ${pr.name} está repetido en «${a.name}»`);
        if (pr.name[0] !== '?') add('error', d.file, pr.loc, `Los parámetros empiezan por «?»: «${pr.name}» en «${a.name}»`);
        if (!declaredType(pr.type)) add('error', d.file, pr.loc, `El tipo «${typeStr(pr.type)}» de ${pr.name} no está declarado`);
        vars[pr.name] = pr.type;
      });
      walkF(a.pre, d.file, vars, `precondición de ${a.name}`, true);
      walkE(a.eff, d.file, vars, `efecto de ${a.name}`);
    }
    for (const [, pr] of d.predicates) pr.params.forEach(x => { if (!declaredType(x.type)) add('error', d.file, x.loc, `El tipo «${typeStr(x.type)}» no está declarado (predicado ${pr.name})`); });
    p.init.forEach(f => checkAtom(f.pred, f.args, p.file, f.loc, null, 'estado inicial'));
    walkF(p.goal, p.file, {}, 'meta', true);

    const req = new Set([...(d.requirements || []), ...(p.requirements || [])]);
    const hasAdl = req.has(':adl');
    if (uses.not && !req.has(':negative-preconditions') && !hasAdl) add('warning', d.file, d.sectionLocs[':requirements'], 'Se usa (not ...) en precondiciones o metas sin declarar :negative-preconditions. Algunos planificadores lo rechazarán.');
    if (uses.eq && !req.has(':equality') && !hasAdl) add('warning', d.file, d.sectionLocs[':requirements'], 'Se usa (= ...) sin declarar :equality. Algunos planificadores lo rechazarán.');
    if (uses.adl && !hasAdl && !['disjunctive-preconditions', 'quantified-preconditions', 'conditional-effects'].some(r => req.has(':' + r))) {
      add('info', d.file, d.sectionLocs[':requirements'], 'Se usan or / forall / exists / when: conviene declarar :adl (o el requisito concreto).');
    }

    // --- predicados estáticos: nunca aparecen en un efecto
    const fluent = new Set();
    (function collect(list) {
      list.forEach(function rec(e) {
        if (!e) return;
        if (e.op === 'and') e.args.forEach(rec);
        else if (e.op === 'not') fluent.add(e.arg.pred);
        else if (e.op === 'atom') fluent.add(e.pred);
        else if (e.op === 'forall') rec(e.body);
        else if (e.op === 'when') rec(e.eff);
      });
    })(d.actions.map(a => a.eff));
    const staticPreds = new Set([...d.predicates.keys()].filter(pr => !fluent.has(pr)));
    p.init.forEach(f => { if (!d.predicates.has(f.pred)) return; if (!fluent.has(f.pred)) staticPreds.add(f.pred); });

    const init = new Set();
    const initLoc = new Map();
    p.init.forEach(f => {
      const k = PV.key(f.pred, f.args);
      if (init.has(k)) add('info', p.file, f.loc, `El hecho (${k}) aparece repetido en :init`);
      init.add(k);
      if (!initLoc.has(k)) initLoc.set(k, f.loc);
    });

    const actionsByName = new Map(d.actions.map(a => [a.name, a]));

    return {
      domain: d, problem: p, objects, objectsOfType, isOfType, typeCompatible, typeStr,
      actions: d.actions, actionsByName, predicates: d.predicates,
      staticPreds, fluentPreds: fluent, init, initLoc, goal: p.goal, diags,
    };
  }

  PV.key = (pred, args) => (args && args.length ? pred + ' ' + args.join(' ') : pred);
  PV.fmt = k => '(' + k + ')';
  PV.pddl = { tokenize, parseDomain, parseProblem, buildTask, PDDLError, typeStr };
})(window.PV = window.PV || {});
