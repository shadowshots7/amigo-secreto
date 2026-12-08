'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...filhos) => { const e = Object.assign(document.createElement(tag), props); e.append(...filhos); return e; };
  const VIEWS = ['v-inicio', 'v-entrar', 'v-sala', 'v-resultado', 'v-erro'];

  // ---------- identidade guardada neste aparelho ----------
  const CHAVE = 'amigo:salas';
  const lerSalas = () => { try { return JSON.parse(localStorage.getItem(CHAVE)) || {}; } catch { return {}; } };
  const gravarSalas = (s) => { try { localStorage.setItem(CHAVE, JSON.stringify(s)); } catch {} };
  const minha = (c) => lerSalas()[c] || null;
  const guardar = (c, dados) => { const s = lerSalas(); s[c] = { ...(s[c] || {}), ...dados }; gravarSalas(s); };
  const esquecer = (c) => { const s = lerSalas(); delete s[c]; gravarSalas(s); };
  // organizador: o servidor diz (adm); "admin" texto é o token antigo, de antes de 08/11
  const ehOrg = (eu) => !!eu && (eu.adm === true || typeof eu.admin === 'string');

  let codigo = null, timer = null, estado = null;

  function mostrar(id) {
    VIEWS.forEach((v) => ($(v).hidden = v !== id));
    const eu = codigo && minha(codigo);
    const naSala = id === 'v-sala' || id === 'v-resultado';
    $('outro').hidden = !(eu && eu.pin && naSala);
    $('organizar').hidden = !(ehOrg(eu) && naSala);
    if (eu && eu.pin) { $('o-pin').textContent = eu.pin; $('o-meunome').textContent = eu.nome; }
  }

  // ---------- API ----------
  async function api(metodo, url, corpo, cab = {}) {
    const r = await fetch(url, {
      method: metodo,
      headers: { ...(corpo ? { 'Content-Type': 'application/json' } : {}), ...cab },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    if (r.status === 204) return null;
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.erro || 'Falha de conexão.'); e.status = r.status; e.codigo = d.codigo; throw e; }
    return d;
  }
  const cred = () => {
    const eu = minha(codigo) || {};
    return { ...(eu.token ? { 'X-Token': eu.token } : {}), ...(typeof eu.admin === 'string' ? { 'X-Admin': eu.admin } : {}) };
  };

  async function copiar(btn, texto, rotulo) {
    try { await navigator.clipboard.writeText(texto); }
    catch {
      const i = el('input', { value: texto }); document.body.append(i); i.select();
      try { document.execCommand('copy'); } catch {} i.remove();
    }
    btn.textContent = 'Copiado ✓'; btn.classList.add('done');
    setTimeout(() => { btn.textContent = rotulo; btn.classList.remove('done'); }, 2000);
  }

  // Confirmação na própria tela (sem pop-up): troca o botão por "texto + [ação] [Voltar]".
  function confirmarNoLugar(btn, texto, rotulo, acao, { perigo = false } = {}) {
    const caixa = el('div', { className: 'confirma' });
    const err = el('div', { className: 'err' });
    const sim = el('button', { className: perigo ? 'perigo-forte grow' : 'primary grow', textContent: rotulo, type: 'button' });
    const nao = el('button', { textContent: 'Voltar', type: 'button' });
    const fechar = () => { caixa.remove(); btn.hidden = false; };
    nao.onclick = fechar;
    sim.onclick = async () => {
      sim.disabled = nao.disabled = true; err.textContent = '';
      try { await acao(); fechar(); }
      catch (e) { err.textContent = e.message; sim.disabled = nao.disabled = false; }
    };
    caixa.append(el('p', { textContent: texto }), el('div', { className: 'linha' }, sim, nao), err);
    btn.hidden = true; btn.after(caixa);
  }
  const ocupado = () => !!document.querySelector('#v-sala .confirma, #v-sala .editando, #organizar .confirma, #r-rolando:not([hidden])');

  const linkSala = (c) => `${location.origin}/s/${c}`;
  const irPara = (c) => { history.pushState(null, '', `/s/${c}`); rota(); };
  const agendar = (f, ms = 3000) => { clearTimeout(timer); timer = setTimeout(f, ms); };

  // ---------- início ----------
  function telaInicio() {
    document.title = 'Amigo Secreto';
    const salas = Object.entries(lerSalas());
    $('minhas').hidden = !salas.length;
    $('minhas-lista').replaceChildren(...salas.map(([c, s]) => {
      const a = el('a', { href: `/s/${c}`, textContent: s.sala || c });
      a.onclick = (e) => { e.preventDefault(); irPara(c); };
      return el('li', {}, a, el('span', { className: 'sub', textContent: `${s.nome || ''} · ${c}` }));
    }));
    mostrar('v-inicio');
  }

  $('f-criar').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true; $('c-err').textContent = '';
    try {
      const sala = $('c-sala').value.trim() || 'Amigo Secreto';
      const d = await api('POST', '/api/salas', { sala, nome: $('c-nome').value });
      guardar(d.codigo, { token: d.token, id: d.id, nome: $('c-nome').value.trim(), sala, adm: true });
      irPara(d.codigo);
    } catch (err) { $('c-err').textContent = err.message; }
    finally { btn.disabled = false; }
  };

  $('f-codigo').onsubmit = (e) => {
    e.preventDefault();
    const c = $('e-codigo').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(c)) { $('e-err').textContent = 'O código tem 6 letras/números.'; return; }
    $('e-err').textContent = '';
    irPara(c);
  };

  // ---------- sala ----------
  function erroSala(c, msg) {
    clearTimeout(timer);
    esquecer(c);
    $('x-titulo').textContent = 'Sala não encontrada';
    $('x-msg').textContent = msg || 'A sala foi excluída ou o código está errado. Peça o link de novo.';
    mostrar('v-erro');
  }
  function semConexao(msg) { $('x-titulo').textContent = 'Sem conexão'; $('x-msg').textContent = msg; mostrar('v-erro'); }

  async function telaSala(c, aviso) {
    codigo = c; clearTimeout(timer);
    let sala;
    try { sala = await api('GET', `/api/salas/${c}`); }
    catch (err) { return err.status === 404 ? erroSala(c) : semConexao(err.message); }
    if (codigo !== c) return;
    estado = sala;
    document.title = `${sala.nome} · Amigo Secreto`;
    const eu = minha(c);
    if (eu) {
      try {
        const me = await api('GET', `/api/salas/${c}/eu`, null, cred());
        guardar(c, { nome: me.nome, id: me.id, sala: sala.nome, adm: me.admin, pin: me.pin });
        if (me.tirou) return telaResultado(sala, me);
      } catch (err) {
        if (err.status === 404) return erroSala(c);
        if (err.status !== 401) return semConexao(err.message);
        esquecer(c);
        aviso = aviso || 'Você não está mais nesta sala. Entre de novo se quiser.';
      }
    }
    preencherOrganizar();
    if (minha(c)) return renderSala();
    telaEntrar(sala, aviso);
  }

  // Quem ainda não é reconhecido neste aparelho.
  function telaEntrar(sala, aviso) {
    $('en-codigo').textContent = `Código ${codigo}`;
    $('en-sala').textContent = sala.nome;
    const n = sala.participantes.length;
    if (sala.sorteada) {
      $('en-qtd').textContent = 'O sorteio já foi feito e a sala não aceita gente nova. Se você está nela, entre com seu nome e o código do outro aparelho.';
      modoPin('', '', false);
    } else {
      $('en-qtd').textContent = `${n} ${n === 1 ? 'pessoa já entrou' : 'pessoas já entraram'}.`;
      $('f-entrar').hidden = false; $('f-pin').hidden = true;
      $('en-err').textContent = aviso || '';
    }
    mostrar('v-entrar');
  }

  function modoPin(nome, msg, podeVoltar = true) {
    $('f-entrar').hidden = true; $('f-pin').hidden = false;
    $('pin-msg').textContent = msg; $('pin-msg').hidden = !msg;
    $('pin-nome').value = nome; $('pin').value = ''; $('pin-err').textContent = '';
    $('pin-voltar').hidden = !podeVoltar;
    (nome ? $('pin') : $('pin-nome')).focus();
  }

  $('f-entrar').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true; $('en-err').textContent = '';
    const nome = $('en-nome').value.trim();
    try {
      const d = await api('POST', `/api/salas/${codigo}/entrar`, { nome });
      guardar(codigo, { token: d.token, id: d.id, nome, sala: estado.nome });
      telaSala(codigo);
    } catch (err) {
      if (err.codigo === 'nome_existe') modoPin(nome, `Já tem alguém chamado ${nome} nesta sala. Se é você em outro aparelho, digite o seu código.`);
      else $('en-err').textContent = err.message;
    } finally { btn.disabled = false; }
  };

  $('f-pin').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true; $('pin-err').textContent = '';
    try {
      const d = await api('POST', `/api/salas/${codigo}/reentrar`, { nome: $('pin-nome').value, pin: $('pin').value });
      guardar(codigo, { token: d.token, id: d.id, nome: $('pin-nome').value.trim(), sala: estado.nome });
      telaSala(codigo);
    } catch (err) { $('pin-err').textContent = err.message; $('pin').select(); }
    finally { btn.disabled = false; }
  };
  $('pin-voltar').onclick = () => {
    $('f-pin').hidden = true; $('f-entrar').hidden = false;
    $('en-err').textContent = 'Use um nome diferente, com sobrenome ou apelido.';
    $('en-nome').focus(); $('en-nome').select();
  };

  // Linha da lista virando campo de edição.
  function editarNome(li, p) {
    li.classList.add('editando');
    const input = el('input', { value: p.nome, maxLength: 40 });
    input.setAttribute('aria-label', `Novo nome para ${p.nome}`);
    const salvar = el('button', { className: 'primary', textContent: 'Salvar' });
    const cancelar = el('button', { type: 'button', textContent: 'Cancelar' });
    const err = el('div', { className: 'err' });
    const form = el('form', { className: 'edita' }, el('div', { className: 'linha' }, input, salvar, cancelar), err);
    form.onsubmit = async (e) => {
      e.preventDefault(); salvar.disabled = true; err.textContent = '';
      try {
        const r = await api('PATCH', `/api/salas/${codigo}/participantes/${p.id}`, { nome: input.value }, cred());
        if (p.id === minha(codigo).id) guardar(codigo, { nome: r.nome });
        telaSala(codigo);
      } catch (x) { err.textContent = x.message; salvar.disabled = false; }
    };
    cancelar.onclick = () => renderSala();
    li.replaceChildren(form);
    input.focus(); input.select();
  }

  function renderSala() {
    const c = codigo, eu = minha(c), sala = estado, org = ehOrg(eu);
    if (!sala.participantes.some((p) => p.id === eu.id)) { esquecer(c); return telaSala(c, 'Você saiu ou foi removido da sala. Entre de novo se quiser.'); }
    $('s-codigo').textContent = `Código ${c}`;
    $('s-nome').textContent = sala.nome;
    $('s-eu').textContent = `Você entrou como ${eu.nome}.`;
    const n = sala.participantes.length;
    $('s-qtd').textContent = `(${n})`;
    $('s-lista').replaceChildren(...sala.participantes.map((p) => {
      const li = el('li');
      const acoes = el('span', { className: 'acoes-linha' });
      const souEu = p.id === eu.id, ehOrganizador = p.id === sala.organizador;
      if (souEu) acoes.append(el('span', { className: 'tag', textContent: 'você' }));
      else if (ehOrganizador) acoes.append(el('span', { className: 'tag', textContent: 'organiza' }));
      if (souEu || org) {
        const b = el('button', { textContent: 'Editar', type: 'button' });
        b.onclick = () => editarNome(li, p);
        acoes.append(b);
      }
      if (org && !souEu && !ehOrganizador) {
        const b = el('button', { textContent: 'Remover', type: 'button' });
        b.onclick = () => {
          li.classList.add('editando');
          const sim = el('button', { className: 'perigo-forte', textContent: 'Remover', type: 'button' });
          const nao = el('button', { textContent: 'Voltar', type: 'button' });
          nao.onclick = () => renderSala();
          sim.onclick = async () => {
            sim.disabled = true;
            try { await api('DELETE', `/api/salas/${c}/participantes/${p.id}`, null, cred()); telaSala(c); }
            catch (x) { $('s-err').textContent = x.message; renderSala(); }
          };
          li.replaceChildren(el('span', { className: 'nome', textContent: `Remover ${p.nome}?` }), el('span', { className: 'acoes-linha' }, sim, nao));
        };
        acoes.append(b);
      }
      li.append(el('span', { className: 'nome', textContent: p.nome }), acoes);
      return li;
    }));
    const link = linkSala(c);
    $('s-wa').href = `https://wa.me/?text=${encodeURIComponent(`Entra no amigo secreto "${sala.nome}": ${link}`)}`;
    $('s-copiar').onclick = () => copiar($('s-copiar'), link, 'Copiar link da sala');
    $('s-admin').hidden = !org;
    $('s-espera').hidden = org;
    $('s-sair').hidden = org; // quem organiza exclui a sala em vez de sair
    $('s-sortear').disabled = n < 3;
    $('s-err').textContent = org && n < 3 ? `Precisa de pelo menos 3 pessoas (faltam ${3 - n}).` : '';
    mostrar('v-sala');
    agendar(atualizarSala);
  }

  async function atualizarSala() {
    const c = codigo;
    if (document.hidden || ocupado()) return agendar(atualizarSala);
    try {
      const sala = await api('GET', `/api/salas/${c}`);
      if (codigo !== c) return;
      if (sala.sorteada) return telaSala(c);
      const mudou = JSON.stringify(sala) !== JSON.stringify(estado);
      estado = sala;
      if (mudou) { preencherOrganizar(); return renderSala(); }
    } catch (err) { if (err.status === 404) return erroSala(c); }
    agendar(atualizarSala);
  }

  $('s-pessoal').onclick = () => {
    const eu = minha(codigo);
    copiar($('s-pessoal'), `${linkSala(codigo)}#${new URLSearchParams({ t: eu.token })}`, 'Copiar meu link pessoal');
  };

  $('s-sortear').onclick = () => confirmarNoLugar($('s-sortear'), 'Depois do sorteio ninguém mais entra. Confirma?', 'Sim, sortear',
    async () => { await api('POST', `/api/salas/${codigo}/sortear`, null, cred()); telaSala(codigo); });

  $('s-sair').onclick = () => confirmarNoLugar($('s-sair'), 'Sair desta sala? Você pode entrar de novo enquanto não sortearem.', 'Sair da sala',
    async () => { await api('DELETE', `/api/salas/${codigo}/eu`, null, cred()); esquecer(codigo); telaSala(codigo); }, { perigo: true });

  // ---------- organizar (só quem criou) ----------
  function preencherOrganizar() {
    if (document.activeElement !== $('o-nome')) $('o-nome').value = estado ? estado.nome : '';
    $('o-refazer-bloco').hidden = !(estado && estado.sorteada);
  }

  $('f-renomear').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true; $('o-err').textContent = '';
    try {
      const r = await api('PATCH', `/api/salas/${codigo}`, { nome: $('o-nome').value }, cred());
      guardar(codigo, { sala: r.nome });
      $('o-nome').blur();
      btn.textContent = 'Salvo ✓'; setTimeout(() => (btn.textContent = 'Salvar'), 1500);
      telaSala(codigo);
    } catch (err) { $('o-err').textContent = err.message; }
    finally { btn.disabled = false; }
  };

  $('o-refazer').onclick = () => confirmarNoLugar($('o-refazer'),
    'Todo mundo volta para a espera, a sala reabre para novas pessoas e o sorteio precisa ser feito de novo. Quem já viu vai receber outro nome.',
    'Refazer sorteio', async () => { await api('POST', `/api/salas/${codigo}/reabrir`, null, cred()); $('organizar-det').open = false; telaSala(codigo); });

  $('o-excluir').onclick = () => confirmarNoLugar($('o-excluir'),
    'Excluir a sala de vez? Ninguém mais consegue abrir nem ver quem tirou. Não dá para desfazer.',
    'Excluir sala', async () => {
      await api('DELETE', `/api/salas/${codigo}`, null, cred());
      esquecer(codigo); $('organizar-det').open = false;
      history.pushState(null, '', '/'); rota();
    }, { perigo: true });

  // ---------- resultado ----------
  const jaViu = new Set();
  function telaResultado(sala, me) {
    const novo = $('v-resultado').hidden || $('r-tirou').dataset.v !== me.tirou;
    $('r-sala').textContent = sala.nome;
    $('r-ola').textContent = `Olá, ${me.nome}`;
    $('r-tirou').textContent = me.tirou;
    $('r-tirou').dataset.v = me.tirou;
    if (novo && $('r-rolando').hidden) { $('r-antes').hidden = false; $('r-depois').hidden = true; $('r-dica').textContent = 'Segure o botão até a barra encher.'; }
    preencherOrganizar();
    mostrar('v-resultado');
    agendar(atualizarResultado, 5000);
  }
  // Se o organizador refizer, excluir ou renomear, a tela acompanha.
  async function atualizarResultado() {
    const c = codigo;
    if (document.hidden || ocupado()) return agendar(atualizarResultado, 5000);
    try {
      const sala = await api('GET', `/api/salas/${c}`);
      if (codigo !== c) return;
      if (!sala.sorteada) return telaSala(c);
      estado = sala;
      $('r-sala').textContent = sala.nome; preencherOrganizar();
    } catch (err) { if (err.status === 404) return erroSala(c); }
    agendar(atualizarResultado, 5000);
  }

  // Segure para revelar: a barra enche em 1 s; soltou antes, cancela.
  const SEGURAR_MS = 1000;
  const btnRev = $('r-revelar');
  let segurando = null, teclaAtiva = false;
  function comecarSegurar(e) {
    if (segurando || $('r-antes').hidden) return;
    if (e && e.cancelable) e.preventDefault();
    btnRev.classList.add('carregando');
    segurando = setTimeout(() => { segurando = null; btnRev.classList.remove('carregando'); revelar(); }, SEGURAR_MS);
  }
  function soltar() {
    if (!segurando) return;
    clearTimeout(segurando); segurando = null;
    btnRev.classList.remove('carregando');
    $('r-dica').textContent = 'Quase! Segure até a barra encher.';
  }
  btnRev.addEventListener('pointerdown', comecarSegurar);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btnRev.addEventListener(ev, soltar));
  btnRev.addEventListener('contextmenu', (e) => e.preventDefault());
  btnRev.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { teclaAtiva = true; comecarSegurar(e); } });
  btnRev.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { soltar(); setTimeout(() => (teclaAtiva = false), 0); } });
  // leitor de tela ativa o botão com um "clique" sem ponteiro nem tecla: revela direto
  btnRev.addEventListener('click', (e) => { if (e.detail === 0 && !teclaAtiva && !segurando) revelar(); });

  const reduzirMovimento = matchMedia('(prefers-reduced-motion: reduce)');
  function embaralhar(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  const vibrar = (ms) => { try { navigator.vibrate && navigator.vibrate(ms); } catch {} };

  // Roleta: os nomes passam rápido, desaceleram e param em quem você tirou.
  function revelar() {
    const final = $('r-tirou').dataset.v;
    const eu = minha(codigo) || {};
    const outros = [...new Set((estado?.participantes || []).map((p) => p.nome).filter((n) => n !== eu.nome))];
    $('r-antes').hidden = true;
    if (reduzirMovimento.matches || jaViu.has(final) || outros.length < 2) return mostrarFinal(final);
    const pool = embaralhar(outros);
    const PASSOS = 24;
    let i = 0, k = 0;
    $('r-rolando').hidden = false;
    const tick = () => {
      if (i >= PASSOS) { $('r-rolando').hidden = true; return mostrarFinal(final); }
      let nome = pool[k++ % pool.length];
      if (i === PASSOS - 1) nome = final;
      else if (nome === final && i >= PASSOS - 4) nome = pool[k++ % pool.length]; // não "parar" antes da hora
      $('r-roleta').textContent = nome;
      $('r-roleta').classList.toggle('ultimo', i === PASSOS - 1);
      vibrar(i === PASSOS - 1 ? 40 : 8);
      const t = i / (PASSOS - 1);
      i++;
      setTimeout(tick, i === PASSOS ? 650 : 35 + 330 * t * t * t);
    };
    tick();
  }
  function mostrarFinal(final) {
    jaViu.add(final);
    $('r-depois').hidden = false;
    const t = $('r-tirou'); t.classList.remove('reveal'); void t.offsetWidth; t.classList.add('reveal');
  }
  $('r-esconder').onclick = () => { $('r-antes').hidden = false; $('r-depois').hidden = true; $('r-dica').textContent = 'Segure o botão até a barra encher.'; };

  // ---------- rotas ----------
  function rota() {
    clearTimeout(timer); codigo = null;
    const m = location.pathname.match(/^\/s\/([A-Za-z0-9]{6})\/?$/);
    if (!m) return telaInicio();
    const c = m[1].toUpperCase();
    // link pessoal: /s/CODIGO#t=...  (a=... dos links antigos ainda vale)
    if (location.hash.length > 1) {
      const h = new URLSearchParams(location.hash.slice(1));
      if (h.get('t')) { const s = lerSalas(); s[c] = { token: h.get('t'), ...(h.get('a') ? { admin: h.get('a') } : {}) }; gravarSalas(s); }
      history.replaceState(null, '', `/s/${c}`);
    }
    telaSala(c);
  }
  addEventListener('popstate', rota);
  rota();
})();
