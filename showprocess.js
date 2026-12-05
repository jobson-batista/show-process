/*
 * ShowProcess — content script (Manifest V3, world: "MAIN").
 *
 * Roda no contexto da própria página do JusBrasil para conseguir interceptar
 * window.fetch e XMLHttpRequest. Procura o campo "lawsuitId" nas respostas
 * GraphQL e no HTML (SSR do Next.js), extrai o número de 20 dígitos e mostra
 * os processos em formato CNJ num painel flutuante.
 *
 * Regra de ouro: nada aqui pode quebrar o site. Toda interceptação fica
 * dentro de try/catch e as respostas originais nunca são alteradas.
 */
(function () {
  'use strict';

  // Evita instalar os ganchos duas vezes (ex.: script injetado de novo).
  if (window.__showprocessInstalado) return;
  window.__showprocessInstalado = true;

  const PAINEL_ID = 'showprocess-painel';
  const ESTILO_ID = 'showprocess-estilo';

  /** Processos capturados, sem duplicatas: chave = 20 dígitos. */
  const processos = new Map();

  // ---------------------------------------------------------------------------
  // Extração e formatação
  // ---------------------------------------------------------------------------

  /** Pega os 20 dígitos entre dois traços do lawsuitId (ou null). */
  function extrairDigitos(lawsuitId) {
    if (typeof lawsuitId !== 'string') return null;
    const m = lawsuitId.match(/-(\d{20})-/);
    return m ? m[1] : null;
  }

  /** 20 dígitos -> NNNNNNN-DD.AAAA.J.TR.OOOO */
  function formatarCNJ(d) {
    return (
      d.slice(0, 7) + '-' + d.slice(7, 9) + '.' + d.slice(9, 13) + '.' +
      d.slice(13, 14) + '.' + d.slice(14, 16) + '.' + d.slice(16, 20)
    );
  }

  /** Só aceita URLs http(s); relativas são resolvidas contra o site. */
  function urlSegura(url) {
    if (typeof url !== 'string' || !url) return '';
    try {
      const u = new URL(url, location.origin);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
    } catch (e) {
      return '';
    }
  }

  /**
   * Registra um processo. Se ele já existe, só completa campos que estavam
   * vazios (a regex do texto bruto não traz título/URL; o JSON traz).
   */
  function registrar(lawsuitId, extras) {
    const digitos = extrairDigitos(lawsuitId);
    if (!digitos) return;
    extras = extras || {};
    const novo = {
      cnj: formatarCNJ(digitos),
      digitos: digitos,
      titulo: typeof extras.titulo === 'string' ? extras.titulo.trim() : '',
      url: urlSegura(extras.url),
      tribunal: typeof extras.tribunal === 'string' ? extras.tribunal.trim() : '',
      lawsuitId: lawsuitId,
    };
    const atual = processos.get(digitos);
    if (!atual) {
      processos.set(digitos, novo);
      agendarRender();
      return;
    }
    let mudou = false;
    for (const campo of ['titulo', 'url', 'tribunal']) {
      if (!atual[campo] && novo[campo]) {
        atual[campo] = novo[campo];
        mudou = true;
      }
    }
    if (mudou) agendarRender();
  }

  /** Percorre o JSON recursivamente atrás de objetos com lawsuitId. */
  function percorrer(valor, vistos, profundidade) {
    if (!valor || typeof valor !== 'object' || profundidade > 60) return;
    if (vistos.has(valor)) return;
    vistos.add(valor);

    if (Array.isArray(valor)) {
      for (const item of valor) percorrer(item, vistos, profundidade + 1);
      return;
    }

    if (typeof valor.lawsuitId === 'string') {
      let tribunal = '';
      try {
        tribunal = valor.cnjNumber && valor.cnjNumber.court && valor.cnjNumber.court.acronym;
      } catch (e) { /* ignora */ }
      registrar(valor.lawsuitId, {
        titulo: valor.title,
        url: valor.url,
        tribunal: tribunal,
      });
    }

    for (const chave in valor) {
      if (Object.prototype.hasOwnProperty.call(valor, chave)) {
        percorrer(valor[chave], vistos, profundidade + 1);
      }
    }
  }

  // Captura o valor de "lawsuitId": "..." no texto bruto, com ou sem aspas
  // escapadas (\"), como acontece em JSON dentro de strings do Next.js.
  const REGEX_LAWSUIT = /lawsuitId\\*"\s*:\s*\\*"([^"\\]+)/g;

  /** Processa um texto qualquer (resposta de rede ou conteúdo de <script>). */
  function processarTexto(texto) {
    try {
      if (typeof texto !== 'string' || texto.indexOf('lawsuitId') === -1) return;

      // 1) Tentativa estruturada: JSON.parse + varredura recursiva.
      try {
        percorrer(JSON.parse(texto), new WeakSet(), 0);
      } catch (e) { /* não é JSON puro; segue para a regex */ }

      // 2) Alternativa: regex no texto bruto (pega o que o parse não pegou).
      REGEX_LAWSUIT.lastIndex = 0;
      let m;
      while ((m = REGEX_LAWSUIT.exec(texto)) !== null) {
        registrar(m[1]);
      }
    } catch (e) { /* nunca quebra o site */ }
  }

  // ---------------------------------------------------------------------------
  // Interceptação de window.fetch
  // ---------------------------------------------------------------------------
  try {
    const fetchOriginal = window.fetch;
    if (typeof fetchOriginal === 'function') {
      const fetchShowProcess = function () {
        const promessa = fetchOriginal.apply(this, arguments);
        try {
          promessa.then(function (resp) {
            try {
              const tipo = (resp.headers && resp.headers.get('content-type')) || '';
              // Ignora imagens, fontes etc.; só lê texto/JSON.
              if (tipo && !/json|text|javascript/i.test(tipo)) return;
              resp.clone().text().then(processarTexto, function () {});
            } catch (e) { /* ignora */ }
          }, function () { /* erro de rede: problema do site, não nosso */ });
        } catch (e) { /* ignora */ }
        // Devolve a promessa original, intacta.
        return promessa;
      };
      window.fetch = fetchShowProcess;
    }
  } catch (e) { /* ignora */ }

  // ---------------------------------------------------------------------------
  // Interceptação de XMLHttpRequest
  // ---------------------------------------------------------------------------
  try {
    const sendOriginal = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      try {
        this.addEventListener('load', function () {
          try {
            const tipo = this.responseType;
            if (tipo === '' || tipo === 'text') {
              processarTexto(this.responseText);
            } else if (tipo === 'json' && this.response) {
              percorrer(this.response, new WeakSet(), 0);
            }
          } catch (e) { /* ignora */ }
        });
      } catch (e) { /* ignora */ }
      return sendOriginal.apply(this, arguments);
    };
  } catch (e) { /* ignora */ }

  // ---------------------------------------------------------------------------
  // Varredura das tags <script> (SSR / __NEXT_DATA__)
  // ---------------------------------------------------------------------------
  function varrerScripts() {
    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        if (s.src) continue; // scripts externos não têm dados embutidos
        processarTexto(s.textContent || '');
      }
    } catch (e) { /* ignora */ }
  }

  // ---------------------------------------------------------------------------
  // Interface: painel flutuante
  // ---------------------------------------------------------------------------
  let minimizado = false;
  let elPainel = null;
  let elEstilo = null;
  let elContador = null;
  let elAcoes = null;
  let elStatus = null;
  let elLista = null;
  let elBotaoMin = null;
  let elDicaMin = null;
  let renderPendente = null;
  let statusTimer = null;

  // Estilo "Linear" (ver .ux-profile.md): denso, bordas de 1px, um único
  // acento azul, pesos 400/500/600, espaçamento em múltiplos de 4/8 px.
  // Alvos de toque: o ::before amplia a área clicável para 44 px de altura
  // sem aumentar o desenho do botão.
  const CSS = `
#${PAINEL_ID}, #${PAINEL_ID} * {
  box-sizing: border-box; margin: 0; padding: 0; border: 0;
  font: 400 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  color: #1f2937; text-align: left; letter-spacing: normal; text-transform: none;
  background: none; box-shadow: none; outline: none; text-decoration: none;
}
#${PAINEL_ID} {
  position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
  width: 384px; max-width: calc(100vw - 32px);
  background: #fff; border: 1px solid rgba(17,24,39,.16); border-radius: 8px;
  box-shadow: 0 4px 24px rgba(17,24,39,.07); overflow: hidden;
}
#${PAINEL_ID} button { cursor: pointer; position: relative; }
#${PAINEL_ID} button::before { content: ""; position: absolute; inset: -4px 0; }
#${PAINEL_ID} :focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; border-radius: 4px; }

#${PAINEL_ID} .sp-cabecalho {
  display: flex; align-items: center; gap: 8px;
  background: #1d4ed8; padding: 8px 8px 8px 16px; user-select: none;
}
#${PAINEL_ID} .sp-titulo { color: #fff; font-weight: 600; }
#${PAINEL_ID} .sp-contador { color: #fff; flex: 1; font-size: 12px; line-height: 1.4; }
#${PAINEL_ID} .sp-min {
  display: flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; border-radius: 6px; color: #fff;
}
#${PAINEL_ID} .sp-min::before { inset: -6px; }
#${PAINEL_ID} .sp-min:hover { background: rgba(255,255,255,.16); }
#${PAINEL_ID} .sp-min:focus-visible { outline-color: #fff; }
#${PAINEL_ID} .sp-min svg { width: 16px; height: 16px; stroke: #fff; fill: none; }
#${PAINEL_ID} .sp-dica {
  display: none; position: absolute; right: calc(100% + 8px); top: 4px;
  background: #111827; color: #fff; font-size: 12px; line-height: 1.4;
  padding: 4px 8px; border-radius: 4px; white-space: nowrap; pointer-events: none;
}
#${PAINEL_ID} .sp-min:hover .sp-dica,
#${PAINEL_ID} .sp-min:focus-visible .sp-dica { display: block; }

#${PAINEL_ID} .sp-corpo { display: block; }
#${PAINEL_ID}.sp-minimizado .sp-corpo { display: none; }
#${PAINEL_ID} .sp-acoes {
  display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 16px;
  border-bottom: 1px solid rgba(17,24,39,.08);
}
#${PAINEL_ID} .sp-acoes[hidden] { display: none; }
#${PAINEL_ID} button.sp-botao {
  height: 36px; padding: 0 8px; border-radius: 6px; font-weight: 500;
  background: #fff; color: #1f2937; border: 1px solid rgba(17,24,39,.16);
}
#${PAINEL_ID} button.sp-botao:hover { background: #f3f4f6; }
#${PAINEL_ID} button.sp-primario { background: #1d4ed8; color: #fff; border-color: #1d4ed8; }
#${PAINEL_ID} button.sp-primario:hover { background: #1e40af; }
#${PAINEL_ID} button.sp-pequeno { height: 32px; }
#${PAINEL_ID} button.sp-pequeno::before { inset: -6px 0; }
#${PAINEL_ID} .sp-status { padding: 8px 16px; font-size: 12px; line-height: 1.4; color: #b91c1c;
  border-bottom: 1px solid rgba(17,24,39,.08); }
#${PAINEL_ID} .sp-status:empty { display: none; }

#${PAINEL_ID} .sp-lista { max-height: 50vh; overflow-y: auto; }
#${PAINEL_ID} .sp-item { padding: 8px 16px; border-bottom: 1px solid rgba(17,24,39,.08); }
#${PAINEL_ID} .sp-item:last-child { border-bottom: 0; }
#${PAINEL_ID} .sp-linha { display: flex; align-items: center; gap: 8px; }
#${PAINEL_ID} .sp-cnj {
  flex: 1; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-weight: 500; color: #111827; user-select: all; font-variant-numeric: tabular-nums;
}
#${PAINEL_ID} .sp-info {
  display: block; font-size: 12px; line-height: 1.4; color: #4b5563;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
#${PAINEL_ID} a.sp-info { color: #1d4ed8; }
#${PAINEL_ID} a.sp-info:hover { text-decoration: underline; }
#${PAINEL_ID} .sp-vazio { padding: 16px; }
#${PAINEL_ID} .sp-vazio-titulo { font-weight: 600; }
#${PAINEL_ID} .sp-vazio-texto { color: #4b5563; margin: 4px 0 12px; }
`;

  function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  }

  /** Ícone Lucide (SVG embutido, sem pacote): só os paths usados. */
  const ICONES = {
    'chevron-down': 'm6 9 6 6 6-6',
    'chevron-up': 'm18 15-6-6-6 6',
  };
  function icone(nome) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', ICONES[nome]);
    svg.appendChild(path);
    return svg;
  }

  /** Mostra uma mensagem na faixa de status (some sozinha depois de 6 s). */
  function mostrarStatus(texto) {
    if (!elStatus) return;
    elStatus.textContent = texto;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(function () { elStatus.textContent = ''; }, 6000);
  }

  /** Copia texto para a área de transferência, com fallback para execCommand. */
  function copiar(texto, botao) {
    const sucesso = function () {
      if (!botao) return;
      const original = botao.textContent;
      botao.textContent = 'Copiado!';
      setTimeout(function () { botao.textContent = original; }, 1000);
    };
    const falha = function () {
      mostrarStatus('Não foi possível copiar. Selecione o número na lista e use Ctrl+C (⌘C no Mac).');
    };
    const fallback = function () {
      try {
        const ta = document.createElement('textarea');
        ta.value = texto;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) sucesso(); else falha();
      } catch (e) {
        falha();
      }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(texto).then(sucesso, fallback);
      } else {
        fallback();
      }
    } catch (e) {
      fallback();
    }
  }

  /** Lista ordenada para exibição/exportação (ordem de captura). */
  function listar() {
    return Array.from(processos.values());
  }

  function campoCSV(v) {
    const s = String(v == null ? '' : v);
    return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function baixarCSV() {
    try {
      const linhas = [['numero_cnj', 'numero_20_digitos', 'tribunal', 'titulo', 'url', 'lawsuitId'].join(';')];
      for (const p of listar()) {
        linhas.push([p.cnj, p.digitos, p.tribunal, p.titulo, p.url, p.lawsuitId].map(campoCSV).join(';'));
      }
      // BOM UTF-8 para o Excel reconhecer acentos.
      const blob = new Blob(['﻿' + linhas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const data = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = 'showprocess-' + data + '.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    } catch (e) {
      mostrarStatus('Não foi possível gerar o CSV. Use "Copiar todos" e cole numa planilha.');
    }
  }

  function reescanear() {
    varrerScripts();
    render();
  }

  function aplicarMinimizado() {
    if (!elPainel) return;
    const rotulo = minimizado ? 'Expandir painel' : 'Minimizar painel';
    elPainel.classList.toggle('sp-minimizado', minimizado);
    elBotaoMin.setAttribute('aria-expanded', String(!minimizado));
    elBotaoMin.setAttribute('aria-label', rotulo);
    elDicaMin.textContent = rotulo;
    elBotaoMin.replaceChild(icone(minimizado ? 'chevron-up' : 'chevron-down'), elBotaoMin.firstChild);
  }

  function botao(texto, classe, acao) {
    const b = el('button', 'sp-botao' + (classe ? ' ' + classe : ''), texto);
    b.type = 'button';
    b.addEventListener('click', acao);
    return b;
  }

  function criarPainel() {
    if (elPainel) return;

    elEstilo = document.createElement('style');
    elEstilo.id = ESTILO_ID;
    elEstilo.textContent = CSS;

    elPainel = el('section');
    elPainel.id = PAINEL_ID;
    elPainel.setAttribute('aria-label', 'ShowProcess');

    // Cabeçalho: título, contador e botão (ícone) de minimizar/expandir.
    const cabecalho = el('div', 'sp-cabecalho');
    cabecalho.appendChild(el('span', 'sp-titulo', 'ShowProcess'));
    elContador = el('span', 'sp-contador', '');
    cabecalho.appendChild(elContador);
    elBotaoMin = el('button', 'sp-min');
    elBotaoMin.type = 'button';
    elBotaoMin.setAttribute('aria-controls', PAINEL_ID + '-corpo');
    elBotaoMin.appendChild(icone('chevron-down'));
    elDicaMin = el('span', 'sp-dica');
    elDicaMin.setAttribute('aria-hidden', 'true');
    elBotaoMin.appendChild(elDicaMin);
    elBotaoMin.addEventListener('click', function () {
      minimizado = !minimizado;
      aplicarMinimizado();
    });
    cabecalho.appendChild(elBotaoMin);

    // Corpo: ações, status (erros) e lista.
    const corpo = el('div', 'sp-corpo');
    corpo.id = PAINEL_ID + '-corpo';
    elAcoes = el('div', 'sp-acoes');

    const btCopiarTodos = botao('Copiar todos', 'sp-primario', function () {
      const texto = listar().map(function (p) { return p.cnj; }).join('\n');
      if (texto) copiar(texto, btCopiarTodos);
    });
    elAcoes.appendChild(btCopiarTodos);
    elAcoes.appendChild(botao('Baixar CSV', '', baixarCSV));
    elAcoes.appendChild(botao('Reescanear', '', reescanear));

    elStatus = el('div', 'sp-status');
    elStatus.setAttribute('role', 'status');
    elStatus.setAttribute('aria-live', 'polite');

    elLista = el('div', 'sp-lista');
    elLista.setAttribute('role', 'list');
    corpo.appendChild(elAcoes);
    corpo.appendChild(elStatus);
    corpo.appendChild(elLista);

    elPainel.appendChild(cabecalho);
    elPainel.appendChild(corpo);

    anexarPainel();
    aplicarMinimizado();
    render();
  }

  /**
   * Coloca (ou recoloca) o painel e o estilo na página. A hidratação do
   * React/Next.js às vezes remove nós que não conhece; por isso isto é
   * chamado de novo periodicamente.
   */
  function anexarPainel() {
    try {
      if (!document.body || !elPainel) return;
      if (!elEstilo.isConnected) (document.head || document.documentElement).appendChild(elEstilo);
      if (!elPainel.isConnected) document.body.appendChild(elPainel);
    } catch (e) { /* ignora */ }
  }

  /** Estado vazio: título, por que importa e a ação para resolver. */
  function estadoVazio() {
    const vazio = el('div', 'sp-vazio');
    vazio.appendChild(el('p', 'sp-vazio-titulo', 'Nenhum processo capturado'));
    vazio.appendChild(el('p', 'sp-vazio-texto',
      'Os números CNJ aparecem aqui quando o JusBrasil carrega a lista de processos. ' +
      'Role até a lista ou clique em "carregar mais" no site.'));
    vazio.appendChild(botao('Reescanear página', 'sp-primario', reescanear));
    return vazio;
  }

  function render() {
    renderPendente = null;
    if (!elPainel) return;
    try {
      const itens = listar();
      elContador.textContent = itens.length === 1 ? '1 processo' : itens.length + ' processos';
      elAcoes.hidden = itens.length === 0;

      const frag = document.createDocumentFragment();
      if (itens.length === 0) {
        frag.appendChild(estadoVazio());
      } else {
        for (const p of itens) {
          const item = el('div', 'sp-item');
          item.setAttribute('role', 'listitem');
          const linha = el('div', 'sp-linha');
          linha.appendChild(el('span', 'sp-cnj', p.cnj));
          const bt = botao('Copiar', 'sp-pequeno', function () { copiar(p.cnj, bt); });
          bt.setAttribute('aria-label', 'Copiar ' + p.cnj);
          linha.appendChild(bt);
          item.appendChild(linha);

          const partes = [p.tribunal, p.titulo].filter(Boolean);
          const textoInfo = partes.length ? partes.join(' · ') : (p.url ? 'Abrir processo' : '');
          if (textoInfo) {
            let info;
            if (p.url) {
              info = el('a', 'sp-info', textoInfo);
              info.href = p.url; // já validada por urlSegura()
              info.target = '_blank';
              info.rel = 'noopener noreferrer';
            } else {
              info = el('span', 'sp-info', textoInfo);
            }
            info.title = textoInfo; // texto completo quando truncado
            item.appendChild(info);
          }
          frag.appendChild(item);
        }
      }
      elLista.replaceChildren(frag);
    } catch (e) { /* ignora */ }
  }

  /** Debounce de ~150 ms para não redesenhar a cada processo capturado. */
  function agendarRender() {
    if (renderPendente) return;
    renderPendente = setTimeout(render, 150);
  }

  // ---------------------------------------------------------------------------
  // Inicialização
  // ---------------------------------------------------------------------------
  function iniciar() {
    try {
      criarPainel();
      varrerScripts();
      // O Next.js navega sem recarregar: repete a varredura nos primeiros ~15 s.
      [1000, 2500, 5000, 8000, 11000, 15000].forEach(function (ms) {
        setTimeout(varrerScripts, ms);
      });
      // Garante que o painel continue na página mesmo após re-renderizações.
      setInterval(function () { anexarPainel(); }, 2000);
    } catch (e) { /* ignora */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar, { once: true });
  } else {
    iniciar();
  }

  // Acesso para depuração pelo console: window.__showprocess.processos
  try {
    Object.defineProperty(window, '__showprocess', {
      value: { processos: processos, reescanear: varrerScripts, formatarCNJ: formatarCNJ },
      configurable: true,
    });
  } catch (e) { /* ignora */ }
})();
