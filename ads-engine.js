/**
 * Campanhas IA — motor sem DOM (roda no navegador e no Node, para os testes).
 *
 * Lê o export do Gerenciador de Anúncios (Meta) ou do Google Ads (.csv/.tsv/.xlsx),
 * reconhece as colunas em português (BR e PT), inglês e espanhol, agrupa por tipo de
 * resultado ("Indicador de resultados") e decide, para cada linha, Escalar / Manter /
 * Aguardar / Ajustar / Pausar contra as metas do membro — com teste de Poisson, funil,
 * fadiga e orçamento. Também gera as regras automatizadas, o CSV, o relatório do
 * cliente e confere os números que a IA escreve.
 *
 * Nada aqui fala com a rede. O arquivo do membro nunca sai do navegador.
 */
(function (root) {
  'use strict';

  // ───────────────────────── utilidades de texto ─────────────────────────
  function stripAccents(s) { return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  function norm(s) { return stripAccents(s).toLowerCase().replace(/[ \s]+/g, ' ').trim(); }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function round(x, d) { if (!isNum(x)) return x; const p = Math.pow(10, d || 0); return Math.round(x * p) / p; }

  // ───────────────────────── decodificação do arquivo ─────────────────────────
  function decodeText(u8) {
    if (!(u8 instanceof Uint8Array)) u8 = new Uint8Array(u8);
    if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8.subarray(2));
    if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8.subarray(2));
    if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) u8 = u8.subarray(3);
    // UTF-16 sem BOM: metade dos bytes zerados nas primeiras posições.
    let zeroOdd = 0, zeroEven = 0; const lim = Math.min(u8.length, 400);
    for (let i = 0; i < lim; i++) { if (u8[i] === 0) { if (i % 2) zeroOdd++; else zeroEven++; } }
    if (lim > 20 && zeroOdd > lim / 4) return new TextDecoder('utf-16le').decode(u8);
    if (lim > 20 && zeroEven > lim / 4) return new TextDecoder('utf-16be').decode(u8);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); }
    catch (e) { return new TextDecoder('windows-1252').decode(u8); }
  }

  // Delimitador pelas primeiras linhas (fora de aspas).
  function sniffDelimiter(text) {
    const cands = [',', ';', '\t', '|'];
    const counts = { ',': [], ';': [], '\t': [], '|': [] };
    let line = 0, inQ = false; const cur = { ',': 0, ';': 0, '\t': 0, '|': 0 };
    for (let i = 0; i < text.length && line < 12; i++) {
      const c = text[i];
      if (c === '"') { inQ = !inQ; continue; }
      if (inQ) continue;
      if (c === '\n') { cands.forEach(function (d) { counts[d].push(cur[d]); cur[d] = 0; }); line++; continue; }
      if (cur[c] !== undefined) cur[c]++;
    }
    if (line < 12) cands.forEach(function (d) { counts[d].push(cur[d]); });
    let best = ',', bestScore = -1;
    cands.forEach(function (d) {
      const arr = counts[d].filter(function (n) { return n > 0; });
      if (!arr.length) return;
      // linhas de título (Google Ads) têm 0 delimitadores; o cabeçalho e os dados têm muitos e iguais
      const max = Math.max.apply(null, arr);
      const same = arr.filter(function (n) { return n === max; }).length;
      const score = max * 10 + same;
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  }

  function parseCsv(text, delim) {
    const d = delim || sniffDelimiter(text);
    const rows = []; let row = []; let field = ''; let inQ = false; let started = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQ = false;
        } else field += c;
        continue;
      }
      if (c === '"' && !started) { inQ = true; started = true; continue; }
      if (c === d) { row.push(field); field = ''; started = false; continue; }
      if (c === '\r') continue;
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; started = false; continue; }
      field += c; started = true;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return { rows: rows.filter(function (r) { return r.some(function (x) { return String(x).trim() !== ''; }); }), delimiter: d };
  }

  // ───────────────────────── leitor de .xlsx (sem biblioteca) ─────────────────────────
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  async function inflateRaw(data) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Este navegador não abre .xlsx. Exporte como .csv.');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function unzip(u8, wanted) {
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) { if (u32(u8, i) === 0x06054b50) { eocd = i; break; } }
    if (eocd < 0) throw new Error('O arquivo .xlsx parece corrompido.');
    const count = u16(u8, eocd + 10); let p = u32(u8, eocd + 16);
    const out = {}; const dec = new TextDecoder('utf-8');
    for (let k = 0; k < count; k++) {
      if (u32(u8, p) !== 0x02014b50) break;
      const method = u16(u8, p + 10), csize = u32(u8, p + 20), nlen = u16(u8, p + 28), elen = u16(u8, p + 30), clen = u16(u8, p + 32), lho = u32(u8, p + 42);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + elen + clen;
      if (!wanted(name)) continue;
      const start = lho + 30 + u16(u8, lho + 26) + u16(u8, lho + 28);
      const raw = u8.subarray(start, start + csize);
      if (method === 0) out[name] = raw;
      else if (method === 8) out[name] = await inflateRaw(raw);
    }
    return out;
  }

  function xmlDecode(s) {
    return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, e) {
      if (e[0] === '#') { const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(cp); } catch (x) { return ''; } }
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e];
    });
  }

  function xmlTexts(xml) {
    let t = ''; const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g; let m;
    while ((m = re.exec(xml))) t += xmlDecode(m[1]);
    return t;
  }

  function colIndex(ref) {
    const m = /^([A-Z]+)/.exec(ref); if (!m) return -1;
    let n = 0; for (let i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }

  function parseSheetXml(xml, shared) {
    const rows = []; const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g; let rm;
    while ((rm = rowRe.exec(xml))) {
      const row = []; const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g; let cm; let next = 0;
      while ((cm = cRe.exec(rm[1]))) {
        const attrs = cm[1] || ''; const inner = cm[2] || '';
        const r = /\br="([A-Z]+\d+)"/.exec(attrs); const t = /\bt="(\w+)"/.exec(attrs);
        const ci = r ? colIndex(r[1]) : next; next = ci + 1;
        const type = t ? t[1] : 'n'; let v = '';
        if (type === 'inlineStr') v = xmlTexts(inner);
        else {
          const vm = /<v>([\s\S]*?)<\/v>/.exec(inner); const raw = vm ? xmlDecode(vm[1]) : '';
          if (type === 's') v = shared[parseInt(raw, 10)] || '';
          else if (type === 'b') v = raw === '1' ? 'TRUE' : 'FALSE';
          else v = raw;
        }
        row[ci] = v;
      }
      for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
      rows.push(row);
    }
    return rows.filter(function (r) { return r.some(function (x) { return String(x).trim() !== ''; }); });
  }

  async function readXlsx(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const files = await unzip(u8, function (n) { return /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(n); });
    const dec = new TextDecoder('utf-8');
    const text = function (n) { return files[n] ? dec.decode(files[n]) : ''; };
    const shared = [];
    const ss = text('xl/sharedStrings.xml');
    if (ss) { const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g; let m; while ((m = re.exec(ss))) shared.push(xmlTexts(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''))); }
    // primeira planilha pela ordem do workbook
    let sheetPath = '';
    const wb = text('xl/workbook.xml'); const rels = text('xl/_rels/workbook.xml.rels');
    const first = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(wb) || /<sheet\b[^>]*\bid="([^"]+)"/.exec(wb);
    if (first && rels) {
      const relRe = new RegExp('<Relationship\\b[^>]*Id="' + first[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"[^>]*>');
      const rel = relRe.exec(rels);
      const target = rel ? /Target="([^"]+)"/.exec(rel[0]) : null;
      if (target) sheetPath = target[1].replace(/^\/?(xl\/)?/, 'xl/');
    }
    if (!files[sheetPath]) {
      const names = Object.keys(files).filter(function (n) { return /^xl\/worksheets\/[^/]+\.xml$/.test(n); }).sort();
      sheetPath = names[0];
    }
    if (!sheetPath || !files[sheetPath]) throw new Error('Não achei nenhuma planilha dentro do .xlsx.');
    return parseSheetXml(dec.decode(files[sheetPath]), shared);
  }

  function isZip(u8) { return u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04; }

  async function readTable(name, buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (isZip(u8)) return { rows: await readXlsx(u8), format: 'xlsx', delimiter: null };
    if (/\.xls$/i.test(name || '') && u8[0] === 0xD0 && u8[1] === 0xCF) throw new Error('Arquivo .xls antigo. No Gerenciador, exporte como .csv ou .xlsx.');
    const text = decodeText(u8);
    const parsed = parseCsv(text);
    return { rows: parsed.rows, format: parsed.delimiter === '\t' ? 'tsv' : 'csv', delimiter: parsed.delimiter };
  }

  // ───────────────────────── dicionário de colunas ─────────────────────────
  // Nomes como o Gerenciador de Anúncios e o Google Ads escrevem por padrão (pt-BR, pt-PT, en, es),
  // conferidos em exports reais. A comparação ignora acento, maiúscula e a moeda entre parênteses.
  const FIELD_SYNONYMS = {
    account: ['nome da conta', 'account name', 'nombre de la cuenta', 'conta', 'account'],
    campaign: ['nome da campanha', 'campaign name', 'nombre de la campana', 'campanha', 'campaign', 'campana'],
    adset: ['nome do conjunto de anuncios', 'ad set name', 'nombre del conjunto de anuncios', 'grupo de anuncios', 'ad group', 'ad group name', 'nome do grupo de anuncios', 'conjunto de anuncios'],
    ad: ['nome do anuncio', 'ad name', 'nombre del anuncio', 'anuncio', 'ad'],
    day: ['dia', 'day', 'data', 'date', 'fecha'],
    start: ['inicio dos relatorios', 'inicio do relatorio', 'reporting starts', 'inicio de los informes', 'inicio del informe', 'inicio'],
    end: ['termino dos relatorios', 'termino do relatorio', 'fim dos relatorios', 'fim do relatorio', 'encerramento dos relatorios', 'reporting ends', 'fin de los informes', 'fin del informe'],
    delivery_campaign: ['veiculacao da campanha', 'campaign delivery', 'entrega de la campana', 'apresentacao de campanhas', 'apresentacao da campanha', 'status da campanha', 'campaign status', 'estado de la campana'],
    delivery_adset: ['veiculacao do conjunto de anuncios', 'ad set delivery', 'entrega del conjunto de anuncios', 'apresentacao do conjunto de anuncios', 'status do grupo de anuncios', 'ad group status'],
    delivery_ad: ['veiculacao do anuncio', 'ad delivery', 'entrega del anuncio', 'apresentacao do anuncio', 'status do anuncio', 'ad status', 'veiculacao', 'delivery', 'status', 'estado'],
    spend: ['valor usado', 'valor gasto', 'montante gasto', 'amount spent', 'importe gastado', 'custo', 'cost', 'coste', 'costo', 'gasto', 'investimento'],
    impressions: ['impressoes', 'impressions', 'impresiones', 'impr.', 'impr'],
    reach: ['alcance', 'reach'],
    frequency: ['frequencia', 'frequency', 'frecuencia'],
    results: ['resultados', 'results'],
    result_type: ['indicador de resultados', 'indicador de resultado', 'result indicator', 'tipo de resultado', 'result type', 'indicador de resultados'],
    cost_per_result: ['custo por resultados', 'custo por resultado', 'cost per result', 'cost per results', 'costo por resultado', 'costo por resultados'],
    link_clicks: ['cliques no link', 'cliques na ligacao', 'link clicks', 'clics en el enlace', 'clicks (destination)', 'cliques (destino)'],
    clicks_all: ['cliques (todos)', 'clicks (all)', 'clics (todos)', 'cliques', 'clicks', 'clics', 'interacoes'],
    ctr_link: ['ctr (taxa de cliques no link)', 'ctr (taxa de cliques na ligacao)', 'ctr (link click-through rate)', 'ctr (porcentaje de clics en el enlace)', 'ctr (link)', 'ctr do link', 'ctr (destination)', 'ctr (destino)'],
    ctr_all: ['ctr (todos)', 'ctr (tudo)', 'ctr (all)', 'ctr', 'taxa de interacao'],
    cpc_link: ['cpc (custo por clique no link)', 'cpc (custo por clique na ligacao)', 'cpc (cost per link click)', 'cpc (costo por clic en el enlace)', 'cpc (link)', 'cpc (destination)'],
    cpc_all: ['cpc (todos)', 'cpc (tudo)', 'cpc (all)', 'cpc med.', 'cpc medio', 'avg. cpc', 'cpc promedio', 'cpc', 'custo medio'],
    cpm: ['cpm (custo por 1.000 impressoes)', 'cpm (custo por 1000 impressoes)', 'cpm (cost per 1,000 impressions)', 'cpm (costo por mil impresiones)', 'cpm', 'cpm med.', 'avg. cpm'],
    lpv: ['visualizacoes da pagina de destino', 'visualizacoes de pagina de destino', 'visualizacoes da pagina de destino no site', 'landing page views', 'visitas a la pagina de destino'],
    atc: ['adicoes ao carrinho', 'adicoes ao carrinho no site', 'adds to cart', 'adds to cart on website', 'articulos agregados al carrito'],
    ic: ['finalizacoes de compra iniciadas', 'finalizacoes de compra iniciadas no site', 'checkouts initiated', 'checkouts initiated on website', 'pagos iniciados', 'pagos iniciados en el sitio web'],
    purchases: ['compras', 'compras no site', 'purchases', 'website purchases'],
    purchase_value: ['valor de conversao das compras', 'valor de conversao de compras', 'valor de conversao da compra', 'valor de conversao das compras no site', 'purchases conversion value', 'purchase conversion value', 'website purchases conversion value', 'valor de conversion de compras', 'valor de conversion de las compras'],
    roas: ['roas (retorno do investimento em publicidade) de compras', 'roas de compras', 'roas de compras no site', 'purchase roas (return on ad spend)', 'website purchase roas (return on ad spend)', 'roas (retorno de la inversion en publicidad) de compras', 'roas de las compras', 'roas'],
    leads: ['leads', 'leads (formulario)', 'leads (form)', 'clientes potenciales', 'cadastros (leads)'],
    conversations: ['conversas por mensagem iniciadas', 'messaging conversations started', 'conversaciones con mensajes iniciadas'],
    registrations: ['cadastros concluidos', 'registrations completed', 'registros completados'],
    budget_adset: ['orcamento do conjunto de anuncios', 'orcamento dos conjuntos de anuncios', 'ad set budget', 'presupuesto del conjunto de anuncios'],
    budget_adset_type: ['tipo de orcamento do conjunto de anuncios', 'tipo de orcamento dos conjuntos de anuncios', 'ad set budget type', 'tipo de presupuesto del conjunto de anuncios'],
    budget_campaign: ['orcamento da campanha', 'campaign budget', 'presupuesto de la campana', 'orcamento', 'budget', 'presupuesto'],
    budget_campaign_type: ['tipo de orcamento da campanha', 'campaign budget type', 'tipo de presupuesto de la campana', 'tipo de orcamento'],
    conversions: ['conversoes', 'conversions', 'conv.', 'conversiones', 'todas as conv.'],
    conversion_value: ['valor de conv.', 'valor conv.', 'valor da conversao', 'valor das conversoes', 'conv. value', 'conversion value', 'valor de conversion', 'valor de las conv.'],
    cost_per_conversion: ['custo/conv.', 'custo / conv.', 'custo por conversao', 'cost / conv.', 'cost/conv.', 'cost per conversion', 'costo/conv.', 'costo / conv.', 'coste/conv.', 'coste / conv.', 'cpa'],
    objective: ['objetivo', 'objective']
  };

  const FIELD_LABELS = {
    account: 'Conta', campaign: 'Campanha', adset: 'Conjunto / grupo', ad: 'Anúncio', day: 'Dia',
    start: 'Início do período', end: 'Fim do período', delivery_campaign: 'Status da campanha',
    delivery_adset: 'Status do conjunto', delivery_ad: 'Status do anúncio', spend: 'Valor usado',
    impressions: 'Impressões', reach: 'Alcance', frequency: 'Frequência', results: 'Resultados',
    result_type: 'Indicador de resultados', cost_per_result: 'Custo por resultado', link_clicks: 'Cliques no link',
    clicks_all: 'Cliques (todos)', ctr_link: 'CTR do link', ctr_all: 'CTR (todos)', cpc_link: 'CPC do link',
    cpc_all: 'CPC', cpm: 'CPM', lpv: 'Visualizações da página de destino', atc: 'Adições ao carrinho',
    ic: 'Finalizações de compra iniciadas', purchases: 'Compras', purchase_value: 'Valor de conversão das compras',
    roas: 'ROAS de compras', leads: 'Leads', conversations: 'Conversas por mensagem iniciadas',
    registrations: 'Cadastros concluídos', budget_adset: 'Orçamento do conjunto', budget_adset_type: 'Tipo de orçamento do conjunto',
    budget_campaign: 'Orçamento da campanha', budget_campaign_type: 'Tipo de orçamento da campanha',
    conversions: 'Conversões', conversion_value: 'Valor de conversão', cost_per_conversion: 'Custo por conversão', objective: 'Objetivo'
  };

  function normHeader(h) {
    let s = norm(h);
    let currency = null;
    const cm = /\(([a-z]{3})\)\s*$/.exec(s);
    if (cm && /^(brl|usd|eur|gbp|mxn|ars|clp|cop|pen|uyu|cad|aud|jpy|chf)$/.test(cm[1])) { currency = cm[1].toUpperCase(); s = s.slice(0, cm.index).trim(); }
    s = s.replace(/\s*\*+$/, '').trim();
    return { key: s, currency: currency };
  }

  const SYN_INDEX = (function () {
    const m = new Map();
    Object.keys(FIELD_SYNONYMS).forEach(function (f) {
      FIELD_SYNONYMS[f].forEach(function (s) { const k = normHeader(s).key; if (!m.has(k)) m.set(k, f); });
    });
    return m;
  })();

  function mapHeaders(headers) {
    const map = {}; const unknown = []; let currency = null;
    headers.forEach(function (h, i) {
      const nh = normHeader(h);
      if (nh.currency && !currency) currency = nh.currency;
      let f = SYN_INDEX.get(nh.key);
      if (!f) {
        const noParen = nh.key.replace(/\s*\([^)]*\)/g, '').trim();
        if (noParen && noParen !== nh.key) {
          const g = SYN_INDEX.get(noParen);
          // "CPM (custo por mil...)" e afins: sem o parêntese ainda casam. Mas "ctr (todos)" nunca vira "ctr do link".
          if (g && g !== 'ctr_link' && g !== 'cpc_link') f = g;
        }
      }
      if (f && map[f] === undefined) map[f] = i;
      else if (String(h).trim()) unknown.push(String(h).trim());
    });
    // delivery genérico ("Veiculação") só vale como status do anúncio se não houver um mais específico
    return { map: map, unknown: unknown, currency: currency };
  }

  function findHeaderRow(rows) {
    let best = -1, bestHits = 0;
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const r = rows[i]; if (!r || r.length < 3) continue;
      const mh = mapHeaders(r); const hits = Object.keys(mh.map).length;
      if (hits > bestHits) { bestHits = hits; best = i; }
    }
    return bestHits >= 2 ? best : -1;
  }

  function detectPlatform(map, headers) {
    const h = headers.map(norm).join(' | ');
    if (map.result_type !== undefined || /valor usado|amount spent|montante gasto|importe gastado|conjunto de anuncios|ad set/.test(h)) return 'meta';
    if (map.conversions !== undefined || /grupo de anuncios|ad group|impr\.|custo\/conv|cost \/ conv/.test(h)) return 'google';
    if (/tiktok|ad group name|destination/.test(h)) return 'tiktok';
    return 'outra';
  }

  // ───────────────────────── números, datas e status ─────────────────────────
  function cleanNum(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s || /^(-|--|—|–|n\/a|na|null|undefined|nan|\s)$/i.test(s)) return '';
    s = s.replace(/US\$|R\$|€|£|¥|\b(BRL|USD|EUR|GBP)\b/gi, '').replace(/[\s ]/g, '');
    let pct = false; if (/%$/.test(s)) { pct = true; s = s.slice(0, -1); }
    if (/x$/i.test(s)) s = s.slice(0, -1);
    return s ? (pct ? s + '%' : s) : '';
  }

  function decimalSeparatorFor(values, hint) {
    const c = separatorVotes(values);
    if (c.comma > c.dot) return ',';
    if (c.dot > c.comma) return '.';
    return hint || '.';
  }
  function separatorVotes(values) {
    let dot = 0, comma = 0;
    values.forEach(function (raw) {
      let s = cleanNum(raw); if (!s) return; s = s.replace(/%$/, '');
      if (/^-?\d+\.\d+$/.test(s) && !/^-?\d{1,3}\.\d{3}$/.test(s)) dot++;
      else if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) comma += 2;
      else if (/^-?\d+,\d+$/.test(s) && !/^-?\d{1,3},\d{3}$/.test(s)) comma++;
      else if (/^-?\d{1,3}(,\d{3})+\.\d+$/.test(s)) dot += 2;
      else if (/^-?\d{1,3}(,\d{3}){2,}$/.test(s)) dot++;
      else if (/^-?\d{1,3}(\.\d{3}){2,}$/.test(s)) comma++;
    });
    return { dot: dot, comma: comma };
  }

  function parseNumberWith(raw, dec) {
    let s = cleanNum(raw); if (!s) return null;
    const pct = /%$/.test(s); if (pct) s = s.slice(0, -1);
    if (dec === ',') s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
    if (!/^-?\d*\.?\d+(e-?\d+)?$/i.test(s)) return null;
    const n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  const MONTHS = { jan: 1, fev: 2, feb: 2, mar: 3, abr: 4, apr: 4, mai: 5, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, set: 9, sep: 9, out: 10, oct: 10, nov: 11, dez: 12, dec: 12, ene: 1, dic: 12 };
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function parseDate(raw, preferDayFirst) {
    const s0 = String(raw == null ? '' : raw).trim(); if (!s0) return null;
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s0);
    if (m) return m[1] + '-' + pad2(+m[2]) + '-' + pad2(+m[3]);
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s0);
    if (m) {
      let a = +m[1], b = +m[2], y = +m[3]; if (y < 100) y += 2000;
      let d = a, mo = b;
      if (!preferDayFirst && a <= 12 && b > 12) { d = b; mo = a; }
      else if (a > 12) { d = a; mo = b; }
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return y + '-' + pad2(mo) + '-' + pad2(d);
    }
    const s = norm(s0).replace(/\./g, '');
    m = /^(\d{1,2}) de ([a-z]{3})[a-z]* de (\d{4})$/.exec(s) || /^(\d{1,2}) ([a-z]{3})[a-z]* (\d{4})$/.exec(s);
    if (m && MONTHS[m[2]]) return m[3] + '-' + pad2(MONTHS[m[2]]) + '-' + pad2(+m[1]);
    m = /^([a-z]{3})[a-z]* (\d{1,2}),? (\d{4})$/.exec(s);
    if (m && MONTHS[m[1]]) return m[3] + '-' + pad2(MONTHS[m[1]]) + '-' + pad2(+m[2]);
    if (/^\d{5}(\.\d+)?$/.test(s0)) { // número de série do Excel
      const serial = parseFloat(s0); if (serial > 20000 && serial < 80000) {
        const d = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000);
        return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
      }
    }
    return null;
  }

  function normStatus(raw) {
    const s = norm(raw).replace(/_/g, ' ');
    if (!s) return 'desconhecido';
    if (/^(inactive|inativ|desativad|desligad|paused|pausad|pausa|nao esta sendo veiculad|not delivering|concluid|completed|recently completed|archived|arquivad|deleted|excluid|removed|removid|encerrad|off|disabled|campaign off|ad set off|inactivo|pausado|finalizad)/.test(s)) return 'inativo';
    if (/(rejected|reprovad|rejeitad|with issues|com problemas|error|erro)/.test(s)) return 'problema';
    if (/^(active|ativ|em veiculacao|enabled|habilitad|activo|on|in review|em analise|learning|aprendizado|limited|limitad|elegivel|eligible|qualificad|veiculando)/.test(s)) return 'ativo';
    return 'desconhecido';
  }

  // ───────────────────────── tipos de resultado ─────────────────────────
  const TYPE_INFO = {
    compra: { label: 'Compras', unit: 'compra', g: 'f', costLabel: 'custo por compra', bottom: true },
    checkout: { label: 'Checkouts iniciados', unit: 'checkout', g: 'm', costLabel: 'custo por checkout', bottom: true },
    carrinho: { label: 'Adições ao carrinho', unit: 'adição ao carrinho', g: 'f', costLabel: 'custo por adição', bottom: false },
    conversa: { label: 'Conversas por mensagem', unit: 'conversa', g: 'f', costLabel: 'custo por conversa', bottom: true },
    lead: { label: 'Leads', unit: 'lead', g: 'm', costLabel: 'custo por lead', bottom: true },
    cadastro: { label: 'Cadastros', unit: 'cadastro', g: 'm', costLabel: 'custo por cadastro', bottom: true },
    conversao: { label: 'Conversões', unit: 'conversão', g: 'f', costLabel: 'custo por conversão', bottom: true },
    instalacao: { label: 'Instalações do app', unit: 'instalação', g: 'f', costLabel: 'custo por instalação', bottom: true },
    lpv: { label: 'Visitas à página', unit: 'visita', g: 'f', costLabel: 'custo por visita', bottom: false },
    clique: { label: 'Cliques no link', unit: 'clique', g: 'm', costLabel: 'custo por clique', bottom: false },
    perfil: { label: 'Visitas ao perfil', unit: 'visita ao perfil', g: 'f', costLabel: 'custo por visita ao perfil', bottom: false },
    video: { label: 'Visualizações de vídeo', unit: 'visualização', g: 'f', costLabel: 'custo por visualização', bottom: false },
    engajamento: { label: 'Engajamento', unit: 'engajamento', g: 'm', costLabel: 'custo por engajamento', bottom: false },
    alcance: { label: 'Alcance', unit: 'pessoa alcançada', g: 'f', costLabel: 'custo por pessoa alcançada', bottom: false },
    impressao: { label: 'Impressões', unit: 'impressão', g: 'f', costLabel: 'custo por impressão', bottom: false },
    outro: { label: 'Outro resultado', unit: 'resultado', g: 'm', costLabel: 'custo por resultado', bottom: false }
  };

  function resultTypeOf(raw) {
    const s = norm(raw).replace(/_/g, ' ');
    if (!s) return null;
    if (/initiate checkout|finalizac|checkout|pago iniciado|pagos iniciados/.test(s)) return 'checkout';
    if (/add to cart|carrinho|carrito/.test(s)) return 'carrinho';
    if (/purchase|compra|omni purchase/.test(s)) return 'compra';
    if (/messaging|conversa|mensage|conversacion/.test(s)) return 'conversa';
    if (/complete registration|registration|cadastros? concluid|registro/.test(s)) return 'cadastro';
    if (/\blead|cadastro|formulario|cliente potencial|clientes potenciales/.test(s)) return 'lead';
    if (/app install|instalac|install/.test(s)) return 'instalacao';
    if (/landing page view|pagina de destino|landing/.test(s)) return 'lpv';
    if (/profile visit|visitas? ao perfil|instagram profile/.test(s)) return 'perfil';
    if (/link click|cliques? no link|cliques? na ligacao|clics en el enlace/.test(s)) return 'clique';
    if (/video|thruplay|reproduc/.test(s)) return 'video';
    if (/^(reach|alcance)$|actions:reach|\breach\b/.test(s)) return 'alcance';
    if (/impression|impressao|impressoes/.test(s)) return 'impressao';
    if (/like|curtid|engagement|engaj|reaction|reac|post save|comment|coment|share|compartilh|seguidor|follow/.test(s)) return 'engajamento';
    if (/conversion|conversao|conversoes/.test(s)) return 'conversao';
    return 'outro';
  }

  // "1 de novembro de 2026 - 30 de novembro de 2026", "Nov 1, 2026 - Nov 30, 2026", "01/11/2026 - 30/11/2026"
  // numa linha de título (Google Ads). Só aceita duas datas válidas, em ordem. Datas só com números que
  // valem nas duas ordens (11/01 - 11/10: dia/mês ou mês/dia?) não viram período: melhor "não informado"
  // do que um período inventado.
  function periodFromPreamble(rows, hr, dayFirst) {
    const NUM = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/;
    const numDate = function (p, order) {
      const m = NUM.exec(p); if (!m) return null;
      let y = +m[3]; if (y < 100) y += 2000;
      const d = order === 'dmy' ? +m[1] : +m[2], mo = order === 'dmy' ? +m[2] : +m[1];
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return y + '-' + pad2(mo) + '-' + pad2(d);
    };
    const inOrder = function (a, b) { return a && b && a <= b ? { start: a, end: b } : null; };
    for (let i = 0; i < hr && i < 15; i++) {
      const cells = rows[i] || [];
      for (let j = 0; j < cells.length && j < 6; j++) {
        const s = String(cells[j] == null ? '' : cells[j]).trim();
        if (!s || s.length > 90) continue;
        const parts = s.split(/\s+[-–—]\s+/).map(function (x) { return x.trim(); });
        if (parts.length !== 2) continue;
        if (NUM.test(parts[0]) && NUM.test(parts[1])) {
          const dmy = inOrder(numDate(parts[0], 'dmy'), numDate(parts[1], 'dmy'));
          const mdy = inOrder(numDate(parts[0], 'mdy'), numDate(parts[1], 'mdy'));
          if (dmy && mdy && (dmy.start !== mdy.start || dmy.end !== mdy.end)) return null; // ambíguo: não adivinha
          if (dmy || mdy) return dmy || mdy;
          continue;
        }
        const p = inOrder(parseDate(parts[0], dayFirst), parseDate(parts[1], dayFirst));
        if (p) return p;
      }
    }
    return null;
  }

  // ───────────────────────── leitura completa do relatório ─────────────────────────
  function readReport(rows, opts) {
    opts = opts || {};
    const hr = findHeaderRow(rows);
    if (hr < 0) return { ok: false, error: 'Não reconheci este arquivo como um relatório de anúncios. Confira se é o export do Gerenciador de Anúncios (ou do Google Ads) e se a primeira linha tem os nomes das colunas.' };
    const headers = rows[hr].map(function (h) { return String(h == null ? '' : h).trim(); });
    const mh = mapHeaders(headers);
    const map = Object.assign({}, mh.map, opts.manualMap || {});
    const platform = opts.platform || detectPlatform(map, headers);
    const body = rows.slice(hr + 1).filter(function (r) { return r.some(function (x) { return String(x).trim() !== ''; }); });

    // Separador decimal por coluna numérica.
    const numFields = ['spend', 'impressions', 'reach', 'frequency', 'results', 'cost_per_result', 'link_clicks', 'clicks_all', 'ctr_link', 'ctr_all', 'cpc_link', 'cpc_all', 'cpm', 'lpv', 'atc', 'ic', 'purchases', 'purchase_value', 'roas', 'leads', 'conversations', 'registrations', 'budget_adset', 'budget_campaign', 'conversions', 'conversion_value', 'cost_per_conversion'];
    // Separador decimal: cada coluna vota; coluna ambígua ("1.020", "310") herda o voto do arquivo inteiro.
    const votes = {}; let fileDot = 0, fileComma = 0;
    numFields.forEach(function (f) { if (map[f] !== undefined) { const v = separatorVotes(body.slice(0, 400).map(function (r) { return r[map[f]]; })); votes[f] = v; fileDot += v.dot; fileComma += v.comma; } });
    const fileDec = fileComma > fileDot ? ',' : fileDot > fileComma ? '.' : (opts.delimiter === ';' ? ',' : '.');
    const decs = {};
    Object.keys(votes).forEach(function (f) { const v = votes[f]; decs[f] = v.comma > v.dot ? ',' : v.dot > v.comma ? '.' : fileDec; });
    const get = function (r, f) { return map[f] !== undefined ? r[map[f]] : undefined; };
    const num = function (r, f) { if (map[f] === undefined) return null; return parseNumberWith(r[map[f]], decs[f]); };
    const dayFirst = !/en|outra/.test(platform) || /;/.test(opts.delimiter || '');

    const records = []; const summaryRows = []; const warnings = [];
    body.forEach(function (r) {
      const campaign = String(get(r, 'campaign') || '').trim();
      const adset = String(get(r, 'adset') || '').trim();
      const ad = String(get(r, 'ad') || '').trim();
      const firstCell = String(r[0] || '').trim();
      // linhas de total (Google Ads "Total: …", resumo sem nome)
      if (/^total\b|^totais\b|^totales\b/i.test(campaign) || /^total\b/i.test(firstCell) || (!campaign && !adset && !ad)) { summaryRows.push(r); return; }
      const rec = {
        account: String(get(r, 'account') || '').trim(), campaign: campaign, adset: adset, ad: ad,
        day: map.day !== undefined ? parseDate(get(r, 'day'), dayFirst) : null,
        start: map.start !== undefined ? parseDate(get(r, 'start'), dayFirst) : null,
        end: map.end !== undefined ? parseDate(get(r, 'end'), dayFirst) : null,
        statusCampaign: map.delivery_campaign !== undefined ? normStatus(get(r, 'delivery_campaign')) : null,
        statusAdset: map.delivery_adset !== undefined ? normStatus(get(r, 'delivery_adset')) : null,
        statusAd: map.delivery_ad !== undefined ? normStatus(get(r, 'delivery_ad')) : null,
        spend: num(r, 'spend'), impressions: num(r, 'impressions'), reach: num(r, 'reach'), frequency: num(r, 'frequency'),
        results: num(r, 'results'), resultTypeRaw: String(get(r, 'result_type') || '').trim(), costPerResult: num(r, 'cost_per_result'),
        linkClicks: num(r, 'link_clicks'), clicksAll: num(r, 'clicks_all'), ctrLink: num(r, 'ctr_link'), ctrAll: num(r, 'ctr_all'), cpm: num(r, 'cpm'),
        lpv: num(r, 'lpv'), atc: num(r, 'atc'), ic: num(r, 'ic'), purchases: num(r, 'purchases'), purchaseValue: num(r, 'purchase_value'), roas: num(r, 'roas'),
        leads: num(r, 'leads'), conversations: num(r, 'conversations'), registrations: num(r, 'registrations'),
        conversions: num(r, 'conversions'), conversionValue: num(r, 'conversion_value'),
        budgetAdset: num(r, 'budget_adset'), budgetAdsetType: String(get(r, 'budget_adset_type') || '').trim(),
        budgetCampaign: num(r, 'budget_campaign'), budgetCampaignType: String(get(r, 'budget_campaign_type') || '').trim(),
        objective: String(get(r, 'objective') || '').trim()
      };
      if (platform === 'google' && rec.results == null && rec.conversions != null) { rec.results = rec.conversions; if (!rec.resultTypeRaw) rec.resultTypeRaw = 'conversion'; }
      if (platform === 'google' && rec.purchaseValue == null && rec.conversionValue != null) rec.purchaseValue = rec.conversionValue;
      records.push(rec);
    });

    if (!records.length) return { ok: false, error: 'O arquivo tem cabeçalho, mas nenhuma linha de campanha. Confira o período e se havia campanhas com entrega.' };
    if (map.spend === undefined) warnings.push('Sem a coluna "Valor usado": não dá para calcular custo. Inclua a coluna no Gerenciador e exporte de novo.');

    const level = map.ad !== undefined && records.some(function (r) { return r.ad; }) ? 'ad'
      : (map.adset !== undefined && records.some(function (r) { return r.adset; }) ? 'adset' : 'campaign');
    const hasDays = map.day !== undefined && records.some(function (r) { return r.day; }) && (function () {
      const keys = {}; let dup = false; records.forEach(function (r) { const k = r.campaign + '|' + r.adset + '|' + r.ad; if (keys[k]) dup = true; keys[k] = 1; }); return dup;
    })();

    // período
    let pStart = null, pEnd = null;
    records.forEach(function (r) {
      [r.start, r.day].forEach(function (d) { if (d && (!pStart || d < pStart)) pStart = d; });
      [r.end, r.day].forEach(function (d) { if (d && (!pEnd || d > pEnd)) pEnd = d; });
    });
    // Sem datas nas linhas (Google Ads por campanha): o período vem na linha de título acima do cabeçalho.
    if (!pStart && !pEnd) { const pre = periodFromPreamble(rows, hr, dayFirst); if (pre) { pStart = pre.start; pEnd = pre.end; } }
    const accountName = (records.find(function (r) { return r.account; }) || {}).account || '';

    return {
      ok: true, platform: platform, level: level, hasDays: hasDays, headers: headers, map: map, unknown: mh.unknown,
      currency: mh.currency || (platform === 'meta' ? null : null), records: records, summaryRows: summaryRows.length,
      period: { start: pStart, end: pEnd, days: pStart && pEnd ? Math.round((Date.parse(pEnd) - Date.parse(pStart)) / 86400000) + 1 : null },
      account: accountName, warnings: warnings
    };
  }

  // Colunas que fazem falta para cada análise (o guia "como exportar" usa esta lista).
  function missingColumns(report) {
    const m = report.map; const out = [];
    const need = function (f, why) { if (m[f] === undefined) out.push({ field: f, label: FIELD_LABELS[f], why: why }); };
    need('spend', 'sem ela não há custo nem decisão');
    if (report.platform === 'google') { need('conversions', 'é o resultado que a ferramenta compara com a sua meta'); }
    else {
      need('results', 'é o resultado que a ferramenta compara com a sua meta');
      need('result_type', 'diz se o resultado é compra, lead, conversa… (sem ele, os tipos se misturam)');
    }
    need('impressions', 'para CTR e CPM');
    if (report.platform !== 'google') {
      need('link_clicks', 'para achar onde o funil vaza');
      need('frequency', 'para ver se o público já cansou do anúncio');
      const hasBuy = report.records.some(function (r) { return resultTypeOf(r.resultTypeRaw) === 'compra'; }) || m.purchases !== undefined;
      if (hasBuy) {
        need('purchase_value', 'para calcular o ROAS');
        need('lpv', 'para saber se a página carrega');
        need('ic', 'para saber se o problema é o checkout');
      }
      if (report.level !== 'campaign') need('budget_adset', 'para calcular o novo orçamento ao escalar');
    }
    return out;
  }

  // ───────────────────────── agregação por entidade ─────────────────────────
  const SUM_FIELDS = ['spend', 'impressions', 'reach', 'results', 'linkClicks', 'clicksAll', 'lpv', 'atc', 'ic', 'purchases', 'purchaseValue', 'leads', 'conversations', 'registrations', 'conversions', 'conversionValue'];

  function entityKey(r, level) {
    const parts = level === 'ad' ? [r.campaign, r.adset, r.ad] : level === 'adset' ? [r.campaign, r.adset] : [r.campaign];
    return parts.map(function (p) { return norm(p); }).join(' › ');
  }

  function aggregate(report) {
    const level = report.level; const groups = new Map();
    report.records.forEach(function (r) {
      const k = entityKey(r, level);
      let g = groups.get(k);
      if (!g) {
        g = { key: k, campaign: r.campaign, adset: r.adset, ad: r.ad, name: level === 'ad' ? r.ad : level === 'adset' ? r.adset : r.campaign, level: level,
          typesCount: {}, statuses: [], budgets: [], budgetTypes: [], days: [], present: {}, rows: 0, freqWeighted: 0, freqImpr: 0 };
        SUM_FIELDS.forEach(function (f) { g[f] = null; });
        groups.set(k, g);
      }
      g.rows++;
      SUM_FIELDS.forEach(function (f) { if (isNum(r[f])) { g[f] = (g[f] || 0) + r[f]; g.present[f] = true; } });
      const t = resultTypeOf(r.resultTypeRaw) || (report.platform === 'google' ? 'conversao' : null);
      if (t) g.typesCount[t] = (g.typesCount[t] || 0) + (isNum(r.results) ? r.results : 0) + 1e-9;
      const st = level === 'ad' ? (r.statusAd || r.statusAdset || r.statusCampaign) : level === 'adset' ? (r.statusAdset || r.statusCampaign || r.statusAd) : (r.statusCampaign || r.statusAdset || r.statusAd);
      if (st) g.statuses.push({ day: r.day || r.end || '', st: st });
      if (isNum(r.budgetAdset) && r.budgetAdset > 0) { g.budgets.push(r.budgetAdset); g.budgetTypes.push(r.budgetAdsetType); g.budgetScope = 'conjunto'; }
      else if (isNum(r.budgetCampaign) && r.budgetCampaign > 0) { g.budgets.push(r.budgetCampaign); g.budgetTypes.push(r.budgetCampaignType); g.budgetScope = g.budgetScope || 'campanha'; }
      if (isNum(r.frequency) && isNum(r.impressions) && r.impressions > 0) { g.freqWeighted += r.frequency * r.impressions; g.freqImpr += r.impressions; }
      if (report.hasDays && r.day) g.days.push({ day: r.day, spend: r.spend || 0, impressions: r.impressions || 0, linkClicks: r.linkClicks != null ? r.linkClicks : r.clicksAll, results: r.results || 0, frequency: r.frequency });
    });

    const ents = [];
    groups.forEach(function (g) {
      // tipo de resultado dominante
      let type = null, best = -1;
      Object.keys(g.typesCount).forEach(function (t) { if (g.typesCount[t] > best) { best = g.typesCount[t]; type = t; } });
      g.mixedTypes = Object.keys(g.typesCount).length > 1;
      g.type = type || inferTypeFromColumns(g);
      // resultado: para compra, a coluna Compras é mais confiável que "Resultados"
      let results = g.results;
      if (g.type === 'compra' && isNum(g.purchases) && !g.mixedTypes) results = g.purchases;
      if (g.type === 'conversa' && results == null && isNum(g.conversations)) results = g.conversations;
      if (g.type === 'lead' && results == null && isNum(g.leads)) results = g.leads;
      g.resultsCount = isNum(results) ? Math.round(results * 100) / 100 : 0;
      g.value = isNum(g.purchaseValue) ? g.purchaseValue : null;
      // status: o mais recente
      g.statuses.sort(function (a, b) { return a.day < b.day ? -1 : a.day > b.day ? 1 : 0; });
      g.status = g.statuses.length ? g.statuses[g.statuses.length - 1].st : 'desconhecido';
      // orçamento diário (o último informado)
      if (g.budgets.length) {
        g.budget = g.budgets[g.budgets.length - 1];
        const bt = norm(g.budgetTypes[g.budgetTypes.length - 1] || '');
        g.budgetKind = /vitalic|lifetime|total|tiempo de vida|vitalicio/.test(bt) ? 'total' : 'diario';
      } else { g.budget = null; g.budgetKind = null; }
      // métricas
      const clicks = isNum(g.linkClicks) ? g.linkClicks : null;
      g.ctr = isNum(clicks) && g.impressions > 0 ? clicks / g.impressions * 100 : null;
      g.ctrIsAll = !isNum(g.linkClicks) && isNum(g.clicksAll);
      if (g.ctr == null && isNum(g.clicksAll) && g.impressions > 0) g.ctr = g.clicksAll / g.impressions * 100;
      g.cpm = g.impressions > 0 && isNum(g.spend) ? g.spend / g.impressions * 1000 : null;
      g.cpc = isNum(clicks) && clicks > 0 && isNum(g.spend) ? g.spend / clicks : null;
      // Num relatório por dia, frequência e alcance não se somam (a mesma pessoa aparece em vários dias).
      if (report.hasDays) { g.frequency = null; g.reach = null; }
      else g.frequency = g.freqImpr > 0 ? g.freqWeighted / g.freqImpr : (isNum(g.reach) && g.reach > 0 && isNum(g.impressions) ? g.impressions / g.reach : null);
      g.cost = g.resultsCount > 0 && isNum(g.spend) ? g.spend / g.resultsCount : null;
      g.roas = isNum(g.value) && g.spend > 0 ? g.value / g.spend : null;
      g.aov = isNum(g.value) && isNum(g.purchases) && g.purchases > 0 ? g.value / g.purchases : null;
      g.days.sort(function (a, b) { return a.day < b.day ? -1 : 1; });
      g.activeDays = g.days.filter(function (d) { return d.spend > 0; }).length;
      delete g.statuses; delete g.budgets; delete g.budgetTypes; delete g.freqWeighted; delete g.freqImpr;
      ents.push(g);
    });
    return ents;
  }

  function inferTypeFromColumns(g) {
    if (g.present.purchases && (g.purchases || 0) > 0) return 'compra';
    if (g.present.leads && (g.leads || 0) > 0) return 'lead';
    if (g.present.conversations && (g.conversations || 0) > 0) return 'conversa';
    if (g.present.conversions) return 'conversao';
    if (g.present.purchases) return 'compra';
    if (g.present.linkClicks) return 'clique';
    return 'outro';
  }

  // ───────────────────────── estatística ─────────────────────────
  // log Γ (Lanczos) para a Poisson não estourar com λ grande.
  function lgamma(x) {
    const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
    x -= 1; let a = c[0]; const t = x + g + 0.5;
    for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
  }
  // P(X ≤ k) para X ~ Poisson(λ)
  function poissonCdf(k, lam) {
    if (!(lam > 0)) return 1;
    k = Math.floor(k); if (k < 0) return 0;
    let mx = -Infinity; const logs = [];
    for (let i = 0; i <= k; i++) { const l = -lam + i * Math.log(lam) - lgamma(i + 1); logs.push(l); if (l > mx) mx = l; }
    let s = 0; logs.forEach(function (l) { s += Math.exp(l - mx); });
    return clamp(Math.exp(mx + Math.log(s)), 0, 1);
  }
  // Menor λ com P(X ≤ k) < α (busca binária) — "quanto mais gastar sem resultado até ficar claro".
  function lambdaToReject(k, alpha) {
    let lo = 0, hi = Math.max(5, k * 4 + 10);
    while (poissonCdf(k, hi) >= alpha) hi *= 2;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (poissonCdf(k, mid) < alpha) hi = mid; else lo = mid; }
    return hi;
  }
  function median(arr) { const a = arr.filter(isNum).slice().sort(function (x, y) { return x - y; }); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }

  const SENSITIVITY = {
    prudente: { alpha: 0.05, label: 'Prudente' },
    equilibrado: { alpha: 0.10, label: 'Equilibrado' },
    agressivo: { alpha: 0.20, label: 'Agressivo' }
  };

  // ───────────────────────── metas → custo-alvo por tipo ─────────────────────────
  function typeStats(ents) {
    const by = {};
    ents.forEach(function (e) {
      const t = e.type; if (!t) return;
      const s = by[t] || (by[t] = { type: t, spend: 0, results: 0, value: 0, purchases: 0, impressions: 0, clicks: 0, lpv: 0, ic: 0, entities: 0, hasValue: false });
      s.entities++; s.spend += e.spend || 0; s.results += e.resultsCount || 0; s.impressions += e.impressions || 0;
      s.clicks += (isNum(e.linkClicks) ? e.linkClicks : (e.clicksAll || 0)); s.lpv += e.lpv || 0; s.ic += e.ic || 0;
      if (isNum(e.value)) { s.value += e.value; s.hasValue = true; } if (isNum(e.purchases)) s.purchases += e.purchases;
    });
    Object.keys(by).forEach(function (t) {
      const s = by[t];
      s.cost = s.results > 0 ? s.spend / s.results : null;
      s.roas = s.hasValue && s.spend > 0 ? s.value / s.spend : null;
      s.aov = s.hasValue && s.purchases > 0 ? s.value / s.purchases : null;
      s.ctr = s.impressions > 0 ? s.clicks / s.impressions * 100 : null;
    });
    return by;
  }

  /**
   * metas: { compra: { cpa, roas, ticket, margem (0–100), }, lead: { cpa, ticket, margem, conversao (0–100) }, conversa: { cpa }, … }
   * Devolve { T, kind: 'meta'|'roas'|'equilibrio'|'media', note }.
   */
  function targetFor(type, goals, stats) {
    const g = (goals && goals[type]) || {}; const st = stats[type] || {};
    const margin = isNum(g.margem) && g.margem > 0 ? g.margem / 100 : null;
    if (isNum(g.cpa) && g.cpa > 0) return { T: g.cpa, kind: 'meta', note: 'sua meta' };
    if (type === 'compra') {
      const aov = isNum(g.ticket) && g.ticket > 0 ? g.ticket : st.aov;
      if (isNum(g.roas) && g.roas > 0 && isNum(aov)) return { T: aov / g.roas, kind: 'roas', note: 'ROAS-alvo ' + fmtNum(g.roas, 2) + ' com ticket de ' + fmtMoney(aov) };
      if (isNum(g.ticket) && g.ticket > 0 && margin) return { T: g.ticket * margin, kind: 'equilibrio', note: 'ponto de equilíbrio (ticket × margem)' };
    }
    if (type === 'lead' && isNum(g.ticket) && g.ticket > 0 && margin && isNum(g.conversao) && g.conversao > 0) {
      return { T: g.ticket * margin * (g.conversao / 100), kind: 'equilibrio', note: 'ponto de equilíbrio (ticket × margem × conversão de lead em venda)' };
    }
    if (isNum(st.cost) && st.cost > 0) return { T: st.cost, kind: 'media', note: 'média da própria conta (sem meta informada)' };
    return { T: null, kind: null, note: 'sem resultado no período para comparar' };
  }

  // ───────────────────────── funil e fadiga ─────────────────────────
  const REF = { ctr: 1.0, lpvRate: 70, icRate: 8, buyRate: 35, leadRate: 12 };

  function funnelBenchmarks(ents) {
    const by = {};
    ents.forEach(function (e) {
      const b = by[e.type] || (by[e.type] = { ctr: [], lpvRate: [], icRate: [], buyRate: [], leadRate: [] });
      const r = funnelRates(e);
      if (isNum(r.ctr) && (e.impressions || 0) >= 1000) b.ctr.push(r.ctr);
      if (isNum(r.lpvRate) && (e.linkClicks || 0) >= 30) b.lpvRate.push(r.lpvRate);
      if (isNum(r.icRate) && (e.lpv || 0) >= 30) b.icRate.push(r.icRate);
      if (isNum(r.buyRate) && (e.ic || 0) >= 10) b.buyRate.push(r.buyRate);
      if (isNum(r.leadRate) && (e.lpv || 0) >= 30) b.leadRate.push(r.leadRate);
    });
    const out = {};
    Object.keys(by).forEach(function (t) {
      out[t] = {};
      Object.keys(by[t]).forEach(function (k) { const arr = by[t][k]; out[t][k] = arr.length >= 3 ? { v: median(arr), src: 'conta' } : { v: REF[k], src: 'referencia' }; });
    });
    return out;
  }

  function funnelRates(e) {
    const clicks = isNum(e.linkClicks) ? e.linkClicks : null;
    return {
      ctr: e.ctr,
      lpvRate: isNum(clicks) && clicks > 0 && isNum(e.lpv) ? e.lpv / clicks * 100 : null,
      icRate: isNum(e.lpv) && e.lpv > 0 && isNum(e.ic) ? e.ic / e.lpv * 100 : null,
      buyRate: isNum(e.ic) && e.ic > 0 && isNum(e.purchases) ? e.purchases / e.ic * 100 : null,
      leadRate: (e.type === 'lead' || e.type === 'cadastro') && isNum(e.lpv) && e.lpv > 0 ? e.resultsCount / e.lpv * 100 : null
    };
  }

  const LEAK_TEXT = {
    ctr: { stage: 'Criativo', fix: 'Pouca gente clica: troque o gancho, a imagem ou os primeiros 3 segundos do vídeo.' },
    lpvRate: { stage: 'Página carregando', fix: 'Muita gente clica e não chega a ver a página: confira a velocidade, o link e o redirecionamento.' },
    icRate: { stage: 'Página e oferta', fix: 'Visitam a página e não vão para o checkout: reveja a promessa, o preço e o botão de compra.' },
    buyRate: { stage: 'Checkout', fix: 'Iniciam a compra e não terminam: teste o link do checkout, os meios de pagamento (Pix, cartão) e o preço final com taxas.' },
    leadRate: { stage: 'Página de cadastro', fix: 'Visitam a página e não se cadastram: encurte o formulário e deixe a promessa mais clara.' }
  };

  function findLeak(e, bench) {
    if (!['compra', 'checkout', 'lead', 'cadastro', 'conversao'].includes(e.type)) {
      // topo de funil: só o criativo, e só quando o objetivo é clique/visita (engajamento e vídeo não vivem de CTR do link)
      if (!['clique', 'lpv', 'conversa', 'perfil'].includes(e.type)) return null;
      const b = bench && bench.ctr; const r = e.ctr;
      if (isNum(r) && b && isNum(b.v) && (e.impressions || 0) >= 2000 && r < b.v * 0.6) return { stage: 'ctr', rate: r, ref: b.v, src: b.src, text: LEAK_TEXT.ctr };
      return null;
    }
    const rates = funnelRates(e); let worst = null;
    const minDen = { ctr: (e.impressions || 0) >= 2000, lpvRate: (e.linkClicks || 0) >= 40, icRate: (e.lpv || 0) >= 40, buyRate: (e.ic || 0) >= 8, leadRate: (e.lpv || 0) >= 40 };
    ['ctr', 'lpvRate', 'icRate', 'buyRate', 'leadRate'].forEach(function (k) {
      const r = rates[k]; const b = bench && bench[k];
      if (!isNum(r) || !b || !isNum(b.v) || !minDen[k]) return;
      const ratio = r / b.v;
      if (ratio < 0.6 && (!worst || ratio < worst.ratio)) worst = { stage: k, rate: r, ref: b.v, src: b.src, ratio: ratio, text: LEAK_TEXT[k] };
    });
    return worst;
  }

  function findFatigue(e) {
    const d = (e.days || []).filter(function (x) { return x.impressions > 0; });
    if (d.length >= 6) {
      const n = Math.floor(d.length / 3);
      const head = d.slice(0, n), tail = d.slice(-n);
      const sum = function (a, f) { return a.reduce(function (s, x) { return s + (x[f] || 0); }, 0); };
      const ctrH = sum(head, 'impressions') > 0 ? sum(head, 'linkClicks') / sum(head, 'impressions') * 100 : null;
      const ctrT = sum(tail, 'impressions') > 0 ? sum(tail, 'linkClicks') / sum(tail, 'impressions') * 100 : null;
      const cpmH = sum(head, 'impressions') > 0 ? sum(head, 'spend') / sum(head, 'impressions') * 1000 : null;
      const cpmT = sum(tail, 'impressions') > 0 ? sum(tail, 'spend') / sum(tail, 'impressions') * 1000 : null;
      if (isNum(ctrH) && isNum(ctrT) && ctrH > 0 && ctrT <= ctrH * 0.75 && sum(tail, 'impressions') >= 1500) {
        return { kind: 'tendencia', ctrFrom: ctrH, ctrTo: ctrT, cpmFrom: cpmH, cpmTo: cpmT, drop: (1 - ctrT / ctrH) * 100,
          text: 'O CTR caiu de ' + fmtPct(ctrH) + ' para ' + fmtPct(ctrT) + ' do começo para o fim do período' + (isNum(cpmH) && isNum(cpmT) && cpmT > cpmH * 1.1 ? ', e o CPM subiu de ' + fmtMoney(cpmH) + ' para ' + fmtMoney(cpmT) : '') + ': o público está se cansando deste criativo.' };
      }
      return null;
    }
    if (isNum(e.frequency) && e.frequency >= 3.5 && e.level !== 'campaign') {
      return { kind: 'frequencia', frequency: e.frequency, text: 'Frequência de ' + fmtNum(e.frequency, 1) + ': em média, cada pessoa já viu este anúncio ' + fmtNum(e.frequency, 1) + ' vezes. Se o público for frio, prepare um criativo novo.' };
    }
    return null;
  }

  // ───────────────────────── decisão por linha ─────────────────────────
  const DECISIONS = {
    escalar: { label: 'Escalar', order: 2 },
    manter: { label: 'Manter', order: 4 },
    aguardar: { label: 'Aguardar dados', order: 5 },
    ajustar: { label: 'Ajustar', order: 1 },
    pausar: { label: 'Pausar', order: 0 },
    desligado: { label: 'Já desligado', order: 6 },
    sem_meta: { label: 'Sem referência', order: 7 }
  };

  function decideEntity(e, ctx) {
    const info = TYPE_INFO[e.type] || TYPE_INFO.outro;
    const tgt = ctx.targets[e.type] || { T: null };
    const T = tgt.T; const alpha = ctx.alpha; const S = e.spend || 0; const k = Math.floor(e.resultsCount || 0);
    const bottom = info.bottom || tgt.kind === 'meta';
    const out = { code: null, reasons: [], next: null, confidence: null, pWorse: null, pBetter: null, target: T, targetKind: tgt.kind, waste: 0, budgetAction: null };
    out.leak = findLeak(e, ctx.bench[e.type]);
    out.fatigue = findFatigue(e);

    if (e.status === 'inativo') {
      out.code = 'desligado';
      out.reasons.push('Já está desligado no Gerenciador' + (S > 0 ? ' (gastou ' + fmtMoney(S) + ' no período).' : '.'));
      return out;
    }
    if (!(S > 0)) { out.code = 'aguardar'; out.reasons.push('Sem gasto no período — nada para avaliar ainda.'); return out; }
    if (!isNum(T) || !(T > 0)) {
      out.code = 'sem_meta'; out.reasons.push('Sem meta e sem resultados deste tipo na conta para comparar. Informe a meta de ' + info.costLabel + '.');
      return out;
    }

    const lam = S / T;
    const pWorse = poissonCdf(k, lam);
    const pBetter = k > 0 ? 1 - poissonCdf(k - 1, lam) : 1;
    const cost = k > 0 ? S / k : null;
    out.pWorse = pWorse; out.pBetter = pBetter;
    const tName = tgt.kind === 'media' ? 'a média da conta' : tgt.kind === 'equilibrio' ? 'o ponto de equilíbrio' : tgt.kind === 'roas' ? 'o custo que dá o seu ROAS-alvo' : 'a sua meta';
    const expected = lam; // resultados esperados se estivesse exatamente na meta
    const relaxed = !bottom && tgt.kind === 'media'; // topo de funil comparado com a média: só casos gritantes

    if (pWorse < alpha && (k === 0 || cost >= T * (relaxed ? 2 : 1.5))) {
      out.code = 'pausar';
      out.waste = Math.max(0, S - k * T);
      out.confidence = 1 - pWorse;
      if (k === 0) out.reasons.push('Gastou ' + fmtMoney(S) + ' (' + fmtNum(lam, 1) + '× ' + tName + ' de ' + fmtMoney(T) + ') sem ' + nenhum(info) + '.');
      else out.reasons.push(cap(info.costLabel) + ' de ' + fmtMoney(cost) + ', ' + fmtPctDelta(cost / T - 1) + ' acima ' + deC(tName) + ' (' + fmtMoney(T) + '), com ' + k + ' ' + plural(info.unit, k) + ' em ' + fmtMoney(S) + '.');
      out.reasons.push('No ritmo ' + deC(tName) + ', o normal seria ter ' + fmtNum(expected, 1) + ' ' + plural(info.unit, 2) + ' — a chance de um anúncio nesse ritmo ' + (k === 0 ? 'não ter ' + nenhum(info) : 'ter só ' + k) + ' é ' + fmtChance(pWorse) + '.');
      return out;
    }

    if (pBetter < alpha && k >= 3 && cost <= T * 0.85 && !relaxed) {
      out.code = 'escalar';
      out.confidence = 1 - pBetter;
      out.reasons.push(cap(info.costLabel) + ' de ' + fmtMoney(cost) + ', ' + fmtPctDelta(1 - cost / T) + ' abaixo ' + deC(tName) + ' (' + fmtMoney(T) + '), com ' + k + ' ' + plural(info.unit, k) + '.');
      if (isNum(e.roas)) out.reasons.push('ROAS de ' + fmtNum(e.roas, 2) + ' no período.');
      out.reasons.push('A chance de isso ser sorte é ' + fmtChance(pBetter) + '.');
      if (isNum(e.budget) && e.budgetKind === 'diario') {
        const nb = Math.ceil(e.budget * 1.2);
        out.budgetAction = { from: e.budget, to: nb, scope: e.budgetScope || 'conjunto', text: 'Suba o orçamento diário ' + ((e.budgetScope || 'conjunto') === 'campanha' ? 'da campanha' : 'do conjunto') + ' de ' + fmtMoney(e.budget) + ' para ' + fmtMoney(nb) + ' (+20%) e espere 72 h antes de subir de novo: subidas grandes reiniciam o aprendizado.' };
      } else {
        out.budgetAction = { text: e.level === 'ad' ? 'Concentre a verba neste anúncio (pause os perdedores do mesmo conjunto) ou duplique-o num conjunto novo. Suba no máximo 20% a cada 72 h.' : 'Suba o orçamento em até 20% e espere 72 h antes de subir de novo.' };
      }
      return out;
    }

    // quanto mais gastar sem novo resultado até a decisão virar "pausar"
    const lamStar = lambdaToReject(k, alpha);
    const extra = Math.max(0, lamStar * T - S);

    if (lam < 1 && k === 0) {
      out.code = 'aguardar';
      out.reasons.push('Gastou ' + fmtMoney(S) + ', menos que ' + tName + ' (' + fmtMoney(T) + '). Ainda é cedo para julgar — zero ' + plural(info.unit, 2) + ' com esse gasto é normal.');
      out.next = 'Se gastar mais ' + fmtMoney(extra) + ' sem ' + nenhum(info) + ', pause.';
      return out;
    }

    if (isNum(cost) && cost > T * 1.2) {
      out.code = 'ajustar';
      out.reasons.push(cap(info.costLabel) + ' de ' + fmtMoney(cost) + ', ' + fmtPctDelta(cost / T - 1) + ' acima ' + deC(tName) + ' (' + fmtMoney(T) + '), mas com dados ainda insuficientes para pausar com segurança.');
      out.next = 'Se gastar mais ' + fmtMoney(extra) + ' sem novo resultado, pause.';
      if (out.leak) out.reasons.push('Onde ajustar: ' + out.leak.text.fix);
      else if (out.fatigue) out.reasons.push('Onde ajustar: criativo cansado — ' + out.fatigue.text);
      return out;
    }

    if (isNum(cost) && cost > T && (out.leak || (out.fatigue && out.fatigue.kind === 'tendencia'))) {
      out.code = 'ajustar';
      out.reasons.push(cap(info.costLabel) + ' de ' + fmtMoney(cost) + ', um pouco acima ' + deC(tName) + ' (' + fmtMoney(T) + ').');
      out.reasons.push('Onde ajustar: ' + (out.leak ? out.leak.text.fix : out.fatigue.text));
      out.next = 'Se gastar mais ' + fmtMoney(extra) + ' sem novo resultado, pause.';
      return out;
    }

    out.code = (k === 0 || lam < 1) ? 'aguardar' : 'manter';
    if (out.code === 'aguardar') {
      out.reasons.push(k + ' ' + plural(info.unit, k) + ' com ' + fmtMoney(S) + ' gastos. Bom sinal, mas ainda é pouco dado para escalar.');
    } else {
      const rel = cost <= T * 0.85 ? fmtPctDelta(1 - cost / T) + ' abaixo ' : cost <= T ? 'perto ' : 'um pouco acima ';
      out.reasons.push(cap(info.costLabel) + ' de ' + fmtMoney(cost) + ', ' + rel + deC(tName) + ' (' + fmtMoney(T) + '), com ' + k + ' ' + plural(info.unit, k) + '.');
      if (relaxed && k >= 3 && cost <= T * 0.85) out.reasons.push('É o mais barato deste tipo na conta, mas sem uma meta sua não dá para dizer que vale escalar. Informe a meta de ' + info.costLabel + ' para a ferramenta decidir.');
      else if (k >= 3 && cost <= T * 0.85) out.reasons.push('Ainda pode ser sorte (chance ' + fmtChance(pBetter) + '): mantenha e reavalie com mais dados antes de escalar.');
    }
    if (extra > 0) out.next = 'Se gastar mais ' + fmtMoney(extra) + ' sem novo resultado, pause.';
    if (out.fatigue && out.code === 'manter') out.reasons.push('Atenção: ' + out.fatigue.text);
    return out;
  }

  // ───────────────────────── análise completa ─────────────────────────
  function analyze(report, goals, opts) {
    opts = opts || {};
    const sens = SENSITIVITY[opts.sensitivity] || SENSITIVITY.equilibrado;
    const ents = aggregate(report);
    const stats = typeStats(ents);
    const targets = {};
    Object.keys(stats).forEach(function (t) { targets[t] = targetFor(t, goals || {}, stats); });
    const bench = funnelBenchmarks(ents);
    const ctx = { targets: targets, alpha: sens.alpha, bench: bench };
    ents.forEach(function (e) { e.decision = decideEntity(e, ctx); });
    ents.sort(function (a, b) {
      const oa = DECISIONS[a.decision.code].order, ob = DECISIONS[b.decision.code].order;
      if (oa !== ob) return oa - ob;
      if (a.decision.code === 'pausar') return (b.decision.waste || 0) - (a.decision.waste || 0);
      if (a.decision.code === 'escalar') return (b.resultsCount || 0) - (a.resultsCount || 0);
      return (b.spend || 0) - (a.spend || 0);
    });

    const counts = {}; Object.keys(DECISIONS).forEach(function (k) { counts[k] = 0; });
    let spend = 0, wasted = 0, freed = 0, value = 0, hasValue = false;
    ents.forEach(function (e) {
      counts[e.decision.code]++; spend += e.spend || 0;
      if (e.decision.code === 'pausar') { wasted += e.decision.waste || 0; if (isNum(e.budget) && e.budgetKind === 'diario' && e.level !== 'ad') freed += e.budget; }
      if (isNum(e.value)) { value += e.value; hasValue = true; }
    });
    const plan = buildPlan(ents);
    return {
      entities: ents, stats: stats, targets: targets, bench: bench, sensitivity: opts.sensitivity || 'equilibrado', alpha: sens.alpha,
      totals: { spend: spend, wasted: wasted, freedDaily: freed, value: hasValue ? value : null, roas: hasValue && spend > 0 ? value / spend : null, entities: ents.length },
      counts: counts, plan: plan
    };
  }

  function crumb(e) {
    const parts = e.level === 'ad' ? [e.campaign, e.adset, e.ad] : e.level === 'adset' ? [e.campaign, e.adset] : [e.campaign];
    return parts.filter(Boolean).join(' › ');
  }

  function buildPlan(ents) {
    const items = [];
    ents.forEach(function (e) {
      const d = e.decision; const lvl = e.level === 'ad' ? 'o anúncio' : e.level === 'adset' ? 'o conjunto' : 'a campanha';
      if (d.code === 'pausar') items.push({ id: 'p:' + e.key, kind: 'pausar', title: 'Pausar ' + lvl + ' "' + e.name + '"', detail: d.reasons[0], money: d.waste, key: e.key, where: crumb(e) });
      else if (d.code === 'ajustar') items.push({ id: 'a:' + e.key, kind: 'ajustar', title: 'Ajustar ' + lvl + ' "' + e.name + '"', detail: (d.leak ? d.leak.text.fix : (d.fatigue ? 'Criativo cansado: troque o criativo.' : d.reasons[0])), money: e.spend || 0, key: e.key, where: crumb(e) });
      else if (d.code === 'escalar') items.push({ id: 'e:' + e.key, kind: 'escalar', title: 'Escalar ' + lvl + ' "' + e.name + '"', detail: d.budgetAction ? d.budgetAction.text : d.reasons[0], money: e.value || e.spend || 0, key: e.key, where: crumb(e) });
      else if (d.code === 'manter' && d.fatigue) items.push({ id: 'f:' + e.key, kind: 'criativo', title: 'Preparar criativo novo para "' + e.name + '"', detail: d.fatigue.text, money: e.spend || 0, key: e.key, where: crumb(e) });
    });
    const ord = { pausar: 0, ajustar: 1, escalar: 2, criativo: 3 };
    items.sort(function (a, b) { return ord[a.kind] - ord[b.kind] || (b.money || 0) - (a.money || 0); });
    return items;
  }

  // ───────────────────────── regras automatizadas do Meta ─────────────────────────
  function buildRules(result, report) {
    const rules = []; const alpha = result.alpha;
    // Orçamento de campanha (Advantage+/CBO) é decidido por tipo de resultado: regra de escala de conjunto não vale nessas campanhas.
    const cboFor = function (t) {
      const recs = report.records.filter(function (r) { return (resultTypeOf(r.resultTypeRaw) || (report.platform === 'google' ? 'conversao' : null)) === t; });
      return recs.some(function (r) { return isNum(r.budgetCampaign) && r.budgetCampaign > 0; }) && !recs.some(function (r) { return isNum(r.budgetAdset) && r.budgetAdset > 0; });
    };
    Object.keys(result.targets).forEach(function (t) {
      const tg = result.targets[t]; const info = TYPE_INFO[t] || TYPE_INFO.outro;
      if (!info.bottom || !isNum(tg.T) || tg.kind === 'media' && !result.stats[t]) return;
      const cbo = cboFor(t);
      const T = tg.T;
      const zeroStop = roundMoneyUp(lambdaToReject(0, alpha) * T);
      const condName = t === 'compra' ? 'Compras no site' : t === 'lead' ? 'Leads' : t === 'conversa' ? 'Conversas por mensagem iniciadas' : 'Resultados';
      const costName = t === 'compra' ? 'Custo por compra no site' : t === 'lead' ? 'Custo por lead' : t === 'conversa' ? 'Custo por conversa por mensagem iniciada' : 'Custo por resultado';
      const tag = info.label;
      rules.push({ id: t + ':zero', type: t, title: tag + ': desligar anúncio que gastou sem resultado',
        why: 'Gastar ' + fmtMoney(zeroStop) + ' sem ' + nenhum(info) + ' é ' + fmtNum(zeroStop / T, 1) + '× a referência de ' + fmtMoney(T) + ' — a chance de ser um anúncio bom é menor que ' + fmtPct(alpha * 100, 0) + '.',
        fields: [['Aplicar a regra a', 'Todos os anúncios ativos (das campanhas de ' + tag.toLowerCase() + ')'], ['Ação', 'Desativar anúncios'], ['Condição 1', 'Valor usado é maior que ' + fmtMoney(zeroStop)], ['Condição 2', condName + ' é menor que 1'], ['Intervalo de tempo', 'Últimos 7 dias'], ['Programação', 'Continuamente'], ['Notificação', 'Ativada (no Facebook e por e-mail)']] });
      rules.push({ id: t + ':caro', type: t, title: tag + ': desligar anúncio caro com dados suficientes',
        why: 'Com 3 ou mais ' + plural(info.unit, 3) + ', um ' + info.costLabel + ' 50% acima da referência (' + fmtMoney(T * 1.5) + ') raramente volta sozinho.',
        fields: [['Aplicar a regra a', 'Todos os anúncios ativos (das campanhas de ' + tag.toLowerCase() + ')'], ['Ação', 'Desativar anúncios'], ['Condição 1', costName + ' é maior que ' + fmtMoney(roundMoneyUp(T * 1.5))], ['Condição 2', condName + ' é maior que 2'], ['Intervalo de tempo', 'Últimos 7 dias'], ['Programação', 'Diariamente'], ['Notificação', 'Ativada']] });
      rules.push({ id: t + ':escalar', type: t, title: tag + ': escalar ' + (cbo ? 'campanha vencedora' : 'conjunto vencedor') + ' em 20%',
        why: 'Sobe a verba aos poucos só quando o custo está ao menos 20% abaixo da referência, sem reiniciar o aprendizado.' + (cbo ? ' Suas campanhas usam orçamento de campanha (Advantage+), por isso a regra vale para campanhas.' : ''),
        fields: [['Aplicar a regra a', (cbo ? 'Todas as campanhas ativas' : 'Todos os conjuntos de anúncios ativos') + ' (de ' + tag.toLowerCase() + ')'], ['Ação', 'Aumentar o orçamento diário em 20%'], ['Limite do orçamento', 'Defina o teto diário que você aceita gastar'], ['Condição 1', costName + ' é menor que ' + fmtMoney(roundMoneyDown(T * 0.8))], ['Condição 2', condName + ' é maior que 4'], ['Intervalo de tempo', 'Últimos 3 dias'], ['Frequência da ação', 'No máximo uma vez a cada 72 horas'], ['Notificação', 'Ativada']] });
    });
    const allCtr = median(result.entities.map(function (e) { return (e.impressions || 0) >= 1000 ? e.ctr : null; }));
    if (isNum(allCtr)) {
      const lim = Math.max(0.3, round(allCtr * 0.7, 2));
      rules.push({ id: 'fadiga', type: '*', title: 'Aviso de criativo cansado',
        why: 'Frequência alta com CTR abaixo de 70% do CTR típico da sua conta (' + fmtPct(allCtr) + ') é o sinal clássico de cansaço do criativo.',
        fields: [['Aplicar a regra a', 'Todos os anúncios ativos'], ['Ação', 'Somente enviar notificação'], ['Condição 1', 'Frequência é maior que 3'], ['Condição 2', 'CTR (taxa de cliques no link) é menor que ' + fmtNum(lim, 2) + '%'], ['Intervalo de tempo', 'Últimos 7 dias'], ['Programação', 'Diariamente']] });
    }
    return rules;
  }

  function rulesAsText(rules) {
    return rules.map(function (r, i) {
      return (i + 1) + ') ' + r.title + '\n' + r.fields.map(function (f) { return '   • ' + f[0] + ': ' + f[1]; }).join('\n') + '\n   Por quê: ' + r.why;
    }).join('\n\n');
  }

  // ───────────────────────── comparação entre rodadas ─────────────────────────
  // Impressão digital dos números de uma análise: reconhece a reanálise do MESMO export quando o
  // período é desconhecido (export sem datas). Não guarda nenhum nome, só contagem e somas.
  function dataPrint(result) {
    let spend = 0, res = 0;
    (result.entities || []).forEach(function (e) { spend += e.spend || 0; res += e.resultsCount || 0; });
    return [(result.entities || []).length, Math.round(spend * 100), Math.round(res * 100)].join('|');
  }
  // Mesma rodada = mesma conta, plataforma e nível E o mesmo período. Período desconhecido nos dois lados
  // só conta como "mesma rodada" se os números forem idênticos; senão é outra semana e as duas ficam
  // (antes, dois períodos desconhecidos eram "iguais" e a semana nova apagava a anterior).
  function sameRound(a, b) {
    if (!a || !b || a.accountKey !== b.accountKey || a.level !== b.level || a.platform !== b.platform) return false;
    const pa = a.period || {}, pb = b.period || {};
    if (pa.start || pb.start || pa.end || pb.end) return pa.start === pb.start && pa.end === pb.end;
    return !!a.fp && a.fp === b.fp;
  }

  // Rodada anterior da MESMA conta/plataforma/nível. Com período conhecido, a anterior é a de fim de
  // período mais recente ANTES do fim desta (datas dos dados, nunca a hora em que a análise foi feita:
  // misturar savedAt "2026-12-03T…" com period.end "2026-11-30" escolhia a rodada errada). Sem rodada
  // datada anterior — ou sem período nesta — vale a última salva antes desta, entre as que não têm data
  // para comparar.
  function pickPrevious(rounds, r) {
    if (!r) return null;
    const same = (rounds || []).filter(function (x) { return x && x.id !== r.id && x.accountKey === r.accountKey && x.platform === r.platform && x.level === r.level; });
    const rEnd = r.period && r.period.end;
    if (rEnd) {
      const dated = same.filter(function (x) { return x.period && x.period.end && x.period.end < rEnd; });
      if (dated.length) return dated.sort(function (a, b) { return a.period.end < b.period.end ? 1 : a.period.end > b.period.end ? -1 : (a.savedAt < b.savedAt ? 1 : -1); })[0];
    }
    const earlier = same.filter(function (x) { return x.savedAt < r.savedAt && (!rEnd || !(x.period && x.period.end)); });
    return earlier.sort(function (a, b) { return a.savedAt < b.savedAt ? 1 : -1; })[0] || null;
  }

  function snapshot(report, result, meta) {
    meta = meta || {};
    return {
      v: 1, id: meta.id || ('r' + Date.now().toString(36)), savedAt: meta.savedAt || new Date().toISOString(),
      account: meta.account || report.account || '', platform: report.platform, level: report.level,
      period: report.period, currency: report.currency, sensitivity: result.sensitivity,
      totals: { spend: round(result.totals.spend, 2), wasted: round(result.totals.wasted, 2), value: result.totals.value == null ? null : round(result.totals.value, 2) },
      byType: Object.keys(result.stats).map(function (t) { const s = result.stats[t]; return { type: t, spend: round(s.spend, 2), results: round(s.results, 2), cost: s.cost == null ? null : round(s.cost, 2), roas: s.roas == null ? null : round(s.roas, 2), target: result.targets[t] && result.targets[t].T != null ? round(result.targets[t].T, 2) : null }; }),
      entities: result.entities.slice(0, 800).map(function (e) {
        return { key: e.key, name: e.name, crumb: crumb(e), type: e.type, spend: round(e.spend || 0, 2), results: round(e.resultsCount || 0, 2), cost: e.cost == null ? null : round(e.cost, 2), roas: e.roas == null ? null : round(e.roas, 2), status: e.status, decision: e.decision.code };
      }),
      done: meta.done || {}
    };
  }

  function compareRounds(prev, cur) {
    if (!prev || !cur) return null;
    const pm = new Map(prev.entities.map(function (e) { return [e.key, e]; }));
    const stillOn = [], improved = [], worsened = [], fresh = [];
    cur.entities.forEach(function (e) {
      const p = pm.get(e.key);
      if (!p) { if (e.spend > 0) fresh.push(e); return; }
      if (p.decision === 'pausar' && e.status !== 'inativo' && e.spend > 0) stillOn.push({ name: e.name, crumb: e.crumb, spend: e.spend });
      if (isNum(p.cost) && isNum(e.cost) && p.cost > 0) {
        const ch = e.cost / p.cost - 1;
        if (ch <= -0.15) improved.push({ name: e.name, from: p.cost, to: e.cost, change: ch });
        else if (ch >= 0.15) worsened.push({ name: e.name, from: p.cost, to: e.cost, change: ch });
      }
    });
    const typeDelta = cur.byType.map(function (t) {
      const p = prev.byType.find(function (x) { return x.type === t.type; });
      return { type: t.type, spendFrom: p ? p.spend : null, spendTo: t.spend, costFrom: p ? p.cost : null, costTo: t.cost, resultsFrom: p ? p.results : null, resultsTo: t.results, roasFrom: p ? p.roas : null, roasTo: t.roas };
    });
    return { prevPeriod: prev.period, curPeriod: cur.period, spendFrom: prev.totals.spend, spendTo: cur.totals.spend, typeDelta: typeDelta, stillOn: stillOn, improved: improved, worsened: worsened, fresh: fresh };
  }

  // ───────────────────────── formatação pt-BR ─────────────────────────
  let CURRENCY = 'BRL';
  function setCurrency(c) { CURRENCY = c || 'BRL'; }
  function fmtNum(x, d) {
    if (!isNum(x)) return '—';
    return x.toLocaleString('pt-BR', { minimumFractionDigits: d == null ? 0 : d, maximumFractionDigits: d == null ? 0 : d });
  }
  function fmtMoney(x) {
    if (!isNum(x)) return '—';
    const sym = { BRL: 'R$', USD: 'US$', EUR: '€', GBP: '£', MXN: 'MX$', ARS: 'AR$', CLP: 'CLP$', COP: 'COL$' }[CURRENCY] || CURRENCY;
    return sym + ' ' + x.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtPct(x, d) { if (!isNum(x)) return '—'; return fmtNum(x, d == null ? 2 : d) + '%'; }
  function fmtChance(p) { if (!isNum(p)) return '—'; if (p < 0.001) return 'menor que 0,1%'; return 'de ' + fmtPct(p * 100, p < 0.1 ? 1 : 0); }
  function fmtPctDelta(r) { return fmtNum(Math.abs(r) * 100, 0) + '%'; }
  function cap(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }
  function plural(unit, n) {
    if (n === 1) return unit;
    const map = { 'compra': 'compras', 'checkout': 'checkouts', 'adição ao carrinho': 'adições ao carrinho', 'conversa': 'conversas', 'lead': 'leads', 'cadastro': 'cadastros', 'conversão': 'conversões', 'instalação': 'instalações', 'visita': 'visitas', 'clique': 'cliques', 'visita ao perfil': 'visitas ao perfil', 'visualização': 'visualizações', 'engajamento': 'engajamentos', 'pessoa alcançada': 'pessoas alcançadas', 'impressão': 'impressões', 'resultado': 'resultados' };
    return map[unit] || unit + 's';
  }
  function de(t) { return 'de ' + t; }
  function deC(t) { return String('de ' + t).replace(/^de a /, 'da ').replace(/^de o /, 'do ').replace(/^de os /, 'dos ').replace(/^de as /, 'das '); }
  function nenhum(info) { return (info.g === 'f' ? 'nenhuma ' : 'nenhum ') + info.unit; }
  function roundMoneyUp(x) { return x >= 20 ? Math.ceil(x) : Math.ceil(x * 2) / 2; }
  function roundMoneyDown(x) { return x >= 20 ? Math.floor(x) : Math.floor(x * 2) / 2; }

  // ───────────────────────── exportações ─────────────────────────
  function csvCell(v, isText) {
    let s = v == null ? '' : String(v);
    if (isText && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // guarda contra fórmula, só em texto
    if (/[";\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function numCsv(x, d) { return isNum(x) ? x.toFixed(d == null ? 2 : d).replace('.', ',') : ''; }

  function toCsv(result) {
    const head = ['Campanha', 'Conjunto', 'Anúncio', 'Status', 'Tipo de resultado', 'Valor usado', 'Resultados', 'Custo por resultado', 'Referência', 'Tipo de referência', 'ROAS', 'CTR do link (%)', 'CPM', 'Frequência', 'Decisão', 'Motivo', 'Próximo limite', 'Onde vaza', 'Fadiga'];
    const lines = [head.map(function (h) { return csvCell(h, true); }).join(';')];
    result.entities.forEach(function (e) {
      const d = e.decision;
      lines.push([
        csvCell(e.campaign, true), csvCell(e.adset, true), csvCell(e.ad, true), csvCell(e.status, true), csvCell((TYPE_INFO[e.type] || TYPE_INFO.outro).label, true),
        numCsv(e.spend), numCsv(e.resultsCount, e.resultsCount % 1 ? 2 : 0), numCsv(e.cost), numCsv(d.target), csvCell(d.targetKind || '', true), numCsv(e.roas),
        numCsv(e.ctr), numCsv(e.cpm), numCsv(e.frequency), csvCell(DECISIONS[d.code].label, true), csvCell(d.reasons.join(' '), true), csvCell(d.next || '', true),
        csvCell(d.leak ? d.leak.text.stage : '', true), csvCell(d.fatigue ? d.fatigue.text : '', true)
      ].join(';'));
    });
    return '﻿' + lines.join('\r\n');
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /** Relatório do cliente: HTML autocontido, sem script, tudo escapado. */
  function reportHtml(data) {
    const r = data.result; const rep = data.report; const ai = data.ai || {};
    const periodo = rep.period && rep.period.start ? fmtDateBr(rep.period.start) + ' a ' + fmtDateBr(rep.period.end) : 'período do export';
    const kpis = Object.keys(r.stats).filter(function (t) { return (TYPE_INFO[t] || {}).bottom || r.stats[t].results > 0; }).map(function (t) {
      const s = r.stats[t]; const info = TYPE_INFO[t] || TYPE_INFO.outro; const tg = r.targets[t] || {};
      return '<div class="kpi"><p class="k">' + esc(info.label) + '</p><p class="v">' + esc(fmtNum(s.results, s.results % 1 ? 2 : 0)) + '</p><p class="s">' + esc(cap(info.costLabel)) + ': ' + esc(fmtMoney(s.cost)) + (isNum(tg.T) && tg.kind !== 'media' ? ' · meta ' + esc(fmtMoney(tg.T)) : '') + (isNum(s.roas) ? ' · ROAS ' + esc(fmtNum(s.roas, 2)) : '') + '</p></div>';
    }).join('');
    const rowsFor = function (code) {
      return r.entities.filter(function (e) { return e.decision.code === code; }).slice(0, 12).map(function (e) {
        return '<tr><td>' + esc(crumb(e)) + '</td><td class="n">' + esc(fmtMoney(e.spend)) + '</td><td class="n">' + esc(fmtNum(e.resultsCount, e.resultsCount % 1 ? 2 : 0)) + '</td><td class="n">' + esc(fmtMoney(e.cost)) + '</td><td>' + esc(e.decision.reasons[0] || '') + '</td></tr>';
      }).join('');
    };
    const section = function (code, title) {
      const rows = rowsFor(code); if (!rows) return '';
      return '<h2>' + esc(title) + '</h2><table><thead><tr><th>Campanha › conjunto › anúncio</th><th class="n">Investido</th><th class="n">Resultados</th><th class="n">Custo</th><th>Motivo</th></tr></thead><tbody>' + rows + '</tbody></table>';
    };
    const bullets = (ai.leitura || []).map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('');
    const tests = (ai.testes || []).map(function (t) { return '<li><strong>' + esc(t.alvo) + ':</strong> ' + esc(t.hipotese) + (t.como_testar ? ' <em>Como testar:</em> ' + esc(t.como_testar) : '') + '</li>'; }).join('');
    const css = 'body{font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1d2125;margin:0;background:#fff}main{max-width:900px;margin:0 auto;padding:40px 28px}header{border-bottom:3px solid #00653a;padding-bottom:16px;margin-bottom:24px}h1{font-size:28px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 10px;color:#00653a}p.m{color:#4b5560;margin:0}.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}.kpi{border:1px solid #d6dbe0;border-radius:6px;padding:12px 14px}.kpi .k{margin:0;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#4b5560}.kpi .v{margin:4px 0;font-size:26px;font-weight:800}.kpi .s{margin:0;font-size:13px;color:#4b5560}table{width:100%;border-collapse:collapse;font-size:13px}th,td{border-bottom:1px solid #e3e7eb;padding:7px 6px;text-align:left;vertical-align:top}th{font-size:12px;color:#4b5560}.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}.cli{background:#f3f6f4;border-left:4px solid #00653a;padding:12px 16px;border-radius:0 6px 6px 0}footer{margin-top:36px;color:#6b7580;font-size:12px}@media print{main{padding:0}h2{break-after:avoid}tr{break-inside:avoid}}';
    return '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + esc('Relatório de campanhas — ' + (data.account || rep.account || 'conta')) + '</title><style>' + css + '</style></head><body><main>' +
      '<header><h1>Relatório de campanhas' + (data.account || rep.account ? ' — ' + esc(data.account || rep.account) : '') + '</h1><p class="m">' + esc(periodo) + ' · ' + esc(fmtMoney(r.totals.spend)) + ' investidos' + (isNum(r.totals.roas) ? ' · ROAS ' + esc(fmtNum(r.totals.roas, 2)) : '') + '</p></header>' +
      '<div class="kpis">' + kpis + '</div>' +
      (ai.cliente ? '<h2>Leitura do período</h2><p class="cli">' + esc(ai.cliente) + '</p>' : '') +
      (bullets ? '<h2>Destaques</h2><ul>' + bullets + '</ul>' : '') +
      section('escalar', 'O que vamos escalar') + section('pausar', 'O que vamos pausar') + section('ajustar', 'O que vamos ajustar') +
      (tests ? '<h2>Próximos testes</h2><ul>' + tests + '</ul>' : '') +
      '<footer>Gerado com Campanhas IA (Comunidade Maestros da IA) a partir do export do gerenciador de anúncios. Decisões calculadas contra as metas informadas.</footer>' +
      '</main></body></html>';
  }

  function fmtDateBr(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : (iso || ''); }

  // ───────────────────────── IA: pacote, leitura e conferência de números ─────────────────────────
  function aiPayload(report, result, comparison, account) {
    const tipos = Object.keys(result.stats).map(function (t) {
      const s = result.stats[t]; const tg = result.targets[t] || {}; const info = TYPE_INFO[t] || TYPE_INFO.outro;
      return { tipo: info.label, investido: round(s.spend, 2), resultados: round(s.results, 2), custo_por_resultado: s.cost == null ? null : round(s.cost, 2), referencia: tg.T == null ? null : round(tg.T, 2), referencia_e: tg.note || null, custo_vs_referencia_pct: s.cost != null && tg.T ? round((s.cost / tg.T - 1) * 100, 0) : null, roas: s.roas == null ? null : round(s.roas, 2), ctr_pct: s.ctr == null ? null : round(s.ctr, 2) };
    });
    const itens = result.entities.filter(function (e) { return e.decision.code !== 'desligado'; }).slice(0, 18).map(function (e) {
      const d = e.decision; const tg = d.target;
      return { nome: crumb(e), tipo: (TYPE_INFO[e.type] || TYPE_INFO.outro).label, investido: round(e.spend || 0, 2), resultados: round(e.resultsCount || 0, 2), custo: e.cost == null ? null : round(e.cost, 2), referencia: tg == null ? null : round(tg, 2), custo_vs_referencia_pct: e.cost != null && tg ? round((e.cost / tg - 1) * 100, 0) : null, roas: e.roas == null ? null : round(e.roas, 2), ctr_pct: e.ctr == null ? null : round(e.ctr, 2), frequencia: e.frequency == null ? null : round(e.frequency, 1), decisao: DECISIONS[d.code].label, motivo: d.reasons.join(' '), onde_vaza: d.leak ? d.leak.text.stage : null, fadiga: d.fatigue ? d.fatigue.text : null };
    });
    const p = { conta: account || report.account || null, plataforma: report.platform === 'meta' ? 'Meta Ads' : report.platform === 'google' ? 'Google Ads' : 'outra', periodo: report.period && report.period.start ? fmtDateBr(report.period.start) + ' a ' + fmtDateBr(report.period.end) : null, dias: report.period ? report.period.days : null,
      investido_total: round(result.totals.spend, 2), gasto_acima_da_referencia_nas_linhas_a_pausar: round(result.totals.wasted, 2), roas_total: result.totals.roas == null ? null : round(result.totals.roas, 2),
      decisoes: { pausar: result.counts.pausar, ajustar: result.counts.ajustar, escalar: result.counts.escalar, manter: result.counts.manter, aguardar: result.counts.aguardar, ja_desligados: result.counts.desligado },
      por_tipo: tipos, itens: itens };
    if (comparison) {
      p.rodada_anterior = { periodo: comparison.prevPeriod && comparison.prevPeriod.start ? fmtDateBr(comparison.prevPeriod.start) + ' a ' + fmtDateBr(comparison.prevPeriod.end) : null, investido: comparison.spendFrom,
        por_tipo: comparison.typeDelta.map(function (t) { return { tipo: (TYPE_INFO[t.type] || TYPE_INFO.outro).label, custo_antes: t.costFrom, custo_agora: t.costTo, resultados_antes: t.resultsFrom, resultados_agora: t.resultsTo }; }),
        ainda_ligados_que_eram_para_pausar: comparison.stillOn.slice(0, 8) };
    }
    return p;
  }

  function aiMessages(payload, problems, prev) {
    const sys = 'Você é um gestor de tráfego sênior que escreve para donos de pequenos negócios brasileiros. Escreva SEMPRE 100% em português do Brasil, sem palavras em inglês além de termos de mercado (CTR, CPM, ROAS, lead, criativo, checkout). As decisões (pausar, escalar, ajustar…) JÁ foram calculadas por regras fixas contra as metas do cliente: não mude nenhuma decisão, explique-as. Use SOMENTE números que aparecem no JSON, escritos do mesmo jeito (R$ com vírgula decimal). Não invente números, porcentagens, prazos ou valores. Responda APENAS com um objeto JSON válido, sem markdown.';
    const user = 'Dados da conta (JSON):\n' + JSON.stringify(payload) + '\n\nDevolva exatamente este formato:\n{"leitura":["4 a 6 frases curtas: o que aconteceu no período e o que fazer primeiro, cada uma com o número que a sustenta"],"cliente":"um parágrafo de 3 a 5 frases para mandar ao cliente, sem jargão, explicando o resultado e o que será feito","testes":[{"alvo":"nome da campanha/conjunto/anúncio exatamente como no JSON","hipotese":"o que testar e por quê, ligado ao motivo ou ao vazamento","como_testar":"como montar o teste no gerenciador em 1 frase"}]}\nRegras: 3 a 5 testes; nada de números que não estejam no JSON; "cliente" não cita a palavra "regra" nem "Poisson".';
    const msgs = [{ role: 'system', content: sys }, { role: 'user', content: user }];
    if (problems && problems.length && prev) {
      msgs.push({ role: 'assistant', content: prev });
      msgs.push({ role: 'user', content: 'Sua resposta tem problemas: ' + problems.join(' | ') + '. Responda de novo com o mesmo formato, corrigindo isso e usando só números que estão no JSON.' });
    }
    return msgs;
  }

  // Escada de reparo de JSON (COR-032/075).
  function balancedObject(s) {
    const start = s.indexOf('{'); if (start < 0) return null;
    let depth = 0, inStr = false, escp = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) { if (escp) escp = false; else if (c === '\\') escp = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { depth--; if (depth === 0) return s.slice(start, i + 1); }
    }
    return null;
  }
  function parseJsonLoose(text) {
    if (!text) return null;
    let s = String(text).replace(/^﻿/, '').replace(/```(?:json)?/gi, '').trim();
    const tries = [s, balancedObject(s), (function () { const a = s.indexOf('{'), b = s.lastIndexOf('}'); return a >= 0 && b > a ? s.slice(a, b + 1) : null; })()];
    for (let i = 0; i < tries.length; i++) {
      const t = tries[i]; if (!t) continue;
      try { return JSON.parse(t); } catch (e) { /* tenta o próximo */ }
      try { return JSON.parse(t.replace(/,\s*([}\]])/g, '$1').replace(/[\u0000-\u001f]+/g, ' ')); } catch (e) { /* idem */ }
    }
    return null;
  }

  function cleanStr(x) { const s = String(x == null ? '' : x).trim(); return /^(null|undefined|n\/a|-|—)$/i.test(s) ? '' : s; }

  function normalizeAi(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const leitura = (Array.isArray(obj.leitura) ? obj.leitura : []).map(cleanStr).filter(Boolean).slice(0, 8);
    const cliente = cleanStr(obj.cliente);
    const testes = (Array.isArray(obj.testes) ? obj.testes : []).map(function (t) { return { alvo: cleanStr(t && t.alvo), hipotese: cleanStr(t && t.hipotese), como_testar: cleanStr(t && t.como_testar) }; }).filter(function (t) { return t.alvo && t.hipotese; }).slice(0, 6);
    if (!leitura.length && !cliente) return null;
    return { leitura: leitura, cliente: cliente, testes: testes };
  }

  // Números permitidos: tudo o que aparece no pacote enviado à IA.
  function collectNumbers(obj, out) {
    out = out || [];
    if (isNum(obj)) out.push(obj);
    else if (Array.isArray(obj)) obj.forEach(function (x) { collectNumbers(x, out); });
    else if (obj && typeof obj === 'object') Object.keys(obj).forEach(function (k) { collectNumbers(obj[k], out); });
    else if (typeof obj === 'string') extractNumbers(obj).forEach(function (n) { out.push(n.value); });
    return out;
  }

  function extractNumbers(text) {
    const out = []; const re = /(?:(R\$|US\$|€)\s?)?(-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:,\d+)?|-?\d+\.\d+)(\s?%|x\b)?/g; let m;
    const s = String(text || '');
    while ((m = re.exec(s))) {
      const before = s.slice(Math.max(0, m.index - 1), m.index);
      if (/[\w/]/.test(before) && !/\s/.test(before)) continue; // parte de palavra/data
      const after = s.slice(re.lastIndex, re.lastIndex + 1);
      if (/\//.test(after) || /\d\/$/.test(s.slice(Math.max(0, m.index - 3), m.index))) continue; // data dd/mm
      let raw = m[2]; let v;
      if (/\.\d{3}/.test(raw) && /,/.test(raw)) v = parseFloat(raw.replace(/\./g, '').replace(',', '.'));
      else if (/^\-?\d{1,3}(\.\d{3})+$/.test(raw)) v = parseFloat(raw.replace(/\./g, ''));
      else v = parseFloat(raw.replace(',', '.'));
      if (!isFinite(v)) continue;
      out.push({ value: v, text: m[0].trim(), money: !!m[1], pct: !!(m[3] && /%/.test(m[3])) });
    }
    return out;
  }

  function numberAllowed(n, allowed) {
    const v = Math.abs(n.value);
    if (Number.isInteger(n.value) && v <= 10) return true; // contagens pequenas, "3 dias", "D+7"
    if (v >= 1990 && v <= 2100 && Number.isInteger(n.value) && !n.money) return true; // anos
    if ([20, 72, 48, 24, 30].includes(v) && !n.money) return true; // regras de escala citadas pela ferramenta (+20%, 72 h)
    const oneDec = Math.abs(v * 10 - Math.round(v * 10)) < 1e-9;
    for (let i = 0; i < allowed.length; i++) {
      const a = Math.abs(allowed[i]); if (!isFinite(a)) continue;
      if (Math.abs(a - v) <= Math.max(0.006, a * 0.002)) return true;               // o mesmo número
      if (Number.isInteger(v) && a >= 10 && Math.round(a) === v) return true;         // arredondado para inteiro
      if (oneDec && Math.abs(Math.round(a * 10) / 10 - v) < 1e-9) return true;        // arredondado para 1 casa
    }
    return false;
  }

  function checkAiNumbers(ai, payload) {
    const allowed = collectNumbers(payload, []);
    const bad = [];
    const check = function (where, text) {
      extractNumbers(text).forEach(function (n) { if (!numberAllowed(n, allowed)) bad.push({ where: where, text: n.text, sentence: text }); });
    };
    (ai.leitura || []).forEach(function (s, i) { check('leitura ' + (i + 1), s); });
    if (ai.cliente) check('cliente', ai.cliente);
    (ai.testes || []).forEach(function (t, i) { check('teste ' + (i + 1), t.hipotese + ' ' + (t.como_testar || '')); });
    return bad;
  }

  // Remove do texto do cliente as frases com número não conferido (o membro vê o aviso).
  function dropBadSentences(text, bad) {
    if (!text || !bad.length) return { text: text, removed: 0 };
    const parts = String(text).match(/[^.!?]+[.!?]*\s*/g) || [text]; let removed = 0;
    const kept = parts.filter(function (p) { const hit = bad.some(function (b) { return p.indexOf(b.text) >= 0; }); if (hit) removed++; return !hit; });
    return { text: kept.join('').trim(), removed: removed };
  }

  function languageProblems(ai) {
    const all = [(ai.leitura || []).join(' '), ai.cliente || '', (ai.testes || []).map(function (t) { return t.hipotese + ' ' + t.como_testar; }).join(' ')].join(' ');
    const eng = /\b(the|and|with|already|however|should|campaign|budget|spend|scale|pause|we will|this|that)\b/i.exec(all);
    return eng ? ['há palavras em inglês ("' + eng[0] + '") — escreva tudo em português'] : [];
  }

  const AdsEngine = {
    decodeText: decodeText, sniffDelimiter: sniffDelimiter, parseCsv: parseCsv, readXlsx: readXlsx, readTable: readTable,
    normHeader: normHeader, mapHeaders: mapHeaders, findHeaderRow: findHeaderRow, detectPlatform: detectPlatform,
    parseNumberWith: parseNumberWith, decimalSeparatorFor: decimalSeparatorFor, parseDate: parseDate, normStatus: normStatus,
    resultTypeOf: resultTypeOf, readReport: readReport, missingColumns: missingColumns, aggregate: aggregate,
    poissonCdf: poissonCdf, lambdaToReject: lambdaToReject, targetFor: targetFor, typeStats: typeStats,
    findLeak: findLeak, findFatigue: findFatigue, funnelRates: funnelRates, decideEntity: decideEntity, analyze: analyze, buildPlan: buildPlan,
    buildRules: buildRules, rulesAsText: rulesAsText, snapshot: snapshot, compareRounds: compareRounds, dataPrint: dataPrint, sameRound: sameRound, pickPrevious: pickPrevious,
    toCsv: toCsv, reportHtml: reportHtml, esc: esc, crumb: crumb,
    aiPayload: aiPayload, aiMessages: aiMessages, parseJsonLoose: parseJsonLoose, balancedObject: balancedObject, normalizeAi: normalizeAi,
    extractNumbers: extractNumbers, checkAiNumbers: checkAiNumbers, dropBadSentences: dropBadSentences, languageProblems: languageProblems,
    fmtMoney: fmtMoney, fmtNum: fmtNum, fmtPct: fmtPct, fmtDateBr: fmtDateBr, setCurrency: setCurrency, plural: plural,
    FIELD_LABELS: FIELD_LABELS, TYPE_INFO: TYPE_INFO, DECISIONS: DECISIONS, SENSITIVITY: SENSITIVITY, LEAK_TEXT: LEAK_TEXT
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = AdsEngine;
  else root.AdsEngine = AdsEngine;
})(typeof window !== 'undefined' ? window : globalThis);
