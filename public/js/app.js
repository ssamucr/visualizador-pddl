/* Orquestador: carga archivos (servidor local o modo sin servidor), vigila cambios,
 * llama al planificador, mantiene el plan y el paso actual y pinta todos los paneles.
 */
(function (PV) {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = PV.panels.esc;
  const SOLVER = 'https://solver.planning.domains:5001';

  const A = {
    mode: null, dir: '', online: false,
    files: new Map(),            // nombre -> { name, text, kind, domainName, problemName }
    drafts: new Map(),           // nombre -> texto del borrador (nunca se guarda en disco)
    sel: { domain: null, problem: null },
    task: null, taskPair: null, taskVersion: 0, parseErr: { domain: null, problem: null },
    plan: null, basePlan: null, sim: null, k: 0, timer: null,
    tab: localStorage.getItem('pv-tab') || 'action',
    stateFilter: '', staticOpen: false,
    peek: null, explorer: null,
    bk: { stack: null, version: -1, expanded: new Set() },
    solving: false, autoReplan: localStorage.getItem('pv-auto') === '1',
    dirHandle: null, dirStamps: new Map(),
  };
  PV.app = A;

  let map, code;

  // ================================================================== utilidades
  const textOf = name => (name ? (A.drafts.has(name) ? A.drafts.get(name) : (A.files.get(name) || {}).text) : null);
  const pairKey = () => `${A.sel.domain}|${A.sel.problem}`;

  function classify(text) {
    const t = text.replace(/;[^\n]*/g, ' ');
    let m = t.match(/\(\s*define\s*\(\s*domain\s+([^\s()]+)/i);
    if (m) return { kind: 'domain', domainName: m[1].toLowerCase() };
    m = t.match(/\(\s*define\s*\(\s*problem\s+([^\s()]+)/i);
    if (m) {
      const d = t.match(/\(\s*:domain\s+([^\s()]+)/i);
      return { kind: 'problem', problemName: m[1].toLowerCase(), domainName: d ? d[1].toLowerCase() : null };
    }
    return { kind: 'plan' };
  }

  function toast(msg, kind = 'info', ms = 3500) {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.innerHTML = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
  }

  function setBanner(html, kind = 'err') {
    const b = $('#banner');
    if (!html) { b.hidden = true; b.innerHTML = ''; return; }
    b.hidden = false;
    b.className = 'banner ' + kind;
    b.innerHTML = html;
  }

  // ================================================================== archivos
  async function loadServerFiles() {
    const r = await fetch('api/files', { cache: 'no-store' });
    if (!r.ok) throw new Error('sin servidor');
    const j = await r.json();
    A.dir = j.dir;
    const fresh = new Map();
    j.files.forEach(f => fresh.set(f.name, f));
    const changed = [];
    for (const [n, f] of fresh) { const old = A.files.get(n); if (!old || old.text !== f.text) changed.push(n); }
    for (const n of A.files.keys()) if (!fresh.has(n)) changed.push(n);
    A.files = fresh;
    return changed;
  }

  function saveLocalFiles() {
    if (A.mode !== 'local') return;
    try { localStorage.setItem('pv-local-files', JSON.stringify([...A.files.values()])); } catch (e) { /* lleno */ }
  }

  function restoreLocalFiles() {
    try { JSON.parse(localStorage.getItem('pv-local-files') || '[]').forEach(f => A.files.set(f.name, f)); } catch (e) { /* nada */ }
  }

  async function addLocalFiles(list) {
    let n = 0;
    for (const f of list) {
      if (!/\.(pddl|plan|sol|txt)$/i.test(f.name)) continue;
      const text = await f.text();
      A.files.set(f.name, Object.assign({ name: f.name, text }, classify(text)));
      n++;
    }
    if (!n) { toast('No se cargó nada: solo se aceptan archivos .pddl, .plan, .sol o .txt', 'warn'); return; }
    saveLocalFiles();
    toast(`${n} archivo(s) cargado(s)`, 'ok');
    afterFilesChanged([...list].map(f => f.name));
  }

  /** Carga el dominio y el problema base que vienen con la web (carpeta ejemplo/). */
  async function loadExample(quiet) {
    try {
      const names = await (await fetch('ejemplo/archivos.json', { cache: 'no-store' })).json();
      for (const name of names) {
        const r = await fetch('ejemplo/' + encodeURIComponent(name), { cache: 'no-store' });
        if (!r.ok) throw new Error(name);
        const text = await r.text();
        A.files.set(name, Object.assign({ name, text }, classify(text)));
      }
      saveLocalFiles();
      if (!quiet) { toast('Ejemplo cargado: dominio y problema base', 'ok'); afterFilesChanged(names); }
      return names;
    } catch (e) {
      if (!quiet) toast('No se pudo cargar el ejemplo', 'err');
      return null;
    }
  }

  async function linkFolder() {
    if (!window.showDirectoryPicker) { toast('Tu navegador no permite vincular carpetas (usa Chrome o Edge), o arranca el servidor local.', 'warn', 6000); return; }
    try {
      A.dirHandle = await window.showDirectoryPicker();
    } catch (e) { return; }
    A.dirStamps.clear();
    await pollFolder(true);
    toast(`Carpeta «${esc(A.dirHandle.name)}» vinculada: se recarga sola al guardar`, 'ok', 5000);
    clearInterval(A.dirTimer);
    A.dirTimer = setInterval(() => pollFolder(false), 1200);
    renderHeader();
  }

  async function pollFolder(first) {
    if (!A.dirHandle) return;
    const changed = [];
    try {
      for await (const [name, h] of A.dirHandle.entries()) {
        if (h.kind !== 'file' || !/\.(pddl|plan|sol)$/i.test(name)) continue;
        const f = await h.getFile();
        if (A.dirStamps.get(name) === f.lastModified) continue;
        A.dirStamps.set(name, f.lastModified);
        const text = await f.text();
        const old = A.files.get(name);
        if (!old || old.text !== text) { A.files.set(name, Object.assign({ name, text }, classify(text))); changed.push(name); }
      }
    } catch (e) { toast('No se pudo leer la carpeta vinculada: ' + esc(e.message), 'err'); clearInterval(A.dirTimer); A.dirHandle = null; renderHeader(); return; }
    if (changed.length) { saveLocalFiles(); afterFilesChanged(changed, !first); }
  }

  function connectEvents() {
    const es = new EventSource('api/events');
    es.addEventListener('hello', () => { A.online = true; renderHeader(); });
    es.addEventListener('change', async () => {
      try {
        const changed = await loadServerFiles();
        if (changed.length) afterFilesChanged(changed, true);
      } catch (e) { /* servidor caído */ }
    });
    es.onerror = () => { A.online = false; renderHeader(); };
  }

  function afterFilesChanged(changed, notify) {
    const before = { ...A.sel };
    ensureSelection();
    fillSelects();
    const touched = changed.filter(n => n === A.sel.domain || n === A.sel.problem);
    if (A.plan && A.plan.fromFile && changed.includes(A.plan.fromFile) && A.files.has(A.plan.fromFile)) {
      loadPlanFile(A.plan.fromFile, true);
    }
    if (touched.length || before.domain !== A.sel.domain || before.problem !== A.sel.problem) {
      touched.forEach(n => { if (A.drafts.has(n) && notify) toast(`«${esc(n)}» cambió en disco, pero estás viendo un borrador. Descártalo para ver el archivo.`, 'warn', 6000); });
      rebuild();
      if (notify && touched.length) {
        const t = new Date().toLocaleTimeString('es');
        toast(`↻ ${touched.map(esc).join(', ')} actualizado (${t})`, A.parseErr.domain || A.parseErr.problem ? 'err' : 'ok');
        if (A.autoReplan && !A.parseErr.domain && !A.parseErr.problem) solve();
      }
    } else {
      renderHeader();
    }
  }

  // ================================================================== selección
  function domainFor(problemName) {
    const pf = A.files.get(problemName);
    const doms = [...A.files.values()].filter(f => f.kind === 'domain');
    if (!pf) return doms[0] ? doms[0].name : null;
    const same = doms.filter(d => d.domainName === pf.domainName);
    const pool = same.length ? same : doms;
    const pre = n => { let i = 0; while (i < n.length && i < problemName.length && n[i] === problemName[i]) i++; return i; };
    pool.sort((a, b) => pre(b.name) - pre(a.name));
    return pool[0] ? pool[0].name : null;
  }

  function ensureSelection() {
    const probs = [...A.files.values()].filter(f => f.kind === 'problem').map(f => f.name);
    const doms = [...A.files.values()].filter(f => f.kind === 'domain').map(f => f.name);
    if (!A.sel.problem || !probs.includes(A.sel.problem)) {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem('pv-sel') || '{}'); } catch (e) { /* nada */ }
      A.sel.problem = probs.includes(saved.problem) ? saved.problem
        : probs.find(p => /^rovers_problema\.pddl$/i.test(p)) || probs.sort()[0] || null;
      A.sel.domain = saved.problem === A.sel.problem && doms.includes(saved.domain) ? saved.domain : null;
    }
    if (!A.sel.domain || !doms.includes(A.sel.domain)) A.sel.domain = domainFor(A.sel.problem);
    localStorage.setItem('pv-sel', JSON.stringify(A.sel));
  }

  function fillSelects() {
    const opts = (kind, cur) => {
      const list = [...A.files.values()].filter(f => f.kind === kind).sort((a, b) => a.name.localeCompare(b.name));
      if (!list.length) return '<option value="">(ninguno)</option>';
      return list.map(f => `<option value="${esc(f.name)}" ${f.name === cur ? 'selected' : ''}>${esc(f.name)}${A.drafts.has(f.name) ? ' (borrador)' : ''}</option>`).join('');
    };
    $('#selProblem').innerHTML = opts('problem', A.sel.problem);
    $('#selDomain').innerHTML = opts('domain', A.sel.domain);
    const plans = [...A.files.values()].filter(f => f.kind === 'plan');
    const sp = $('#selPlanFile');
    sp.hidden = !plans.length;
    sp.innerHTML = '<option value="">Plan de archivo…</option>' + plans.map(f => `<option value="${esc(f.name)}">${esc(f.name)}</option>`).join('');
  }

  // ================================================================== construir tarea + simular
  function rebuild() {
    const pair = pairKey();
    const pairChanged = A.taskPair !== pair;
    A.parseErr = { domain: null, problem: null };
    let d = null, p = null;
    const dText = textOf(A.sel.domain), pText = textOf(A.sel.problem);
    try { if (dText !== null && dText !== undefined) d = PV.pddl.parseDomain(dText, A.sel.domain); }
    catch (e) { A.parseErr.domain = { msg: e.message, loc: e.loc, file: A.sel.domain }; }
    try { if (pText !== null && pText !== undefined) p = PV.pddl.parseProblem(pText, A.sel.problem); }
    catch (e) { A.parseErr.problem = { msg: e.message, loc: e.loc, file: A.sel.problem }; }

    if (d && p) {
      A.task = PV.pddl.buildTask(d, p);
      A.taskPair = pair;
      A.taskVersion++;
      A.stale = false;
    } else if (pairChanged) {
      A.task = null;
      A.taskPair = pair;
      A.stale = false;
    } else {
      A.stale = !!A.task;
    }
    if (pairChanged) {
      A.k = 0;
      A.peek = null;
      A.explorer = null;
      loadPlan();
      if (A.task) map.setTask(A.task, A.task.problem.name + '@' + A.sel.problem);
    } else if (A.task) {
      map.setTask(A.task, A.task.problem.name + '@' + A.sel.problem);
    }
    resim();
    renderAll();
    // llevar el código a la línea del error de sintaxis (salvo si se está escribiendo un borrador)
    const errW = ['problem', 'domain'].find(w => A.parseErr[w] && A.parseErr[w].loc);
    if (errW && !code.editing) code.show(errW, A.parseErr[errW].loc);
    if (pairChanged && A.task && !A.plan && !A.parseErr.domain && !A.parseErr.problem) solve();
  }

  function resim() {
    if (!A.task) { A.sim = null; return; }
    A.sim = PV.sim.simulate(A.task, A.plan ? A.plan.steps : []);
    A.k = Math.max(0, Math.min(A.k, maxK()));
  }

  const maxK = () => (!A.sim ? 0 : A.sim.failedAt >= 0 ? A.sim.failedAt + 1 : A.sim.steps.length);
  const execK = () => Math.min(A.k, A.sim.states.length - 1);
  const stateAt = k => A.sim.states[Math.min(k, A.sim.states.length - 1)];

  // ================================================================== planes
  const planStoreKey = () => 'pv-plan:' + pairKey();

  function loadPlan() {
    A.plan = null;
    A.basePlan = null;
    try {
      const raw = localStorage.getItem(planStoreKey());
      if (raw) A.plan = JSON.parse(raw);
      const base = localStorage.getItem(planStoreKey() + ':base');
      if (base) A.basePlan = JSON.parse(base);
      // un «sin plan» guardado no se reutiliza: los archivos pueden haber cambiado, así que se vuelve a pedir
      if (A.plan && A.plan.noPlan) A.plan = null;
    } catch (e) { /* nada */ }
  }

  function savePlan() {
    try {
      if (A.plan) localStorage.setItem(planStoreKey(), JSON.stringify(A.plan)); else localStorage.removeItem(planStoreKey());
      if (A.basePlan) localStorage.setItem(planStoreKey() + ':base', JSON.stringify(A.basePlan)); else localStorage.removeItem(planStoreKey() + ':base');
    } catch (e) { /* lleno */ }
  }

  function setPlan(plan, k = 0) {
    A.plan = plan;
    savePlan();
    A.peek = null;
    resim();
    A.k = Math.max(0, Math.min(k, maxK()));
    renderAll();
  }

  function stepsFromText(text) {
    return PV.sim.parsePlanText(text, A.task);
  }

  function loadPlanFile(name, silent) {
    const f = A.files.get(name);
    if (!f || !A.task) return;
    const { steps, ignored } = stepsFromText(f.text);
    setPlan({ steps, source: 'archivo', sourceLabel: 'archivo ' + name, fromFile: name, when: Date.now() }, silent ? A.k : 0);
    if (!silent) toast(`Plan cargado de ${esc(name)}: ${steps.length} paso(s)${ignored.length ? `, ${ignored.length} línea(s) ignorada(s)` : ''}`, 'ok');
  }

  async function solveRequest(planner, domain, problem) {
    if (A.mode === 'server') {
      const r = await fetch('api/solve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ planner, domain, problem }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'error ' + r.status);
      return j;
    }
    const r = await fetch(`${SOLVER}/package/${planner}/solve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ domain, problem }) });
    if (!r.ok) throw new Error('el servicio respondió ' + r.status);
    const job = await r.json();
    const end = Date.now() + 120000;
    while (Date.now() < end) {
      await new Promise(res => setTimeout(res, 700));
      const c = await fetch(SOLVER + job.result, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adaptor: 'planning_editor_adaptor' }) });
      const cj = await c.json();
      if (cj.status === 'PENDING') continue;
      if (!cj.plans || !cj.plans.length) {
        try {
          const raw = await (await fetch(SOLVER + job.result, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
          if (raw && raw.result) cj.raw = { stdout: raw.result.stdout || '', stderr: raw.result.stderr || '' };
        } catch (e) { /* sin log */ }
      }
      return cj;
    }
    throw new Error('el planificador tardó más de 2 minutos');
  }

  async function solve() {
    if (A.solving) { A.solveQueued = true; return; }
    if (!A.task) return;
    if (A.parseErr.domain || A.parseErr.problem) { toast('Corrige primero el error de sintaxis', 'err'); return; }
    const planner = $('#selPlanner').value;
    const pair = pairKey();
    const task = A.task;
    A.solving = true;
    renderHeader();
    try {
      const res = await solveRequest(planner, textOf(A.sel.domain), textOf(A.sel.problem));
      const p0 = res.plans && res.plans[0];
      const out = (p0 && p0.result && p0.result.output) || (res.raw ? (res.raw.stdout + (res.raw.stderr ? '\n' + res.raw.stderr : '')) : '') || '';
      const names = p0 && p0.result && Array.isArray(p0.result.plan) ? p0.result.plan.map(x => (typeof x === 'string' ? x : x.name)) : [];
      let plan;
      if (!names.length) {
        const why = /unsolvable|no solution|Search stopped without finding a solution|Completely explored state space/i.test(out)
          ? 'el problema no tiene solución (el planificador exploró todo sin encontrar plan)'
          : (res.status === 'error' || (p0 && p0.status === 'error')) ? 'el planificador devolvió un error (mira el log)' : 'no se encontró plan';
        plan = { steps: [], source: planner, sourceLabel: `${planner} · sin plan`, noPlan: why, output: out || JSON.stringify(res, null, 2).slice(0, 20000), stats: PV.sim.parseStats(out), when: Date.now() };
      } else {
        const { steps } = PV.sim.parsePlanText(names.join('\n'), task);
        plan = { steps, source: planner, sourceLabel: planner, output: out, stats: PV.sim.parseStats(out), when: Date.now() };
      }
      if (pairKey() !== pair) {
        localStorage.setItem('pv-plan:' + pair, JSON.stringify(plan));
        toast('Plan recibido para otro problema: guardado para cuando vuelvas a él', 'info');
        return;
      }
      // si no hay plan, se guarda el anterior para poder restaurarlo
      A.basePlan = !plan.noPlan ? null : A.plan && A.plan.steps.length ? A.plan : A.basePlan;
      setPlan(plan, 0);
      if (plan.noPlan) { toast(`✗ ${esc(planner)}: ${esc(plan.noPlan)}`, 'err', 6000); setTab('output'); }
      else toast(`✓ ${esc(planner)}: plan de ${plan.steps.length} pasos${plan.stats.coste ? ' · coste ' + plan.stats.coste : ''}`, 'ok');
    } catch (e) {
      toast(`No se pudo llamar al planificador: ${esc(e.message)}. Puedes pegar el plan a mano con «Pegar plan».`, 'err', 8000);
    } finally {
      A.solving = false;
      renderHeader();
      if (A.solveQueued) { A.solveQueued = false; solve(); }
    }
  }

  // ================================================================== modo manual
  function applyManual(step) {
    if (!A.task) return;
    const kx = execK();
    const cur = A.plan ? A.plan.steps : [];
    const discarding = cur.length - kx;
    if (A.plan && A.plan.source !== 'manual') {
      A.basePlan = A.plan;
    } else if (discarding > 0 && !A.basePlan && !confirm(`Se descartarán ${discarding} paso(s) posteriores de tu plan manual. ¿Seguir?`)) {
      return;
    }
    setPlan({ steps: [...cur.slice(0, kx), { name: step.name, args: step.args }], source: 'manual', sourceLabel: 'hecho a mano', when: Date.now() }, kx + 1);
    toast(`Aplicada ${esc(PV.sim.planToText([step]))} → paso ${kx + 1}`, 'ok', 2500);
  }

  function restoreBase() {
    if (!A.basePlan) return;
    const b = A.basePlan;
    A.basePlan = null;
    setPlan(b, 0);
  }

  function newManualPlan() {
    if (A.plan && A.plan.source !== 'manual' && A.plan.steps.length) A.basePlan = A.plan;
    setPlan({ steps: [], source: 'manual', sourceLabel: 'hecho a mano', when: Date.now() }, 0);
    setTab('forward');
  }

  // ================================================================== navegación
  function go(k) {
    if (!A.sim) return;
    A.k = Math.max(0, Math.min(k, maxK()));
    A.peek = null;
    renderStep();
  }

  function play() {
    if (A.timer) { stopPlay(); return; }
    if (A.k >= maxK()) A.k = 0;
    A.timer = setInterval(() => { if (A.k >= maxK()) stopPlay(); else go(A.k + 1); }, Number($('#tSpeed').value));
    renderTimeline();
  }
  function stopPlay() { clearInterval(A.timer); A.timer = null; renderTimeline(); }

  function setTab(t) {
    A.tab = t;
    localStorage.setItem('pv-tab', t);
    document.querySelectorAll('#tabs [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    renderTab();
  }

  // ================================================================== inspección
  function actionComment(act, b) {
    const text = textOf(A.sel.domain);
    if (!text || !act.loc) return '';
    const lines = text.split(/\r?\n/);
    const out = [];
    for (let i = act.loc.line - 2; i >= 0 && /^\s*;/.test(lines[i]); i--) out.unshift(lines[i].replace(/^\s*;+\s?/, '').trim());
    const s = out.join(' ').trim();
    return s ? s.replace(/\?[\w-]+/g, v => (b && b[v.toLowerCase()]) || v) : '';
  }

  function inspection(k) {
    if (!A.sim || !A.plan) return null;
    const n = A.plan.steps.length;
    if (!n) return { mode: 'init-only' };
    if (k === 0) { const st = A.sim.steps[0]; return { mode: 'next', step: st, no: 1, total: n, comment: st.act ? actionComment(st.act, st.b) : '' }; }
    const st = A.sim.steps[k - 1];
    if (!st) return null;
    return { mode: st.status === 'ok' ? 'done' : 'failed', step: st, no: k, total: n, comment: st.act ? actionComment(st.act, st.b) : '' };
  }

  function codeHighlights(k) {
    const dom = [], prob = [];
    if (!A.task) return { domain: dom, problem: prob };
    const ins = inspection(k);
    const S = stateAt(k);
    if (ins && ins.step && ins.step.act) {
      const st = ins.step;
      dom.push({ loc: st.act.loc, lineCls: 'l-act' });
      dom.push({ loc: st.act.nameLoc, cls: 'h-name' });
      (st.pre || []).forEach(it => dom.push({ loc: it.loc, cls: it.ok ? 'h-ok' : 'h-bad', mark: it.ok ? '✓' : '✗' }));
      ((st.eff && st.eff.items) || []).forEach(it => { if (it.loc && it.key) dom.push({ loc: it.loc, cls: it.note ? 'h-noop' : it.sign === '+' ? 'h-add' : 'h-del', mark: it.sign === '+' ? '+' : '−' }); });
      (st.args || []).forEach(a => { const o = A.task.objects.get(a); if (o && o.file === A.sel.problem) prob.push({ loc: o.loc, cls: 'h-obj' }); });
    }
    A.task.problem.init.forEach(f => {
      const key = PV.key(f.pred, f.args);
      if (!S.has(key)) prob.push({ loc: f.loc, cls: 'h-gone', mark: '−' });
    });
    PV.sim.conditionItems(A.task.goal, S, {}, A.task).forEach(it => prob.push({ loc: it.loc, cls: it.ok ? 'h-ok' : 'h-pend', mark: it.ok ? '✓' : '○' }));
    return { domain: dom, problem: prob };
  }

  // ================================================================== pintar
  function renderAll() {
    renderHeader();
    renderCodeFiles();
    renderStep();
    renderBannerState();
  }

  function renderStep() {
    renderTimeline();
    renderPlanList();
    renderMapAndSide();
    renderTab();
    if (A.task) {
      code.setHighlights(codeHighlights(A.k));
      const ins = inspection(A.k);
      if (ins && ins.step && ins.step.act) code.reveal('domain', ins.step.act.loc);
    } else code.setHighlights({ domain: [], problem: [] });
  }

  function renderHeader() {
    const live = $('#liveBadge');
    if (A.mode === 'server') {
      live.className = 'badge ' + (A.online ? 'on' : 'off');
      live.innerHTML = A.online ? '● En vivo' : '○ Sin conexión con el servidor';
      live.title = A.online ? `Vigilando (solo lectura): ${A.dir}\nAl guardar un archivo en VS Code, la vista se actualiza sola.` : 'Vuelve a arrancar node server.js';
    } else {
      live.className = 'badge ' + (A.dirHandle ? 'on' : 'local');
      live.innerHTML = A.dirHandle ? `● Carpeta «${esc(A.dirHandle.name)}»` : 'Modo sin servidor';
      live.title = A.dirHandle ? 'Se vuelve a leer la carpeta cada segundo' : 'Carga tus .pddl con «Abrir archivos…» o arrástralos a la ventana';
    }
    $('#btnOpen').hidden = A.mode !== 'local';
    $('#btnLink').hidden = A.mode !== 'local' || !window.showDirectoryPicker;
    if ($('#btnExample')) $('#btnExample').hidden = A.mode !== 'local' || !/^https?:$/.test(location.protocol);
    const bs = $('#btnSolve');
    bs.disabled = A.solving || !A.task;
    bs.innerHTML = A.solving ? '<span class="spin"></span> Resolviendo…' : 'Resolver';
    $('#chkAuto').checked = A.autoReplan;
  }

  function renderBannerState() {
    const errs = ['domain', 'problem'].map(w => A.parseErr[w]).filter(Boolean);
    if (errs.length) {
      setBanner(errs.map(e => `⛔ <b>${esc(e.file)}</b>${e.loc ? ` · línea ${e.loc.line}` : ''}: ${esc(e.msg)}`).join('<br>') +
        (A.stale ? '<br><span class="muted">Se sigue mostrando la última versión que se pudo leer.</span>' : ''), 'err');
    } else if (!A.files.size) {
      setBanner(A.mode === 'local'
        ? 'Pulsa <b>Abrir archivos…</b> o arrastra aquí tu dominio y tu problema (.pddl), o pulsa <b>Ejemplo</b> para ver el dominio y el problema base.' +
          (window.showDirectoryPicker ? ' Con <b>Vincular carpeta…</b> se actualiza solo cada vez que guardas.' : '')
        : `No hay archivos .pddl en <code>${esc(A.dir)}</code>.`, 'info');
    } else if (!A.sel.domain || !A.sel.problem) {
      setBanner('Falta un dominio o un problema.', 'info');
    } else {
      setBanner(null);
    }
  }

  function renderTimeline() {
    const n = A.plan ? A.plan.steps.length : 0;
    const mk = maxK();
    const s = $('#tSlider');
    s.max = mk;
    s.value = A.k;
    s.disabled = !mk;
    $('#tFirst').disabled = $('#tPrev').disabled = A.k <= 0;
    $('#tNext').disabled = $('#tLast').disabled = A.k >= mk;
    $('#tPlay').disabled = !mk;
    $('#tPlay').textContent = A.timer ? '⏸' : '▶';
    let lbl = A.sim ? `Paso <b>${A.k}</b> / ${n}` : '—';
    if (A.sim && A.k === 0) lbl += ' · estado inicial';
    if (A.sim && A.sim.failedAt >= 0 && A.k === A.sim.failedAt + 1) lbl += ' · <span class="del">falla aquí</span>';
    $('#tLabel').innerHTML = lbl;
    let sum = '';
    if (A.plan && A.sim) {
      const st = A.plan.stats || {};
      sum = `<b>${esc(A.plan.sourceLabel || A.plan.source)}</b> · ${n} paso(s)${st.coste ? ' · coste ' + esc(st.coste) : ''}${st.expandidos ? ' · ' + esc(st.expandidos) + ' expandidos' : ''} · `;
      if (A.plan.noPlan) sum += `<span class="del">✗ ${esc(A.plan.noPlan)}</span>`;
      else if (A.sim.failedAt >= 0) sum += `<span class="del">✗ falla en el paso ${A.sim.failedAt + 1}</span>`;
      else if (A.sim.goalOk) sum += `<span class="add">✓ válido: cumple las metas${A.sim.goalAt < n ? ` (ya en el paso ${A.sim.goalAt})` : ''}</span>`;
      else sum += `<span class="warn">⚠ se ejecuta pero no cumple todas las metas</span>`;
    } else if (A.task) {
      sum = '<span class="muted">Sin plan: pulsa Resolver, pega un plan o constrúyelo en «Hacia delante».</span>';
    }
    $('#planSummary').innerHTML = sum;
  }

  function renderPlanList() {
    const el = $('#planList');
    if (!A.task) { el.innerHTML = '<div class="empty">Sin tarea.</div>'; return; }
    const steps = A.sim.steps;
    let h = `<div class="pl-h">Plan${A.plan ? ` <span class="muted">· ${esc(A.plan.sourceLabel || A.plan.source)}</span>` : ''}</div>`;
    h += `<div class="pl-item ${A.k === 0 ? 'on' : ''}" data-k="0"><span class="n">0</span><span class="t">Estado inicial</span></div>`;
    steps.forEach((s, i) => {
      const cls = s.status === 'ok' ? '' : s.status === 'error' ? 'err' : 'skip';
      const icon = s.status === 'error' ? '<span class="del">✗</span>' : s.status === 'skipped' ? '<span class="muted">·</span>' : '';
      h += `<div class="pl-item ${cls} ${A.k === i + 1 ? 'on' : ''}" data-k="${i + 1}" title="${esc(s.error || PV.sim.planToText([s]))}"><span class="n">${i + 1}</span><span class="t"><b>${esc(s.name)}</b> <span class="args">${esc(s.args.join(' '))}</span></span>${icon}</div>`;
      if (A.sim.goalOk && A.sim.goalAt === i + 1) h += '<div class="pl-goal">🎯 metas cumplidas</div>';
    });
    if (A.sim.goalOk && A.sim.goalAt === 0) h += '<div class="pl-goal">🎯 las metas ya se cumplen en el inicio</div>';
    h += '<div class="pl-actions">';
    if (A.basePlan) h += `<button class="mini" data-act="restore" title="Volver al plan anterior a tus cambios manuales">↺ Restaurar plan de ${esc(A.basePlan.sourceLabel || A.basePlan.source)}</button>`;
    h += '<button class="mini" data-act="manual" title="Empezar un plan vacío y construirlo a mano en «Hacia delante»">✋ Plan manual desde cero</button>';
    if (A.plan && A.plan.steps.length) h += '<button class="mini" data-act="copyplan">Copiar plan</button>';
    h += '</div>';
    el.innerHTML = h;
    const on = el.querySelector('.pl-item.on');
    if (on) on.scrollIntoView({ block: 'nearest' });
  }

  function renderMapAndSide() {
    if (!A.task) {
      $('#agents').innerHTML = '<div class="empty">—</div>';
      $('#goals').innerHTML = '';
      return;
    }
    const S = stateAt(A.k);
    const ins = inspection(A.k);
    let mapInsp = null, prevS = null;
    if (A.k > 0 && ins && ins.step) {
      mapInsp = { act: ins.step.act, args: ins.step.args, status: ins.step.status };
      if (ins.step.status === 'ok') prevS = A.sim.states[A.k - 1];
    }
    map.render({ task: A.task, S, prevS, insp: mapInsp });
    $('#agents').innerHTML = PV.panels.agents(A.task, S, prevS);
    $('#goals').innerHTML = PV.panels.goals(A.task, A.plan && A.plan.steps.length ? A.sim : null, S);
  }

  function diagList() {
    const out = [];
    const which = f => (f === A.sel.domain ? 'domain' : f === A.sel.problem ? 'problem' : null);
    ['domain', 'problem'].forEach(w => { const e = A.parseErr[w]; if (e) out.push({ severity: 'error', file: e.file, loc: e.loc, which: w, msg: 'Error de sintaxis: ' + e.msg }); });
    if (A.task) {
      A.task.diags.forEach(d => out.push(Object.assign({ which: which(d.file) }, d)));
      if (A.plan && A.sim) {
        if (A.plan.noPlan) out.push({ severity: 'error', msg: `El planificador no devolvió plan: ${A.plan.noPlan}.` });
        else if (A.sim.failedAt >= 0) {
          const s = A.sim.steps[A.sim.failedAt];
          out.push({ severity: 'error', msg: `El plan falla en el paso ${A.sim.failedAt + 1} ${PV.sim.planToText([s])}: ${s.error}`, file: A.plan.fromFile || null });
        } else if (!A.sim.goalOk) out.push({ severity: 'warning', msg: 'El plan se ejecuta entero, pero al final no se cumplen todas las metas.' });
        else if (A.plan.steps.length) out.push({ severity: 'ok', msg: `El plan es válido: ${A.plan.steps.length} paso(s) y cumple todas las metas${A.sim.goalAt < A.plan.steps.length ? ` (ya en el paso ${A.sim.goalAt}; sobran acciones)` : ''}.` });
      }
    }
    return out;
  }

  function renderTab() {
    const body = $('#tabBody');
    const dl = diagList();
    const nBad = dl.filter(d => d.severity === 'error' || d.severity === 'warning').length;
    const dc = $('#diagCount');
    dc.textContent = nBad || '';
    dc.className = 'count ' + (dl.some(d => d.severity === 'error') ? 'bad' : nBad ? 'warn' : '');
    if (A.tab === 'diag') { body.innerHTML = PV.panels.diagnostics(dl); return; }
    if (A.tab === 'output') { body.innerHTML = PV.panels.output(A.plan); return; }
    if (!A.task) { body.innerHTML = '<div class="empty">Carga un dominio y un problema válidos.</div>'; return; }
    const S = stateAt(A.k);
    const ins = inspection(A.k);
    const prevS = A.k > 0 && ins && ins.step && ins.step.status === 'ok' ? A.sim.states[A.k - 1] : null;

    if (A.tab === 'action') { body.innerHTML = PV.panels.action(A.task, ins); return; }

    if (A.tab === 'state') {
      if (!body.querySelector('#stList')) {
        body.innerHTML = `<div class="st-tools"><input id="stFilter" type="search" placeholder="Filtrar hechos (p. ej. rover0, waypoint2, battery)…"><label class="chk"><input type="checkbox" id="stStatic"> mostrar estáticos</label></div><div id="stList"></div>`;
        $('#stFilter').addEventListener('input', e => { A.stateFilter = e.target.value; $('#stList').innerHTML = PV.panels.stateList(A.task, stateAt(A.k), currentPrev(), A.stateFilter, A.staticOpen); });
        $('#stStatic').addEventListener('change', e => { A.staticOpen = e.target.checked; renderTab(); });
      }
      if ($('#stFilter').value !== A.stateFilter) $('#stFilter').value = A.stateFilter;
      $('#stStatic').checked = A.staticOpen;
      $('#stList').innerHTML = PV.panels.stateList(A.task, S, prevS, A.stateFilter, A.staticOpen);
      return;
    }

    if (A.tab === 'forward') {
      const kx = execK();
      const Sx = A.sim.states[kx];
      const apps = PV.sim.applicable(A.task, Sx);
      A.lastApps = apps;
      let peekInfo = null;
      if (A.peek && A.peek.kx === kx && apps[A.peek.ai] && apps[A.peek.ai].groundings[A.peek.gi]) {
        const g = apps[A.peek.ai].groundings[A.peek.gi];
        peekInfo = PV.sim.inspect(A.task, Sx, apps[A.peek.ai].act, g.b);
      }
      if (A.explorer && A.explorer.action && A.explorer.result && (A.explorer.kx !== kx || A.explorer.version !== A.taskVersion)) runExplorer(false);
      const next = A.plan && A.plan.steps[kx] ? PV.sim.planToText([A.plan.steps[kx]]) : null;
      const blocked = A.k !== kx ? `Estás viendo el paso que falla: estas son las acciones aplicables en el estado anterior (paso ${kx}).` : '';
      const scroll = body.scrollTop;
      body.innerHTML = PV.panels.forward(A.task, Sx, apps, { k: kx, canApply: true, peek: A.peek && A.peek.kx === kx ? A.peek : null, peekInfo, explorer: A.explorer, nextText: next, blocked });
      body.scrollTop = scroll;
      return;
    }

    if (A.tab === 'backward') {
      if (!A.bk.stack || A.bk.version !== A.taskVersion) {
        const goals = PV.sim.conditionItems(A.task.goal, A.task.init, {}, A.task).filter(i => i.op === 'atom').map(i => i.key);
        A.bk = { stack: [{ goals, via: null }], version: A.taskVersion, expanded: new Set() };
      }
      const level = A.bk.stack[A.bk.stack.length - 1];
      if (!level.groups) level.groups = PV.sim.relevant(A.task, level.goals);
      body.innerHTML = PV.panels.backward(A.task, A.bk.stack, level.groups, { expanded: A.bk.expanded });
    }
  }

  function currentPrev() {
    const ins = inspection(A.k);
    return A.k > 0 && ins && ins.step && ins.step.status === 'ok' ? A.sim.states[A.k - 1] : null;
  }

  function renderCodeFiles() {
    const f = which => {
      const n = A.sel[which];
      if (!n || textOf(n) === undefined || textOf(n) === null) return null;
      return { name: n, text: textOf(n), draft: A.drafts.has(n) };
    };
    code.setFiles({ domain: f('domain'), problem: f('problem') });
    code.setErrors({ domain: A.parseErr.domain && A.parseErr.domain.loc, problem: A.parseErr.problem && A.parseErr.problem.loc });
  }

  function runExplorer(render = true) {
    const ex = A.explorer;
    if (!ex || !ex.action || !A.task) return;
    const act = A.task.actionsByName.get(ex.action);
    if (!act) { A.explorer = null; return; }
    const kx = execK();
    ex.kx = kx;
    ex.version = A.taskVersion;
    const fixed = {};
    Object.entries(ex.fixed || {}).forEach(([k, v]) => { if (v) fixed[k] = v; });
    ex.result = PV.sim.explain(A.task, A.sim.states[kx], act, fixed);
    if (render) renderTab();
  }

  // ================================================================== eventos
  function locFromAttr(s) {
    const [which, line, col, endLine, endCol] = s.split(':');
    return { which, loc: { line: +line, col: +col, endLine: +endLine, endCol: +endCol } };
  }

  function copy(text, what) {
    navigator.clipboard.writeText(text).then(() => toast(`${what} copiado al portapapeles`, 'ok', 2000), () => toast('No se pudo copiar', 'err'));
  }

  function bindUI() {
    $('#selProblem').addEventListener('change', e => {
      A.sel.problem = e.target.value;
      A.sel.domain = domainFor(A.sel.problem);
      localStorage.setItem('pv-sel', JSON.stringify(A.sel));
      fillSelects();
      rebuild();
    });
    $('#selDomain').addEventListener('change', e => { A.sel.domain = e.target.value; localStorage.setItem('pv-sel', JSON.stringify(A.sel)); rebuild(); });
    $('#btnSolve').addEventListener('click', solve);
    $('#chkAuto').addEventListener('change', e => { A.autoReplan = e.target.checked; localStorage.setItem('pv-auto', A.autoReplan ? '1' : '0'); });
    $('#selPlanFile').addEventListener('change', e => { if (e.target.value) loadPlanFile(e.target.value); e.target.value = ''; });
    $('#btnPaste').addEventListener('click', () => openModal('paste'));
    $('#btnHelp').addEventListener('click', () => openModal('help'));
    $('#btnOpen').addEventListener('click', () => $('#fileInput').click());
    $('#fileInput').addEventListener('change', e => { addLocalFiles([...e.target.files]); e.target.value = ''; });
    $('#btnLink').addEventListener('click', linkFolder);
    if ($('#btnExample')) $('#btnExample').addEventListener('click', () => loadExample(false));

    $('#tFirst').addEventListener('click', () => go(0));
    $('#tPrev').addEventListener('click', () => go(A.k - 1));
    $('#tNext').addEventListener('click', () => go(A.k + 1));
    $('#tLast').addEventListener('click', () => go(maxK()));
    $('#tPlay').addEventListener('click', play);
    $('#tSlider').addEventListener('input', e => go(+e.target.value));
    $('#tSpeed').addEventListener('change', () => { if (A.timer) { stopPlay(); play(); } });

    document.querySelectorAll('#tabs [data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
    setTab(A.tab);

    document.addEventListener('keydown', e => {
      if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!$('#modal').hidden) { if (e.key === 'Escape') closeModal(); return; }
      if (e.key === 'ArrowRight') { go(A.k + 1); e.preventDefault(); }
      else if (e.key === 'ArrowLeft') { go(A.k - 1); e.preventDefault(); }
      else if (e.key === 'Home') { go(0); e.preventDefault(); }
      else if (e.key === 'End') { go(maxK()); e.preventDefault(); }
      else if (e.key === ' ') { play(); e.preventDefault(); }
    });

    document.addEventListener('click', e => {
      const t = e.target;
      let el;
      if ((el = t.closest('[data-k]'))) { go(+el.dataset.k); return; }
      if ((el = t.closest('[data-apply]'))) {
        const [ai, gi] = el.dataset.apply.split(':').map(Number);
        const a = A.lastApps && A.lastApps[ai];
        if (a && a.groundings[gi]) applyManual({ name: a.act.name, args: a.groundings[gi].args });
        return;
      }
      if ((el = t.closest('[data-peek]'))) {
        const [ai, gi] = el.dataset.peek.split(':').map(Number);
        A.peek = A.peek && A.peek.ai === ai && A.peek.gi === gi ? null : { ai, gi, kx: execK() };
        renderTab();
        return;
      }
      if ((el = t.closest('[data-why]'))) {
        A.explorer = { action: el.dataset.why, fixed: {}, result: null };
        runExplorer(false);
        if (A.tab !== 'forward') setTab('forward'); else renderTab();
        const ex = $('#explorer');
        if (ex) ex.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if ((el = t.closest('[data-ex-run]'))) { runExplorer(); return; }
      if ((el = t.closest('[data-ex-apply]'))) {
        const row = A.explorer && A.explorer.result && A.explorer.result.best[+el.dataset.exApply];
        if (row) applyManual({ name: A.explorer.action, args: row.args });
        return;
      }
      if ((el = t.closest('[data-regress]'))) {
        const [gi, oi, ii] = el.dataset.regress.split(':').map(Number);
        const level = A.bk.stack[A.bk.stack.length - 1];
        const gr = level.groups[gi].options[oi].groundings[ii];
        A.bk.stack.push({ goals: gr.regressed, via: gr.text });
        A.bk.expanded = new Set();
        renderTab();
        $('#tabBody').scrollTop = 0;
        return;
      }
      if ((el = t.closest('[data-bk-level]'))) { A.bk.stack = A.bk.stack.slice(0, +el.dataset.bkLevel + 1); A.bk.expanded = new Set(); renderTab(); return; }
      if ((el = t.closest('[data-bk-more]'))) { A.bk.expanded.add(el.dataset.bkMore); renderTab(); return; }
      if ((el = t.closest('[data-loc]'))) { const { which, loc } = locFromAttr(el.dataset.loc); code.show(which, loc); return; }
      if ((el = t.closest('[data-fact-filter]'))) { A.stateFilter = el.dataset.factFilter; setTab('state'); return; }
      if ((el = t.closest('[data-fact]'))) {
        const k = el.dataset.fact;
        if (A.task && A.task.initLoc.has(k)) code.show('problem', A.task.initLoc.get(k));
        else { A.stateFilter = k.split(' ')[0]; setTab('state'); }
        return;
      }
      if ((el = t.closest('[data-copy-plan]')) || ((el = t.closest('[data-act=copyplan]')))) { if (A.plan) copy(PV.sim.planToText(A.plan.steps), 'Plan'); return; }
      if ((el = t.closest('[data-act=restore]'))) { restoreBase(); return; }
      if ((el = t.closest('[data-act=manual]'))) { newManualPlan(); return; }
    });

    document.addEventListener('change', e => {
      const t = e.target;
      if (t.matches('[data-ex-action]')) { A.explorer = t.value ? { action: t.value, fixed: {}, result: null } : null; if (A.explorer) runExplorer(false); renderTab(); }
      else if (t.matches('[data-ex-param]')) { A.explorer.fixed = A.explorer.fixed || {}; A.explorer.fixed[t.dataset.exParam] = t.value; runExplorer(); }
    });

    // arrastrar archivos (modo sin servidor)
    let dragN = 0;
    window.addEventListener('dragenter', e => { if (A.mode !== 'local' || !e.dataTransfer.types.includes('Files')) return; dragN++; $('#dropZone').hidden = false; });
    window.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('#dropZone').hidden = true; } });
    window.addEventListener('dragover', e => { if (A.mode === 'local') e.preventDefault(); });
    window.addEventListener('drop', e => {
      if (A.mode !== 'local') return;
      e.preventDefault();
      dragN = 0;
      $('#dropZone').hidden = true;
      addLocalFiles([...e.dataTransfer.files]);
    });

    // redimensionar la parte de abajo
    const saved = localStorage.getItem('pv-bottom-h');
    if (saved) document.body.style.setProperty('--bottom-h', saved);
    $('#resizer').addEventListener('pointerdown', e => {
      const rz = $('#resizer');
      rz.setPointerCapture(e.pointerId);
      const move = ev => {
        const h = Math.max(140, Math.min(window.innerHeight - 220, window.innerHeight - ev.clientY));
        document.body.style.setProperty('--bottom-h', h + 'px');
      };
      const up = () => {
        rz.removeEventListener('pointermove', move);
        rz.removeEventListener('pointerup', up);
        localStorage.setItem('pv-bottom-h', getComputedStyle(document.body).getPropertyValue('--bottom-h').trim());
      };
      rz.addEventListener('pointermove', move);
      rz.addEventListener('pointerup', up);
    });

    $('#modal').addEventListener('click', e => {
      if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal();
      if (e.target.closest('[data-paste-ok]')) {
        const text = $('#pasteText').value;
        if (!A.task) { toast('Carga antes un dominio y un problema válidos', 'err'); return; }
        const { steps, ignored } = stepsFromText(text);
        if (!steps.length) { toast('No encontré ninguna acción en el texto', 'err'); return; }
        A.basePlan = null;
        setPlan({ steps, source: 'pegado', sourceLabel: 'plan pegado', when: Date.now() }, 0);
        closeModal();
        toast(`Plan pegado: ${steps.length} paso(s)${ignored.length ? ` · ${ignored.length} línea(s) que no son acciones se ignoraron` : ''}`, 'ok', 4500);
      }
    });
  }

  function openModal(kind) {
    const m = $('#modal');
    m.hidden = false;
    m.querySelectorAll('[data-modal]').forEach(x => { x.hidden = x.dataset.modal !== kind; });
    if (kind === 'paste') {
      $('#pasteText').value = A.plan && A.plan.steps.length ? PV.sim.planToText(A.plan.steps) : '';
      setTimeout(() => $('#pasteText').focus(), 30);
    }
  }
  function closeModal() { $('#modal').hidden = true; }

  // ================================================================== arranque
  async function start() {
    map = new PV.MapView($('#map'), { onSelect: name => { A.stateFilter = name; setTab('state'); } });
    code = new PV.SourceView($('#code'), {
      onEdit: (which, text) => {
        const name = A.sel[which];
        if (!name) return;
        if (text === (A.files.get(name) || {}).text) A.drafts.delete(name); else A.drafts.set(name, text);
        fillSelects();
        rebuild();
      },
      onDiscard: which => { A.drafts.delete(A.sel[which]); fillSelects(); rebuild(); toast('Borrador descartado: se vuelve a usar el archivo', 'info'); },
      onCopy: which => copy(textOf(A.sel[which]) || '', 'Texto'),
    });
    bindUI();

    if (/^https?:$/.test(location.protocol)) {
      try {
        await loadServerFiles();
        A.mode = 'server';
        connectEvents();
      } catch (e) { A.mode = 'local'; }
    } else {
      A.mode = 'local';
    }
    if (A.mode === 'local') restoreLocalFiles();
    // en la web publicada, la primera visita arranca con el ejemplo para no tener que subir nada
    if (A.mode === 'local' && !A.files.size && /^https?:$/.test(location.protocol)) await loadExample(true);
    ensureSelection();
    fillSelects();
    rebuild();
  }

  window.addEventListener('DOMContentLoaded', start);
})(window.PV = window.PV || {});
