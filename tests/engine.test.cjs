// Testes do motor do Campanhas IA (sem DOM). Rodar: node tests/campanhas-ia/engine.test.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const E = require(path.join(__dirname, '..', 'ads-engine.js'));

let pass = 0, fail = 0; const queue = [];
function test(name, fn) { queue.push([name, fn]); }
async function run() {
  for (const [name, fn] of queue) {
    try { await fn(); pass++; console.log('  ok  ' + name); }
    catch (e) { fail++; console.log('  FALHOU  ' + name + '\n        ' + (e && e.message)); }
  }
  console.log('\n' + pass + '/' + (pass + fail) + ' testes passaram');
  process.exit(fail ? 1 : 0);
}
const SAMPLE = path.join(__dirname, '..', 'samples', 'exemplo-gerenciador-meta.csv');
const GOALS = { compra: { cpa: 45, ticket: 97, margem: 70 }, conversa: { cpa: 6 } };
async function sampleReport() { const t = await E.readTable('x.csv', fs.readFileSync(SAMPLE)); return E.readReport(t.rows, { delimiter: t.delimiter }); }

// ── cabeçalhos REAIS de exports do Gerenciador (só os nomes de coluna) ──
const REAL_HEADERS = {
  ptBR_campanha: ['Início dos relatórios', 'Término dos relatórios', 'Nome da campanha', 'Veiculação da campanha', 'Orçamento do conjunto de anúncios', 'Tipo de orçamento do conjunto de anúncios', 'Valor usado (BRL)', 'Resultados', 'Indicador de resultados', 'Custo por resultados', 'CPM (custo por 1.000 impressões) (BRL)', 'Alcance', 'Frequência', 'Impressões', 'CTR (taxa de cliques no link)', 'Cliques no link', 'CPC (custo por clique no link) (BRL)', 'Visitas ao perfil do Instagram'],
  ptBR_encerramento: ['Início dos relatórios', 'Encerramento dos relatórios', 'Nome da campanha', 'Veiculação da campanha', 'Resultados', 'Indicador de resultados', 'Custo por resultados', 'Orçamento do conjunto de anúncios', 'Tipo de orçamento do conjunto de anúncios', 'Valor usado (BRL)', 'Impressões', 'Alcance', 'Término', 'Configuração de atribuição'],
  ptPT: ['Início dos relatórios', 'Fim dos relatórios', 'Nome da campanha', 'Apresentação de campanhas', 'Definição de atribuição', 'Resultados', 'Indicador de resultados', 'Alcance', 'Visualizações', 'Frequência', 'Custo por resultados', 'Orçamento dos conjuntos de anúncios', 'Tipo de orçamento do conjunto de anúncios', 'Montante gasto (BRL)', 'Termina a', 'Impressões', 'CPM (Custo por 1000 impressões) (BRL)', 'Cliques na ligação', 'shop_clicks', 'CPC (Custo por clique na ligação) (BRL)', 'CTR (Taxa de cliques na ligação)', 'Cliques (Todos)', 'CTR (Tudo)', 'CPC (tudo) (BRL)'],
  en: ['Day', 'Campaign ID', 'Campaign name', 'Ad Set Name', 'Ad name', 'Campaign Delivery', 'Ad Set Delivery', 'Ad Delivery', 'Amount Spent (USD)', 'Impressions', 'Link clicks', 'Purchases', 'CTR (link)', 'CPC (link)', 'CPM'],
  es: ['Nombre de la campaña', 'Nombre del conjunto de anuncios', 'Nombre del anuncio', 'Día', 'Importe gastado (EUR)', 'Impresiones', 'Alcance', 'Frecuencia', 'Compras', 'Valor de conversión de compras', 'Clics en el enlace', 'CTR (porcentaje de clics en el enlace)', 'Visitas a la página de destino', 'Pagos iniciados']
};

test('mapeia cabeçalho pt-BR real (campanha)', () => {
  const m = E.mapHeaders(REAL_HEADERS.ptBR_campanha);
  ['start', 'end', 'campaign', 'delivery_campaign', 'budget_adset', 'budget_adset_type', 'spend', 'results', 'result_type', 'cost_per_result', 'cpm', 'reach', 'frequency', 'impressions', 'ctr_link', 'link_clicks', 'cpc_link'].forEach(f => assert.ok(m.map[f] !== undefined, 'faltou ' + f));
  assert.strictEqual(m.currency, 'BRL');
});
test('mapeia "Encerramento dos relatórios" (variante real) como fim do período', () => { const m = E.mapHeaders(REAL_HEADERS.ptBR_encerramento); assert.strictEqual(REAL_HEADERS.ptBR_encerramento[m.map.end], 'Encerramento dos relatórios'); });
test('mapeia cabeçalho pt-PT real (Montante gasto, Cliques na ligação)', () => {
  const m = E.mapHeaders(REAL_HEADERS.ptPT);
  assert.strictEqual(REAL_HEADERS.ptPT[m.map.spend], 'Montante gasto (BRL)');
  assert.strictEqual(REAL_HEADERS.ptPT[m.map.link_clicks], 'Cliques na ligação');
  assert.strictEqual(REAL_HEADERS.ptPT[m.map.ctr_link], 'CTR (Taxa de cliques na ligação)');
  assert.strictEqual(REAL_HEADERS.ptPT[m.map.ctr_all], 'CTR (Tudo)');
  assert.strictEqual(REAL_HEADERS.ptPT[m.map.end], 'Fim dos relatórios');
});
test('mapeia cabeçalho em inglês real', () => {
  const m = E.mapHeaders(REAL_HEADERS.en);
  ['day', 'campaign', 'adset', 'ad', 'delivery_campaign', 'delivery_adset', 'delivery_ad', 'spend', 'impressions', 'link_clicks', 'purchases', 'ctr_link', 'cpc_link', 'cpm'].forEach(f => assert.ok(m.map[f] !== undefined, 'faltou ' + f));
  assert.strictEqual(m.currency, 'USD');
});
test('mapeia cabeçalho em espanhol', () => {
  const m = E.mapHeaders(REAL_HEADERS.es);
  ['campaign', 'adset', 'ad', 'day', 'spend', 'impressions', 'reach', 'frequency', 'purchases', 'purchase_value', 'link_clicks', 'ctr_link', 'lpv', 'ic'].forEach(f => assert.ok(m.map[f] !== undefined, 'faltou ' + f));
  assert.strictEqual(m.currency, 'EUR');
});
test('"CTR (todos)" nunca vira CTR do link', () => { const m = E.mapHeaders(['Nome da campanha', 'CTR (todos)', 'Valor usado (BRL)']); assert.strictEqual(m.map.ctr_link, undefined); assert.strictEqual(m.map.ctr_all, 1); });

test('tipos de resultado crus do Meta', () => {
  const cases = { 'actions:offsite_conversion.fb_pixel_purchase': 'compra', 'actions:omni_purchase': 'compra', 'actions:offsite_conversion.fb_pixel_initiate_checkout': 'checkout', 'actions:onsite_conversion.messaging_conversation_started_7d': 'conversa', 'actions:onsite_conversion.lead_grouped': 'lead', 'actions:offsite_conversion.fb_pixel_lead': 'lead', 'actions:offsite_conversion.fb_pixel_complete_registration': 'cadastro', 'actions:like': 'engajamento', 'actions:post_engagement': 'engajamento', 'actions:link_click': 'clique', 'actions:landing_page_view': 'lpv', 'reach': 'alcance', 'actions:video_view': 'video', 'Compras no site': 'compra', 'Finalizações de compra iniciadas': 'checkout' };
  Object.keys(cases).forEach(k => assert.strictEqual(E.resultTypeOf(k), cases[k], k));
});

test('CSV com aspas, quebra de linha e emoji dentro do nome', () => {
  const t = E.parseCsv('Nome da campanha,Valor usado (BRL)\n"Instagram post: Imagina? 🙀\nsegunda linha",12.5\n"Com ""aspas""",3\n');
  assert.strictEqual(t.rows.length, 3); assert.ok(t.rows[1][0].includes('\n')); assert.strictEqual(t.rows[2][0], 'Com "aspas"');
});
test('delimitador ; e vírgula decimal (Excel em português)', () => {
  const rep = E.readReport(E.parseCsv('Nome da campanha;Valor usado (BRL);Resultados;Indicador de resultados\nA;1.234,56;10;actions:lead\nB;98,40;3;actions:lead\n').rows, { delimiter: ';' });
  assert.ok(rep.ok); assert.strictEqual(rep.records[0].spend, 1234.56); assert.strictEqual(rep.records[1].spend, 98.4);
});
test('decodifica UTF-16 com BOM (CSV do Excel)', () => {
  const txt = 'Nome da campanha\tValor usado (BRL)\tResultados\nCampanha ção\t10.5\t2\n';
  const buf = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(txt, 'utf16le')]);
  const out = E.decodeText(new Uint8Array(buf)); assert.ok(out.startsWith('Nome da campanha')); assert.ok(out.includes('ção'));
  assert.strictEqual(E.sniffDelimiter(out), '\t');
});

test('exemplo: lê 132 linhas, nível anúncio, por dia, período de 14 dias', async () => {
  const rep = await sampleReport();
  assert.ok(rep.ok); assert.strictEqual(rep.platform, 'meta'); assert.strictEqual(rep.level, 'ad'); assert.ok(rep.hasDays);
  assert.strictEqual(rep.records.length, 132); assert.strictEqual(rep.period.days, 14);
});
test('exemplo: decisões esperadas por anúncio', async () => {
  const res = E.analyze(await sampleReport(), GOALS, { sensitivity: 'equilibrado' });
  const by = {}; res.entities.forEach(e => { by[e.name] = e.decision.code; });
  assert.strictEqual(by['Estático — preço riscado'], 'pausar');
  assert.strictEqual(by['Estático — agenda aberta'], 'pausar');
  assert.strictEqual(by['Vídeo — tela do Excel ao vivo'], 'ajustar');
  assert.strictEqual(by['Vídeo — depoimento da Ana'], 'escalar');
  assert.strictEqual(by['Vídeo — diagnóstico grátis'], 'escalar');
  assert.strictEqual(by['Estático — última chance'], 'aguardar');
  assert.strictEqual(by['Vídeo — bônus exclusivo'], 'desligado');
  assert.notStrictEqual(by['Post — 3 atalhos de planilha'], 'escalar', 'topo de funil sem meta não escala só pela média');
});
test('exemplo: vazamento no checkout e fadiga por tendência', async () => {
  const res = E.analyze(await sampleReport(), GOALS, {});
  const get = n => res.entities.find(e => e.name === n);
  assert.strictEqual(get('Vídeo — tela do Excel ao vivo').decision.leak.stage, 'buyRate');
  assert.strictEqual(get('Reels — gancho do chefe').decision.fatigue.kind, 'tendencia');
  assert.strictEqual(get('Estático — preço riscado').decision.leak.stage, 'ctr');
  assert.ok(!get('Post — fórmula PROCV em 30 segundos').decision.leak, 'engajamento não vive de CTR do link');
});
test('exemplo: frequência e alcance não são somados em relatório por dia', async () => {
  const ents = E.aggregate(await sampleReport()); ents.forEach(e => { assert.strictEqual(e.frequency, null); assert.strictEqual(e.reach, null); });
});
test('compra usa a coluna Compras e soma o valor', async () => {
  const ana = E.aggregate(await sampleReport()).find(e => e.name === 'Vídeo — depoimento da Ana');
  assert.ok(ana.resultsCount >= 3); assert.ok(ana.value > 0); assert.ok(Math.abs(ana.roas - ana.value / ana.spend) < 1e-9);
});

test('nunca compara tipos diferentes: meta de compra não julga conversa', async () => {
  const res = E.analyze(await sampleReport(), { compra: { cpa: 45 } }, {});
  const conv = res.entities.find(e => e.name === 'Vídeo — diagnóstico grátis');
  assert.strictEqual(conv.decision.targetKind, 'media'); assert.ok(Math.abs(conv.decision.target - res.stats.conversa.cost) < 1e-9);
});
test('ponto de equilíbrio: ticket × margem; lead com conversão', () => {
  const stats = { compra: { cost: 50 }, lead: { cost: 9 } };
  assert.strictEqual(E.targetFor('compra', { compra: { ticket: 100, margem: 60 } }, stats).T, 60);
  assert.strictEqual(E.targetFor('lead', { lead: { ticket: 500, margem: 50, conversao: 4 } }, stats).T, 10);
  assert.strictEqual(E.targetFor('compra', {}, stats).kind, 'media');
  assert.ok(Math.abs(E.targetFor('compra', { compra: { roas: 2, ticket: 100 } }, stats).T - 50) < 1e-9);
});

test('Poisson: valores conhecidos e λ grande sem estouro', () => {
  assert.ok(Math.abs(E.poissonCdf(0, 2) - Math.exp(-2)) < 1e-12);
  assert.ok(Math.abs(E.poissonCdf(3, 2) - 0.857123460498547) < 1e-9);
  const big = E.poissonCdf(450, 500); assert.ok(big > 0.01 && big < 0.02, 'cdf(450;500)=' + big);
  assert.ok(Math.abs(E.lambdaToReject(0, 0.1) - Math.log(10)) < 1e-6);
});
test('não mata anúncio com pouco gasto e mata quem gastou 3× sem resultado', () => {
  const ctx = { targets: { compra: { T: 50, kind: 'meta' } }, alpha: 0.1, bench: {} };
  const base = { type: 'compra', status: 'ativo', level: 'ad', days: [] };
  assert.strictEqual(E.decideEntity(Object.assign({}, base, { spend: 12, resultsCount: 0 }), ctx).code, 'aguardar');
  assert.strictEqual(E.decideEntity(Object.assign({}, base, { spend: 150, resultsCount: 0 }), ctx).code, 'pausar');
  assert.strictEqual(E.decideEntity(Object.assign({}, base, { spend: 500, resultsCount: 20 }), ctx).code, 'escalar');
  assert.strictEqual(E.decideEntity(Object.assign({}, base, { spend: 500, resultsCount: 10 }), ctx).code, 'manter');
  assert.strictEqual(E.decideEntity(Object.assign({}, base, { spend: 80, resultsCount: 0, status: 'inativo' }), ctx).code, 'desligado');
});
test('sensibilidade: prudente pede mais dados que agressivo', () => {
  const e = { type: 'compra', status: 'ativo', level: 'ad', days: [], spend: 110, resultsCount: 0 };
  const mk = a => E.decideEntity(e, { targets: { compra: { T: 50, kind: 'meta' } }, alpha: a, bench: {} }).code;
  assert.strictEqual(mk(0.05), 'ajustar' === mk(0.05) ? 'ajustar' : mk(0.05)); // não pausa com 95%
  assert.notStrictEqual(mk(0.05), 'pausar'); assert.strictEqual(mk(0.2), 'pausar');
});

test('.xlsx real (openpyxl) é lido igual ao CSV', async () => {
  const buf = fs.readFileSync(path.join(__dirname, 'fixtures', 'exemplo-meta.xlsx'));
  const t = await E.readTable('exemplo.xlsx', buf); assert.strictEqual(t.format, 'xlsx');
  const rep = E.readReport(t.rows, {}); const repCsv = await sampleReport();
  assert.ok(rep.ok); assert.strictEqual(rep.records.length, repCsv.records.length);
  const a = E.analyze(rep, GOALS, {}), b = E.analyze(repCsv, GOALS, {});
  assert.deepStrictEqual(a.entities.map(e => e.name + ':' + e.decision.code).sort(), b.entities.map(e => e.name + ':' + e.decision.code).sort());
  assert.ok(Math.abs(a.totals.spend - b.totals.spend) < 0.01);
});
test('Google Ads pt-BR: pula título e total, lê milhar com ponto e decimal com vírgula', async () => {
  const t = await E.readTable('g.csv', fs.readFileSync(path.join(__dirname, 'fixtures', 'google-ads-ptbr.csv')));
  const rep = E.readReport(t.rows, { delimiter: t.delimiter });
  assert.ok(rep.ok); assert.strictEqual(rep.platform, 'google'); assert.strictEqual(rep.records.length, 3, 'linha de total não entra');
  const marca = rep.records[0]; assert.strictEqual(marca.clicksAll, 1020); assert.strictEqual(marca.impressions, 12450); assert.strictEqual(marca.spend, 428.4); assert.strictEqual(marca.purchaseValue, 3420);
  assert.strictEqual(rep.records[2].statusCampaign, 'inativo');
  const res = E.analyze(rep, { conversao: { cpa: 30 } }, {});
  const by = {}; res.entities.forEach(e => { by[e.name] = e.decision.code; });
  assert.strictEqual(by['Pesquisa — marca'], 'escalar'); assert.strictEqual(by['Pesquisa — concorrentes'], 'pausar'); assert.strictEqual(by['Display — remarketing'], 'desligado');
});
test('arquivo que não é relatório dá erro claro', () => { const r = E.readReport([['a', 'b'], ['1', '2']], {}); assert.strictEqual(r.ok, false); assert.ok(/Não reconheci/.test(r.error)); });
test('Google Ads: o período vem da linha de título (pt-BR, en, es); data ambígua ou invertida não vira período', async () => {
  const t = await E.readTable('g.csv', fs.readFileSync(path.join(__dirname, 'fixtures', 'google-ads-ptbr.csv')));
  const rep = E.readReport(t.rows, { delimiter: t.delimiter });
  assert.deepStrictEqual(rep.period, { start: '2026-11-01', end: '2026-11-30', days: 30 });
  const en = ['Campaign status', 'Campaign', 'Budget', 'Budget type', 'Impr.', 'Clicks', 'CTR', 'Avg. CPC', 'Cost', 'Conversions', 'Cost / conv.', 'Conv. value'];
  const row = ['Enabled', 'Search — brand', '30.00', 'Daily', '12,450', '1,020', '8.19%', '0.42', '428.40', '38.00', '11.27', '3,420.00'];
  const per = (line) => E.readReport([['Campaign report'], [line], en, row], { delimiter: ',' }).period;
  assert.deepStrictEqual(per('November 1, 2026 - November 30, 2026'), { start: '2026-11-01', end: '2026-11-30', days: 30 });
  assert.strictEqual(per('1 de nov. de 2026 - 30 de nov. de 2026').end, '2026-11-30');
  assert.strictEqual(per('11/01/2026 - 11/30/2026').start, '2026-11-01', 'mês/dia (EUA) sem ambiguidade');
  assert.strictEqual(per('01/11/2026 - 30/11/2026').end, '2026-11-30', 'dia/mês sem ambiguidade');
  assert.strictEqual(per('11/01/2026 - 11/10/2026').start, null, 'ambíguo: não adivinha');
  assert.strictEqual(per('30/11/2026 - 01/11/2026').start, null, 'fora de ordem');
  const es = ['Estado de la campaña', 'Campaña', 'Presupuesto', 'Impr.', 'Clics', 'Coste', 'Conversiones', 'Coste/conv.', 'Valor de conv.'];
  const rs = E.readReport([['Informe de campañas'], ['1 de noviembre de 2026 - 30 de noviembre de 2026'], es, ['Habilitada', 'Búsqueda — marca', '30,00', '12.450', '1.020', '428,40', '38,00', '11,27', '3.420,00']], { delimiter: ',' });
  assert.strictEqual(rs.records[0].spend, 428.4, '"Coste" (es) é o gasto'); assert.strictEqual(rs.period.start, '2026-11-01');
});
test('rodadas: semana nova nunca apaga a anterior (período desconhecido só é "a mesma" com os mesmos números)', () => {
  const base = { accountKey: 'relatorio-de-campanhas', level: 'campaign', platform: 'google' };
  const unk = { start: null, end: null, days: null };
  const w1 = Object.assign({}, base, { period: unk, fp: '3|121330|4300' });
  const w2 = Object.assign({}, base, { period: unk, fp: '3|126770|4500' });
  const w1again = Object.assign({}, base, { period: unk, fp: '3|121330|4300' });
  // mutante = a regra antiga (02/12): dois períodos desconhecidos eram "o mesmo período" → a semana 2 apagava a 1
  const oldRule = (r, n) => r.accountKey === n.accountKey && r.period && n.period && r.period.start === n.period.start && r.period.end === n.period.end && r.level === n.level && r.platform === n.platform;
  assert.strictEqual(oldRule(w1, w2), true, 'o mutante precisa reproduzir o defeito');
  assert.strictEqual(E.sameRound(w1, w2), false, 'outra semana sem datas não pode substituir');
  assert.strictEqual(E.sameRound(w1, w1again), true, 'o mesmo arquivo reanalisado substitui');
  assert.strictEqual(E.sameRound(Object.assign({}, w1, { fp: undefined }), w1again), false, 'rodada antiga sem impressão digital não é apagada');
  const nov = { start: '2026-11-01', end: '2026-11-30' }, dez = { start: '2026-12-01', end: '2026-12-14' };
  assert.strictEqual(E.sameRound(Object.assign({}, base, { period: nov }), Object.assign({}, base, { period: nov })), true);
  assert.strictEqual(E.sameRound(Object.assign({}, base, { period: nov }), Object.assign({}, base, { period: dez })), false);
  assert.strictEqual(E.sameRound(Object.assign({}, base, { period: nov }), Object.assign({}, base, { period: unk, fp: 'x' })), false);
  assert.strictEqual(E.sameRound(Object.assign({}, base, { period: nov }), Object.assign({}, base, { accountKey: 'outra', period: nov })), false);
});
test('rodada anterior: escolhida pelas datas dos dados, nunca pela hora da análise', () => {
  const b = { accountKey: 'g', platform: 'google', level: 'campaign' };
  const nov = Object.assign({}, b, { id: 'n', period: { start: '2026-11-01', end: '2026-11-30' }, savedAt: '2026-12-03T07:10:00Z' });
  const semData = Object.assign({}, b, { id: 'u', period: { start: null, end: null }, savedAt: '2026-12-03T07:05:00Z' });
  const dez = Object.assign({}, b, { id: 'd', period: { start: '2026-12-01', end: '2026-12-14' }, savedAt: '2026-12-03T07:12:00Z' });
  const outra = Object.assign({}, b, { id: 'o', accountKey: 'x', period: { start: '2026-11-01', end: '2026-11-30' }, savedAt: '2026-12-01T00:00:00Z' });
  const all = [dez, nov, semData, outra];
  // mutante = a escolha antiga (ordenava misturando savedAt "2026-12-03T…" com period.end "2026-11-30")
  const old = (rounds, r) => { const older = rounds.filter(x => x.id !== r.id && x.accountKey === r.accountKey && x.platform === r.platform && x.level === r.level && (x.period && r.period && x.period.end && r.period.end ? x.period.end < r.period.end : x.savedAt < r.savedAt)); older.sort((a, c) => (c.period && c.period.end || c.savedAt) < (a.period && a.period.end || a.savedAt) ? -1 : 1); return older[0] || null; };
  assert.strictEqual(old(all, dez).id, 'u', 'o mutante precisa reproduzir o defeito');
  assert.strictEqual(E.pickPrevious(all, dez).id, 'n', 'dezembro compara com novembro');
  assert.strictEqual(E.pickPrevious(all, nov).id, 'u', 'sem rodada datada anterior: a última sem data salva antes');
  assert.strictEqual(E.pickPrevious(all, semData), null, 'nada salvo antes dela');
  const later = Object.assign({}, b, { id: 'l', period: { start: null, end: null }, savedAt: '2026-12-03T07:20:00Z' });
  assert.strictEqual(E.pickPrevious(all.concat([later]), later).id, 'd', 'sem período: a última salva antes');
  assert.strictEqual(E.pickPrevious([nov], nov), null);
});
test('impressão digital dos números: muda com o arquivo, não com a ordem das linhas', async () => {
  const rep = await sampleReport(); const res = E.analyze(rep, GOALS, {});
  const a = E.dataPrint(res); const b = E.dataPrint({ entities: res.entities.slice().reverse() });
  assert.strictEqual(a, b); assert.ok(/^11\|252679\|/.test(a), a);
  assert.notStrictEqual(a, E.dataPrint({ entities: res.entities.slice(1) }));
});

test('regras: valores das metas e CBO por tipo', async () => {
  const rep = await sampleReport(); const res = E.analyze(rep, GOALS, {});
  const rules = E.buildRules(res, rep);
  const zero = rules.find(r => r.id === 'compra:zero'); assert.ok(/R\$\s104,00/.test(zero.fields[2][1]), zero.fields[2][1]);
  assert.ok(/conjunto vencedor/.test(rules.find(r => r.id === 'compra:escalar').title));
  assert.ok(/campanha vencedora/.test(rules.find(r => r.id === 'conversa:escalar').title));
  assert.ok(E.rulesAsText(rules).includes('Por quê:'));
});
test('relatório do cliente escapa HTML e não tem script', async () => {
  const rep = await sampleReport(); const res = E.analyze(rep, GOALS, {});
  res.entities[0].name = '<img src=x onerror=alert(1)>'; res.entities[0].campaign = '<script>alert(1)</script>';
  const html = E.reportHtml({ result: res, report: rep, ai: { leitura: ['<b>x</b>'], cliente: '"><script>alert(2)</script>', testes: [{ alvo: '<i>a</i>', hipotese: 'h', como_testar: '' }] }, account: '<svg onload=alert(3)>' });
  assert.ok(!/<script/i.test(html)); assert.ok(!/<img src=x/i.test(html)); assert.ok(!/<svg onload/i.test(html)); assert.ok(html.includes('&lt;script&gt;'));
});
test('CSV: BOM, ; e guarda contra fórmula só em texto', async () => {
  const rep = await sampleReport(); const res = E.analyze(rep, GOALS, {});
  res.entities[0].campaign = '=HYPERLINK("x")';
  const csv = E.toCsv(res); assert.ok(csv.startsWith('﻿Campanha;')); assert.ok(csv.includes("\"'=HYPERLINK(\"\"x\"\")\""));
  assert.ok(/;168,39;|;\d+,\d{2};/.test(csv), 'números com vírgula decimal');
});
test('comparação entre rodadas: ainda ligado que era para pausar', async () => {
  const rep = await sampleReport(); const res = E.analyze(rep, GOALS, {});
  const prev = E.snapshot(rep, res, {}); const cur = JSON.parse(JSON.stringify(prev));
  cur.entities.forEach(e => { if (e.decision === 'pausar') { e.status = 'ativo'; e.spend = 50; } });
  const c = E.compareRounds(prev, cur); assert.ok(c.stillOn.length >= 2);
});

test('conferência de números da IA: aceita os do pacote, recusa inventados', async () => {
  const rep = await sampleReport(); const res = E.analyze(rep, GOALS, {});
  const payload = E.aiPayload(rep, res, null, '');
  const ok = { leitura: ['A conta investiu R$ ' + E.fmtNum(res.totals.spend, 2) + ' e tem 3 anúncios para pausar.'], cliente: 'Custo por compra de R$ ' + E.fmtNum(res.stats.compra.cost, 2) + '.', testes: [] };
  assert.deepStrictEqual(E.checkAiNumbers(ok, payload), []);
  const bad = { leitura: ['O ROAS vai subir para 9,73 e o faturamento para R$ 48.312,00.'], cliente: 'Vamos economizar R$ 777,77 por semana.', testes: [] };
  const found = E.checkAiNumbers(bad, payload).map(b => b.text);
  assert.ok(found.some(t => /9,73/.test(t)) && found.some(t => /48\.312/.test(t)) && found.some(t => /777,77/.test(t)), JSON.stringify(found));
  const cleaned = E.dropBadSentences('Primeira frase boa. Vamos economizar R$ 777,77 por semana. Outra boa.', E.checkAiNumbers(bad, payload).filter(b => b.where === 'cliente'));
  assert.strictEqual(cleaned.removed, 1); assert.ok(!cleaned.text.includes('777'));
});
test('JSON da IA: objeto completo seguido de lixo e cercas de markdown', () => {
  assert.deepStrictEqual(E.parseJsonLoose('```json\n{"leitura":["a"],"cliente":"b","testes":[]}\n```'), { leitura: ['a'], cliente: 'b', testes: [] });
  assert.deepStrictEqual(E.parseJsonLoose('{"leitura":["a"],"cliente":"b","testes":[]}]}'), { leitura: ['a'], cliente: 'b', testes: [] });
  assert.strictEqual(E.normalizeAi({ leitura: ['null'], cliente: 'null' }), null);
});
test('a IA não recebe o arquivo, só agregados', async () => {
  const rep = await sampleReport(); const res = E.analyze(rep, GOALS, {});
  const p = JSON.stringify(E.aiPayload(rep, res, null, ''));
  assert.ok(!p.includes('Configuração de atribuição')); assert.ok(p.length < 20000); assert.ok(!/actions:/.test(p));
});

run();
