// Gera o arquivo de exemplo do Campanhas IA: um export do Gerenciador de Anúncios do Meta
// em pt-BR, por anúncio e por dia (14 dias), com os mesmos nomes de coluna dos exports reais.
// Os números são fictícios e determinísticos (PRNG com semente) — servem para o botão
// "Usar um exemplo" e para os testes.
'use strict';
const fs = require('fs');
const path = require('path');

let seed = 20261202;
function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
function noise(x, pct) { return x * (1 + (rnd() * 2 - 1) * pct); }
function poissonDraw(lam) { const L = Math.exp(-lam); let k = 0, p = 1; do { k++; p *= rnd(); } while (p > L); return k - 1; }

const days = [];
for (let i = 0; i < 14; i++) { const d = new Date(Date.UTC(2026, 10, 17 + i)); days.push(d.toISOString().slice(0, 10)); }

const PURCHASE = 'actions:offsite_conversion.fb_pixel_purchase';
const MSG = 'actions:onsite_conversion.messaging_conversation_started_7d';
const ENG = 'actions:post_engagement';

const ads = [
  { c: '[VENDAS] Curso Planilhas na Prática', s: 'Interesses — planilhas e Excel', a: 'Vídeo — depoimento da Ana', type: PURCHASE, spend: 30, cpm: 22, ctr: 1.7, lpv: 0.82, ic: 0.18, buy: 0.6, budget: 60 },
  { c: '[VENDAS] Curso Planilhas na Prática', s: 'Interesses — planilhas e Excel', a: 'Carrossel — 5 erros no Excel', type: PURCHASE, spend: 20, cpm: 21, ctr: 1.25, lpv: 0.76, ic: 0.11, buy: 0.5, budget: 60 },
  { c: '[VENDAS] Curso Planilhas na Prática', s: 'Interesses — planilhas e Excel', a: 'Estático — preço riscado', type: PURCHASE, spend: 12, cpm: 24, ctr: 0.42, lpv: 0.7, ic: 0.05, buy: 0.0, budget: 60 },
  { c: '[VENDAS] Curso Planilhas na Prática', s: 'Público amplo (Advantage+)', a: 'Reels — gancho do chefe', type: PURCHASE, spend: 35, cpm: 18, cpmEnd: 27, ctr: 2.3, ctrEnd: 0.75, lpv: 0.8, ic: 0.12, buy: 0.5, budget: 80 },
  { c: '[VENDAS] Curso Planilhas na Prática', s: 'Público amplo (Advantage+)', a: 'Vídeo — tela do Excel ao vivo', type: PURCHASE, spend: 28, cpm: 22, ctr: 1.9, lpv: 0.82, ic: 0.16, buy: 0.12, budget: 80 },
  { c: '[VENDAS] Curso Planilhas na Prática', s: 'Remarketing — visitantes 30 dias', a: 'Estático — última chance', type: PURCHASE, spend: 10.5, cpm: 35, ctr: 1.1, lpv: 0.8, ic: 0.08, buy: 0.0, budget: 25, from: 11 },
  { c: '[VENDAS] Curso Planilhas na Prática', s: 'Remarketing — visitantes 30 dias', a: 'Vídeo — bônus exclusivo', type: PURCHASE, spend: 11.5, cpm: 34, ctr: 1.3, lpv: 0.8, ic: 0.12, buy: 0.45, budget: 25, to: 3, paused: true },
  { c: '[MENSAGENS] Consultoria no WhatsApp', s: 'Empresários — São Paulo', a: 'Vídeo — diagnóstico grátis', type: MSG, spend: 22, cpm: 16, ctr: 2.0, conv: 3.9, campBudget: 50 },
  { c: '[MENSAGENS] Consultoria no WhatsApp', s: 'Empresários — São Paulo', a: 'Estático — agenda aberta', type: MSG, spend: 14, cpm: 19, ctr: 0.9, conv: 10.8, campBudget: 50 },
  { c: '[ENGAJAMENTO] Post — 3 atalhos de planilha', s: 'Seguidores e semelhantes', a: 'Post — 3 atalhos de planilha', type: ENG, spend: 8, cpm: 9, ctr: 0.6, eng: 0.05, budget: 15 },
  { c: '[ENGAJAMENTO] Post — 3 atalhos de planilha', s: 'Seguidores e semelhantes', a: 'Post — fórmula PROCV em 30 segundos', type: ENG, spend: 5, cpm: 11, ctr: 0.5, eng: 0.23, budget: 15 }
];

const head = ['Início dos relatórios', 'Término dos relatórios', 'Dia', 'Nome da campanha', 'Nome do conjunto de anúncios', 'Nome do anúncio', 'Veiculação do anúncio', 'Valor usado (BRL)', 'Resultados', 'Indicador de resultados', 'Custo por resultados', 'Alcance', 'Impressões', 'Frequência', 'CPM (custo por 1.000 impressões) (BRL)', 'Cliques no link', 'CTR (taxa de cliques no link)', 'CPC (custo por clique no link) (BRL)', 'Visualizações da página de destino', 'Finalizações de compra iniciadas', 'Compras', 'Valor de conversão das compras', 'ROAS (retorno do investimento em publicidade) de compras', 'Orçamento do conjunto de anúncios', 'Tipo de orçamento do conjunto de anúncios', 'Orçamento da campanha', 'Tipo de orçamento da campanha', 'Configuração de atribuição'];

function q(v) { const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function f(x, d) { return x == null || x === '' ? '' : Number(x.toFixed(d)).toString(); }

const lines = [head.map(q).join(',')];
ads.forEach(function (ad) {
  days.forEach(function (day, i) {
    if (ad.from != null && i < ad.from) return;
    if (ad.to != null && i >= ad.to) return;
    const t = days.length > 1 ? i / (days.length - 1) : 0;
    const spend = Math.round(noise(ad.spend, 0.12) * 100) / 100;
    const cpm = noise(ad.cpmEnd ? ad.cpm + (ad.cpmEnd - ad.cpm) * t : ad.cpm, 0.08);
    const imps = Math.max(1, Math.round(spend / cpm * 1000));
    const reach = Math.round(imps / noise(1.18, 0.06));
    const ctr = noise(ad.ctrEnd ? ad.ctr + (ad.ctrEnd - ad.ctr) * t : ad.ctr, 0.1);
    const clicks = Math.round(imps * ctr / 100);
    let results = 0, lpv = '', ic = '', buys = '', value = '', roas = '';
    if (ad.type === PURCHASE) {
      lpv = Math.round(clicks * noise(ad.lpv, 0.06));
      ic = poissonDraw(lpv * ad.ic);
      buys = ad.buy > 0 ? Math.min(ic, poissonDraw(ic * ad.buy)) : 0;
      value = buys * 97 + (buys > 1 && rnd() < 0.3 ? 30 : 0);
      roas = spend > 0 ? value / spend : 0;
      results = buys;
    } else if (ad.type === MSG) {
      results = poissonDraw(spend / ad.conv);
    } else {
      results = Math.round(spend / noise(ad.eng, 0.1));
    }
    const status = ad.paused ? 'inactive' : 'active';
    lines.push([
      day, day, day, ad.c, ad.s, ad.a, status, f(spend, 2), results || '', ad.type, results ? f(spend / results, 6) : '',
      reach, imps, f(imps / reach, 6), f(spend / imps * 1000, 6), clicks || '', f(clicks / imps * 100, 6), clicks ? f(spend / clicks, 6) : '',
      lpv, ic === 0 ? '' : ic, buys === 0 ? '' : buys, value ? f(value, 2) : '', value ? f(roas, 6) : '',
      ad.budget || '', ad.budget ? 'Diário' : '', ad.campBudget || '', ad.campBudget ? 'Diário' : '',
      'Clique de 7 dias, visualização de 1 dia ou visualização com engajamento de 1 dia'
    ].map(q).join(','));
  });
});

const out = path.join(__dirname, '..', 'samples', 'exemplo-gerenciador-meta.csv');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, lines.join('\n') + '\n');
console.log('escrito', out, lines.length - 1, 'linhas');
