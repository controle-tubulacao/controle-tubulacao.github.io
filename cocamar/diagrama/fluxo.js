/* ============================================================================
   fluxo.js — motor de desenho do fluxograma de processo interativo
   Cocamar / MSE · MTPIPING
   ----------------------------------------------------------------------------
   Nenhuma coordenada é escrita à mão. Tudo sai de:
     folhas[]  — o JSON de cada fluxograma (ver /home/claude/diag/ESQUEMA.md)
     faixas[]  — quais folhas formam cada faixa horizontal (área)
     fluidos{} — a cor e o nome de cada fluido
     eqimg{}   — TAG -> arquivo de imagem do equipamento
   O algoritmo está descrito em LAYOUT.md.
   ============================================================================ */
(function (root) {
  'use strict';

  /* =========================================================================
     0. CONSTANTES DE MEDIDA  (mesmas ordens de grandeza do alvo drawUFlow)
     ========================================================================= */
  var K = {
    MARGEM_X: 18,       // margem esquerda/direita da tela
    GUT: 80,            // vão entre colunas (onde as setas sobem e descem)
    LANE: 10,           // passo entre pistas de seta dentro de um vão
    VGAP: 22,           // vão vertical entre nós da mesma coluna
    BAND_TIT: 28,       // altura do rótulo da faixa
    BAND_PAD: 14,       // respiro no pé da faixa
    BAND_GAP: 6,        // vão entre faixas
    CORR: 12,           // passo entre pistas do corredor (desvios longos/retornos)
    DEST_W: 212,        // largura da coluna de destinos
    FOOT_TIT: 26,       // altura do título do rodapé
    FOOT_GAP: 12,
    FS_LAB: 10.5,       // corpo do rótulo da linha
    MAXW_NODE: 250,
    MAXW_TIRA: 2180,    // largura máxima de uma tira antes de quebrar a faixa
    MAXCOL: 9,          // nº máximo de colunas numa tira
    MINW_CANVAS: 1180
  };

  // base de cada tipo de nó: [largura, altura da arte]
  var SZ = {
    well:  [112, 86],  pump: [126, 62], tank: [160, 98],  eq:   [184, 92],
    big:   [206, 118], vas:  [148, 76], filt: [122, 78],  skid: [196, 88],
    term:  [186, 0]
  };

  /* =========================================================================
     1. UTILIDADES
     ========================================================================= */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  // chave de comparação: sem acento, sem pontuação, maiúscula
  function semAcento(s) {
    s = String(s == null ? '' : s);
    return s.normalize ? s.normalize('NFD').replace(/[̀-ͯ]/g, '') : s;
  }
  function key(s) { return semAcento(norm(s)).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  // tira o comentário entre parênteses no fim do texto: 8" AB-EXIST (header) -> 8" AB-EXIST
  function sinParen(s) { return norm(String(s == null ? '' : s).replace(/\s*\([^()]*\)\s*$/, '')); }
  // largura de um texto, em px. Usa a medição real do navegador (canvas 2D) e
  // cai numa estimativa por nº de caracteres fora dele. Sem isto, o rótulo
  // "cabe" na conta e não cabe na tela.
  var _mc = null, _mcache = {};
  var FBODY = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  var FHEAD = '"Barlow Condensed", ' + FBODY;
  function tw(t, fs, w, head) {
    t = String(t == null ? '' : t);
    if (!t) return 0;
    if (typeof document !== 'undefined') {
      var k = (w || 700) + '|' + fs + '|' + (head ? 'h' : 'b') + '|' + t;
      if (_mcache[k] != null) return _mcache[k];
      try {
        if (!_mc) _mc = document.createElement('canvas').getContext('2d');
        _mc.font = (w || 700) + ' ' + fs + 'px ' + (head ? FHEAD : FBODY);
        return (_mcache[k] = _mc.measureText(t).width);
      } catch (e) { /* segue na estimativa */ }
    }
    return t.length * fs * 0.58;
  }
  // quebra por largura real, não por nº de caracteres
  function quebraPx(t, maxPx, fs, w, lim, head) {
    t = norm(t); if (!t) return [];
    var ws = t.split(' '), out = [], cur = '';
    for (var i = 0; i < ws.length; i++) {
      var c = cur ? cur + ' ' + ws[i] : ws[i];
      if (tw(c, fs, w, head) > maxPx && cur) { out.push(cur); cur = ws[i]; } else cur = c;
    }
    if (cur) out.push(cur);
    if (out.length > lim) {
      out = out.slice(0, lim);
      var last = out[lim - 1];
      while (last.length > 2 && tw(last + '…', fs, w, head) > maxPx) last = last.slice(0, -1);
      out[lim - 1] = last + '…';
    }
    // corta o que ainda estoura
    return out.map(function (x) {
      while (x.length > 2 && tw(x, fs, w, head) > maxPx) x = x.slice(0, -2) + '…';
      return x;
    });
  }

  /* =========================================================================
     2. FLUIDO DE UMA LINHA
     Deriva o código de fluido do TAG (o TAG da Cocamar traz o DN na frente:
     `8" AB-233-PEAD`, `25 ACL-010-ET.40`, `3"CD-178-ET.04`). Quando o TAG não
     diz (TAG nulo, ou TAG descritivo como `dreno ...`), cai no `servico`.
     ========================================================================= */
  var SERV_WORD = [
    [/\bcip\b/i, 'CIP'], [/desmineralizada/i, 'AD'],
    [/agua\s*bruta|agua\s*de\s*consumo/i, 'AB'], [/abrandada|permeado/i, 'AA'],
    [/agua\s*de\s*resfriamento|torres?\b/i, 'CTW'],
    [/filtrada/i, 'AF'], [/industrial|clorada/i, 'AI'], [/potavel/i, 'AP'],
    [/superaquecid/i, 'VPS'], [/vapor/i, 'VP'], [/condensado/i, 'CD'],
    [/reuso/i, 'REU'], [/concentrado/i, 'CON'], [/degomado/i, 'ODG'],
    [/hexano/i, 'HEX'], [/clorid/i, 'ACL'], [/soda/i, 'SD'],
    [/citrico/i, 'ACC'], [/hipoclorito/i, 'HIP'], [/coagulante/i, 'COA'],
    [/efluente/i, 'EFI'], [/respiro|vapores|vent/i, 'VENT'],
    [/produto\s*quimico|dosagem/i, 'PQ'], [/dreno|purga/i, 'DR']
  ];
  // o que parece código mas não é fluido
  var NAOFLUIDO = { PEAD: 1, EXISTENTE: 1, LINHA: 1, DRENO: 1, DESCAR: 1, DESCARGA: 1,
    RESPIR: 1, RESPIRO: 1, PERMEA: 1, PERMEADO: 1, INTERL: 1, INTERLIGACAO: 1, ET: 1, C: 1 };

  function fluidoDa(l, fluidos) {
    var t = norm(l.tag), s;
    if (t) {
      // remove o DN da frente: 8" / 1.1/2" / 3/4" / 25 / 200 mm / 1 1/2"
      s = t.replace(/^\s*\d+(?:[.,]\d+)?(?:\s*\d+\s*\/\s*\d+)?(?:\s*\/\s*\d+)?\s*(?:"|mm)?\s*/i, '');
      var m = /^([A-Za-z]{1,8})/.exec(s);
      if (m) {
        var c = m[1].toUpperCase();
        if (fluidos[c]) return c;
        if (!NAOFLUIDO[c]) { /* código desconhecido: segue para o serviço */ }
      }
    }
    var sv = norm(l.servico);
    var mm = /\(([A-Z]{2,5})\)/.exec(sv);
    if (mm && fluidos[mm[1]]) return mm[1];
    var svp = semAcento(sv);
    for (var i = 0; i < SERV_WORD.length; i++) {
      if (SERV_WORD[i][0].test(svp) && fluidos[SERV_WORD[i][1]]) return SERV_WORD[i][1];
    }
    return 'GER';
  }

  /* =========================================================================
     3. TIPO DE UM EQUIPAMENTO (pelo prefixo do TAG e pelo nome)
     ========================================================================= */
  var PREF = {
    BOM: 'pump', BSB: 'well', BDS: 'pump', BR: 'pump',
    TNQ: 'tank', TQ: 'tank',
    GV: 'big', TV: 'big',
    DV: 'vas', DSP: 'vas',
    OSM: 'eq', UFL: 'filt', ME: 'eq', MEL: 'eq', MX: 'eq',
    SPA: 'skid', CLR: 'eq', LM: 'eq', P6: 'well'
  };
  function tipoEq(e) {
    var t = norm(e.tag), n = (norm(e.nome) + ' ' + norm(e.servico)).toLowerCase();
    var m = /^([A-Za-z]{1,3})/.exec(t);
    if (m && PREF[m[1].toUpperCase()]) {
      var k = PREF[m[1].toUpperCase()];
      if (k === 'pump' && /submers|po[çc]o/.test(n)) return 'well';
      return k;
    }
    if (/bomba/.test(n)) return /submers/.test(n) ? 'well' : 'pump';
    if (/tanque|bacia|caixa|reservat/.test(n)) return 'tank';
    if (/caldeira|torre/.test(n)) return 'big';
    if (/filtro|abrandador|osmose/.test(n)) return 'filt';
    if (/skid|plataforma|distribuidor|medidor|canaleta/.test(n)) return 'skid';
    if (/vaso|desaerador|pote/.test(n)) return 'vas';
    return 'eq';
  }

  /* =========================================================================
     4. TERMINAIS EXTERNOS — canonização dos textos de destino/origem
     ========================================================================= */
  var TERMCAN = [
    [/^atm$|^atmosfera|^respiro$/i, 'Atmosfera / respiro'],
    [/funil|canaleta|descarga\s*livre/i, 'Funil / canaleta (dreno aberto)'],
    [/destino\s*n[ãa]o\s*indicad/i, 'Destino não indicado na folha'],
    [/^amostra/i, 'Amostragem'],
    [/^bocal\s*reserva/i, 'Bocal reserva'],
    [/^[aá]guas?\s*pluviais/i, 'Águas pluviais'],
    [/^divisa\s*existente/i, 'Divisa existente / novo'],
    [/sistema\s*preventivo/i, 'Sistema preventivo de incêndio']
  ];
  function canTerm(txt) {
    var t = sinParen(txt) || norm(txt);
    for (var i = 0; i < TERMCAN.length; i++) if (TERMCAN[i][0].test(t)) return TERMCAN[i][1];
    // texto de destino do próprio desenho: mantém a grafia, só limpa
    return t.replace(/^(para|vem\s*d[eao]|vai\s*para)\s+/i, '');
  }

  /* =========================================================================
     5. MODELO — monta nós e arestas a partir das folhas
     ========================================================================= */
  function modelo(opt) {
    var folhas = opt.folhas || [], fluidos = opt.fluidos || {};
    var faixas = (opt.faixas || []).map(function (f, i) {
      return { id: f.id || ('F' + i), titulo: f.titulo || f.id, folhas: (f.folhas || []).slice() };
    });

    // --- qual faixa cada folha ocupa; folha não declarada entra numa faixa própria
    var bandOf = {};
    faixas.forEach(function (b) { b.folhas.forEach(function (fo) { bandOf[fo] = b.id; }); });
    folhas.forEach(function (d) {
      if (!bandOf[d.folha]) {
        var b = { id: 'auto:' + d.folha, titulo: norm(d.titulo) || d.folha, folhas: [d.folha] };
        faixas.push(b); bandOf[d.folha] = b.id;
      }
    });
    var byId = {}; faixas.forEach(function (b) { byId[b.id] = b; });

    // --- índices de busca
    var EQ = {}, EQN = {}, LN = {}, LNB = {};
    var nodes = {}, order = [];

    function addNode(n) { if (!nodes[n.id]) { nodes[n.id] = n; order.push(n.id); } return nodes[n.id]; }

    folhas.forEach(function (d) {
      (d.equipamentos || []).forEach(function (e, i) {
        var tag = norm(e.tag), nome = norm(e.nome);
        var id = 'E:' + (tag || (d.folha + '#' + i));
        var n = addNode({
          id: id, t: 'eq', kind: tipoEq(e), tag: tag || nome, rot: tag || nome,
          nome: nome, servico: norm(e.servico), unidade: norm(e.unidade),
          notas: norm(e.notas), folha: d.folha, band: bandOf[d.folha], sb: e.sb || null, sy: e.sy || null,
          inL: [], outL: []
        });
        if (tag) { EQ[key(tag)] = n; EQ[key(sinParen(tag))] = n; }
        if (nome) EQN[key(nome)] = EQN[key(nome)] || n;
      });
    });

    var linhas = [];
    folhas.forEach(function (d) {
      (d.linhas || []).forEach(function (l, i) {
        var o = {
          uid: d.folha + ':' + i, folha: d.folha, band: bandOf[d.folha],
          tag: norm(l.tag), dn: norm(l.dn), servico: norm(l.servico),
          de: norm(l.de), para: norm(l.para), notas: norm(l.notas),
          valvulas: l.valvulas || [], instrumentos: l.instrumentos || [],
          fluido: fluidoDa(l, fluidos), sb: l.sb || null, sy: l.sy || null
        };
        o.rot = o.tag || (o.dn ? o.dn + ' (sem TAG)' : '(linha sem TAG)');
        linhas.push(o);
        if (o.tag) {
          LN[key(o.tag)] = LN[key(o.tag)] || o;
          LNB[key(sinParen(o.tag))] = LNB[key(sinParen(o.tag))] || o;
        }
      });
    });

    // --- limites de bateria, por TAG de linha
    var LIM = {};
    folhas.forEach(function (d) {
      (d.limites || []).forEach(function (x) {
        var k = key(sinParen(x.linha));
        if (!k) return;
        (LIM[k] = LIM[k] || []).push({
          entra_em: norm(x.entra_em), valvula: norm(x.valvula),
          criterio: norm(x.criterio), folha: d.folha
        });
      });
    });

    /* --- resolução de `de` / `para` ------------------------------------- */
    // divide listas: "BOM-5101 / BOM-5102", "LM-30 e LM-31", "A, B e C"
    function pedacos(t) {
      var a = [norm(t)];
      var p = norm(t).split(/\s*(?:\/|\be\b|,)\s*/i).map(norm).filter(Boolean);
      if (p.length > 1) a = a.concat(p);
      var sp = sinParen(t); if (sp && sp !== norm(t)) a.push(sp);
      return a;
    }
    function achaEq(t) {
      var ps = pedacos(t);
      for (var i = 0; i < ps.length; i++) {
        var k = key(ps[i]);
        if (EQ[k]) return EQ[k];
        if (EQN[k]) return EQN[k];
      }
      // texto do desenho que traz o nome/TAG do equipamento no meio de uma frase
      // ("Bacia da torre ... — descarga livre", "... até a PLATAFORMA ANALÍTICA"): vale o maior nome contido
      var kt = key(t), best = null, bl = 0;
      if (kt.length > 5) {
        for (var q in EQ) if (q.length >= 5 && q.length > bl && kt.indexOf(q) >= 0) { best = EQ[q]; bl = q.length; }
        for (var q2 in EQN) if (q2.length >= 6 && q2.length > bl && kt.indexOf(q2) >= 0) { best = EQN[q2]; bl = q2.length; }
      }
      return best;
    }
    function achaLinha(t, excl) {
      var ps = pedacos(t);
      for (var i = 0; i < ps.length; i++) {
        var k = key(ps[i]);
        var o = LN[k] || LNB[k];
        if (o && o !== excl) return o;
      }
      return null;
    }
    var termIds = {};
    function termNode(txt, lado, band) {
      var lbl = canTerm(txt);
      var id = 'T' + (lado === 'src' ? '<' : '>') + band + '|' + key(lbl);
      var n = nodes[id];
      if (!n) {
        n = addNode({
          id: id, t: 'term', kind: 'term', tag: lbl, rot: lbl, nome: lbl, servico: '',
          lado: lado, band: band, folha: null, textos: [], inL: [], outL: []
        });
      }
      if (n.textos.indexOf(norm(txt)) < 0 && norm(txt) !== lbl) n.textos.push(norm(txt));
      return n;
    }

    // resolve um lado de uma linha para um nó; `lado` = 'src' | 'dst'
    function resolve(txt, lado, lin, prof) {
      if (!norm(txt)) return termNode(lado === 'src' ? 'Origem não indicada na folha'
        : 'Destino não indicado na folha', lado, lin.band);
      var e = achaEq(txt);
      if (e) return e;
      var p = achaLinha(txt, lin);
      if (p && (prof || 0) < 4) {
        // derivação: a origem de um ramal é a origem da linha-mãe; o destino de um
        // ramal que descarrega em outra linha é o destino da linha-mãe.
        return resolve(lado === 'src' ? p.de : p.para, lado, p, (prof || 0) + 1);
      }
      return termNode(txt, lado, lin.band);
    }

    /* --- arestas ------------------------------------------------------- */
    // destinos "sumidouro": não merecem uma seta própria no desenho; a linha
    // vai para o rodapé, como no alvo ("ramais, purgas, drenos e interligações")
    var SUMIDOURO = {
      'Atmosfera / respiro': 1, 'Funil / canaleta (dreno aberto)': 1,
      'Destino não indicado na folha': 1, 'Origem não indicada na folha': 1,
      'Amostragem': 1, 'Bocal reserva': 1
    };
    function pol(dn) {                     // diâmetro em polegadas, aproximado
      var t = norm(dn); if (!t) return 99;
      if (/mm/i.test(t) || /^\d{2,3}$/.test(t)) return (parseFloat(t) || 99) / 25.4;
      var m = /^(\d+)(?:[.,](\d+))?(?:\s+|\s*)?(?:(\d+)\s*\/\s*(\d+))?/.exec(t);
      if (!m) return 99;
      var v = parseFloat(m[1]) || 0;
      if (m[3]) v += (+m[3]) / (+m[4] || 1);
      else if (m[2]) v = parseFloat(m[1] + '.' + m[2]);
      // 1.1/2" na grafia da Cocamar = 1 1/2"
      var f = /^\d+[.,](\d+)\s*\/\s*(\d+)/.exec(t);
      if (f) v = parseInt(t, 10) + (+f[1]) / (+f[2]);
      return v || 99;
    }

    var rawE = [], rest = [];
    linhas.forEach(function (l) {
      var a = resolve(l.de, 'src', l, 0), b = resolve(l.para, 'dst', l, 0);
      if (!a || !b || a === b) { l._rest = 1; rest.push(l); return; }
      // nenhum dos dois lados é equipamento: não há o que desenhar
      if (a.t === 'term' && b.t === 'term' && (!opt.completo || (!norm(l.de) && !norm(l.para)))) { l._rest = 1; rest.push(l); return; }
      // purga, dreno, respiro e amostragem de pequeno diâmetro vão ao rodapé
      if ((b.t === 'term' && SUMIDOURO[b.rot] || a.t === 'term' && SUMIDOURO[a.rot]) && pol(l.dn) <= 2.01) {
        l._rest = 1; rest.push(l); return;
      }
      // aresta entre faixas: o lado de fora vira terminal nomeado desta faixa
      if (a.t === 'eq' && b.t === 'eq' && a.band !== b.band) {
        var e1 = { l: l, a: a, b: termNode('→ ' + b.rot, 'dst', a.band), cross: 1 };
        var e2 = { l: l, a: termNode('← ' + a.rot, 'src', b.band), b: b, cross: 1 };
        rawE.push(e1); rawE.push(e2); return;
      }
      if (a.band !== b.band) {
        // terminal de uma faixa com equipamento de outra: fica na faixa do equipamento
        var bd = a.t === 'eq' ? a.band : b.band;
        if (a.t !== 'eq') a = termNode(a.textos[0] || a.rot, 'src', bd);
        if (b.t !== 'eq') b = termNode(b.textos[0] || b.rot, 'dst', bd);
      }
      rawE.push({ l: l, a: a, b: b, cross: 0 });
    });

    // --- junta arestas iguais (mesmo par, mesmo fluido) numa só seta
    var mapE = {}, edges = [];
    rawE.forEach(function (e) {
      var k = e.a.id + '>>' + e.b.id + '|' + e.l.fluido;
      var g = mapE[k];
      if (!g) {
        g = mapE[k] = { id: 'G' + edges.length, a: e.a, b: e.b, f: e.l.fluido,
          band: e.a.t === 'eq' ? e.a.band : e.b.band, lin: [], cross: e.cross };
        edges.push(g);
      }
      g.lin.push(e.l);
      // sucção / recalque no corpo do equipamento
      if (e.a.t === 'eq' && e.a.outL.indexOf(e.l) < 0) e.a.outL.push(e.l);
      if (e.b.t === 'eq' && e.b.inL.indexOf(e.l) < 0) e.b.inL.push(e.l);
      e.l.desenhada = 1;
    });

    // linhas que não viraram seta vão para o rodapé
    linhas.forEach(function (l) { if (!l.desenhada && !l._rest) rest.push(l); });

    var folhaTit = {};
    folhas.forEach(function (d) {
      folhaTit[d.folha] = d.folha + (d.rev ? ' ' + d.rev : '') +
        (norm(d.titulo) ? ' · ' + norm(d.titulo) : '');
    });

    return { faixas: faixas, byId: byId, nodes: nodes, order: order,
      edges: edges, linhas: linhas, rest: rest, LIM: LIM, bandOf: bandOf,
      folhaTit: folhaTit };
  }

  /* =========================================================================
     6. MEDIÇÃO DOS NÓS
     ========================================================================= */
  /* Algumas folhas trazem, no lugar do TAG, a descrição do trecho
     ("não indicado na folha linha de vapor GV-1001 -> DSP-1003"). Isso é nota,
     não TAG: no desenho vira "(sem TAG)" e o texto inteiro fica no tooltip. */
  var FRASE = /\s(de|da|do|na|no|para|nao|não|linha|entre|sem|com)\s/i;
  function tagVis(l) {
    var t = sinParen(l.tag);
    if (!t) return '';
    if (t.length > 32 || FRASE.test(t)) return '';
    return t;
  }
  // o campo dn também vem preenchido com frase ("não indicado na folha"):
  // só vale como diâmetro o que começa por número
  function dnVis(l) {
    var d = norm(l.dn);
    return /^\d/.test(d) && d.length <= 12 ? d : '';
  }
  // como a linha aparece sobre a seta / na ficha / na caixa de destino
  function rotLin(l, curto) {
    var t = tagVis(l), d = dnVis(l);
    if (!t) return d ? d + (curto ? ' s/TAG' : ' (sem TAG)') : (curto ? 's/TAG' : '(sem TAG)');
    if (!/["']|mm/.test(t) && d) t = d + ' ' + t;
    return t;
  }
  function rotuloEx(l, dir) {
    return (dir === 'in' ? 'suc. ' : 'rec. ') + rotLin(l, 1);
  }
  function medir(n) {
    var base = SZ[n.kind] || SZ.eq, w = base[0], art = base[1];
    if (n.t === 'term') {
      n.ex = [];
      w = Math.max(150, Math.min(K.MAXW_NODE, tw(n.rot, 12, 800, 1) + 20));
      n.rotLinhas = quebraPx(n.rot, w - 16, 12, 800, 3, 1);
      n.w = w; n.h = 14 + n.rotLinhas.length * 14.5; n.art = 0;
      return n;
    }
    // sucção e recalque
    var ex = [];
    n.inL.slice(0, 3).forEach(function (l) { ex.push(['in', l, rotuloEx(l, 'in')]); });
    n.outL.slice(0, 3).forEach(function (l) { ex.push(['out', l, rotuloEx(l, 'out')]); });
    if (n.inL.length > 3) ex.push(['n', null, '+' + (n.inL.length - 3) + ' sucções']);
    if (n.outL.length > 3) ex.push(['n', null, '+' + (n.outL.length - 3) + ' recalques']);
    n.ex = ex;
    var srv = n.servico || n.nome;
    var wNeed = Math.max.apply(null, [tw(n.rot, 13.4, 800, 1) + 12]
      .concat(ex.map(function (e) { return tw(e[2], K.FS_LAB, 700) + 12; })));
    w = Math.max(w, Math.min(K.MAXW_NODE, wNeed));
    n.srvLinhas = quebraPx(srv, w - 10, 10, 400, 2);
    n.w = w;
    n.h = art + 3 + 16 + n.srvLinhas.length * 12 + ex.length * 14 + 4;
    n.art = art;
    return n;
  }

  /* =========================================================================
     7. LAYOUT
     7.1 nós e arestas de cada faixa
     7.2 coluna de cada nó (caminho mais longo)
     7.3 quebra da faixa em TIRAS quando ela fica larga demais
     7.4 ordenação dentro da coluna (baricentro)
     7.5 posições
     ========================================================================= */
  function layout(M, opt) {
    var nodes = M.nodes, faixas = M.faixas;

    /* ---- 7.1 nós por faixa ---- */
    faixas.forEach(function (b) { b.nos = []; b.edges = []; });
    M.order.forEach(function (id) {
      var n = nodes[id], b = M.byId[n.band];
      if (b) b.nos.push(n);
    });
    M.edges.forEach(function (e) { var b = M.byId[e.band]; if (b) b.edges.push(e); });

    // nó que nenhuma linha legível liga a nada sai do desenho e vai ao rodapé
    faixas.forEach(function (b) {
      var usado = {};
      b.edges.forEach(function (e) { usado[e.a.id] = 1; usado[e.b.id] = 1; });
      b.orfaos = b.nos.filter(function (n) { return !usado[n.id]; });
      b.nos = b.nos.filter(function (n) { return usado[n.id]; });
      b.nos.forEach(medir);
    });

    /* ---- 7.2 coluna: caminho mais longo, ignorando arestas de retorno ---- */
    faixas.forEach(function (b) {
      var adj = {}, indeg = {}, has = {};
      b.nos.forEach(function (n) { adj[n.id] = []; indeg[n.id] = 0; has[n.id] = n; });
      var st = {}, don = {}, out = {};
      b.edges.forEach(function (e) { (out[e.a.id] = out[e.a.id] || []).push(e); e.back = 0; });
      function dfs(id) {
        st[id] = 1;
        (out[id] || []).forEach(function (e) {
          if (st[e.b.id]) { e.back = 1; return; }
          if (!don[e.b.id]) dfs(e.b.id);
        });
        st[id] = 0; don[id] = 1;
      }
      b.nos.forEach(function (n) { if (!don[n.id]) dfs(n.id); });

      b.edges.forEach(function (e) {
        if (e.back || !has[e.a.id] || !has[e.b.id]) return;
        if (e.b.t === 'term' && e.b.lado === 'dst') return;   // destino não entra no ranking
        adj[e.a.id].push(e.b.id); indeg[e.b.id]++;
      });
      var rank = {}, q = [], qi = 0;
      b.nos.forEach(function (n) { rank[n.id] = 0; if (!indeg[n.id]) q.push(n.id); });
      while (qi < q.length) {
        var id = q[qi++];
        adj[id].forEach(function (t) {
          if (rank[t] < rank[id] + 1) rank[t] = rank[id] + 1;
          if (--indeg[t] === 0) q.push(t);
        });
      }
      b.nos.forEach(function (n) { if (indeg[n.id] > 0) rank[n.id] = Math.max(rank[n.id], 1); });

      var maxR = 0;
      b.nos.forEach(function (n) {
        if (n.t === 'term' && n.lado === 'dst') { n.col = -1; return; }
        n.col = rank[n.id]; if (n.col > maxR) maxR = n.col;
      });
      b.ncol = maxR + 1;
    });

    /* ---- 7.3 tiras ---- */
    var tiras = [];
    faixas.forEach(function (b, bi) {
      if (!b.nos.length) { b.tiras = []; return; }
      var cw = [], c;
      for (c = 0; c < b.ncol; c++) cw[c] = 60;
      b.nos.forEach(function (n) { if (n.col >= 0) cw[n.col] = Math.max(cw[n.col], n.w); });
      var corte = [], acc = 0, cnt = 0, r0 = 0;
      for (c = 0; c < b.ncol; c++) {
        var add = cw[c] + (cnt ? K.GUT : 0);
        if (cnt && (acc + add > K.MAXW_TIRA || cnt >= K.MAXCOL)) {
          corte.push([r0, c - 1]); r0 = c; acc = cw[c]; cnt = 1;
        } else { acc += add; cnt++; }
      }
      corte.push([r0, b.ncol - 1]);
      b.tiras = corte.map(function (rg, i) {
        var t = { band: b, bi: bi, i: i, r0: rg[0], r1: rg[1], ncol: rg[1] - rg[0] + 1,
          titulo: b.titulo + (i ? ' — continuação ' + (i + 1) : ''),
          primeira: i === 0, nos: [], edges: [], dst: [] };
        tiras.push(t); return t;
      });
    });
    function tiraDe(b, c) {
      for (var i = 0; i < b.tiras.length; i++) if (c >= b.tiras[i].r0 && c <= b.tiras[i].r1) return b.tiras[i];
      return b.tiras[0];
    }

    /* ---- 7.4 religa as arestas que mudam de tira; clona os destinos ---- */
    function termNovo(id, lado, rot, bandId) {
      var n = nodes[id];
      if (!n) {
        n = nodes[id] = { id: id, t: 'term', kind: 'term', tag: rot, rot: rot, nome: rot,
          servico: '', lado: lado, band: bandId, folha: null, textos: [], inL: [], outL: [],
          proxy: 1, chegam: [] };
        M.order.push(id); medir(n);
      }
      return n;
    }
    var edges2 = [];
    faixas.forEach(function (b) {
      b.nos.forEach(function (n) {
        if (n.col < 0) return;
        n.tira = tiraDe(b, n.col); n.lcol = n.col - n.tira.r0; n.tira.nos.push(n);
      });
      b.edges.forEach(function (e) {
        var ta = e.a.tira;
        if (!ta) return;
        if (e.b.col === -1) {                      // destino: clone na tira da origem
          var cid = 'D|' + ta.bi + '.' + ta.i + '|' + e.b.id;
          var cl = termNovo(cid, 'dst', e.b.rot, e.b.band);
          cl.textos = e.b.textos; cl.origem = e.b;
          cl.col = -1; cl.tira = ta;
          if (ta.dst.indexOf(cl) < 0) ta.dst.push(cl);
          e.b = cl; e.tira = ta; edges2.push(e); return;
        }
        var tb = e.b.tira;
        if (ta === tb) { e.tira = ta; edges2.push(e); return; }
        // atravessa tiras: vira um destino na tira de origem e uma origem na de destino
        var pd = termNovo('P>' + ta.bi + '.' + ta.i + '|' + key(e.b.rot), 'dst', '→ ' + e.b.rot, e.b.band);
        pd.col = -1; pd.tira = ta; if (ta.dst.indexOf(pd) < 0) ta.dst.push(pd);
        var ps = termNovo('P<' + tb.bi + '.' + tb.i + '|' + key(e.a.rot), 'src', '← ' + e.a.rot, e.a.band);
        ps.col = tb.r0; ps.lcol = 0; ps.tira = tb; if (tb.nos.indexOf(ps) < 0) tb.nos.push(ps);
        edges2.push({ id: e.id + 'a', a: e.a, b: pd, f: e.f, lin: e.lin, cross: 1, tira: ta });
        edges2.push({ id: e.id + 'b', a: ps, b: e.b, f: e.f, lin: e.lin, cross: 1, tira: tb });
      });
    });
    M.edges = edges2;
    tiras.forEach(function (t) { t.dst.forEach(function (n) { n.chegam = []; }); });
    edges2.forEach(function (e) { e.tira.edges.push(e); if (e.b.col === -1) e.b.chegam.push(e); });
    M.tiras = tiras;

    /* ---- 7.5 ordenação dentro da coluna (baricentro) ---- */
    tiras.forEach(function (t) {
      var cols = [], c;
      for (c = 0; c < t.ncol; c++) cols[c] = [];
      t.nos.forEach(function (n) { cols[Math.max(0, Math.min(t.ncol - 1, n.lcol))].push(n); });
      t.cols = cols;
      cols.forEach(function (cl) { cl.forEach(function (n, i) { n.pos = i; }); });
      var prd = {}, suc = {};
      t.edges.forEach(function (e) {
        (prd[e.b.id] = prd[e.b.id] || []).push(e.a);
        (suc[e.a.id] = suc[e.a.id] || []).push(e.b);
      });
      function bary(n, tbl) {
        var l = tbl[n.id]; if (!l || !l.length) return n.pos;
        var s = 0, k = 0;
        l.forEach(function (m) { if (m.col >= 0) { s += m.pos; k++; } });
        return k ? s / k : n.pos;
      }
      for (var it = 0; it < 4; it++) {
        for (var c2 = 1; c2 < cols.length; c2++) {
          cols[c2].sort(function (x, y) { return bary(x, prd) - bary(y, prd) || x.pos - y.pos; });
          cols[c2].forEach(function (n, i) { n.pos = i; });
        }
        for (var c3 = cols.length - 2; c3 >= 0; c3--) {
          cols[c3].sort(function (x, y) { return bary(x, suc) - bary(y, suc) || x.pos - y.pos; });
          cols[c3].forEach(function (n, i) { n.pos = i; });
        }
      }
      // destinos ordenados por fluido, depois por rótulo: agrupa o que vai junto
      var fdst = {};
      t.edges.forEach(function (e) { if (e.b.col === -1) (fdst[e.b.id] = fdst[e.b.id] || {})[e.f] = 1; });
      t.dst.forEach(function (n) { n.fl = Object.keys(fdst[n.id] || {}).sort(); });
      t.dst.sort(function (x, y) {
        return (x.fl[0] || 'zz').localeCompare(y.fl[0] || 'zz') || x.rot.localeCompare(y.rot);
      });
    });

    /* ---- 7.6 largura das colunas e da tela ---- */
    var larg = 0;
    tiras.forEach(function (t) {
      t.cw = t.cols.map(function (cl) {
        return cl.reduce(function (m, n) { return Math.max(m, n.w); }, 60);
      });
      var s = t.cw.reduce(function (a, v) { return a + v; }, 0) + Math.max(0, t.cols.length - 1) * K.GUT;
      larg = Math.max(larg, s);
    });
    var W = Math.ceil(Math.max(K.MINW_CANVAS, K.MARGEM_X * 2 + larg + K.GUT + K.DEST_W));
    var destX = W - K.MARGEM_X - K.DEST_W;

    /* ---- 7.7 posições ---- */
    var y = 10;
    tiras.forEach(function (t) {
      if (!t.nos.length && !t.dst.length) { t.vazia = 1; return; }
      var nback = 0, nlong = 0;
      t.edges.forEach(function (e) {
        var ca = e.a.lcol, cb = e.b.col === -1 ? t.ncol : e.b.lcol;
        if (cb <= ca) nback++; else if (cb > ca + 1) nlong++;
      });
      t.nback = Math.min(10, nback); t.nlong = Math.min(10, nlong);
      t.corrTop = t.nback * K.CORR;
      t.corrBot = t.nlong * K.CORR;

      t.y0 = y;
      t.top = y + K.BAND_TIT + (t.corrTop ? t.corrTop + 8 : 0);

      var x = K.MARGEM_X, cx = [];
      t.cols.forEach(function (cl, c) { cx[c] = x; x += t.cw[c] + K.GUT; });
      t.cx = cx;
      t.gut = [];
      t.cols.forEach(function (cl, c) {
        t.gut[c] = [cx[c] + t.cw[c], (c + 1 < cx.length ? cx[c + 1] : destX)];
      });

      // x de cada nó; a coluna de destinos entra como última coluna virtual
      t.cols.forEach(function (cl, c) {
        cl.forEach(function (n) { n.x = Math.round(cx[c] + (t.cw[c] - n.w) / 2); });
      });
      t.dst.forEach(function (n) { n.w = K.DEST_W; medirDest(n); n.x = destX; });

      var pilhas = t.cols.concat([t.dst]);
      // empilhamento inicial: tudo encostado no topo da tira
      pilhas.forEach(function (cl) {
        var yy = t.top;
        cl.forEach(function (n) { n.y = Math.round(yy); yy += n.h + K.VGAP; });
      });

      /* Relaxação vertical. Sem ela, toda coluna começa no topo e uma coluna
         comprida (um banco de 15 bombas dosadoras, por exemplo) deixa o resto
         da tira vazio, com setas atravessando o vazio na diagonal. Aqui cada nó
         é puxado para a altura média dos vizinhos a que está ligado e a coluna
         é reempacotada preservando a ordem — a ordem é o que mantém as setas
         sem cruzamento, então ela nunca muda. */
      var prd2 = {}, suc2 = {};
      t.edges.forEach(function (e) {
        (prd2[e.b.id] = prd2[e.b.id] || []).push(e.a);
        (suc2[e.a.id] = suc2[e.a.id] || []).push(e.b);
      });
      function empacota(cl, tbl) {
        var yy = t.top;
        cl.forEach(function (n) {
          var ns = tbl[n.id] || [], s = 0, k = 0;
          ns.forEach(function (m) { if (m.y != null) { s += m.y + m.h / 2; k++; } });
          var alvo = k ? s / k - n.h / 2 : n.y;
          n.y = Math.round(Math.max(yy, alvo));
          yy = n.y + n.h + K.VGAP;
        });
      }
      function alturaTira() {
        var m = t.top;
        pilhas.forEach(function (cl) { cl.forEach(function (n) { m = Math.max(m, n.y + n.h); }); });
        return m - t.top;
      }
      var h0 = alturaTira();
      var guarda = [];
      pilhas.forEach(function (cl) { cl.forEach(function (n) { guarda.push([n, n.y]); }); });
      for (var itv = 0; itv < 4; itv++) {
        if (itv % 2 === 0) for (var ci = 1; ci < pilhas.length; ci++) empacota(pilhas[ci], prd2);
        else for (var cj = pilhas.length - 2; cj >= 0; cj--) empacota(pilhas[cj], suc2);
        // a relaxação só vale se não esticar a tira: espalhar para caber a média
        // dos vizinhos custa altura, e altura é o que torna o desenho ilegível.
        if (alturaTira() > h0 * 1.15) {
          guarda.forEach(function (g) { g[0].y = g[1]; });
          break;
        }
        guarda = [];
        pilhas.forEach(function (cl) { cl.forEach(function (n) { guarda.push([n, n.y]); }); });
      }

      var hmax = 0;
      pilhas.forEach(function (cl) {
        cl.forEach(function (n) { n.cx = n.x + n.w / 2; n.cy = n.y + n.h / 2; });
        if (cl.length) hmax = Math.max(hmax, cl[cl.length - 1].y + cl[cl.length - 1].h - t.top);
      });

      t.yrows = t.top + hmax;
      y = t.yrows + (t.corrBot ? t.corrBot + 8 : 0) + K.BAND_PAD;
      t.y1 = y;
      y += K.BAND_GAP;
    });
    M.tiras = tiras.filter(function (t) { return !t.vazia; });

    return { W: W, H: y, destX: destX };
  }

  function medirDest(n) {
    n.itens = (n.chegam || []).slice(0, 6);
    // o título vai em CAIXA ALTA (text-transform), então mede-se em caixa alta
    n.rotLinhas = quebraPx(n.rot.toUpperCase(), n.w - 20, 11.5, 800, 3, 1);
    var extra = (n.chegam || []).length > 6 ? 1 : 0;
    n.h = Math.ceil(5 + n.rotLinhas.length * 14.1 + 3 +
      (Math.max(1, n.itens.length) + extra) * 17.7 + 6);
  }

  /* =========================================================================
     8. ROTEAMENTO DAS SETAS
     Toda viagem horizontal acontece dentro de um vão (gutter) ou num corredor
     reservado; toda viagem vertical acontece dentro de um vão. Como nenhum nó
     ocupa vão nem corredor, por construção nenhuma seta corta uma caixa.
     ========================================================================= */
  function rotear(M, L) {
    M.tiras.forEach(function (t) {
      var laneG = {}, laneT = 0, laneB = 0;
      function pista(c) {           // pista dentro do vão c
        var g = t.gut[c] || [L.destX - K.GUT, L.destX];
        var n = Math.max(1, Math.floor((g[1] - g[0] - 18) / K.LANE));
        var i = (laneG[c] = (laneG[c] || 0) + 1) - 1;
        return g[0] + 9 + (i % n) * K.LANE;
      }
      t.edges.sort(function (x, y) {
        return (x.a.lcol - y.a.lcol) || ((x.a.pos || 0) - (y.a.pos || 0));
      });

      t.edges.forEach(function (e) {
        var A = e.a, B = e.b;
        var ca = A.lcol, cb = B.col === -1 ? t.ncol : B.lcol;
        var ay = Math.round(A.cy), by = Math.round(B.cy);
        var pts, ent = 'L';
        if (cb === ca + 1) {
          // colunas vizinhas: degrau simples dentro do vão
          var gx = pista(ca);
          if (Math.abs(ay - by) < 3) pts = [[A.x + A.w, ay], [B.x, by]];
          else pts = [[A.x + A.w, ay], [gx, ay], [gx, by], [B.x, by]];
        } else if (cb > ca + 1) {
          // desvio longo: desce ao corredor de baixo, anda, sobe
          var gx1 = pista(ca), gx2 = pista(cb - 1);
          var yc = t.yrows + 7 + ((laneB++) % (t.nlong || 1)) * K.CORR;
          pts = [[A.x + A.w, ay], [gx1, ay], [gx1, yc], [gx2, yc], [gx2, by], [B.x, by]];
        } else {
          // retorno (mesma coluna ou para a esquerda): sobe ao corredor de cima,
          // anda para a esquerda e entra pela DIREITA do destino
          var gxa = pista(ca);
          var gb = t.gut[cb] || [B.x + B.w + 8, B.x + B.w + 26];
          var gxb = Math.max(gb[0] + 7, Math.min(gb[1] - 7, B.x + B.w + 16));
          var yt = t.top - 9 - ((laneT++) % (t.nback || 1)) * K.CORR;
          pts = [[A.x + A.w, ay], [gxa, ay], [gxa, yt], [gxb, yt], [gxb, by], [B.x + B.w, by]];
          ent = 'R';
        }
        e.pts = pts; e.ent = ent;
      });
    });
  }

  /* =========================================================================
     9. RÓTULOS SOBRE A LINHA — colocação sem sobreposição
     ========================================================================= */
  function rotular(M, L) {
    var labs = [], ocup = [];
    // caixas ocupadas: todos os nós e todas as caixas de destino
    M.tiras.forEach(function (t) {
      t.nos.concat(t.dst).forEach(function (n) {
        ocup.push([n.x - 3, n.y - 3, n.x + n.w + 3, n.y + n.h + 3]);
      });
      // o rótulo da faixa também é texto: nenhum TAG pode cair em cima dele
      ocup.push([10, t.y0 + 2, 18 + tw(t.titulo.toUpperCase(), 13, 800, 1), t.y0 + 24]);
    });
    function cx(l) {
      var w = Math.max.apply(null, l.lines.map(function (t) { return tw(t, l.fs, 700); }));
      var x0 = l.anc === 'end' ? l.x - w : l.anc === 'middle' ? l.x - w / 2 : l.x;
      // +4 de cada lado: o halo branco de 3,4 px do texto também ocupa lugar
      return [x0 - 4, l.y - l.fs - 3, x0 + w + 4, l.y + (l.lines.length - 1) * (l.fs + 2) + 5];
    }
    // área total de sobreposição de uma caixa com tudo o que já está colocado
    function bate(a) {
      var s = 0;
      for (var i = 0; i < ocup.length; i++) {
        var p = ocup[i];
        var w = Math.min(a[2], p[2]) - Math.max(a[0], p[0]);
        if (w <= 0) continue;
        var h = Math.min(a[3], p[3]) - Math.max(a[1], p[1]);
        if (h <= 0) continue;
        s += w * h;
      }
      return s;
    }
    M.tiras.forEach(function (t0) {
      t0.edges.forEach(function (e) {
        if (!e.pts) return;
        var lines = [];
        e.lin.slice(0, 3).forEach(function (l) {
          if (!tagVis(l) && !dnVis(l)) return;   // nada a escrever sobre a linha
          lines.push(rotLin(l, 0));
        });
        if (e.lin.length > 3) lines.push('+' + (e.lin.length - 3) + ' linhas');
        if (!lines.length) return;
        /* O rótulo é um passageiro do próprio traçado: percorre-se a polilinha,
           amostrando pontos de cada segmento, e em cada ponto testam-se duas ou
           quatro posições (acima/abaixo num trecho horizontal, à direita/à
           esquerda num trecho vertical). Fica no primeiro lugar livre. Os
           candidatos saem na ordem "perto da origem primeiro", para que o TAG
           apareça onde a linha nasce, como no alvo. */
        var fs = K.FS_LAB, h = (lines.length - 1) * (fs + 2);
        var cand = [];
        for (var si = 1; si < e.pts.length; si++) {
          var a = e.pts[si - 1], bpt = e.pts[si];
          var horiz = Math.abs(bpt[0] - a[0]) >= Math.abs(bpt[1] - a[1]);
          var comp = Math.hypot(bpt[0] - a[0], bpt[1] - a[1]);
          var np = Math.max(1, Math.min(5, Math.round(comp / 90)));
          for (var pi = 0; pi < np; pi++) {
            var u = np === 1 ? (si === 1 && horiz ? 0.02 : 0.5) : (pi / (np - 1)) * 0.86 + 0.07;
            var px = a[0] + (bpt[0] - a[0]) * u, py = a[1] + (bpt[1] - a[1]) * u;
            if (horiz) {
              var dir = bpt[0] >= a[0] ? 1 : -1;
              cand.push({ x: px + 4 * dir, y: py - 6 - h, anc: dir > 0 ? 'start' : 'end', d: si * 10 + pi });
              cand.push({ x: px + 4 * dir, y: py + 13, anc: dir > 0 ? 'start' : 'end', d: si * 10 + pi + 1 });
            } else {
              cand.push({ x: px + 5, y: py - h / 2 + 4, anc: 'start', d: si * 10 + pi });
              cand.push({ x: px - 5, y: py - h / 2 + 4, anc: 'end', d: si * 10 + pi + 1 });
            }
          }
        }
        // último recurso: desliza para cima e para baixo ao longo dos vãos livres
        var p0 = e.pts[0], pm = e.pts[Math.min(1, e.pts.length - 1)];
        for (var k = 1; k <= 16; k++) {
          cand.push({ x: p0[0] + 5, y: p0[1] + 13 + k * 15, anc: 'start' });
          cand.push({ x: p0[0] + 5, y: p0[1] - 6 - h - k * 15, anc: 'start' });
          cand.push({ x: pm[0] + 5, y: pm[1] + 13 + k * 15, anc: 'start' });
          cand.push({ x: pm[0] - 5, y: pm[1] - 6 - h - k * 15, anc: 'end' });
        }
        // o primeiro lugar livre vence; se nenhum estiver livre, o menos ocupado
        var ok = null, melhor = null, mArea = Infinity;
        for (var i = 0; i < cand.length; i++) {
          var t = { f: e.f, lines: lines, fs: fs, x: cand[i].x, y: cand[i].y, anc: cand[i].anc };
          var a2 = bate(cx(t));
          if (!a2) { ok = t; break; }
          if (a2 < mArea) { mArea = a2; melhor = t; }
        }
        if (!ok) ok = melhor || { f: e.f, lines: lines, fs: fs, x: cand[0].x, y: cand[0].y, anc: cand[0].anc };
        ok.edge = e;
        labs.push(ok); ocup.push(cx(ok));
      });
    });
    return labs;
  }

  /* =========================================================================
     10. DESENHO
     ========================================================================= */
  var ARTE = {
    tank: '<svg class="fxart" viewBox="0 0 100 86"><rect x="12" y="14" width="76" height="62" rx="6" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2"/><ellipse cx="50" cy="14" rx="38" ry="8" fill="#eef4fa" stroke="#8fa6bd" stroke-width="2"/><rect x="12" y="52" width="76" height="24" rx="4" fill="#bcd3ea" opacity=".8"/></svg>',
    pump: '<svg class="fxart" viewBox="0 0 100 70"><rect x="6" y="48" width="88" height="14" rx="3" fill="#9db8d6"/><circle cx="46" cy="30" r="22" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2"/><circle cx="46" cy="30" r="8" fill="#8fa6bd"/><rect x="66" y="22" width="26" height="16" rx="3" fill="#c3d4e6" stroke="#8fa6bd" stroke-width="1.6"/></svg>',
    well: '<svg class="fxart" viewBox="0 0 70 86"><rect x="22" y="6" width="26" height="74" rx="4" fill="#eef4fa" stroke="#8fa6bd" stroke-width="2"/><rect x="29" y="40" width="12" height="30" rx="3" fill="#9db8d6"/><rect x="32" y="12" width="6" height="30" fill="#c3d4e6"/><ellipse cx="35" cy="80" rx="13" ry="4" fill="#bcd3ea"/></svg>',
    eq: '<svg class="fxart" viewBox="0 0 100 70"><rect x="8" y="10" width="84" height="52" rx="6" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2"/><rect x="18" y="20" width="28" height="32" rx="3" fill="#bcd3ea"/><rect x="54" y="20" width="28" height="32" rx="3" fill="#cfdcea"/></svg>',
    filt: '<svg class="fxart" viewBox="0 0 70 86"><rect x="16" y="10" width="38" height="66" rx="18" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2"/><rect x="22" y="30" width="26" height="30" fill="#bcd3ea" opacity=".85"/></svg>',
    vas: '<svg class="fxart" viewBox="0 0 100 60"><rect x="10" y="16" width="80" height="28" rx="14" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2"/><rect x="34" y="44" width="8" height="12" fill="#9db8d6"/><rect x="58" y="44" width="8" height="12" fill="#9db8d6"/></svg>',
    big: '<svg class="fxart" viewBox="0 0 100 86"><rect x="14" y="8" width="72" height="68" rx="6" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2.4"/><rect x="24" y="18" width="52" height="30" rx="4" fill="#e8b08a" opacity=".65"/><rect x="24" y="54" width="52" height="14" rx="3" fill="#bcd3ea"/><rect x="44" y="0" width="12" height="10" fill="#8fa6bd"/></svg>',
    skid: '<svg class="fxart" viewBox="0 0 100 64"><rect x="6" y="48" width="88" height="12" rx="3" fill="#9db8d6"/><circle cx="26" cy="32" r="14" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2"/><circle cx="52" cy="32" r="14" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2"/><circle cx="78" cy="32" r="14" fill="#dfe8f2" stroke="#8fa6bd" stroke-width="2"/></svg>'
  };

  /* Manifesto de imagens: aceita {TAG:'arq.webp'}, {TAG:{img:'arq.webp'}} e os
     envelopes mais prováveis ({equipamentos:{...}}, {tags:{...}}, {map:{...}}),
     porque quem gera o manifesto é outro processo. */
  function normEqimg(m) {
    if (!m || typeof m !== 'object') return {};
    var src = m.equipamentos || m.tags || m.map || m.eq || m;
    var out = {};
    Object.keys(src).forEach(function (k) {
      var v = src[k];
      if (typeof v === 'string') { out[k] = v; return; }
      if (v && typeof v === 'object') {
        var f = v.img || v.arquivo || v.file || v.src || v.png || v.webp;
        if (typeof f === 'string') out[k] = f;
      }
    });
    return out;
  }

  function draw(opt) {
    var box = typeof opt.box === 'string' ? document.querySelector(opt.box) : opt.box;
    if (!box) return null;
    var fluidos = opt.fluidos || {};
    var eqimg = normEqimg(opt.eqimg), base = opt.eqimgBase || '';
    var C = function (f) { return (fluidos[f] || { c: '#8a98a6' }).c; };

    var M = modelo(opt);
    var L = layout(M, opt);
    rotear(M, L);
    var labs = rotular(M, L);

    /* ---------- tooltips ---------- */
    var TIP = {}, nTip = 0;
    function regLin(l) {
      var k = 'L' + (++nTip);
      TIP[k] = { t: 'lin', l: l, lim: M.LIM[key(sinParen(l.tag))] || [] };
      return k;
    }
    function chip(l, tagName, txt) {
      var k = regLin(l);
      return '<' + tagName + ' class="fxlk" data-fx="' + k + '">' + esc(txt) + '</' + tagName + '>';
    }

    /* ---------- SVG: faixas, zonas, setas, rótulos ---------- */
    var ZCOR = ['#0b7fab', '#2e9b4f', '#7b4fd6', '#e07b00', '#c62828', '#13a89e', '#9c27b0', '#8a5a2b'];
    var zcor = {}, nz = 0;
    var bg = '', sv = '', zs = '';
    M.tiras.forEach(function (t) {
      bg += '<rect x="0" y="' + t.y0 + '" width="' + L.W + '" height="' + (t.y1 - t.y0) +
        '" fill="' + (t.bi % 2 ? '#f6f8fb' : '#fbfcfd') + '"/>' +
        '<line x1="0" y1="' + t.y0 + '" x2="' + L.W + '" y2="' + t.y0 + '" stroke="#c6d0db"/>' +
        '<text x="14" y="' + (t.y0 + 19) + '" font-size="13" font-weight="800" ' +
        'font-family="Barlow Condensed, system-ui, sans-serif" letter-spacing=".4" fill="' +
        (t.primeira ? '#e07b00' : '#9aa7b6') + '">' + esc(t.titulo.toUpperCase()) + '</text>';

      // zonas por folha (botão "Ver subsistemas")
      var porFolha = {};
      if (opt.zona === 'sb') {
        t.nos.forEach(function (n) {
          if (n.t !== 'eq' || /PIPE ?RACK/i.test(n.tag || '')) return;
          var z = n.sb;
          if (!z) { var c = {}; (n.inL || []).concat(n.outL || []).forEach(function (l) { if (l.sb) c[l.sb] = (c[l.sb] || 0) + 1; });
            var best = 0; for (var k in c) if (c[k] > best) { best = c[k]; z = k; } }
          if (z) (porFolha[z] = porFolha[z] || []).push(n);
        });
      } else
      t.nos.forEach(function (n) { if (n.folha) (porFolha[n.folha] = porFolha[n.folha] || []).push(n); });
      Object.keys(porFolha).sort().forEach(function (fo) {
        var ns = porFolha[fo], a = 1e9, c = -1e9, d = 1e9, g = -1e9;
        ns.forEach(function (n) {
          a = Math.min(a, n.x); d = Math.min(d, n.y);
          c = Math.max(c, n.x + n.w); g = Math.max(g, n.y + n.h);
        });
        a -= 9; d -= 20; c += 9; g += 7;
        if (zcor[fo] == null) zcor[fo] = ZCOR[(nz++) % ZCOR.length];
        var col = zcor[fo], dd = (M.folhaTit && M.folhaTit[fo]) || fo;
        zs += '<g class="fxzs"><rect x="' + a + '" y="' + d + '" width="' + (c - a) + '" height="' + (g - d) +
          '" rx="10" fill="' + col + '" fill-opacity=".07" stroke="' + col +
          '" stroke-width="2" stroke-dasharray="7 4"/><rect x="' + a + '" y="' + d + '" width="' +
          Math.min(c - a, tw(dd, 11) + 16) + '" height="16" rx="5" fill="' + col +
          '"/><text x="' + (a + 7) + '" y="' + (d + 12) + '" font-size="10.5" font-weight="800" fill="#fff">' +
          esc(dd) + '</text></g>';
      });
    });

    M.edges.forEach(function (e) {
      if (!e.pts) return;
      var d = 'M' + e.pts.map(function (p) { return (+p[0]).toFixed(1) + ',' + (+p[1]).toFixed(1); }).join(' L');
      sv += '<path data-fl="' + e.f + '" d="' + d + '" fill="none" stroke="' + C(e.f) + '" stroke-width="' + (e.cross ? 2.6 : 3.4) +
        '" stroke-linejoin="round" ' + (e.cross ? 'stroke-dasharray="8 5" ' : '') +
        'opacity=".92" marker-end="url(#fxm' + e.f + ')"/>';
    });

    labs.forEach(function (l) {
      var ts = l.lines.map(function (txt, i) {
        var e = l.edge, li = i < 3 ? e.lin[i] : null;
        var inner = li ? chip(li, 'tspan', txt) : esc(txt);
        return '<tspan x="' + l.x.toFixed(1) + '" dy="' + (i ? l.fs + 2 : 0) + '">' + inner + '</tspan>';
      }).join('');
      sv += '<text data-fl="' + l.f + '" x="' + l.x.toFixed(1) + '" y="' + l.y.toFixed(1) + '" text-anchor="' + l.anc +
        '" font-size="' + l.fs + '" font-weight="700" fill="' + C(l.f) +
        '" stroke="#fff" stroke-width="3.4" paint-order="stroke">' + ts + '</text>';
    });

    /* ---------- nós como HTML ---------- */
    var nd = '', used = {}, nImg = 0;
    M.edges.forEach(function (e) { used[e.f] = 1; });
    M.tiras.forEach(function (t) {
      t.dst.forEach(function (n) {
        var fl = (n.fl && n.fl[0]) || 'GER';
        var li = (n.chegam || []).slice(0, 6).map(function (e) {
          var l = e.lin[0];
          return '<li>' + chip(l, 'b', rotLin(l, 1)) + ' <i>' +
            esc(quebraPx(l.servico, n.w - 90, 9.5, 400, 1)[0] || '') + '</i></li>';
        }).join('');
        var extra = (n.chegam || []).length > 6
          ? '<li><i>+' + ((n.chegam || []).length - 6) + ' linhas</i></li>' : '';
        nd += '<div class="fxdst" style="left:' + n.x + 'px;top:' + n.y + 'px;width:' + n.w +
          'px;height:' + n.h + 'px;--c:' + C(fl) + '"><h6>' + n.rotLinhas.map(esc).join(' ') + '</h6><ul>' + li + extra + '</ul></div>';
      });
      t.nos.forEach(function (n) {
        if (n.t === 'term') {
          nd += '<div class="fxn fxterm" style="left:' + n.x + 'px;top:' + n.y + 'px;width:' + n.w +
            'px;height:' + n.h + 'px"><b>' + n.rotLinhas.map(esc).join('<br>') + '</b></div>';
          return;
        }
        var img = eqimg[n.tag] || eqimg[sinParen(n.tag)] || eqimg[n.nome];
        if (img) nImg++;
        var art = img ? '<img src="' + esc(base + img) + '" alt="" loading="lazy">'
          : (ARTE[n.kind] || ARTE.eq);
        var tk = 'N' + (++nTip);
        TIP[tk] = { t: 'eq', n: n };
        nd += '<div class="fxn fx' + n.kind + '" data-eq="1" data-fx="' + tk +
          '" style="left:' + n.x + 'px;top:' + n.y + 'px;width:' + n.w + 'px;height:' + n.h + 'px">' +
          art + '<b>' + esc(n.rot) + '</b>' +
          (n.srvLinhas && n.srvLinhas.length ? '<small>' + n.srvLinhas.map(esc).join('<br>') + '</small>' : '') +
          n.ex.map(function (x) {
            return '<span class="fxx">' + (x[1] ? chip(x[1], 'span', x[2]) : esc(x[2])) + '</span>';
          }).join('') + '</div>';
      });
    });

    /* ---------- rodapé: demais linhas do plano ---------- */
    var porF = {};
    M.rest.forEach(function (l) { (porF[l.fluido] = porF[l.fluido] || []).push(l); });
    var ordF = Object.keys(porF).sort(function (a, b) { return porF[b].length - porF[a].length; });
    var NC = Math.max(2, Math.min(4, Math.floor((L.W - 40) / 320)));
    var BW = (L.W - 40 - (NC - 1) * 10) / NC;
    var footTop = L.H + K.FOOT_TIT;
    var bx = '';
    ordF.forEach(function (f) {
      used[f] = 1;
      var ls = porF[f].slice().sort(function (a, b) { return (a.tag || '').localeCompare(b.tag || ''); });
      bx += '<div class="fxbox" style="width:' + BW + 'px;--c:' + C(f) + '"><h5>' +
        esc((fluidos[f] || {}).n || f) + ' · ' + ls.length + (ls.length > 1 ? ' linhas' : ' linha') +
        '</h5><div class="fxc2">' + ls.map(function (l) {
          return chip(l, 'i', rotLin(l, 0));
        }).join('') + '</div></div>';
    });
    // equipamentos do plano que nenhuma linha legível liga a nada
    var orf = [];
    M.faixas.forEach(function (b) { (b.orfaos || []).forEach(function (n) { orf.push(n); }); });
    if (orf.length) {
      bx += '<div class="fxbox" style="width:' + BW + 'px;--c:#64778a"><h5>Equipamentos sem ligação legível · ' +
        orf.length + '</h5><div class="fxc2">' + orf.map(function (n) {
          var kk = 'N' + (++nTip); TIP[kk] = { t: 'eq', n: n };
          return '<i class="fxlk" data-fx="' + kk + '">' + esc(n.rot) + '</i>';
        }).join('') + '</div></div>';
    }

    var mkF = Object.keys(fluidos); if (mkF.indexOf('GER') < 0) mkF.push('GER');
    var mk = mkF.map(function (f) {
      return '<marker id="fxm' + f + '" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="4.2" ' +
        'markerHeight="4.2" orient="auto"><path d="M0,0L10,5L0,10z" fill="' + C(f) + '"/></marker>';
    }).join('');

    var H0 = L.H;
    var temFoot = !!bx;
    var footTit = temFoot ? '<text x="14" y="' + (H0 + 19) + '" font-size="12.5" font-weight="800" fill="#e07b00">' +
      'DEMAIS LINHAS DO PLANO (ramais, purgas, drenos e interligações) — passe o mouse no TAG para ver válvulas e instrumentos</text>' : '';
    var footBg = temFoot ? '<rect id="fxfoot" x="0" y="' + H0 + '" width="' + L.W +
      '" height="400" fill="#f6f8fb"/>' : '';

    box.style.width = L.W + 'px';
    box.style.zoom = 1;
    box.innerHTML = '<svg width="' + L.W + '" height="' + (H0 + 400) + '" viewBox="0 0 ' + L.W + ' ' + (H0 + 400) +
      '"><defs>' + mk + '</defs>' + bg + footBg + footTit + zs + sv + '</svg>' + nd + bx;

    /* ---------- empacota as caixas do rodapé em colunas e fecha a altura ---------- */
    function fecha() {
      var z = box.style.zoom; box.style.zoom = 1;
      var cols = [], ok = true;
      for (var i = 0; i < NC; i++) cols[i] = footTop;
      var els = box.querySelectorAll('.fxbox');
      for (var j = 0; j < els.length; j++) {
        var el = els[j], c = 0;
        for (var k = 1; k < NC; k++) if (cols[k] < cols[c]) c = k;
        el.style.left = (20 + c * (BW + 10)) + 'px';
        el.style.top = cols[c] + 'px';
        var h = el.offsetHeight; if (!h) ok = false;
        cols[c] += (h || 60) + K.FOOT_GAP;
      }
      var H = els.length ? Math.max.apply(null, cols) + 18 : H0 + 10;
      box.style.height = H + 'px';
      var sg = box.querySelector('svg');
      sg.setAttribute('height', H); sg.setAttribute('viewBox', '0 0 ' + L.W + ' ' + H);
      var fr = sg.querySelector('#fxfoot'); if (fr) fr.setAttribute('height', Math.max(0, H - H0));
      box.style.zoom = z;
      return ok;
    }
    if (!fecha()) { var n = 0, t = setInterval(function () { if (fecha() || ++n > 40) { clearInterval(t); fit(); } }, 100); }

    /* ---------- legenda ---------- */
    var leg = typeof opt.leg === 'string' ? document.querySelector(opt.leg) : opt.leg;
    if (leg) {
      leg.innerHTML = Object.keys(used).filter(function (f) { return fluidos[f]; }).sort().map(function (f) {
        return '<span><i style="background:' + C(f) + '"></i>' + esc(f) + ' · ' + esc(fluidos[f].n) + '</span>';
      }).join('') +
        '<span class="fxlegn">Passe o mouse num TAG de linha ou num equipamento para ver válvulas e instrumentos. ' +
        'Seta tracejada: corrente que atravessa a fronteira entre faixas.</span>';
    }

    /* ---------- botões: ajustar / tamanho real / ver subsistemas ---------- */
    var wrap = typeof opt.wrap === 'string' ? document.querySelector(opt.wrap) : opt.wrap;
    var host = box.closest ? box.closest('.fx') : null;
    var ST = { zoom: 0, zona: 0 };
    function fit() {
      if (!wrap || !box.style.width || !wrap.clientWidth) return;
      wrap.classList.toggle('fxscroll', ST.zoom === 1);
      box.style.zoom = ST.zoom === 1 ? 1 : Math.min(1, (wrap.clientWidth - 2) / parseFloat(box.style.width));
      if (host) {
        host.querySelectorAll('[data-fxz]').forEach(function (x) {
          x.setAttribute('aria-pressed', String(+x.dataset.fxz === ST.zoom));
        });
        host.querySelectorAll('[data-fxzone]').forEach(function (x) {
          x.setAttribute('aria-pressed', String(!!ST.zona));
        });
        host.classList.toggle('fxzon', !!ST.zona);
      }
    }
    if (host && !host._fxBound) {
      host._fxBound = 1;
      host.addEventListener('click', function (ev) {
        var z = ev.target.closest('[data-fxz]');
        if (z) { ST.zoom = +z.dataset.fxz; fit(); return; }
        var s = ev.target.closest('[data-fxzone]');
        if (s) { ST.zona = ST.zona ? 0 : 1; fit(); }
      });
      addEventListener('resize', fit);
    }
    fit();
    requestAnimationFrame(fit);

    /* ---------- tooltip ---------- */
    montaTip(box, TIP, fluidos);

    return { W: L.W, H: parseFloat(box.style.height) || L.H, modelo: M, tip: TIP,
      imagens: nImg, fit: fit, estado: ST };
  }

  /* =========================================================================
     11. TOOLTIP
     ========================================================================= */
  function montaTip(box, TIP, fluidos) {
    var tip = document.getElementById('fxtip');
    if (!tip) { tip = document.createElement('div'); tip.id = 'fxtip'; document.body.appendChild(tip); }
    function li(x, kind) {
      return '<li><b>' + esc(x.tag || ('(' + (x.tipo || kind) + ' sem TAG)')) + '</b>' +
        (x.dn ? ' · ' + esc(x.dn) : '') + (x.tipo ? ' · ' + esc(x.tipo) : '') +
        (x.posicao ? '<i>' + esc(x.posicao) + '</i>' : '') + '</li>';
    }
    function html(k) {
      var d = TIP[k]; if (!d) return '';
      if (d.t === 'lin') {
        var l = d.l, s = '<h6>' + esc(sinParen(l.tag) || '(linha sem TAG)') + '</h6>' +
          '<div class="fxts">' + esc(l.servico || '') + (l.dn ? ' · ' + esc(l.dn) : '') + '</div>' +
          '<div class="fxtd"><b>de</b> ' + esc(l.de || '—') + '<br><b>para</b> ' + esc(l.para || '—') +
          '<br><b>folha</b> ' + esc(l.folha) + ' · <b>fluido</b> ' + esc(l.fluido) +
          ((fluidos[l.fluido] || {}).n ? ' (' + esc(fluidos[l.fluido].n) + ')' : '') + '</div>';
        if (l.valvulas.length) s += '<div class="fxth">Válvulas (' + l.valvulas.length + ')</div><ul>' +
          l.valvulas.map(function (v) { return li(v, 'válvula'); }).join('') + '</ul>';
        if (l.instrumentos.length) s += '<div class="fxth">Instrumentos (' + l.instrumentos.length + ')</div><ul>' +
          l.instrumentos.map(function (v) { return li(v, 'instrumento'); }).join('') + '</ul>';
        if (d.lim && d.lim.length) s += '<div class="fxth">Limite de bateria</div><ul>' +
          d.lim.map(function (x) {
            return '<li><b>' + esc(x.entra_em) + '</b>' + (x.valvula ? ' · ' + esc(x.valvula) : '') +
              (x.criterio ? '<i>' + esc(x.criterio) + '</i>' : '') + '</li>';
          }).join('') + '</ul>';
        if (l.notas) s += '<div class="fxtn">' + esc(l.notas) + '</div>';
        return s;
      }
      var n = d.n;
      var s2 = '<h6>' + esc(n.rot) + '</h6><div class="fxts">' + esc(n.nome || '') +
        (n.servico ? ' · ' + esc(n.servico) : '') + '</div>';
      if (n.unidade) s2 += '<div class="fxtd"><b>unidade</b> ' + esc(n.unidade) +
        (n.folha ? ' · <b>folha</b> ' + esc(n.folha) : '') + '</div>';
      else if (n.folha) s2 += '<div class="fxtd"><b>folha</b> ' + esc(n.folha) + '</div>';
      if (n.inL.length) s2 += '<div class="fxth">Entra (' + n.inL.length + ')</div><ul>' +
        n.inL.map(function (l) {
          return '<li><b>' + esc(sinParen(l.tag) || '(sem TAG)') + '</b> · ' + esc(l.servico || '') + '</li>';
        }).join('') + '</ul>';
      if (n.outL.length) s2 += '<div class="fxth">Sai (' + n.outL.length + ')</div><ul>' +
        n.outL.map(function (l) {
          return '<li><b>' + esc(sinParen(l.tag) || '(sem TAG)') + '</b> · ' + esc(l.servico || '') + '</li>';
        }).join('') + '</ul>';
      if (n.notas) s2 += '<div class="fxtn">' + esc(n.notas) + '</div>';
      return s2;
    }
    function pos(ev) {
      var w = tip.offsetWidth, h = tip.offsetHeight;
      var x = ev.clientX + 16, y = ev.clientY + 14;
      if (x + w > innerWidth - 8) x = ev.clientX - w - 14;
      if (y + h > innerHeight - 8) y = Math.max(8, ev.clientY - h - 12);
      tip.style.left = x + 'px'; tip.style.top = y + 'px';
    }
    var cur = null;
    if (!box._fxTip) {
      box._fxTip = 1;
      box.addEventListener('mouseover', function (ev) {
        var t = ev.target.closest && ev.target.closest('[data-fx]');
        if (!t) { if (cur) { tip.style.display = 'none'; cur = null; } return; }
        if (t !== cur) {
          cur = t;
          var h = html(t.getAttribute('data-fx'));
          if (!h) { tip.style.display = 'none'; return; }
          tip.innerHTML = h; tip.style.display = 'block';
        }
        pos(ev);
      });
      box.addEventListener('mousemove', function (ev) { if (cur) pos(ev); });
      box.addEventListener('mouseleave', function () { tip.style.display = 'none'; cur = null; });
    }
    box._fxTipData = TIP;
    box._fxTipHtml = html;
  }

  /* =========================================================================
     12. API
     ========================================================================= */
  root.FLUXO = {
    draw: draw,
    modelo: modelo,
    K: K,
    SZ: SZ,
    _util: { esc: esc, key: key, sinParen: sinParen, quebraPx: quebraPx, fluidoDa: fluidoDa, tipoEq: tipoEq }
  };
})(typeof window !== 'undefined' ? window : this);
