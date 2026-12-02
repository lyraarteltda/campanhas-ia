# Campanhas IA

O que pausar, o que escalar e por quê — direto do export do Gerenciador de Anúncios (Meta) ou do Google Ads.
Ferramenta exclusiva da Comunidade Maestros da IA: https://campanhasia.maestrosdaia.com

- `ads-engine.js` — motor sem DOM: lê CSV/TSV/XLSX (leitor próprio, sem biblioteca), reconhece as colunas em
  pt-BR, pt-PT, en e es, agrupa por "Indicador de resultados", decide por linha com teste de Poisson contra a
  meta do membro, acha vazamento de funil e fadiga, calcula orçamento, gera regras automatizadas, CSV, relatório
  do cliente e confere os números escritos pela IA.
- `app.js` — a tela (3 telas padrão + 4 saídas). Todo texto do arquivo e da IA entra por `textContent`.
- Módulos padrão na ordem: config → kill-switch → rate-limiter → gate unificado → api-key-manager → feedback → ads-engine → app.
- BYOK: a IA é opcional e usa a chave OpenRouter do membro (localStorage). O arquivo nunca sai do navegador.
- Testes: `node ../../tests/campanhas-ia/engine.test.cjs`. Exemplo: `samples/exemplo-gerenciador-meta.csv` (fictício,
  gerado por `tests/campanhas-ia/make-sample.cjs`).
- Direção de design: Sinalização Rodoviária / Highway Signage (brief no topo de `styles.css`).
