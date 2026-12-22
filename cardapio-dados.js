/* Esperancinha — dados compartilhados entre cardápio e painel administrativo.
   Prévia local: configuração e eventos ficam no localStorage do navegador.
   Em produção, esta camada é substituída por backend (ver nota-apresentacao.md). */
(function (global) {
  'use strict';

  var CHAVE_CONFIG = 'esperancinha-config-v1';
  var CHAVE_EVENTOS = 'esperancinha-eventos-v1';
  var MAX_EVENTOS = 1000;

  var CONFIG_PADRAO = {
    versao: 1,
    atualizadoEm: null,
    secoes: [
      { id: 'secao-2990', titulo: 'Pratos tradicionais', precoLabel: 'R$ 29,90' },
      { id: 'secao-3990', titulo: 'Pratos tradicionais', precoLabel: 'R$ 39,90' },
      { id: 'secao-bebidas', titulo: 'Bebidas', precoLabel: '' },
      { id: 'secao-sobremesas', titulo: 'Sobremesas', precoLabel: '' },
      { id: 'secao-extras', titulo: 'Acompanhamentos extras', precoLabel: '' }
    ],
    produtos: [
      { id: 'p1', nome: 'Filé de frango grelhado', desc: 'Arroz, feijão, batata frita e farofa de alho', preco: 29.90, cat: 'frango', secao: 'secao-2990', img: 'imagens/file-frango-grelhado.webp', pausado: false },
      { id: 'p2', nome: 'Filé de frango empanado', desc: 'Arroz, feijão vermelho, farofa de alho e batata frita', preco: 29.90, cat: 'frango', secao: 'secao-2990', img: 'imagens/file-frango-empanado.webp', pausado: false },
      { id: 'p3', nome: 'Strogonoff de frango', desc: 'Arroz e batata frita', preco: 29.90, cat: 'frango', secao: 'secao-2990', img: 'imagens/strogonoff-frango.webp', pausado: false },
      { id: 'p4', nome: 'Fetuccini à carbonara', desc: 'Creme de leite, ovos e bacon', preco: 29.90, cat: 'massa', secao: 'secao-2990', img: 'imagens/fetuccini-carbonara.webp', pausado: false },
      { id: 'p5', nome: 'Filé de frango à parmegiana', desc: 'Arroz e batata frita', preco: 29.90, cat: 'frango', secao: 'secao-2990', img: 'imagens/file-frango-parmegiana.webp', pausado: false },
      { id: 'p6', nome: 'Contra filé à Osvaldo Aranha', desc: 'Arroz, farofa de ovos, feijão e batata frita', preco: 39.90, cat: 'carne', secao: 'secao-3990', img: 'imagens/contra-file-osvaldo-aranha.webp', pausado: false },
      { id: 'p7', nome: 'Contra filé ao bafo de onça', desc: 'Arroz, feijão vermelho, farofa de alho e batata frita', preco: 39.90, cat: 'carne', secao: 'secao-3990', img: 'imagens/contra-file-bafo-de-onca.webp', pausado: false },
      { id: 'p8', nome: 'Contra filé à parmegiana', desc: 'Arroz e batata frita', preco: 39.90, cat: 'carne', secao: 'secao-3990', img: 'imagens/contra-file-parmegiana.webp', pausado: false },
      { id: 'p9', nome: 'Escalopinho ao molho madeira', desc: 'Arroz à piamontese e batata frita', preco: 39.90, cat: 'carne', secao: 'secao-3990', img: 'imagens/escalopinho-molho-madeira.webp', pausado: false, confirmar: true }
    ]
  };

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function ler(chave) {
    try {
      var bruto = global.localStorage.getItem(chave);
      return bruto ? JSON.parse(bruto) : null;
    } catch (e) { return null; }
  }

  function gravar(chave, valor) {
    try { global.localStorage.setItem(chave, JSON.stringify(valor)); return true; }
    catch (e) { return false; }
  }

  function configValida(c) {
    return !!c && Array.isArray(c.secoes) && Array.isArray(c.produtos) &&
      c.secoes.every(function (s) { return s && s.id && s.titulo; }) &&
      c.produtos.every(function (p) {
        return p && p.id && p.nome && typeof p.preco === 'number' && p.secao;
      });
  }

  function carregarConfig() {
    var salva = ler(CHAVE_CONFIG);
    return configValida(salva) ? salva : clone(CONFIG_PADRAO);
  }

  function salvarConfig(config) {
    config.atualizadoEm = new Date().toISOString();
    return gravar(CHAVE_CONFIG, config);
  }

  function restaurarPadrao() {
    try { global.localStorage.removeItem(CHAVE_CONFIG); } catch (e) {}
    return clone(CONFIG_PADRAO);
  }

  /* Eventos de relatório — sem dado pessoal: só tipo, produto, valor e hora. */
  function carregarEventos() {
    var eventos = ler(CHAVE_EVENTOS);
    return Array.isArray(eventos) ? eventos : [];
  }

  function registrarEvento(tipo, dados) {
    dados = dados || {};
    var eventos = carregarEventos();
    eventos.push({
      ts: new Date().toISOString(),
      tipo: tipo,
      produtoId: dados.produtoId || null,
      produtoNome: dados.produtoNome || null,
      qtd: dados.qtd || null,
      valor: (typeof dados.valor === 'number') ? dados.valor : null,
      demo: !!dados.demo
    });
    if (eventos.length > MAX_EVENTOS) eventos = eventos.slice(eventos.length - MAX_EVENTOS);
    gravar(CHAVE_EVENTOS, eventos);
    return eventos;
  }

  function limparEventos() {
    try { global.localStorage.removeItem(CHAVE_EVENTOS); } catch (e) {}
  }

  global.EsperancinhaDados = {
    CHAVE_CONFIG: CHAVE_CONFIG,
    CHAVE_EVENTOS: CHAVE_EVENTOS,
    CONFIG_PADRAO: CONFIG_PADRAO,
    configValida: configValida,
    carregarConfig: carregarConfig,
    salvarConfig: salvarConfig,
    restaurarPadrao: restaurarPadrao,
    carregarEventos: carregarEventos,
    registrarEvento: registrarEvento,
    limparEventos: limparEventos
  };
})(typeof window !== 'undefined' ? window : this);
