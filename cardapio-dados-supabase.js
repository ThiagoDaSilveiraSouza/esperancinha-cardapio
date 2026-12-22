/* Esperancinha — camada de dados com Supabase + fallback local.
   ------------------------------------------------------------------
   Expõe a mesma interface de ../cardapio-dados.js (EsperancinhaDados),
   então cardápio e painel quase não mudam. Diferenças:
     * inicializar() busca categorias/produtos no Supabase quando
       supabase-config.js está preenchido; sem config ou com erro de
       rede, usa a configuração local (localStorage/padrão).
     * salvarConfig() no modo Supabase grava de verdade (só com login
       do dono) e devolve Promise<{config, fonte}>.
     * registrarEvento() envia o evento ao Supabase (fila offline no
       aparelho se a rede falhar); sem config, grava local como antes.
     * login()/logout() usam Supabase Auth (e-mail + senha do dono).
       A sessão fica em sessionStorage (some ao fechar a aba).

   Só a chave publishable/anon entra aqui. Chave secreta/service_role
   é recusada de propósito: ela ignora o RLS.
   Requer ../cardapio-dados.js carregado antes (fallback local). */
(function (global) {
  'use strict';

  var Local = global.EsperancinhaDados;
  if (!Local) throw new Error('cardapio-dados.js precisa carregar antes do adaptador Supabase.');

  var CFG = global.ESPERANCINHA_SUPABASE_CONFIG || {};
  var CHAVE_SESSAO = 'esperancinha-supabase-sessao-v1';
  var CHAVE_FILA = 'esperancinha-eventos-fila-v1';
  var CHAVE_CACHE = 'esperancinha-config-remota-v1';
  var TIPOS_EVENTO = ['acesso', 'visualizou_produto', 'adicionou_carrinho', 'abriu_sacola', 'finalizou_whatsapp'];
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  var restauranteId = null;
  var configRemota = null;   // última configuração lida do Supabase
  var configAtual = Local.carregarConfig();
  var fonteAtual = 'local';
  var filaTimer = null;

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  /* ---------- configuração / segurança da chave ---------- */

  function chaveEhSecreta(chave) {
    if (!chave) return false;
    if (chave.indexOf('sb_secret_') === 0) return true;
    // JWT legado: decodifica o payload só para conferir o papel.
    var partes = chave.split('.');
    if (partes.length === 3) {
      try {
        var payload = JSON.parse(atob(partes[1].replace(/-/g, '+').replace(/_/g, '/')));
        return payload && payload.role === 'service_role';
      } catch (e) { return false; }
    }
    return false;
  }

  function configurado() {
    var url = String(CFG.url || '').replace(/\/+$/, '');
    var chave = String(CFG.publishableKey || '');
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) return false;
    if (chave.length < 20 || chaveEhSecreta(chave)) return false;
    return true;
  }

  function baseUrl() { return String(CFG.url || '').replace(/\/+$/, ''); }
  function slug() { return String(CFG.restauranteSlug || 'esperancinha'); }

  /* ---------- sessão do dono ---------- */

  function lerSessao() {
    try {
      var bruto = global.sessionStorage.getItem(CHAVE_SESSAO);
      return bruto ? JSON.parse(bruto) : null;
    } catch (e) { return null; }
  }

  function gravarSessao(sessao) {
    try {
      if (sessao) global.sessionStorage.setItem(CHAVE_SESSAO, JSON.stringify(sessao));
      else global.sessionStorage.removeItem(CHAVE_SESSAO);
    } catch (e) {}
  }

  function sessaoValida(sessao) {
    return !!sessao && !!sessao.access_token &&
      (!sessao.expires_at || sessao.expires_at * 1000 > Date.now() + 30000);
  }

  /* ---------- HTTP (REST/Auth do Supabase, sem biblioteca externa) ---------- */

  function renovarSessaoSePreciso() {
    var sessao = lerSessao();
    if (!sessao || sessaoValida(sessao) || !sessao.refresh_token) return Promise.resolve();
    return fetch(baseUrl() + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { apikey: CFG.publishableKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: sessao.refresh_token })
    }).then(function (resp) {
      return resp.json().catch(function () { return null; }).then(function (dados) {
        if (resp.ok && dados && dados.access_token) {
          gravarSessao({
            access_token: dados.access_token,
            refresh_token: dados.refresh_token || sessao.refresh_token,
            expires_at: dados.expires_at,
            email: (dados.user && dados.user.email) || sessao.email
          });
        } else {
          gravarSessao(null);
        }
      });
    }).catch(function () {});
  }

  function requisicao(caminho, opcoes) {
    opcoes = opcoes || {};
    return renovarSessaoSePreciso().then(function () {
      return requisicaoDireta(caminho, opcoes);
    });
  }

  function requisicaoDireta(caminho, opcoes) {
    var sessao = lerSessao();
    var headers = {
      apikey: CFG.publishableKey,
      'Content-Type': 'application/json'
    };
    // Authorization carrega o JWT do dono logado. Sem login, só a chave
    // legada (anon JWT) vai duplicada aqui; sb_publishable_ vai só no apikey.
    if (sessaoValida(sessao)) {
      headers.Authorization = 'Bearer ' + sessao.access_token;
    } else if (String(CFG.publishableKey).split('.').length === 3) {
      headers.Authorization = 'Bearer ' + CFG.publishableKey;
    }
    if (opcoes.prefer) headers.Prefer = opcoes.prefer;
    return fetch(baseUrl() + caminho, {
      method: opcoes.method || 'GET',
      headers: headers,
      body: opcoes.body == null ? undefined : JSON.stringify(opcoes.body)
    }).then(function (resp) {
      if (resp.status === 204) return null;
      return resp.text().then(function (texto) {
        var dados = null;
        try { dados = texto ? JSON.parse(texto) : null; } catch (e) {}
        if (!resp.ok) {
          var msg = (dados && (dados.message || dados.msg || dados.error_description || dados.error)) ||
            ('HTTP ' + resp.status);
          var erro = new Error(msg);
          erro.status = resp.status;
          throw erro;
        }
        return dados;
      });
    });
  }

  function comTimeout(promessa, ms) {
    return Promise.race([
      promessa,
      new Promise(function (_, rejeitar) {
        setTimeout(function () { rejeitar(new Error('tempo esgotado')); }, ms);
      })
    ]);
  }

  /* ---------- restaurante / configuração remota ---------- */

  function buscarRestaurante() {
    if (restauranteId) return Promise.resolve(restauranteId);
    return requisicao('/rest/v1/restaurantes?select=id,slug,nome,whatsapp,endereco' +
      '&slug=eq.' + encodeURIComponent(slug()) + '&ativo=eq.true&limit=1')
      .then(function (linhas) {
        if (!linhas || !linhas.length) throw new Error('Restaurante "' + slug() + '" não encontrado (rodou o schema.sql?).');
        restauranteId = linhas[0].id;
        return restauranteId;
      });
  }

  // Na prévia dentro da pasta supabase/, as fotos ficam em ../imagens/.
  // No site publicado (raiz), o caminho gravado é imagens/... mesmo.
  function caminhoFotoParaTela(img) {
    if (img && img.indexOf('imagens/') === 0 &&
        /\/supabase\//.test(global.location.pathname)) return '../' + img;
    return img || '';
  }
  function caminhoFotoParaBanco(img) {
    return String(img || '').replace(/^\.\.\//, '');
  }

  function mapearConfig(categorias, produtos) {
    return {
      versao: 1,
      atualizadoEm: new Date().toISOString(),
      secoes: categorias.map(function (c) {
        return {
          id: c.id,
          externalId: c.external_id || null,
          titulo: c.titulo,
          precoLabel: c.rotulo_preco || '',
          ativa: c.ativa !== false
        };
      }),
      produtos: produtos.map(function (p) {
        return {
          id: p.id,
          externalId: p.external_id || null,
          nome: p.nome,
          desc: p.descricao || '',
          preco: Number(p.preco),
          cat: p.filtro || 'outro',
          secao: p.categoria_id,
          img: caminhoFotoParaTela(p.imagem_url || ''),
          pausado: p.ativo === false,
          confirmar: !!p.confirmar_com_casa
        };
      })
    };
  }

  function buscarConfigRemota(admin) {
    return buscarRestaurante().then(function (rid) {
      var filtroCat = admin ? '' : '&ativa=eq.true';
      var filtroProd = admin ? '' : '&ativo=eq.true';
      return Promise.all([
        requisicao('/rest/v1/categorias?select=id,external_id,titulo,rotulo_preco,ordem,ativa' +
          '&restaurante_id=eq.' + rid + filtroCat + '&order=ordem.asc,criado_em.asc'),
        requisicao('/rest/v1/produtos?select=id,external_id,categoria_id,nome,descricao,preco,filtro,imagem_url,ativo,confirmar_com_casa,ordem' +
          '&restaurante_id=eq.' + rid + filtroProd + '&order=ordem.asc,criado_em.asc')
      ]);
    }).then(function (res) {
      var config = mapearConfig(res[0] || [], res[1] || []);
      if (!Local.configValida(config)) throw new Error('Configuração remota inválida.');
      configRemota = clone(config);
      configAtual = clone(config);
      fonteAtual = 'supabase';
      try { global.localStorage.setItem(CHAVE_CACHE, JSON.stringify(config)); } catch (e) {}
      return config;
    });
  }

  function configCacheOuLocal() {
    try {
      var cache = JSON.parse(global.localStorage.getItem(CHAVE_CACHE) || 'null');
      if (Local.configValida(cache)) return cache;
    } catch (e) {}
    return Local.carregarConfig();
  }

  /* inicializar({admin}) -> Promise<{config, fonte, erro}>
     Nunca rejeita: sem config/rede, devolve o fallback local. */
  function inicializar(opcoes) {
    opcoes = opcoes || {};
    if (!configurado()) {
      configAtual = Local.carregarConfig();
      fonteAtual = 'local';
      return Promise.resolve({ config: configAtual, fonte: 'local', erro: null });
    }
    return comTimeout(buscarConfigRemota(!!opcoes.admin), opcoes.timeoutMs || 5000)
      .then(function (config) {
        flushFilaEventos();
        return { config: config, fonte: 'supabase', erro: null };
      })
      .catch(function (erro) {
        configAtual = configCacheOuLocal();
        fonteAtual = 'local';
        return { config: configAtual, fonte: 'local', erro: erro };
      });
  }

  /* ---------- salvar configuração (painel) ---------- */

  function identidade(item) { return item.externalId || item.id; }

  function salvarConfigSupabase(nova) {
    if (!sessaoValida(lerSessao())) {
      return Promise.reject(new Error('Sessão do dono expirada. Entre de novo no painel.'));
    }
    return buscarRestaurante().then(function (rid) {
      var antiga = configRemota || { secoes: [], produtos: [] };
      var mapaCategorias = {}; // identidade -> uuid no banco
      antiga.secoes.forEach(function (s) { mapaCategorias[identidade(s)] = s.id; });

      var idsNovosProdutos = {};
      nova.produtos.forEach(function (p) { idsNovosProdutos[identidade(p)] = true; });
      var idsNovasCategorias = {};
      nova.secoes.forEach(function (s) { idsNovasCategorias[identidade(s)] = true; });

      // 1) apaga produtos removidos (antes das categorias, por causa da FK)
      var passos = Promise.resolve();
      antiga.produtos.forEach(function (p) {
        if (!idsNovosProdutos[identidade(p)] && UUID_RE.test(p.id)) {
          passos = passos.then(function () {
            return requisicao('/rest/v1/produtos?id=eq.' + p.id, { method: 'DELETE' });
          });
        }
      });

      // 2) cria/atualiza categorias, guardando o uuid de cada uma
      nova.secoes.forEach(function (s, indice) {
        passos = passos.then(function () {
          var corpo = {
            restaurante_id: rid,
            external_id: s.externalId || (UUID_RE.test(s.id) ? null : s.id),
            titulo: s.titulo,
            rotulo_preco: s.precoLabel || '',
            ordem: indice + 1,
            ativa: s.ativa !== false
          };
          var uuid = mapaCategorias[identidade(s)];
          if (uuid && UUID_RE.test(uuid)) {
            return requisicao('/rest/v1/categorias?id=eq.' + uuid, {
              method: 'PATCH', body: corpo, prefer: 'return=representation'
            }).then(function (linhas) {
              if (linhas && linhas[0]) mapaCategorias[identidade(s)] = linhas[0].id;
            });
          }
          return requisicao('/rest/v1/categorias', {
            method: 'POST', body: corpo, prefer: 'return=representation'
          }).then(function (linhas) {
            if (!linhas || !linhas[0]) throw new Error('Categoria "' + s.titulo + '" não foi criada.');
            mapaCategorias[identidade(s)] = linhas[0].id;
          });
        });
      });

      // 3) cria/atualiza produtos já apontando para o uuid da categoria
      var mapaProdutosAntigos = {};
      antiga.produtos.forEach(function (p) { mapaProdutosAntigos[identidade(p)] = p.id; });
      nova.produtos.forEach(function (p, indice) {
        passos = passos.then(function () {
          var secao = nova.secoes.filter(function (s) { return s.id === p.secao; })[0];
          var categoriaUuid = secao ? mapaCategorias[identidade(secao)] : null;
          if (!categoriaUuid) throw new Error('Categoria do produto "' + p.nome + '" não encontrada.');
          var corpo = {
            restaurante_id: rid,
            categoria_id: categoriaUuid,
            external_id: p.externalId || (UUID_RE.test(p.id) ? null : p.id),
            nome: p.nome,
            descricao: p.desc || '',
            preco: Math.round(Number(p.preco) * 100) / 100,
            filtro: ['frango', 'carne', 'massa'].indexOf(p.cat) >= 0 ? p.cat : 'outro',
            imagem_url: caminhoFotoParaBanco(p.img),
            ativo: !p.pausado,
            confirmar_com_casa: !!p.confirmar,
            ordem: indice + 1
          };
          var uuid = mapaProdutosAntigos[identidade(p)];
          if (uuid && UUID_RE.test(uuid)) {
            return requisicao('/rest/v1/produtos?id=eq.' + uuid, {
              method: 'PATCH', body: corpo, prefer: 'return=representation'
            });
          }
          return requisicao('/rest/v1/produtos', {
            method: 'POST', body: corpo, prefer: 'return=representation'
          });
        });
      });

      // 4) apaga categorias removidas (já sem produtos dentro)
      antiga.secoes.forEach(function (s) {
        if (!idsNovasCategorias[identidade(s)] && UUID_RE.test(s.id)) {
          passos = passos.then(function () {
            return requisicao('/rest/v1/categorias?id=eq.' + s.id, { method: 'DELETE' });
          });
        }
      });

      return passos.then(function () { return buscarConfigRemota(true); });
    }).then(function (config) {
      return { config: config, fonte: 'supabase' };
    });
  }

  /* salvarConfig: modo local devolve boolean (igual ao original);
     modo Supabase devolve Promise. O painel trata os dois. */
  function salvarConfig(config) {
    configAtual = clone(config);
    if (!configurado() || fonteAtual !== 'supabase') {
      var ok = Local.salvarConfig(config);
      return Promise.resolve({ config: config, fonte: 'local', ok: ok });
    }
    return salvarConfigSupabase(config);
  }

  /* ---------- eventos ---------- */

  function lerFila() {
    try {
      var fila = JSON.parse(global.localStorage.getItem(CHAVE_FILA) || '[]');
      return Array.isArray(fila) ? fila : [];
    } catch (e) { return []; }
  }

  function gravarFila(fila) {
    try { global.localStorage.setItem(CHAVE_FILA, JSON.stringify(fila.slice(-200))); } catch (e) {}
  }

  function flushFilaEventos() {
    if (!configurado()) return Promise.resolve(false);
    var fila = lerFila();
    if (!fila.length) return Promise.resolve(true);
    return buscarRestaurante().then(function (rid) {
      var lote = fila.map(function (e) {
        return {
          restaurante_id: rid,
          produto_id: e.produtoId && UUID_RE.test(e.produtoId) ? e.produtoId : null,
          produto_nome: e.produtoNome || null,
          tipo: e.tipo,
          quantidade: e.qtd || null,
          valor: typeof e.valor === 'number' ? e.valor : null,
          demonstracao: !!e.demo
        };
      });
      return requisicao('/rest/v1/eventos', { method: 'POST', body: lote });
    }).then(function () {
      gravarFila([]);
      return true;
    }).catch(function () {
      return false; // fica na fila para a próxima abertura/conexão
    });
  }

  function registrarEvento(tipo, dados) {
    dados = dados || {};
    if (TIPOS_EVENTO.indexOf(tipo) === -1) return;
    if (!configurado()) {
      Local.registrarEvento(tipo, dados);
      return;
    }
    var fila = lerFila();
    fila.push({
      tipo: tipo,
      produtoId: dados.produtoId || null,
      produtoNome: dados.produtoNome || null,
      qtd: dados.qtd || null,
      valor: typeof dados.valor === 'number' ? dados.valor : null,
      demo: !!dados.demo
    });
    gravarFila(fila);
    if (filaTimer) clearTimeout(filaTimer);
    filaTimer = setTimeout(flushFilaEventos, 400);
  }

  function carregarEventosRemotos() {
    if (!configurado() || !sessaoValida(lerSessao())) {
      return Promise.resolve(Local.carregarEventos());
    }
    return buscarRestaurante().then(function (rid) {
      return requisicao('/rest/v1/eventos?select=criado_em,tipo,produto_id,produto_nome,quantidade,valor,demonstracao' +
        '&restaurante_id=eq.' + rid + '&order=criado_em.desc&limit=1000');
    }).then(function (linhas) {
      return (linhas || []).reverse().map(function (e) {
        return {
          ts: e.criado_em,
          tipo: e.tipo,
          produtoId: e.produto_id,
          produtoNome: e.produto_nome,
          qtd: e.quantidade,
          valor: e.valor == null ? null : Number(e.valor),
          demo: !!e.demonstracao
        };
      });
    });
  }

  function limparEventos() {
    Local.limparEventos();
    gravarFila([]);
    if (!configurado() || !sessaoValida(lerSessao())) return Promise.resolve(false);
    return buscarRestaurante().then(function (rid) {
      return requisicao('/rest/v1/eventos?restaurante_id=eq.' + rid, { method: 'DELETE' });
    }).then(function () { return true; });
  }

  /* ---------- login do dono (Supabase Auth) ---------- */

  function login(email, senha) {
    if (!configurado()) return Promise.reject(new Error('Supabase não configurado.'));
    return fetch(baseUrl() + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: CFG.publishableKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: String(email || '').trim(), password: String(senha || '') })
    }).then(function (resp) {
      return resp.json().catch(function () { return null; }).then(function (dados) {
        if (!resp.ok || !dados || !dados.access_token) {
          throw new Error('E-mail ou senha incorretos.');
        }
        gravarSessao({
          access_token: dados.access_token,
          refresh_token: dados.refresh_token,
          expires_at: dados.expires_at,
          email: dados.user && dados.user.email
        });
        return verificarDono().catch(function (erro) {
          gravarSessao(null);
          throw erro;
        });
      });
    });
  }

  function verificarDono() {
    return buscarRestaurante().then(function (rid) {
      return requisicao('/rest/v1/restaurante_usuarios?select=restaurante_id,papel' +
        '&restaurante_id=eq.' + rid + '&limit=1');
    }).then(function (linhas) {
      if (!linhas || !linhas.length) {
        throw new Error('Login válido, mas este usuário ainda não é dono do restaurante. Rode o vincular-dono.sql.');
      }
      return linhas[0];
    });
  }

  function logout() {
    var sessao = lerSessao();
    gravarSessao(null);
    configRemota = null;
    if (!configurado() || !sessao) return Promise.resolve();
    return fetch(baseUrl() + '/auth/v1/logout', {
      method: 'POST',
      headers: {
        apikey: CFG.publishableKey,
        Authorization: 'Bearer ' + sessao.access_token,
        'Content-Type': 'application/json'
      }
    }).catch(function () {});
  }

  if (global.addEventListener) {
    global.addEventListener('online', flushFilaEventos);
  }

  global.EsperancinhaDados = {
    CHAVE_CONFIG: Local.CHAVE_CONFIG,
    CHAVE_EVENTOS: Local.CHAVE_EVENTOS,
    CONFIG_PADRAO: Local.CONFIG_PADRAO,
    configValida: Local.configValida,
    carregarConfig: function () { return clone(configAtual); },
    salvarConfig: salvarConfig,
    restaurarPadrao: function () {
      configAtual = Local.restaurarPadrao();
      return clone(configAtual);
    },
    carregarEventos: function () { return Local.carregarEventos(); },
    registrarEvento: registrarEvento,
    limparEventos: limparEventos,
    // Extras do modo Supabase:
    configurado: configurado,
    fonte: function () { return fonteAtual; },
    inicializar: inicializar,
    carregarEventosRemotos: carregarEventosRemotos,
    flushEventos: flushFilaEventos,
    login: login,
    logout: logout,
    verificarDono: verificarDono,
    sessaoAtual: function () {
      var s = lerSessao();
      return sessaoValida(s) ? { email: s.email || null } : null;
    }
  };
})(typeof window !== 'undefined' ? window : this);
