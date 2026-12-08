// Amigo Secreto — servidor HTTP + API, Node 24, zero dependências (node:sqlite).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'dados', 'amigo.db');
const PUBLIC = path.join(__dirname, '..', 'public');
const MAX_PART = 100;
const MAX_NOME = 40;
const EXPIRA_DIAS = 90;
const LIMITE_MULT = Number(process.env.LIMITE_MULT || 1); // só para testes

// ---------- banco ----------
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS salas (
    codigo     TEXT PRIMARY KEY,
    nome       TEXT NOT NULL,
    admin_hash TEXT NOT NULL,
    criada     INTEGER NOT NULL,
    sorteada   INTEGER
  );
  CREATE TABLE IF NOT EXISTS participantes (
    id         INTEGER PRIMARY KEY,
    sala       TEXT NOT NULL REFERENCES salas(codigo) ON DELETE CASCADE,
    nome       TEXT NOT NULL,
    nome_k     TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    tirou_id   INTEGER,
    criado     INTEGER NOT NULL,
    UNIQUE (sala, nome_k)
  );
  CREATE INDEX IF NOT EXISTS idx_part_sala ON participantes(sala);
  -- uma pessoa pode ter vários aparelhos: cada um com seu token
  CREATE TABLE IF NOT EXISTS tokens (
    hash    TEXT PRIMARY KEY,
    part_id INTEGER NOT NULL REFERENCES participantes(id) ON DELETE CASCADE,
    criado  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tokens_part ON tokens(part_id);
`);

// ---------- migrações (bancos criados antes de 08/11 à tarde) ----------
const colunas = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
if (!colunas('participantes').includes('pin')) {
  db.exec(`
    ALTER TABLE participantes ADD COLUMN pin TEXT;
    ALTER TABLE participantes ADD COLUMN tentativas INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE participantes ADD COLUMN bloqueado_ate INTEGER NOT NULL DEFAULT 0;
  `);
}
if (!colunas('salas').includes('admin_part_id')) {
  // quem criou a sala é sempre o primeiro participante dela
  db.exec(`
    ALTER TABLE salas ADD COLUMN admin_part_id INTEGER;
    UPDATE salas SET admin_part_id = (SELECT MIN(id) FROM participantes WHERE sala = salas.codigo);
  `);
}
db.exec('INSERT OR IGNORE INTO tokens (hash, part_id, criado) SELECT token_hash, id, criado FROM participantes');
{
  const semPin = db.prepare('SELECT id FROM participantes WHERE pin IS NULL').all();
  const dar = db.prepare('UPDATE participantes SET pin = ? WHERE id = ?');
  for (const p of semPin) dar.run(novoPin(), p.id);
}
function novoPin() { return String(crypto.randomInt(10000)).padStart(4, '0'); }

const q = {
  salaPorCodigo: db.prepare('SELECT * FROM salas WHERE codigo = ?'),
  criarSala: db.prepare('INSERT INTO salas (codigo, nome, admin_hash, criada) VALUES (?, ?, ?, ?)'),
  marcarSorteada: db.prepare('UPDATE salas SET sorteada = ? WHERE codigo = ? AND sorteada IS NULL'),
  partDaSala: db.prepare('SELECT id, nome FROM participantes WHERE sala = ? ORDER BY id'),
  contarPart: db.prepare('SELECT COUNT(*) AS n FROM participantes WHERE sala = ?'),
  inserirPart: db.prepare('INSERT INTO participantes (sala, nome, nome_k, token_hash, criado, pin) VALUES (?, ?, ?, ?, ?, ?)'),
  inserirToken: db.prepare('INSERT INTO tokens (hash, part_id, criado) VALUES (?, ?, ?)'),
  partPorToken: db.prepare('SELECT p.* FROM tokens t JOIN participantes p ON p.id = t.part_id WHERE t.hash = ? AND p.sala = ?'),
  partPorNome: db.prepare('SELECT * FROM participantes WHERE sala = ? AND nome_k = ?'),
  registrarTentativa: db.prepare('UPDATE participantes SET tentativas = ?, bloqueado_ate = ? WHERE id = ?'),
  definirAdmin: db.prepare('UPDATE salas SET admin_part_id = ? WHERE codigo = ?'),
  partPorId: db.prepare('SELECT * FROM participantes WHERE id = ? AND sala = ?'),
  removerPart: db.prepare('DELETE FROM participantes WHERE id = ? AND sala = ?'),
  definirTirou: db.prepare('UPDATE participantes SET tirou_id = ? WHERE id = ?'),
  nomePorId: db.prepare('SELECT nome FROM participantes WHERE id = ?'),
  renomearSala: db.prepare('UPDATE salas SET nome = ? WHERE codigo = ?'),
  excluirSala: db.prepare('DELETE FROM salas WHERE codigo = ?'),
  renomearPart: db.prepare('UPDATE participantes SET nome = ?, nome_k = ? WHERE id = ? AND sala = ?'),
  desfazerSorteio: db.prepare('UPDATE participantes SET tirou_id = NULL WHERE sala = ?'),
  reabrirSala: db.prepare('UPDATE salas SET sorteada = NULL WHERE codigo = ?'),
  expirar: db.prepare('DELETE FROM salas WHERE criada < ?'),
};

// ---------- utilitários ----------
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O/1/I
const novoCodigo = () => Array.from({ length: 6 }, () => ALFABETO[crypto.randomInt(ALFABETO.length)]).join('');
const novoToken = () => crypto.randomBytes(24).toString('base64url');
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const agora = () => Date.now();

function limparNome(v) {
  if (typeof v !== 'string') return null;
  const n = v.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!n || n.length > MAX_NOME) return null;
  return n;
}
const chaveNome = (n) => n.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[̀-ͯ]/g, '');

// Sattolo: permutação em ciclo único → ninguém tira a si mesmo.
function sattolo(ids) {
  const p = ids.slice();
  for (let i = p.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i);
    [p[i], p[j]] = [p[j], p[i]];
  }
  return p.map((de, i) => [de, p[(i + 1) % p.length]]);
}

const sortear = (codigo) => {
  db.exec('BEGIN IMMEDIATE');
  try {
    const sala = q.salaPorCodigo.get(codigo);
    if (!sala || sala.sorteada) throw new ErroHttp(409, 'O sorteio já foi feito.');
    const parts = q.partDaSala.all(codigo);
    if (parts.length < 3) throw new ErroHttp(400, 'Precisa de pelo menos 3 pessoas.');
    for (const [de, para] of sattolo(parts.map((p) => p.id))) q.definirTirou.run(para, de);
    q.marcarSorteada.run(agora(), codigo);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
};

class ErroHttp extends Error {
  constructor(status, msg, codigo) { super(msg); this.status = status; this.codigo = codigo; }
}

// ---------- limite de requisições (por IP, janela de 1 min) ----------
const janelas = new Map();
function limitar(ip, tipo, max) {
  const k = `${tipo}:${ip}`, t = agora();
  let j = janelas.get(k);
  if (!j || t - j.ini > 60_000) { j = { ini: t, n: 0 }; janelas.set(k, j); }
  if (++j.n > max * LIMITE_MULT) throw new ErroHttp(429, 'Muitas tentativas. Espere um minuto.');
}
setInterval(() => {
  const t = agora();
  for (const [k, j] of janelas) if (t - j.ini > 60_000) janelas.delete(k);
  q.expirar.run(t - EXPIRA_DIAS * 86_400_000);
}, 60_000).unref();

// ---------- HTTP ----------
const SEG = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function json(res, status, obj) {
  res.writeHead(status, { ...SEG, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function lerCorpo(req) {
  return new Promise((ok, falha) => {
    let tam = 0; const partes = [];
    req.on('data', (c) => {
      tam += c.length;
      if (tam > 4096) { falha(new ErroHttp(413, 'Requisição grande demais.')); req.destroy(); return; }
      partes.push(c);
    });
    req.on('end', () => {
      if (!tam) return ok({});
      try { ok(JSON.parse(Buffer.concat(partes).toString('utf8'))); }
      catch { falha(new ErroHttp(400, 'JSON inválido.')); }
    });
    req.on('error', falha);
  });
}

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const estaticos = new Map();
for (const f of fs.readdirSync(PUBLIC)) {
  const ext = path.extname(f);
  if (TIPOS[ext]) estaticos.set('/' + f, { tipo: TIPOS[ext], corpo: fs.readFileSync(path.join(PUBLIC, f)) });
}

function servirEstatico(res, p) {
  const f = estaticos.get(p === '/' || /^\/s\/[A-Za-z0-9]{6}\/?$/.test(p) ? '/index.html' : p);
  if (!f) { res.writeHead(404, { ...SEG, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Não encontrado'); }
  res.writeHead(200, { ...SEG, 'Content-Type': f.tipo, 'Cache-Control': f.tipo.startsWith('text/html') ? 'no-cache' : f.tipo === 'font/woff2' ? 'public, max-age=31536000, immutable' : 'public, max-age=300' });
  res.end(f.corpo);
}

function exigirSala(codigo) {
  const sala = q.salaPorCodigo.get(String(codigo).toUpperCase());
  if (!sala) throw new ErroHttp(404, 'Sala não encontrada.');
  return sala;
}
// Organizador = o participante que criou a sala (em qualquer aparelho dele).
// X-Admin continua aceito para aparelhos que guardaram o token antigo.
function ehAdmin(req, sala) {
  const t = req.headers['x-admin'];
  if (t && crypto.timingSafeEqual(Buffer.from(hash(t)), Buffer.from(sala.admin_hash))) return true;
  const eu = participanteDoToken(req, sala);
  return !!eu && eu.id === sala.admin_part_id;
}
function exigirAdmin(req, sala) {
  if (!ehAdmin(req, sala)) throw new ErroHttp(403, 'Só quem criou a sala pode fazer isso.');
}
function participanteDoToken(req, sala) {
  const t = req.headers['x-token'];
  return (t && q.partPorToken.get(hash(t), sala.codigo)) || null;
}
const ERRO_NOME = `Digite um nome (até ${MAX_NOME} letras).`;
const ERRO_DUP = 'Já tem alguém com esse nome na sala. Use sobrenome ou apelido.';
const ehDup = (e) => String(e.message).includes('UNIQUE');
const semConteudo = (res) => { res.writeHead(204, SEG); res.end(); };

function entrar(codigo, nome) {
  const t = novoToken();
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = q.inserirPart.run(codigo, nome, chaveNome(nome), hash(t), agora(), novoPin());
    const id = Number(r.lastInsertRowid);
    q.inserirToken.run(hash(t), id, agora());
    db.exec('COMMIT');
    return { token: t, id };
  } catch (e) {
    db.exec('ROLLBACK');
    if (ehDup(e)) throw new ErroHttp(409, `Já tem alguém chamado ${nome} nesta sala.`, 'nome_existe');
    throw e;
  }
}

async function api(req, res, p, ip) {
  const m = req.method;
  let r;

  // POST /api/salas — cria sala (quem cria já entra como participante)
  if (m === 'POST' && p === '/api/salas') {
    limitar(ip, 'criar', 10);
    const b = await lerCorpo(req);
    const nomeSala = limparNome(b.sala) || 'Amigo Secreto';
    const nome = limparNome(b.nome);
    if (!nome) throw new ErroHttp(400, `Digite seu nome (até ${MAX_NOME} letras).`);
    let codigo;
    do codigo = novoCodigo(); while (q.salaPorCodigo.get(codigo));
    const admin = novoToken();
    q.criarSala.run(codigo, nomeSala, hash(admin), agora());
    const { token, id } = entrar(codigo, nome);
    q.definirAdmin.run(id, codigo);
    return json(res, 201, { codigo, token, id });
  }

  if ((r = p.match(/^\/api\/salas\/([A-Za-z0-9]{6})(\/.*)?$/))) {
    const sala = exigirSala(r[1]);
    const resto = r[2] || '';

    // GET /api/salas/:c — estado público (nome, lista de nomes, se já sorteou)
    if (m === 'GET' && resto === '') {
      limitar(ip, 'ler', 300);
      return json(res, 200, {
        codigo: sala.codigo, nome: sala.nome, sorteada: !!sala.sorteada, organizador: sala.admin_part_id,
        participantes: q.partDaSala.all(sala.codigo).map((x) => ({ id: x.id, nome: x.nome })),
      });
    }

    // POST /api/salas/:c/entrar
    if (m === 'POST' && resto === '/entrar') {
      limitar(ip, 'entrar', 20);
      if (sala.sorteada) throw new ErroHttp(409, 'O sorteio já foi feito. Não dá mais para entrar.');
      const nome = limparNome((await lerCorpo(req)).nome);
      if (!nome) throw new ErroHttp(400, `Digite seu nome (até ${MAX_NOME} letras).`);
      if (q.contarPart.get(sala.codigo).n >= MAX_PART) throw new ErroHttp(409, 'A sala está cheia.');
      return json(res, 201, entrar(sala.codigo, nome));
    }

    // GET /api/salas/:c/eu — quem sou eu e quem tirei (só para o dono do token)
    if (m === 'GET' && resto === '/eu') {
      limitar(ip, 'ler', 300);
      const eu = participanteDoToken(req, sala);
      if (!eu) throw new ErroHttp(401, 'Você não está nesta sala.');
      return json(res, 200, {
        id: eu.id, nome: eu.nome, pin: eu.pin, admin: eu.id === sala.admin_part_id,
        tirou: eu.tirou_id ? q.nomePorId.get(eu.tirou_id).nome : null,
      });
    }

    // POST /api/salas/:c/reentrar — mesma pessoa em outro aparelho: nome + código de 4 números
    if (m === 'POST' && resto === '/reentrar') {
      limitar(ip, 'reentrar', 20);
      const b = await lerCorpo(req);
      const nome = limparNome(b.nome);
      const p = nome && q.partPorNome.get(sala.codigo, chaveNome(nome));
      if (!p) throw new ErroHttp(404, 'Não achei ninguém com esse nome nesta sala.');
      const t0 = agora();
      if (p.bloqueado_ate > t0) throw new ErroHttp(429, `Muitas tentativas erradas. Tente de novo em ${Math.ceil((p.bloqueado_ate - t0) / 60_000)} min.`);
      if (String(b.pin ?? '').replace(/\D/g, '') !== p.pin) {
        const n = p.tentativas + 1;
        if (n >= 5) { q.registrarTentativa.run(0, t0 + 15 * 60_000, p.id); throw new ErroHttp(429, 'Código errado 5 vezes. Bloqueado por 15 minutos.'); }
        q.registrarTentativa.run(n, 0, p.id);
        throw new ErroHttp(403, `Código errado. Restam ${5 - n} ${5 - n === 1 ? 'tentativa' : 'tentativas'}.`);
      }
      q.registrarTentativa.run(0, 0, p.id);
      const t = novoToken();
      q.inserirToken.run(hash(t), p.id, t0);
      return json(res, 200, { token: t, id: p.id });
    }

    // DELETE /api/salas/:c/eu — participante sai da sala (antes do sorteio)
    if (m === 'DELETE' && resto === '/eu') {
      const eu = participanteDoToken(req, sala);
      if (!eu) throw new ErroHttp(401, 'Você não está nesta sala.');
      if (eu.id === sala.admin_part_id) throw new ErroHttp(409, 'Quem criou a sala não sai: exclua a sala em "Organizar sala".');
      if (sala.sorteada) throw new ErroHttp(409, 'O sorteio já foi feito. Peça para quem criou a sala refazer.');
      q.removerPart.run(eu.id, sala.codigo);
      return semConteudo(res);
    }

    // PATCH /api/salas/:c/participantes/:id — corrige um nome (organizador ou a própria pessoa)
    if (m === 'PATCH' && (r = resto.match(/^\/participantes\/(\d+)$/))) {
      limitar(ip, 'editar', 60);
      const id = Number(r[1]);
      const eu = participanteDoToken(req, sala);
      if (!ehAdmin(req, sala) && !(eu && eu.id === id)) throw new ErroHttp(403, 'Você só pode mudar o seu próprio nome.');
      if (!q.partPorId.get(id, sala.codigo)) throw new ErroHttp(404, 'Essa pessoa não está mais na sala.');
      const nome = limparNome((await lerCorpo(req)).nome);
      if (!nome) throw new ErroHttp(400, ERRO_NOME);
      try { q.renomearPart.run(nome, chaveNome(nome), id, sala.codigo); }
      catch (e) { if (ehDup(e)) throw new ErroHttp(409, ERRO_DUP); throw e; }
      return json(res, 200, { id, nome });
    }

    // DELETE /api/salas/:c/participantes/:id — organizador remove alguém (antes do sorteio)
    if (m === 'DELETE' && (r = resto.match(/^\/participantes\/(\d+)$/))) {
      exigirAdmin(req, sala);
      if (sala.sorteada) throw new ErroHttp(409, 'O sorteio já foi feito. Refaça o sorteio antes de remover alguém.');
      if (Number(r[1]) === sala.admin_part_id) throw new ErroHttp(409, 'Não dá para remover quem criou a sala.');
      q.removerPart.run(Number(r[1]), sala.codigo);
      return semConteudo(res);
    }

    // POST /api/salas/:c/sortear
    if (m === 'POST' && resto === '/sortear') {
      exigirAdmin(req, sala);
      sortear(sala.codigo);
      return json(res, 200, { ok: true });
    }

    // POST /api/salas/:c/reabrir — desfaz o sorteio; a sala volta a aceitar gente
    if (m === 'POST' && resto === '/reabrir') {
      exigirAdmin(req, sala);
      db.exec('BEGIN IMMEDIATE');
      try { q.desfazerSorteio.run(sala.codigo); q.reabrirSala.run(sala.codigo); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; }
      return json(res, 200, { ok: true });
    }

    // PATCH /api/salas/:c — renomeia a sala
    if (m === 'PATCH' && resto === '') {
      exigirAdmin(req, sala);
      const nome = limparNome((await lerCorpo(req)).nome);
      if (!nome) throw new ErroHttp(400, ERRO_NOME);
      q.renomearSala.run(nome, sala.codigo);
      return json(res, 200, { nome });
    }

    // DELETE /api/salas/:c — exclui a sala e tudo dela
    if (m === 'DELETE' && resto === '') {
      exigirAdmin(req, sala);
      q.excluirSala.run(sala.codigo);
      return semConteudo(res);
    }
  }
  throw new ErroHttp(404, 'Rota não encontrada.');
}

const servidor = http.createServer(async (req, res) => {
  const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
  let p;
  try { p = decodeURI(new URL(req.url, 'http://x').pathname); } catch { p = '/'; }
  try {
    if (p.startsWith('/api/')) return await api(req, res, p, ip);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new ErroHttp(405, 'Método não permitido.');
    if (p === '/saude') return json(res, 200, { ok: true });
    return servirEstatico(res, p);
  } catch (e) {
    if (!(e instanceof ErroHttp)) console.error(new Date().toISOString(), req.method, p, e);
    if (!res.headersSent) json(res, e.status || 500, e instanceof ErroHttp ? { erro: e.message, ...(e.codigo ? { codigo: e.codigo } : {}) } : { erro: 'Erro interno.' });
  }
});

servidor.listen(PORT, HOST, () => console.log(`amigo-secreto em http://${HOST}:${PORT} (db ${DB_PATH})`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { servidor.close(); db.close(); process.exit(0); });
