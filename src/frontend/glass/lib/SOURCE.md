# Liquid Glass UI (parte usada)

Origem: https://github.com/bilalgursen/liquid-glass, commit `64e81488d06060c6e5d3a4625a25d8fcf31afc0b` (v4.0.7), MIT (arquivo `LICENSE` ao lado).

Só o desenhador pequeno da lib (o dos controles Switch, Slider e Checkbox) e o movimento da barra de abas. O desenhador grande (`engine.ts`, usado por GlassTabBar, GlassTabs e GlassButton) ficou de fora: o navegador para vários segundos compilando o shader dele em toda abertura fria.

| Arquivo | Origem | O que mudou |
|---|---|---|
| `runtime.ts` | `controls/glass/runtime.ts` | Nunca espera o shader compilar (`compiled()`); com o contexto perdido volta ao CSS na hora; sem observadores de rolagem, de cursor e de teclado; observa só `data-theme`. O shader não foi tocado. |
| `physics.ts` | `controls/glass/physics.ts` | Sem as molas de hover. |
| `tokens.ts` | `controls/glass/tokens.ts` | Igual. |
| `tabBarMotion.ts` | `glass-tab-bar-motion.ts` | Igual (traz o próprio aviso MIT no cabeçalho). |
| `draw.ts` | `controls/glass/draw.ts` | Só `roundRect`, `drawTrack` e `scaleOptics`. |
| `engine.ts` | trechos de `engine.ts` | Só `Spring`, `stepSpring`, `clamp` e `LIGHT`. |

`../GlassSwitch`, `../useTabLens` e `../useGlassView` são do Cintila e seguem as medidas do `Switch.tsx` e do `glass-tab-bar.tsx` da lib.
