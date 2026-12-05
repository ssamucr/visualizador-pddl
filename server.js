#!/usr/bin/env node
// Servidor local del Visualizador PDDL. No necesita dependencias: solo Node.
//
// Uso:  node server.js [carpeta_con_pddl] [puerto] [--open]
//   carpeta_con_pddl  por defecto ../Desarrollo (solo se LEE, nunca se escribe)
//   puerto            por defecto 8765
//   --open            abre el navegador al arrancar
//
// Qué hace:
//   - Sirve la página (carpeta public/).
//   - Lista y entrega los .pddl / .plan de la carpeta vigilada (solo lectura).
//   - Avisa al navegador (Server-Sent Events) cuando guardas un archivo.
//   - Hace de intermediario con solver.planning.domains para pedir el plan.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const args = process.argv.slice(2);
const flags = new Set(args.filter(a => a.startsWith('--')));
const positional = args.filter(a => !a.startsWith('--'));

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const PDDL_DIR = path.resolve(positional[0] || path.join(ROOT, '..', 'Desarrollo'));
const PORT = Number(positional[1] || process.env.PORT || 8765);
const SOLVER = 'https://solver.planning.domains:5001';
const FILE_EXT = new Set(['.pddl', '.plan', '.sol', '.txt']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ---------------------------------------------------------------- archivos PDDL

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

function isAllowedName(name) {
  return typeof name === 'string' && name === path.basename(name) && FILE_EXT.has(path.extname(name).toLowerCase());
}

function listFiles() {
  if (!fs.existsSync(PDDL_DIR)) return [];
  return fs.readdirSync(PDDL_DIR)
    .filter(isAllowedName)
    .map(name => {
      const full = path.join(PDDL_DIR, name);
      const st = fs.statSync(full);
      if (!st.isFile()) return null;
      const text = fs.readFileSync(full, 'utf8');
      return { name, mtime: st.mtimeMs, size: st.size, text, ...classify(text) };
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- avisos en vivo (SSE)

const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

const pending = new Map();
function startWatching() {
  if (!fs.existsSync(PDDL_DIR)) {
    console.warn(`  ! La carpeta ${PDDL_DIR} no existe: no hay nada que vigilar.`);
    return;
  }
  try {
    fs.watch(PDDL_DIR, (evt, filename) => {
      if (!filename || !isAllowedName(filename)) return;
      clearTimeout(pending.get(filename));
      pending.set(filename, setTimeout(() => {
        pending.delete(filename);
        const exists = fs.existsSync(path.join(PDDL_DIR, filename));
        broadcast('change', { name: filename, exists, at: Date.now() });
        console.log(`  · cambio en ${filename}${exists ? '' : ' (borrado)'}`);
      }, 150));
    });
  } catch (e) {
    console.warn('  ! No se pudo vigilar la carpeta:', e.message);
  }
  setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000);
}

// ---------------------------------------------------------------- planificador remoto

async function solveRemote(planner, domain, problem) {
  if (!/^[a-z0-9_.-]+$/i.test(planner)) throw new Error('Nombre de planificador no válido');
  const r = await fetch(`${SOLVER}/package/${planner}/solve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ domain, problem }),
  });
  if (!r.ok) throw new Error(`El servicio respondió ${r.status} al enviar el problema`);
  const job = await r.json();
  if (!job.result) throw new Error('Respuesta inesperada del servicio: ' + JSON.stringify(job).slice(0, 300));
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    await new Promise(res => setTimeout(res, 700));
    const c = await fetch(SOLVER + job.result, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ adaptor: 'planning_editor_adaptor' }),
    });
    const cj = await c.json();
    if (cj.status === 'PENDING') continue;
    if (!cj.plans || !cj.plans.length) {
      // Sin plan: el adaptador no trae el log, así que se pide el resultado en bruto
      try {
        const raw = await (await fetch(SOLVER + job.result, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
        if (raw && raw.result) cj.raw = { stdout: raw.result.stdout || '', stderr: raw.result.stderr || '' };
      } catch (e) { /* sin log */ }
    }
    return cj;
  }
  throw new Error('El planificador tardó más de 2 minutos');
}

// ---------------------------------------------------------------- HTTP

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', ch => { data += ch; if (data.length > 5e6) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/files' && req.method === 'GET') {
      return send(res, 200, { dir: PDDL_DIR, files: listFiles() });
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ dir: PDDL_DIR })}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/packages' && req.method === 'GET') {
      const r = await fetch(`${SOLVER}/package`);
      return send(res, r.status, await r.text());
    }
    if (url.pathname === '/api/solve' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      try {
        const result = await solveRemote(body.planner || 'lama-first', body.domain || '', body.problem || '');
        return send(res, 200, result);
      } catch (e) {
        return send(res, 502, { status: 'error', error: e.message });
      }
    }

    // Archivos estáticos de public/
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const full = path.normalize(path.join(PUBLIC, rel));
    if (!full.startsWith(PUBLIC + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return send(res, 404, 'No encontrado', 'text/plain; charset=utf-8');
    }
    return send(res, 200, fs.readFileSync(full), MIME[path.extname(full).toLowerCase()] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: e.message });
  }
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  El puerto ${PORT} ya está en uso. ¿Ya tienes el visualizador abierto?`);
    console.error(`  Prueba con otro puerto:  node server.js "${PDDL_DIR}" ${PORT + 1}\n`);
  } else console.error(e);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log('\n  Visualizador PDDL');
  console.log(`  -> ${url}`);
  console.log(`  Vigilando (solo lectura): ${PDDL_DIR}`);
  console.log('  Ctrl+C para cerrar.\n');
  startWatching();
  if (flags.has('--open')) {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd);
  }
});
