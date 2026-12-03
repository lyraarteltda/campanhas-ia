/**
 * Campanhas IA — a tela. O cálculo mora em ads-engine.js (sem DOM).
 * Todo texto que veio do arquivo do membro ou da IA entra por textContent.
 */
(function () {
  'use strict';
  var E = window.AdsEngine;
  var SLOT = { rounds: 'campanhas_ia_rounds_v1', goals: 'campanhas_ia_goals_v1', prefs: 'campanhas_ia_prefs_v1' };
  var MAX_ROUNDS = 12;
  var MAX_FILE = 30 * 1024 * 1024;

  var st = { wired: false, table: null, fileName: '', manualMap: {}, report: null, isSample: false, rounds: [], roundId: null, station: 'export', filter: 'todos', aiBusy: false };

  // ── utilidades ───────────────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function svgUse(id, cls) { var ns = 'http://www.w3.org/2000/svg'; var s = document.createElementNS(ns, 'svg'); s.setAttribute('aria-hidden', 'true'); if (cls) s.setAttribute('class', cls); var u = document.createElementNS(ns, 'use'); u.setAttribute('href', '#' + id); s.appendChild(u); return s; }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function load(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  var toastTimer = null;
  function toast(msg, bad) { var t = $('toast'); if (!t) return; t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 4200); }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text); });
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) { var ta = el('textarea', 'sr-only'); ta.value = text; document.body.appendChild(ta); ta.select(); var ok = false; try { ok = document.execCommand('copy'); } catch (e) {} ta.remove(); return ok; }
  function download(name, mime, content) {
    var blob = new Blob([content], { type: mime }); var url = URL.createObjectURL(blob);
    var a = el('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }
  function slug(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'conta'; }
  function money(x) { return E.fmtMoney(x); }
  function num(x, d) { return E.fmtNum(x, d); }
  function pct(x, d) { return E.fmtPct(x, d); }
  function typeInfo(t) { return E.TYPE_INFO[t] || E.TYPE_INFO.outro; }
  function periodText(p) { return p && p.start ? E.fmtDateBr(p.start) + (p.end && p.end !== p.start ? ' a ' + E.fmtDateBr(p.end) : '') : 'período não informado'; }
  // " (1)", " (2)": o navegador renomeia o mesmo export baixado de novo — continua sendo a mesma conta.
  function accountKey(rep, fileName) { return slug(rep && rep.account ? rep.account : String(fileName || '').replace(/\.(csv|tsv|txt|xlsx)$/i, '').replace(/\s*\(\d+\)$/, '').replace(/[-_ ]?\d{1,2}[-_ ]de[-_ ].*$/i, '').replace(/[-_](campanhas|conjuntos|anuncios|anúncios|ads).*/i, '')); }

  // ── rodadas ──────────────────────────────────────────────────────────────
  function curRound() { return st.rounds.filter(function (r) { return r.id === st.roundId; })[0] || null; }
  function saveRounds() {
    var ok = save(SLOT.rounds, st.rounds);
    // sem espaço: tira o detalhe das rodadas mais antigas, depois as próprias rodadas
    var guard = 0;
    while (!ok && guard++ < 24) {
      var old = st.rounds.slice().reverse().find(function (r) { return r.entities && r.entities.length && r.id !== st.roundId; });
      if (old) { old.entities = []; old.slim = true; }
      else if (st.rounds.length > 1) st.rounds.pop();
      else break;
      ok = save(SLOT.rounds, st.rounds);
    }
    if (!ok) toast('Este navegador não deixou guardar a rodada (sem espaço). Baixe a planilha para não perder.', true);
    var p = load(SLOT.prefs, {}); p.roundId = st.roundId; save(SLOT.prefs, p);
  }
  function previousRound(r) {
    if (!r) return null;
    var older = st.rounds.filter(function (x) { return x.id !== r.id && x.accountKey === r.accountKey && x.platform === r.platform && x.level === r.level && (x.period && r.period && x.period.end && r.period.end ? x.period.end < r.period.end : x.savedAt < r.savedAt); });
    older.sort(function (a, b) { return (b.period && b.period.end || b.savedAt) < (a.period && a.period.end || a.savedAt) ? -1 : 1; });
    return older[0] || null;
  }
  function roundLabel(r) { return (r.account || r.fileName || 'Conta') + ' · ' + periodText(r.period); }
  function renderRoundSwitch() {
    var sel = $('round-switch'); clear(sel);
    if (!st.rounds.length) { var o = el('option', '', 'nenhuma ainda'); o.value = ''; sel.appendChild(o); sel.disabled = true; return; }
    sel.disabled = false;
    st.rounds.forEach(function (r) { var o = el('option', '', roundLabel(r)); o.value = r.id; if (r.id === st.roundId) o.selected = true; sel.appendChild(o); });
  }

  // Monta a rodada salva a partir da análise (detalhe suficiente para redesenhar tudo).
  function makeRound(result, rules, goals) {
    var rep = st.report;
    var ents = result.entities.slice().sort(function (a, b) { return (b.spend || 0) - (a.spend || 0); }).slice(0, 400);
    var keep = {}; ents.forEach(function (e) { keep[e.key] = 1; });
    var ordered = result.entities.filter(function (e) { return keep[e.key]; });
    var round = {
      v: 1, id: 'r' + Date.now().toString(36), savedAt: new Date().toISOString(), fileName: st.fileName, isSample: st.isSample,
      account: rep.account || '', accountKey: accountKey(rep, st.fileName), platform: rep.platform, level: rep.level, hasDays: rep.hasDays,
      period: rep.period, currency: rep.currency || 'BRL', sensitivity: result.sensitivity, goals: goals,
      stats: result.stats, targets: result.targets, totals: result.totals, counts: result.counts, plan: result.plan, rules: rules,
      entities: ordered.map(function (e) {
        return { key: e.key, name: e.name, campaign: e.campaign, adset: e.adset, ad: e.ad, level: e.level, type: e.type, status: e.status,
          spend: e.spend, resultsCount: e.resultsCount, cost: e.cost, value: e.value, roas: e.roas, ctr: e.ctr, ctrIsAll: e.ctrIsAll, cpm: e.cpm, cpc: e.cpc,
          frequency: e.frequency, impressions: e.impressions, linkClicks: e.linkClicks, clicksAll: e.clicksAll, lpv: e.lpv, ic: e.ic, atc: e.atc, purchases: e.purchases,
          budget: e.budget, budgetKind: e.budgetKind, budgetScope: e.budgetScope, activeDays: e.activeDays, mixedTypes: e.mixedTypes,
          days: (e.days || []).slice(-31).map(function (d) { return [d.day, Math.round(d.spend * 100) / 100, d.impressions, d.linkClicks || 0, d.results || 0]; }),
          decision: e.decision };
      }),
      snapshot: E.snapshot(rep, result, {}), ai: null, done: {},
      fp: E.dataPrint(result)
    };
    return round;
  }
  // A rodada salva vira os objetos que o motor espera (relatório, CSV, IA).
  function asResult(r) { return { stats: r.stats, targets: r.targets, totals: r.totals, counts: r.counts, entities: r.entities, sensitivity: r.sensitivity, alpha: (E.SENSITIVITY[r.sensitivity] || E.SENSITIVITY.equilibrado).alpha, plan: r.plan }; }
  function asReport(r) { return { platform: r.platform, level: r.level, period: r.period, account: r.account, records: [] }; }

  // ── estações ─────────────────────────────────────────────────────────────
  function showStation(name, focus) {
    if (name === 'metas' && !st.report) {
      name = 'export';
      if (curRound()) setTimeout(function () { setReadStatus('Para mudar as metas, arraste de novo o arquivo desta rodada: o arquivo não fica salvo, só as decisões.', 'bad'); }, 0);
    }
    if ((name === 'decisoes' || name === 'entregas') && !curRound()) name = st.report ? 'metas' : 'export';
    st.station = name;
    document.querySelectorAll('.station').forEach(function (s) { s.hidden = s.getAttribute('data-station') !== name; });
    document.querySelectorAll('.exit-tab-btn').forEach(function (b) {
      var on = b.getAttribute('data-station') === name;
      b.classList.toggle('on', on);
      if (on) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    });
    if (name === 'metas') renderGoals();
    if (name === 'decisoes') renderDecisions();
    if (name === 'entregas') renderDeliveries();
    var p = load(SLOT.prefs, {}); p.station = name; save(SLOT.prefs, p);
    if (focus) { var h = document.querySelector('#st-' + name + ' h2'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } window.scrollTo({ top: 0 }); }
    updateTabs();
  }
  function updateTabs() {
    var r = curRound();
    var set = function (k, txt) { var n = document.querySelector('[data-status="' + k + '"]'); if (n) n.textContent = txt; };
    set('export', st.report ? (st.isSample ? 'exemplo' : 'lido') : (r ? 'salvo' : '—'));
    set('metas', st.report ? 'editar' : '—');
    set('decisoes', r ? (r.counts.pausar + r.counts.ajustar + r.counts.escalar) + ' ações' : '—');
    set('entregas', r ? (r.ai ? 'com IA' : 'prontas') : '—');
    document.querySelectorAll('.exit-tab-btn').forEach(function (b) {
      var k = b.getAttribute('data-station');
      var dis = (k === 'metas' && !st.report) || ((k === 'decisoes' || k === 'entregas') && !r);
      b.disabled = dis;
      b.title = dis ? (k === 'metas' ? 'Carregue um relatório primeiro' : 'Veja as decisões primeiro') : '';
    });
  }

  // ── Saída 1: ler o arquivo ───────────────────────────────────────────────
  function setReadStatus(msg, kind) { var s = $('read-status'); s.textContent = msg || ''; s.className = 'read-status' + (kind ? ' ' + kind : ''); }
  function handleBuffer(name, buf, isSample) {
    setReadStatus('Lendo ' + name + '…');
    return E.readTable(name, buf).then(function (t) {
      st.table = t; st.fileName = name; st.manualMap = {}; st.isSample = !!isSample;
      readAndShow();
    }).catch(function (err) {
      st.report = null; $('read-summary').hidden = true; updateTabs();
      setReadStatus((err && err.message) || 'Não consegui ler este arquivo.', 'bad');
    });
  }
  function handleFile(file) {
    if (!file) return;
    if (file.size > MAX_FILE) { setReadStatus('Arquivo grande demais (máximo 30 MB). Exporte um período menor.', 'bad'); return; }
    if (!/\.(csv|tsv|txt|xlsx)$/i.test(file.name)) { setReadStatus('Use o arquivo .csv ou .xlsx exportado do Gerenciador de Anúncios.', 'bad'); return; }
    file.arrayBuffer().then(function (buf) { return handleBuffer(file.name, buf, false); });
  }
  function readAndShow() {
    var rep = E.readReport(st.table.rows, { delimiter: st.table.delimiter, manualMap: st.manualMap });
    if (!rep.ok) { st.report = null; $('read-summary').hidden = true; setReadStatus(rep.error, 'bad'); updateTabs(); return; }
    st.report = rep; E.setCurrency(rep.currency || 'BRL');
    var ents = E.aggregate(rep);
    setReadStatus(rep.records.length + ' linhas lidas de ' + st.fileName + '.', 'good');
    var facts = $('read-facts'); clear(facts);
    var types = {}; ents.forEach(function (e) { types[e.type] = (types[e.type] || 0) + 1; });
    var spend = ents.reduce(function (s, e) { return s + (e.spend || 0); }, 0);
    [['Plataforma', rep.platform === 'meta' ? 'Meta (Facebook e Instagram)' : rep.platform === 'google' ? 'Google Ads' : rep.platform === 'tiktok' ? 'TikTok Ads' : 'Não identificada'],
      ['Conta', rep.account || '—'],
      ['Período', periodText(rep.period) + (rep.period && rep.period.days ? ' (' + rep.period.days + ' dias)' : '')],
      ['Nível', (rep.level === 'ad' ? 'anúncio' : rep.level === 'adset' ? 'conjunto de anúncios' : 'campanha') + ' — ' + ents.length + ' ' + (rep.level === 'ad' ? 'anúncios' : rep.level === 'adset' ? 'conjuntos' : 'campanhas')],
      ['Detalhado por dia', rep.hasDays ? 'sim — dá para ver o cansaço do criativo' : 'não'],
      ['Investido no arquivo', money(spend)],
      ['Tipos de resultado', Object.keys(types).map(function (t) { return typeInfo(t).label + ' (' + types[t] + ')'; }).join(', ') || '—']
    ].forEach(function (f) { facts.appendChild(el('dt', '', f[0])); facts.appendChild(el('dd', '', f[1])); });

    var ok = $('cols-ok'); clear(ok);
    ok.appendChild(el('p', 'chips-title', 'Colunas reconhecidas'));
    Object.keys(rep.map).forEach(function (f) { if (E.FIELD_LABELS[f]) ok.appendChild(el('span', 'chip chip-ok', E.FIELD_LABELS[f])); });
    if (rep.unknown.length) ok.appendChild(el('span', 'chip chip-mute', rep.unknown.length + ' ignorada' + (rep.unknown.length > 1 ? 's' : '')));

    var miss = $('cols-missing'); clear(miss);
    var missing = E.missingColumns(rep);
    if (missing.length) {
      var h = el('p', 'missing-title'); h.appendChild(svgUse('i-warn', 'ico')); h.appendChild(document.createTextNode('Faltam colunas que ajudam a decidir melhor'));
      miss.appendChild(h);
      var ul = el('ul', 'missing-list');
      missing.forEach(function (m) { var li = el('li'); li.appendChild(el('strong', '', m.label)); li.appendChild(document.createTextNode(' — ' + m.why + '.')); ul.appendChild(li); });
      miss.appendChild(ul);
      miss.appendChild(el('p', 'hint', 'Dá para seguir assim. Para incluir, veja "Como exportar do Meta" ao lado e exporte de novo.'));
    }
    rep.warnings.forEach(function (w) { miss.appendChild(el('p', 'warn-line', w)); });
    renderMapFix(rep);
    $('read-summary').hidden = false;
    updateTabs();
  }
  // Se uma coluna essencial não foi reconhecida, o membro aponta qual é.
  function renderMapFix(rep) {
    var essentials = rep.platform === 'google' ? ['campaign', 'spend', 'conversions'] : ['campaign', 'spend', 'results', 'result_type'];
    var need = essentials.filter(function (f) { return rep.map[f] === undefined; });
    var box = $('map-fix'); var rows = $('map-fix-rows'); clear(rows);
    if (!need.length) { box.hidden = true; return; }
    need.forEach(function (f) {
      var g = el('div', 'form-group map-row');
      var id = 'map-' + f; var lb = el('label', '', E.FIELD_LABELS[f]); lb.setAttribute('for', id);
      var sel = el('select'); sel.id = id; sel.setAttribute('data-field', f);
      var none = el('option', '', '— não tenho esta coluna —'); none.value = ''; sel.appendChild(none);
      rep.headers.forEach(function (h, i) { if (!h) return; var o = el('option', '', h); o.value = String(i); if (st.manualMap[f] === i) o.selected = true; sel.appendChild(o); });
      g.appendChild(lb); g.appendChild(sel); rows.appendChild(g);
    });
    box.hidden = false;
  }

  // ── Saída 2: metas ───────────────────────────────────────────────────────
  function goalsStore() { return load(SLOT.goals, {}); }
  function goalsFor(key) { var all = goalsStore(); return all[key] || null; }
  function sampleGoals() { return { compra: { cpa: 45, ticket: 97, margem: 70 }, conversa: { cpa: 6 } }; }
  function currentGoals() {
    var key = accountKey(st.report, st.fileName);
    return goalsFor(key) || (st.isSample ? sampleGoals() : {});
  }
  function numIn(id) { var v = $(id) ? String($(id).value).replace(/\s/g, '').replace(',', '.') : ''; if (v === '') return null; var n = parseFloat(v); return isFinite(n) && n >= 0 ? n : null; }
  function renderGoals() {
    if (!st.report) return;
    var ents = E.aggregate(st.report); var stats = E.typeStats(ents);
    var goals = currentGoals();
    var wrap = $('goal-cards'); clear(wrap);
    var types = Object.keys(stats).sort(function (a, b) { var ba = typeInfo(a).bottom ? 0 : 1, bb = typeInfo(b).bottom ? 0 : 1; return ba - bb || stats[b].spend - stats[a].spend; });
    types.forEach(function (t) {
      var s = stats[t]; var info = typeInfo(t); var g = goals[t] || {};
      var card = el('section', 'panel goal-card' + (info.bottom ? '' : ' goal-card--top')); card.setAttribute('data-type', t);
      var h = el('h3', 'goal-title'); h.appendChild(el('span', 'goal-sign', info.label)); card.appendChild(h);
      card.appendChild(el('p', 'goal-meta', s.entities + ' ' + (st.report.level === 'ad' ? 'anúncio' : st.report.level === 'adset' ? 'conjunto' : 'campanha') + (s.entities > 1 ? 's' : '') + ' · investido ' + money(s.spend) + ' · ' + num(s.results, s.results % 1 ? 2 : 0) + ' ' + E.plural(info.unit, Math.round(s.results)) + (s.cost != null ? ' · média da conta ' + money(s.cost) + ' por ' + info.unit : '')));
      var grid = el('div', 'goal-grid');
      var field = function (key, label, hint, val, step) {
        var id = 'goal-' + t + '-' + key; var fg = el('div', 'form-group');
        var lb = el('label', '', label); lb.setAttribute('for', id); fg.appendChild(lb);
        var inp = el('input'); inp.type = 'text'; inp.inputMode = 'decimal'; inp.id = id; inp.autocomplete = 'off'; inp.placeholder = hint || '';
        if (val != null) inp.value = String(val).replace('.', ',');
        inp.setAttribute('data-goal', key); inp.addEventListener('input', function () { previewTarget(t); });
        fg.appendChild(inp); grid.appendChild(fg);
      };
      field('cpa', 'Meta de ' + info.costLabel + ' (' + (st.report.currency || 'BRL') + ')' + (info.bottom ? '' : ' — opcional'), 'ex.: ' + (s.cost != null ? num(Math.max(0.01, s.cost), 2) : '10,00'), g.cpa);
      if (t === 'compra') {
        field('ticket', 'Ticket médio (' + (st.report.currency || 'BRL') + ')', 'ex.: 97,00', g.ticket);
        field('margem', 'Margem por venda (%)', 'ex.: 70', g.margem);
        field('roas', 'ROAS-alvo (opcional)', 'ex.: 2,5', g.roas);
      }
      if (t === 'lead') {
        field('ticket', 'Ticket da venda (' + (st.report.currency || 'BRL') + ')', 'ex.: 497,00', g.ticket);
        field('margem', 'Margem por venda (%)', 'ex.: 60', g.margem);
        field('conversao', 'Leads que viram venda (%)', 'ex.: 5', g.conversao);
      }
      card.appendChild(grid);
      card.appendChild(el('p', 'goal-preview', ''));
      wrap.appendChild(card);
      previewTarget(t);
    });
    var sens = (load(SLOT.prefs, {}).sensitivity) || 'equilibrado';
    var r = document.querySelector('input[name="sens"][value="' + sens + '"]'); if (r) r.checked = true;
  }
  function readGoalsFromForm() {
    var goals = {};
    document.querySelectorAll('.goal-card').forEach(function (card) {
      var t = card.getAttribute('data-type'); var g = {};
      card.querySelectorAll('[data-goal]').forEach(function (inp) { var v = numIn(inp.id); if (v != null && v > 0) g[inp.getAttribute('data-goal')] = v; });
      if (Object.keys(g).length) goals[t] = g;
    });
    return goals;
  }
  function previewTarget(t) {
    var card = document.querySelector('.goal-card[data-type="' + t + '"]'); if (!card || !st.report) return;
    var goals = readGoalsFromForm();
    var stats = E.typeStats(E.aggregate(st.report));
    var tg = E.targetFor(t, goals, stats);
    var p = card.querySelector('.goal-preview'); var info = typeInfo(t);
    var bad = (goals[t] && goals[t].margem > 100) ? ' A margem passa de 100% — confira.' : '';
    p.textContent = tg.T != null ? 'Referência usada: ' + money(tg.T) + ' por ' + info.unit + ' — ' + tg.note + '.' + bad : 'Sem referência: informe a meta de ' + info.costLabel + '.';
    p.className = 'goal-preview' + (tg.kind === 'media' ? ' is-media' : tg.T != null ? ' is-set' : ' is-none');
  }
  function runAnalysis() {
    if (!st.report) return;
    var goals = readGoalsFromForm();
    var sensEl = document.querySelector('input[name="sens"]:checked'); var sens = sensEl ? sensEl.value : 'equilibrado';
    var all = goalsStore(); all[accountKey(st.report, st.fileName)] = goals; save(SLOT.goals, all);
    var p = load(SLOT.prefs, {}); p.sensitivity = sens; save(SLOT.prefs, p);
    var result = E.analyze(st.report, goals, { sensitivity: sens });
    var rules = E.buildRules(result, st.report);
    var round = makeRound(result, rules, goals);
    // mesma conta + mesmo período reanalisado: substitui a rodada anterior (nunca apaga outra semana)
    st.rounds = st.rounds.filter(function (r) { return !E.sameRound(r, round); });
    st.rounds.unshift(round);
    while (st.rounds.length > MAX_ROUNDS) st.rounds.pop();
    st.roundId = round.id; st.filter = 'todos';
    saveRounds(); renderRoundSwitch();
    showStation('decisoes', true);
  }

  // ── Saída 3: decisões ────────────────────────────────────────────────────
  var LAMP = { pausar: 'red', ajustar: 'amber', aguardar: 'amber-blink', escalar: 'green', manter: 'green-dim', desligado: 'off', sem_meta: 'off' };
  function lamp(code) {
    var s = el('span', 'tl tl--' + (LAMP[code] || 'off')); s.setAttribute('aria-hidden', 'true');
    s.appendChild(el('i', 'tl-r')); s.appendChild(el('i', 'tl-a')); s.appendChild(el('i', 'tl-g'));
    return s;
  }
  function decisionBadge(code) {
    var b = el('span', 'dbadge dbadge--' + code); b.appendChild(lamp(code)); b.appendChild(el('span', 'dbadge-t', E.DECISIONS[code].label)); return b;
  }
  function crumbNode(e) {
    var w = el('span', 'crumb');
    var parts = e.level === 'ad' ? [e.campaign, e.adset] : e.level === 'adset' ? [e.campaign] : [];
    if (parts.filter(Boolean).length) w.appendChild(el('span', 'crumb-path', parts.filter(Boolean).join(' › ')));
    w.appendChild(el('span', 'crumb-name', e.name || '(sem nome)'));
    return w;
  }
  function gauge(e) {
    var d = e.decision; var g = el('span', 'gauge');
    if (d.target == null || e.cost == null) { g.appendChild(el('span', 'gauge-txt', e.resultsCount ? '—' : (d.target != null ? 'sem resultado' : '—'))); return g; }
    var ratio = e.cost / d.target; var w = Math.max(2, Math.min(100, ratio / 2 * 100));
    var bar = el('span', 'gauge-bar'); var fill = el('span', 'gauge-fill ' + (ratio <= 0.85 ? 'is-good' : ratio <= 1.2 ? 'is-mid' : 'is-bad')); fill.style.width = w + '%';
    bar.appendChild(fill); bar.appendChild(el('span', 'gauge-mark')); g.appendChild(bar);
    var delta = (ratio - 1) * 100;
    g.appendChild(el('span', 'gauge-txt mono', (delta > 0 ? '+' : delta < 0 ? '−' : '') + num(Math.abs(delta), 0) + '%'));
    g.setAttribute('title', 'Custo ' + money(e.cost) + ' contra a referência de ' + money(d.target));
    return g;
  }
  function renderVms(r) {
    var b = $('vms-board'); clear(b);
    var items = r.plan.slice(0, 3);
    if (!items.length) { var p = el('p', 'vms-line'); p.appendChild(el('span', 'vms-green', 'SIGA')); p.appendChild(document.createTextNode(' nada urgente — mantenha e reavalie')); b.appendChild(p); return; }
    items.forEach(function (it) {
      var p = el('p', 'vms-line');
      var cls = it.kind === 'pausar' ? 'vms-red' : it.kind === 'escalar' ? 'vms-green' : 'vms-amber';
      var verb = it.kind === 'pausar' ? 'PAUSAR' : it.kind === 'escalar' ? 'ESCALAR' : it.kind === 'ajustar' ? 'AJUSTAR' : 'CRIATIVO';
      p.appendChild(el('span', cls, verb));
      p.appendChild(document.createTextNode(' ' + it.title.replace(/^(Pausar|Ajustar|Escalar|Preparar criativo novo para) (o anúncio |o conjunto |a campanha )?/, '').replace(/^"|"$/g, '')));
      b.appendChild(p);
    });
  }
  function kpi(label, value, sub, cls) {
    var k = el('div', 'kpi' + (cls ? ' ' + cls : '')); k.appendChild(el('p', 'kpi-k', label)); k.appendChild(el('p', 'kpi-v', value)); if (sub) k.appendChild(el('p', 'kpi-s', sub)); return k;
  }
  function renderKpis(r) {
    var w = $('kpis'); clear(w);
    w.appendChild(kpi('Investido', money(r.totals.spend), periodText(r.period)));
    Object.keys(r.stats).filter(function (t) { return typeInfo(t).bottom; }).sort(function (a, b) { return r.stats[b].spend - r.stats[a].spend; }).slice(0, 3).forEach(function (t) {
      var s = r.stats[t]; var tg = r.targets[t] || {}; var info = typeInfo(t);
      var sub = s.cost != null ? money(s.cost) + ' por ' + info.unit : 'sem resultado';
      var cls = '';
      if (s.cost != null && tg.T != null && tg.kind !== 'media') { var d = s.cost / tg.T - 1; sub += ' · ' + (d <= 0 ? num(Math.abs(d) * 100, 0) + '% abaixo' : num(d * 100, 0) + '% acima') + ' da meta'; cls = d <= 0 ? 'is-good' : d > 0.2 ? 'is-bad' : 'is-mid'; }
      w.appendChild(kpi(info.label, num(s.results, s.results % 1 ? 2 : 0), sub, cls));
    });
    if (r.totals.roas != null) w.appendChild(kpi('ROAS', num(r.totals.roas, 2), 'valor das compras ÷ investido'));
    w.appendChild(kpi('Acima da meta nas linhas a pausar', money(r.totals.wasted), r.counts.pausar + ' para pausar', r.totals.wasted > 0 ? 'is-bad' : ''));
  }
  function renderFilters(r) {
    var w = $('filters'); clear(w);
    var codes = ['todos', 'pausar', 'ajustar', 'escalar', 'manter', 'aguardar', 'desligado', 'sem_meta'];
    codes.forEach(function (c) {
      var n = c === 'todos' ? r.entities.length : r.counts[c]; if (!n && c !== 'todos') return;
      var b = el('button', 'chip chip-filter' + (st.filter === c ? ' on' : ''), (c === 'todos' ? 'Todos' : E.DECISIONS[c].label) + ' · ' + n);
      b.type = 'button'; b.setAttribute('aria-pressed', st.filter === c ? 'true' : 'false');
      b.addEventListener('click', function () { st.filter = c; renderDecisions(); });
      w.appendChild(b);
    });
  }
  function renderDecisions() {
    var r = curRound(); if (!r) return;
    E.setCurrency(r.currency || 'BRL');
    renderVms(r); renderKpis(r); renderFilters(r);
    var rows = r.entities.filter(function (e) { return st.filter === 'todos' || e.decision.code === st.filter; });
    var body = $('dtable-body'); clear(body); var cards = $('dcards'); clear(cards);
    rows.forEach(function (e, i) {
      var idx = r.entities.indexOf(e);
      var tr = el('tr', 'drow drow--' + e.decision.code);
      var td1 = el('td'); td1.appendChild(decisionBadge(e.decision.code)); tr.appendChild(td1);
      var td2 = el('td', 'td-name'); td2.appendChild(crumbNode(e)); td2.appendChild(el('span', 'td-reason', e.decision.reasons[0] || ''));
      var btn = el('button', 'btn-link td-more', 'Ver o detalhe'); btn.type = 'button'; btn.setAttribute('aria-label', 'Ver o detalhe de ' + (e.name || 'linha'));
      btn.addEventListener('click', function (ev) { ev.stopPropagation(); openDetail(idx); }); td2.appendChild(btn); tr.appendChild(td2);
      tr.addEventListener('click', function (ev) { if (ev.target.closest('button, a')) return; openDetail(idx); });
      tr.appendChild(el('td', 'n mono', money(e.spend)));
      tr.appendChild(el('td', 'n mono', num(e.resultsCount, e.resultsCount % 1 ? 2 : 0) + ' ' + E.plural(typeInfo(e.type).unit, Math.round(e.resultsCount) === 1 ? 1 : 2)));
      tr.appendChild(el('td', 'n mono', e.cost != null ? money(e.cost) : '—'));
      var tg = el('td'); tg.appendChild(gauge(e)); tr.appendChild(tg);
      body.appendChild(tr);
      // cartão (celular)
      var li = el('li', 'dcard dcard--' + e.decision.code);
      var top = el('div', 'dcard-top'); top.appendChild(decisionBadge(e.decision.code)); top.appendChild(gauge(e)); li.appendChild(top);
      li.appendChild(crumbNode(e));
      var nums = el('p', 'dcard-nums mono', money(e.spend) + ' · ' + num(e.resultsCount, e.resultsCount % 1 ? 2 : 0) + ' ' + E.plural(typeInfo(e.type).unit, Math.round(e.resultsCount) === 1 ? 1 : 2) + (e.cost != null ? ' · ' + money(e.cost) + ' cada' : ''));
      li.appendChild(nums);
      li.appendChild(el('p', 'dcard-reason', e.decision.reasons[0] || ''));
      var b2 = el('button', 'btn-secondary btn-sm', 'Ver o detalhe'); b2.type = 'button'; b2.addEventListener('click', function () { openDetail(idx); }); li.appendChild(b2);
      cards.appendChild(li);
    });
    renderTodo(r);
    updateTabs();
  }
  function renderTodo(r) {
    var ol = $('todo'); clear(ol);
    $('todo-empty').hidden = r.plan.length > 0;
    r.plan.forEach(function (it, i) {
      var li = el('li', 'todo-item todo--' + it.kind + (r.done[it.id] ? ' is-done' : ''));
      var id = 'todo-' + i; var cb = el('input'); cb.type = 'checkbox'; cb.id = id; cb.checked = !!r.done[it.id];
      cb.addEventListener('change', function () { r.done[it.id] = cb.checked; li.classList.toggle('is-done', cb.checked); saveRounds(); });
      var lb = el('label'); lb.setAttribute('for', id);
      lb.appendChild(el('span', 'todo-title', it.title));
      lb.appendChild(el('span', 'todo-detail', it.detail));
      if (it.where) lb.appendChild(el('span', 'todo-where', it.where));
      li.appendChild(cb); li.appendChild(lb); ol.appendChild(li);
    });
  }
  function todoText(r) {
    return 'Faça hoje — ' + roundLabel(r) + '\n\n' + r.plan.map(function (it, i) { return (r.done[it.id] ? '[x] ' : '[ ] ') + (i + 1) + '. ' + it.title + '\n    ' + it.detail + (it.where ? '\n    Onde: ' + it.where : ''); }).join('\n\n');
  }

  // detalhe de uma linha
  var lastFocus = null;
  function openDetail(idx) {
    var r = curRound(); var e = r && r.entities[idx]; if (!e) return;
    lastFocus = document.activeElement;
    var d = e.decision; var info = typeInfo(e.type);
    $('detail-title').textContent = e.name || 'Detalhe';
    var b = $('detail-body'); clear(b);
    var head = el('div', 'detail-head'); head.appendChild(decisionBadge(d.code)); head.appendChild(crumbNode(e)); b.appendChild(head);
    var ul = el('ul', 'detail-reasons'); d.reasons.forEach(function (x) { ul.appendChild(el('li', '', x)); }); b.appendChild(ul);
    if (d.next) { var nx = el('p', 'detail-next'); nx.appendChild(svgUse('i-warn', 'ico')); nx.appendChild(document.createTextNode('Próximo limite: ' + d.next)); b.appendChild(nx); }
    if (d.budgetAction && d.budgetAction.text) { var ba = el('p', 'detail-budget'); ba.appendChild(svgUse('i-up', 'ico')); ba.appendChild(document.createTextNode(d.budgetAction.text)); b.appendChild(ba); }
    var grid = el('dl', 'detail-grid');
    var add = function (k, v) { if (v == null || v === '—') return; var it = el('div', 'dg-item'); it.appendChild(el('dt', '', k)); it.appendChild(el('dd', 'mono', v)); grid.appendChild(it); };
    add('Tipo de resultado', info.label + (e.mixedTypes ? ' (mais de um tipo no período)' : ''));
    add('Status', e.status === 'ativo' ? 'ativo' : e.status === 'inativo' ? 'desligado' : e.status === 'problema' ? 'com problema' : 'não informado');
    add('Investido', money(e.spend));
    add('Resultados', num(e.resultsCount, e.resultsCount % 1 ? 2 : 0));
    add(E.TYPE_INFO[e.type] ? info.costLabel.charAt(0).toUpperCase() + info.costLabel.slice(1) : 'Custo por resultado', e.cost != null ? money(e.cost) : null);
    add('Referência', d.target != null ? money(d.target) + ' (' + (d.targetKind === 'media' ? 'média da conta' : d.targetKind === 'equilibrio' ? 'ponto de equilíbrio' : d.targetKind === 'roas' ? 'pelo ROAS-alvo' : 'sua meta') + ')' : null);
    add('Valor das compras', e.value != null ? money(e.value) : null);
    add('ROAS', e.roas != null ? num(e.roas, 2) : null);
    add('Impressões', e.impressions != null ? num(e.impressions, 0) : null);
    add(e.ctrIsAll ? 'CTR (todos os cliques)' : 'CTR do link', e.ctr != null ? pct(e.ctr) : null);
    add('CPM', e.cpm != null ? money(e.cpm) : null);
    add('CPC do link', e.cpc != null ? money(e.cpc) : null);
    add('Frequência', e.frequency != null ? num(e.frequency, 2) : null);
    add('Orçamento', e.budget != null ? money(e.budget) + (e.budgetKind === 'total' ? ' (total)' : ' por dia') + ' — ' + (e.budgetScope || 'conjunto') : null);
    b.appendChild(grid);
    // funil
    if (e.impressions) {
      var f = el('div', 'funnel'); f.appendChild(el('h4', '', 'Funil'));
      var steps = [['Impressões', e.impressions], ['Cliques no link', e.linkClicks != null ? e.linkClicks : e.clicksAll], ['Visitas à página', e.lpv], ['Checkouts iniciados', e.ic], [info.label, e.resultsCount]];
      if (!['compra', 'checkout'].includes(e.type)) steps = steps.filter(function (s) { return s[0] !== 'Checkouts iniciados'; });
      if (['clique', 'lpv', 'video', 'engajamento', 'alcance', 'impressao', 'perfil', 'conversa'].includes(e.type)) steps = steps.filter(function (s) { return s[0] !== 'Visitas à página' || e.type === 'lpv'; });
      steps = steps.filter(function (s) { return s[1] != null; });
      var max = steps[0][1] || 1; var prev = null;
      steps.forEach(function (s) {
        var row = el('div', 'funnel-row' + (d.leak && leakLabel(d.leak.stage) === s[0] ? ' is-leak' : ''));
        row.appendChild(el('span', 'funnel-k', s[0]));
        var bar = el('span', 'funnel-bar'); var fill = el('span', 'funnel-fill'); fill.style.width = Math.max(1.5, Math.sqrt(s[1] / max) * 100) + '%'; bar.appendChild(fill); row.appendChild(bar);
        row.appendChild(el('span', 'funnel-v mono', num(s[1], s[1] % 1 ? 2 : 0) + (prev ? ' · ' + pct(prev > 0 ? s[1] / prev * 100 : 0, 1) : '')));
        f.appendChild(row); prev = s[1];
      });
      if (d.leak) {
        var lk = el('p', 'leak-note'); lk.appendChild(svgUse('i-warn', 'ico'));
        lk.appendChild(document.createTextNode('Vazamento em "' + d.leak.text.stage + '": ' + pct(d.leak.rate, 1) + ' contra ' + pct(d.leak.ref, 1) + (d.leak.src === 'conta' ? ' (típico da sua conta)' : ' (referência geral aproximada)') + '. ' + d.leak.text.fix));
        f.appendChild(lk);
      }
      b.appendChild(f);
    }
    if (d.fatigue) { var ft = el('p', 'leak-note'); ft.appendChild(svgUse('i-warn', 'ico')); ft.appendChild(document.createTextNode(d.fatigue.text)); b.appendChild(ft); }
    if (e.days && e.days.length >= 3) b.appendChild(sparkline(e.days));
    var m = $('detail-modal'); m.hidden = false;
    var c = m.querySelector('[data-close="detail"].btn-icon'); if (c) c.focus();
  }
  function leakLabel(stage) { return { ctr: 'Cliques no link', lpvRate: 'Visitas à página', icRate: 'Checkouts iniciados', buyRate: 'Compras', leadRate: 'Leads' }[stage]; }
  function closeDetail() { var m = $('detail-modal'); if (m.hidden) return; m.hidden = true; if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} } }
  // Gráfico diário (investido e CTR), desenhado em SVG com textos ≥ 18 unidades.
  function sparkline(days) {
    var ns = 'http://www.w3.org/2000/svg'; var W = 640, H = 210, pl = 64, pr = 64, pt = 26, pb = 40;
    var wrap = el('figure', 'spark');
    var svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('role', 'img');
    var ctr = days.map(function (d) { return d[2] > 0 ? d[3] / d[2] * 100 : null; });
    var sp = days.map(function (d) { return d[1]; });
    var maxS = Math.max.apply(null, sp.concat([1])); var maxC = Math.max.apply(null, ctr.filter(function (x) { return x != null; }).concat([0.1]));
    var x = function (i) { return pl + (days.length > 1 ? i / (days.length - 1) : 0.5) * (W - pl - pr); };
    var yS = function (v) { return H - pb - v / maxS * (H - pt - pb); };
    var yC = function (v) { return H - pb - v / maxC * (H - pt - pb); };
    var mk = function (tag, attrs) { var n = document.createElementNS(ns, tag); Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; };
    svg.appendChild(mk('line', { x1: pl, x2: W - pr, y1: H - pb, y2: H - pb, class: 'sp-axis' }));
    days.forEach(function (d, i) { var bw = Math.max(4, (W - pl - pr) / days.length * 0.55); svg.appendChild(mk('rect', { x: x(i) - bw / 2, y: yS(d[1]), width: bw, height: Math.max(0, H - pb - yS(d[1])), class: 'sp-bar' })); });
    var path = ''; ctr.forEach(function (c, i) { if (c == null) return; path += (path ? 'L' : 'M') + x(i).toFixed(1) + ' ' + yC(c).toFixed(1); });
    if (path) svg.appendChild(mk('path', { d: path, class: 'sp-line' }));
    var t1 = mk('text', { x: 6, y: 20, class: 'sp-label' }); t1.textContent = 'investido/dia'; svg.appendChild(t1);
    var t2 = mk('text', { x: W - 6, y: 20, class: 'sp-label sp-label--ctr', 'text-anchor': 'end' }); t2.textContent = 'CTR'; svg.appendChild(t2);
    var t3 = mk('text', { x: pl, y: H - 10, class: 'sp-label' }); t3.textContent = E.fmtDateBr(days[0][0]).slice(0, 5); svg.appendChild(t3);
    var t4 = mk('text', { x: W - pr, y: H - 10, class: 'sp-label', 'text-anchor': 'end' }); t4.textContent = E.fmtDateBr(days[days.length - 1][0]).slice(0, 5); svg.appendChild(t4);
    svg.setAttribute('aria-label', 'Investido por dia (barras) e CTR do link (linha) de ' + E.fmtDateBr(days[0][0]) + ' a ' + E.fmtDateBr(days[days.length - 1][0]));
    wrap.appendChild(svg);
    wrap.appendChild(el('figcaption', 'hint', 'Barras: investido por dia. Linha: CTR do link. CTR caindo com o mesmo público costuma ser cansaço do criativo.'));
    return wrap;
  }

  // ── Saída 4: entregas ────────────────────────────────────────────────────
  function renderDeliveries() {
    var r = curRound(); if (!r) return;
    E.setCurrency(r.currency || 'BRL');
    renderAi(r); renderRules(r); renderCompare(r);
    updateTabs();
  }
  function renderRules(r) {
    var w = $('rules'); clear(w);
    if (!r.rules.length) { w.appendChild(el('p', 'hint', 'Informe uma meta de compra, lead ou conversa para a ferramenta calcular as regras.')); return; }
    r.rules.forEach(function (rule, i) {
      var card = el('article', 'rule');
      var h = el('h4', 'rule-title'); h.appendChild(el('span', 'rule-num mono', String(i + 1))); h.appendChild(document.createTextNode(rule.title)); card.appendChild(h);
      var dl = el('dl', 'rule-fields'); rule.fields.forEach(function (f) { dl.appendChild(el('dt', '', f[0])); dl.appendChild(el('dd', '', f[1])); }); card.appendChild(dl);
      card.appendChild(el('p', 'rule-why', rule.why));
      var cp = el('button', 'btn-ghost btn-sm'); cp.type = 'button'; cp.appendChild(svgUse('i-copy')); cp.appendChild(document.createTextNode('Copiar esta regra'));
      cp.addEventListener('click', function () { copyText(E.rulesAsText([rule])).then(function (ok) { toast(ok ? 'Regra copiada.' : 'Não deu para copiar.', !ok); }); });
      card.appendChild(cp);
      w.appendChild(card);
    });
  }
  function renderCompare(r) {
    var w = $('compare'); clear(w);
    var prev = previousRound(r);
    if (!prev) { w.appendChild(el('p', 'hint', 'Esta é a primeira rodada desta conta neste navegador. Na próxima, a ferramenta mostra o que mudou e se as decisões foram seguidas.')); return; }
    if (!prev.snapshot) { w.appendChild(el('p', 'hint', 'A rodada anterior não tem dados para comparar.')); return; }
    var c = E.compareRounds(prev.snapshot, r.snapshot); if (!c) return;
    w.appendChild(el('p', 'compare-head', 'Antes: ' + periodText(c.prevPeriod) + ' · agora: ' + periodText(c.curPeriod)));
    var dl = el('dl', 'compare-grid');
    var add = function (k, from, to, fmt, goodDown) {
      if (from == null && to == null) return;
      dl.appendChild(el('dt', '', k));
      var dd = el('dd', 'mono', (from != null ? fmt(from) : '—') + ' → ' + (to != null ? fmt(to) : '—'));
      if (from != null && to != null && from > 0) { var ch = to / from - 1; var good = goodDown ? ch < 0 : ch > 0; if (Math.abs(ch) >= 0.05) dd.className += good ? ' is-good' : ' is-bad'; }
      dl.appendChild(dd);
    };
    add('Investido', c.spendFrom, c.spendTo, money, null);
    c.typeDelta.forEach(function (t) {
      var info = typeInfo(t.type); if (!info.bottom) return;
      add(info.label + ' (quantidade)', t.resultsFrom, t.resultsTo, function (x) { return num(x, x % 1 ? 2 : 0); }, false);
      add(info.costLabel.charAt(0).toUpperCase() + info.costLabel.slice(1), t.costFrom, t.costTo, money, true);
    });
    w.appendChild(dl);
    if (c.stillOn.length) {
      var p = el('p', 'warn-line'); p.appendChild(svgUse('i-warn', 'ico')); p.appendChild(document.createTextNode('Ainda ligados, mas a rodada anterior mandou pausar:')); w.appendChild(p);
      var ul = el('ul', 'compare-list'); c.stillOn.slice(0, 8).forEach(function (x) { ul.appendChild(el('li', '', x.crumb + ' — gastou ' + money(x.spend) + ' de novo')); }); w.appendChild(ul);
    }
    if (c.improved.length) { var ul2 = el('ul', 'compare-list is-good'); c.improved.slice(0, 6).forEach(function (x) { ul2.appendChild(el('li', '', x.name + ': custo ' + money(x.from) + ' → ' + money(x.to))); }); w.appendChild(el('p', 'compare-sub', 'Melhoraram')); w.appendChild(ul2); }
    if (c.worsened.length) { var ul3 = el('ul', 'compare-list is-bad'); c.worsened.slice(0, 6).forEach(function (x) { ul3.appendChild(el('li', '', x.name + ': custo ' + money(x.from) + ' → ' + money(x.to))); }); w.appendChild(el('p', 'compare-sub', 'Pioraram')); w.appendChild(ul3); }
  }

  // IA (chave do membro, OpenRouter)
  function setAiStatus(msg, bad) { var s = $('ai-status'); s.textContent = msg || ''; s.className = 'ai-status' + (bad ? ' bad' : ''); }
  function setAiBusy(on) {
    st.aiBusy = on; var b = $('btn-ai'); b.disabled = on; b.classList.toggle('is-busy', on);
    b.querySelector('.btn-text').hidden = on; b.querySelector('.btn-loading').hidden = !on;
  }
  function orCall(messages, model, key, noReasoning, temperature) {
    var body = { model: model, messages: messages, temperature: temperature == null ? 0.4 : temperature, max_tokens: 16000 };
    if (!noReasoning && model.indexOf('deepseek/') !== 0) body.reasoning = { effort: 'low' }; // COR-034/035
    var ctrl = new AbortController(); var timer = setTimeout(function () { ctrl.abort(); }, 180000);
    return fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json', 'HTTP-Referer': location.origin, 'X-Title': 'Campanhas IA' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.text().then(function (txt) {
        clearTimeout(timer);
        var j = null; try { j = JSON.parse(txt); } catch (e) { j = null; }
        if (!res.ok) {
          var msg = (j && j.error && j.error.message) || ('erro ' + res.status);
          var e2 = new Error(res.status === 401 ? 'A OpenRouter recusou a chave. Confira em Chave (ícone da chave).' : res.status === 402 ? 'Sem créditos na OpenRouter para este modelo. Coloque créditos ou escolha um modelo mais barato.' : res.status === 429 ? 'Muitas chamadas seguidas na OpenRouter. Espere um minuto e tente de novo.' : /not.*(found|exist)|no endpoints/i.test(msg) ? 'Este modelo não está disponível agora na OpenRouter. Escolha outro.' : 'A OpenRouter respondeu: ' + msg);
          throw e2;
        }
        var content = j && j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : '';
        if (Array.isArray(content)) content = content.map(function (p) { return p && p.text ? p.text : ''; }).join('');
        if (!content || !String(content).trim()) { var e3 = new Error('Resposta vazia do modelo.'); e3.empty = true; throw e3; }
        return String(content);
      });
    }, function (err) { clearTimeout(timer); throw new Error(err && err.name === 'AbortError' ? 'O modelo demorou demais para responder. Tente de novo ou escolha um modelo mais rápido.' : 'Sem conexão com a OpenRouter. Verifique a sua internet.'); });
  }
  function limited(fn) {
    return Promise.resolve(RateLimiter.executeWithLimit('openrouter', fn)).then(function (res) {
      if (res === null) throw new Error('Limite de proteção desta ferramenta atingido. Espere um pouco e tente de novo.');
      return res;
    });
  }
  function askModel(messages, model, key, temperature) {
    return limited(function () { return orCall(messages, model, key, false, temperature); }).catch(function (err) {
      if (err && err.empty) return limited(function () { return orCall(messages, model, key, true, temperature); }); // COR-035
      throw err;
    });
  }
  function generateAi() {
    var r = curRound(); if (!r || st.aiBusy) return;
    var k = window.ApiKeyManager && ApiKeyManager.getActiveKey();
    if (!k) { setAiStatus('Conecte a sua chave da OpenRouter (ícone da chave, no topo) para a IA escrever a leitura.', true); return; }
    var model = ApiKeyManager.getModel();
    var prev = previousRound(r);
    var cmp = prev && prev.snapshot ? E.compareRounds(prev.snapshot, r.snapshot) : null;
    var payload = E.aiPayload(asReport(r), asResult(r), cmp, r.account);
    setAiBusy(true); setAiStatus('Escrevendo com ' + ApiKeyManager.modelName(model) + '…');
    var msgs = E.aiMessages(payload);
    var lastRaw = '';
    var attempt = function (messages, temp) {
      return askModel(messages, model, k.key, temp).then(function (raw) {
        lastRaw = raw; var obj = E.normalizeAi(E.parseJsonLoose(raw));
        if (!obj) { // COR-032: uma nova rolagem mais rígida antes de mostrar erro
          return askModel(messages.concat([{ role: 'assistant', content: raw }, { role: 'user', content: 'Sua resposta anterior NÃO era um JSON válido. Responda de novo APENAS com o objeto JSON no formato pedido, sem markdown.' }]), model, k.key, 0.3).then(function (raw2) { lastRaw = raw2; return E.normalizeAi(E.parseJsonLoose(raw2)); });
        }
        return obj;
      });
    };
    attempt(msgs, 0.4).then(function (ai) {
      if (!ai) throw new Error('O modelo não devolveu a leitura no formato esperado. Tente de novo ou escolha outro modelo.');
      var bad = E.checkAiNumbers(ai, payload); var lang = E.languageProblems(ai);
      if (!bad.length && !lang.length) return { ai: ai, bad: [] };
      var problems = lang.concat(bad.length ? ['estes números não existem nos dados: ' + bad.map(function (b) { return b.text; }).slice(0, 8).join(', ')] : []);
      setAiStatus('Conferindo os números e pedindo uma correção ao modelo…');
      return askModel(E.aiMessages(payload, problems, lastRaw), model, k.key, 0.3).then(function (raw3) {
        var ai2 = E.normalizeAi(E.parseJsonLoose(raw3)) || ai;
        return { ai: ai2, bad: E.checkAiNumbers(ai2, payload) };
      });
    }).then(function (out) {
      var cleaned = E.dropBadSentences(out.ai.cliente, out.bad.filter(function (b) { return b.where === 'cliente'; }));
      r.ai = { leitura: out.ai.leitura, cliente: cleaned.text, testes: out.ai.testes, bad: out.bad, removed: cleaned.removed, model: model, at: new Date().toISOString() };
      saveRounds(); renderAi(r); updateTabs();
      setAiStatus(out.bad.length ? 'Pronto. ' + out.bad.length + ' número(s) citado(s) pela IA não bate(m) com os dados e foi/foram marcado(s)' + (cleaned.removed ? '; ' + cleaned.removed + ' frase(s) tirada(s) do texto do cliente' : '') + '.' : 'Pronto. Todos os números citados conferem com os dados.', out.bad.length > 0);
    }).catch(function (err) {
      setAiStatus((err && err.message) || 'Não deu para escrever agora.', true);
    }).then(function () { setAiBusy(false); });
  }
  function renderAi(r) {
    var out = $('ai-out'); var ai = r.ai;
    if (!ai) { out.hidden = true; if (!st.aiBusy) setAiStatus(''); return; }
    out.hidden = false;
    var badTexts = (ai.bad || []).map(function (b) { return b.text; });
    var mark = function (li, text) { if (badTexts.some(function (t) { return text.indexOf(t) >= 0; })) { li.classList.add('is-unverified'); li.appendChild(el('span', 'unverified', 'número não conferido')); } };
    var ul = $('ai-leitura'); clear(ul); ai.leitura.forEach(function (s) { var li = el('li', '', s); mark(li, s); ul.appendChild(li); });
    $('ai-cliente').textContent = ai.cliente || '(sem texto conferido para o cliente — gere de novo)';
    var ut = $('ai-testes'); clear(ut);
    ai.testes.forEach(function (t) { var li = el('li'); li.appendChild(el('strong', '', t.alvo)); li.appendChild(el('span', '', ' ' + t.hipotese)); if (t.como_testar) li.appendChild(el('em', '', ' Como testar: ' + t.como_testar)); mark(li, t.hipotese + ' ' + t.como_testar); ut.appendChild(li); });
    if (!st.aiBusy && !$('ai-status').textContent) setAiStatus('Leitura escrita por ' + ApiKeyManager.modelName(ai.model) + ' em ' + new Date(ai.at).toLocaleString('pt-BR') + '.');
  }

  // relatório, impressão e planilha
  function reportData(r) { return { result: asResult(r), report: asReport(r), ai: r.ai ? { leitura: r.ai.leitura.filter(function (s) { return !(r.ai.bad || []).some(function (b) { return s.indexOf(b.text) >= 0; }); }), cliente: r.ai.cliente, testes: r.ai.testes } : null, account: r.account }; }
  function fileStem(r) { return 'campanhas-' + slug(r.account || r.accountKey || 'conta') + (r.period && r.period.end ? '-' + r.period.end : ''); }
  function buildPrint(r) {
    var w = $('print-report'); clear(w);
    w.appendChild(el('h1', '', 'Relatório de campanhas' + (r.account ? ' — ' + r.account : '')));
    w.appendChild(el('p', 'pr-meta', periodText(r.period) + ' · ' + money(r.totals.spend) + ' investidos' + (r.totals.roas != null ? ' · ROAS ' + num(r.totals.roas, 2) : '')));
    var k = el('div', 'pr-kpis');
    Object.keys(r.stats).filter(function (t) { return typeInfo(t).bottom || r.stats[t].results > 0; }).forEach(function (t) {
      var s = r.stats[t]; var tg = r.targets[t] || {}; var info = typeInfo(t);
      var d = el('div', 'pr-kpi'); d.appendChild(el('p', 'pr-k', info.label)); d.appendChild(el('p', 'pr-v', num(s.results, s.results % 1 ? 2 : 0)));
      d.appendChild(el('p', 'pr-s', (s.cost != null ? money(s.cost) + ' por ' + info.unit : '') + (tg.T != null && tg.kind !== 'media' ? ' · meta ' + money(tg.T) : ''))); k.appendChild(d);
    });
    w.appendChild(k);
    var data = reportData(r);
    if (data.ai && data.ai.cliente) { w.appendChild(el('h2', '', 'Leitura do período')); w.appendChild(el('p', 'pr-client', data.ai.cliente)); }
    [['escalar', 'O que vamos escalar'], ['pausar', 'O que vamos pausar'], ['ajustar', 'O que vamos ajustar']].forEach(function (s) {
      var rows = r.entities.filter(function (e) { return e.decision.code === s[0]; }).slice(0, 12); if (!rows.length) return;
      w.appendChild(el('h2', '', s[1]));
      var t = el('table'); var th = el('thead'); var trh = el('tr');
      ['Campanha › conjunto › anúncio', 'Investido', 'Resultados', 'Custo', 'Motivo'].forEach(function (h) { trh.appendChild(el('th', '', h)); }); th.appendChild(trh); t.appendChild(th);
      var tb = el('tbody'); rows.forEach(function (e) { var tr = el('tr'); [E.crumb(e), money(e.spend), num(e.resultsCount, e.resultsCount % 1 ? 2 : 0), e.cost != null ? money(e.cost) : '—', e.decision.reasons[0] || ''].forEach(function (v) { tr.appendChild(el('td', '', v)); }); tb.appendChild(tr); }); t.appendChild(tb);
      w.appendChild(t);
    });
    if (data.ai && data.ai.testes && data.ai.testes.length) { w.appendChild(el('h2', '', 'Próximos testes')); var ul = el('ul'); data.ai.testes.forEach(function (x) { ul.appendChild(el('li', '', x.alvo + ': ' + x.hipotese)); }); w.appendChild(ul); }
    w.appendChild(el('p', 'pr-foot', 'Gerado com Campanhas IA (Comunidade Maestros da IA) a partir do export do gerenciador de anúncios.'));
  }

  // ── apagar ───────────────────────────────────────────────────────────────
  function wireWipe() {
    var armed = null; var b = $('btn-wipe'); var label = b.lastChild;
    b.addEventListener('click', function () {
      if (!armed) { label.textContent = 'Toque de novo: apaga rodadas, metas e a chave'; armed = setTimeout(function () { armed = null; label.textContent = 'Apagar todos os meus dados deste navegador'; }, 5000); return; }
      clearTimeout(armed); armed = null;
      try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('campanhas_ia_') === 0 || k.indexOf('campanhas-ia_') === 0) localStorage.removeItem(k); }); } catch (e) {}
      ApiKeyManager.clearAllKeys();
      toast('Tudo apagado deste navegador.');
      setTimeout(function () { location.reload(); }, 900);
    });
    var armedR = null; var d = $('btn-round-delete'); var dl = d.lastChild;
    d.addEventListener('click', function () {
      var r = curRound(); if (!r) return;
      if (!armedR) { dl.textContent = 'Toque de novo para excluir'; armedR = setTimeout(function () { armedR = null; dl.textContent = 'Excluir esta rodada'; }, 4000); return; }
      clearTimeout(armedR); armedR = null; dl.textContent = 'Excluir esta rodada';
      st.rounds = st.rounds.filter(function (x) { return x.id !== r.id; });
      st.roundId = st.rounds[0] ? st.rounds[0].id : null;
      saveRounds(); renderRoundSwitch(); toast('Rodada excluída.');
      showStation(st.roundId ? 'decisoes' : 'export', true);
    });
  }

  // ── início ───────────────────────────────────────────────────────────────
  function wire() {
    if (st.wired) return;
    st.wired = true;
    st.rounds = load(SLOT.rounds, []); if (!Array.isArray(st.rounds)) st.rounds = [];
    var prefs = load(SLOT.prefs, {});
    st.roundId = prefs.roundId && st.rounds.some(function (r) { return r.id === prefs.roundId; }) ? prefs.roundId : (st.rounds[0] ? st.rounds[0].id : null);
    ApiKeyManager.renderModelPicker('model-select'); // COR-041/047
    renderRoundSwitch();
    $('round-switch').addEventListener('change', function () { st.roundId = this.value; saveRounds(); st.filter = 'todos'; showStation(st.station === 'entregas' ? 'entregas' : 'decisoes', true); });
    document.querySelectorAll('.exit-tab-btn').forEach(function (b) { b.addEventListener('click', function () { showStation(b.getAttribute('data-station'), true); }); });
    document.querySelectorAll('[data-go]').forEach(function (b) { b.addEventListener('click', function () { showStation(b.getAttribute('data-go'), true); }); });
    // arquivo
    var input = $('file-input'); var dz = $('dropzone');
    input.addEventListener('change', function () { handleFile(input.files && input.files[0]); input.value = ''; });
    ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('is-over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('is-over'); }); });
    dz.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; handleFile(f); });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { if (!dz.contains(e.target)) e.preventDefault(); });
    $('btn-sample').addEventListener('click', function () {
      setReadStatus('Carregando o exemplo…');
      fetch('samples/exemplo-gerenciador-meta.csv').then(function (r) { if (!r.ok) throw new Error('Não achei o exemplo.'); return r.arrayBuffer(); })
        .then(function (buf) { return handleBuffer('exemplo-gerenciador-meta.csv', buf, true); })
        .catch(function (e) { setReadStatus(e.message, 'bad'); });
    });
    $('btn-apply-map').addEventListener('click', function () {
      document.querySelectorAll('#map-fix-rows select').forEach(function (s) { var f = s.getAttribute('data-field'); if (s.value === '') delete st.manualMap[f]; else st.manualMap[f] = parseInt(s.value, 10); });
      readAndShow();
    });
    $('btn-to-metas').addEventListener('click', function () { showStation('metas', true); });
    $('btn-analyze').addEventListener('click', runAnalysis);
    $('btn-copy-todo').addEventListener('click', function () { var r = curRound(); if (r) copyText(todoText(r)).then(function (ok) { toast(ok ? 'Lista copiada.' : 'Não deu para copiar.', !ok); }); });
    // detalhe
    document.querySelectorAll('[data-close="detail"]').forEach(function (n) { n.addEventListener('click', closeDetail); });
    $('detail-modal').addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });
    // entregas
    $('btn-ai').addEventListener('click', generateAi);
    $('btn-copy-client').addEventListener('click', function () { var r = curRound(); if (r && r.ai) copyText(r.ai.cliente).then(function (ok) { toast(ok ? 'Texto copiado.' : 'Não deu para copiar.', !ok); }); });
    $('btn-copy-rules').addEventListener('click', function () { var r = curRound(); if (r) copyText(E.rulesAsText(r.rules)).then(function (ok) { toast(ok ? 'Regras copiadas.' : 'Não deu para copiar.', !ok); }); });
    $('btn-report').addEventListener('click', function () { var r = curRound(); if (!r) return; E.setCurrency(r.currency); download(fileStem(r) + '.html', 'text/html;charset=utf-8', E.reportHtml(reportData(r))); toast('Relatório baixado.'); });
    $('btn-print').addEventListener('click', function () { var r = curRound(); if (!r) return; buildPrint(r); setTimeout(function () { window.print(); }, 60); });
    $('btn-csv').addEventListener('click', function () { var r = curRound(); if (!r) return; download(fileStem(r) + '.csv', 'text/csv;charset=utf-8', E.toCsv(asResult(r))); toast('Planilha baixada.'); });
    wireWipe();
    var start = prefs.station || (st.roundId ? 'decisoes' : 'export');
    showStation(start);
  }
  // Sair: o e-mail/WhatsApp SÃO a credencial — esvazia o formulário (COR-062).
  function wireLogout() {
    var b = $('logout-btn'); if (!b || b._cia) return; b._cia = true;
    b.addEventListener('click', function () {
      ['gate-email', 'gate-phone'].forEach(function (id) { var i = $(id); if (i) i.value = ''; });
      var er = $('gate-error'); if (er) { er.textContent = ''; er.style.display = 'none'; }
    });
  }
  function boot() {
    wireLogout();
    var app = $('app-screen');
    if (app && app.classList.contains('active')) wire();
    // COR-044: o gate unificado nem sempre dispara 'maestria:app-ready' no caminho chave → app.
    if (app && window.MutationObserver) new MutationObserver(function () { if (app.classList.contains('active')) wire(); }).observe(app, { attributes: true, attributeFilter: ['class'] });
  }
  window.addEventListener('maestria:app-ready', function () { wire(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
