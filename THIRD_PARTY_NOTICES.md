# Avisos de terceiros

Partes do cálculo de investimentos foram portadas para TypeScript a partir do projeto
**Carteirada** (https://github.com/matheusmongarde/carteirada, commit `c8a8594`), licenciado sob a
licença MIT. O aviso de copyright e a licença são mantidos abaixo, como a licença exige.

| Arquivo deste projeto | Origem no Carteirada |
|---|---|
| `src/investments/calendar.ts` | `src/renda_fixa.py` (`feriados_nacionais`, `dias_uteis_entre`, `_dias_de_juro`) |
| `src/investments/curve.ts` | `src/renda_fixa.py` (`marcar_na_curva_por_competencia`, `calcular_taxa_efetiva_aa`, `aliquota_ir_regressiva`, `imposto_no_resgate`, `isento_de_ir`) |
| `src/investments/treasury.ts` | `src/tesouro.py` (`gravar_csv`, `_tipo`, `achar_titulo`, `valor_a_mercado`) |
| `src/investments/analysis.ts` | `src/carteira_avancada.py` (regra da rentabilidade encadeada em que compra e venda não contam como ganho, comparada ao CDI) |

O código foi reescrito para o app (TypeScript, Supabase, Cloudflare Workers) e não é uma cópia
literal; as regras, as fórmulas e os casos de teste partem dos do Carteirada.

---

MIT License

Copyright (c) 2026 Carteirada Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

Os controles de vidro (`src/frontend/glass/lib/`) são a parte pequena da **Liquid Glass UI**
(https://github.com/bilalgursen/liquid-glass, commit `64e8148`), sob a licença MIT. O que foi copiado e
mudado está em `src/frontend/glass/lib/SOURCE.md`; a licença, em `src/frontend/glass/lib/LICENSE`. O
movimento da barra (`tabBarMotion.ts`) traz no próprio arquivo o aviso MIT de Glass HQ, unzoid e ktiays,
e a luz do toque segue a de Glass HQ (https://github.com/Glass-HQ/liquid-glass, MIT).
