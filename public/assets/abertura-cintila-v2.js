/* Abertura do Cintila: só a saída. O app chama window.aberturaCintila.pronto() quando tem tela para mostrar.
   Mudou algo aqui? Troque o v2 do nome: o aparelho guarda este arquivo para sempre. */
(function () {
  "use strict";
  var el = document.getElementById("abertura");
  var pedido = false;
  window.aberturaCintila = { pronto: function () {
    if (pedido) return;
    pedido = true;
    // dois quadros: o app pinta a tela de baixo antes de a abertura subir
    if (el) requestAnimationFrame(function () { requestAnimationFrame(sair); });
  } };
  if (!el || !el.animate || !el.getAnimations) { if (el) el.remove(); return; }
  el.classList.add("ac-vivo"); // desliga a saída de reserva (só CSS)
  var limite = setTimeout(function () { window.aberturaCintila.pronto(); }, window.acLimite || 10000);

  var menos = document.documentElement.hasAttribute("data-menos") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  var ja = false;
  try { ja = sessionStorage.getItem("ac-abriu") === "1"; sessionStorage.setItem("ac-abriu", "1"); } catch (e) { /* armazenamento bloqueado */ }
  if (ja && window.acSempre) ja = false;

  function q(s) { return el.querySelector(s); }
  function anima(no, quadros, op) { op.fill = op.fill || "both"; return no.animate(quadros, op); }
  function fim(a) { a.finished.then(function () { el.remove(); }, function () {}); }
  function esmaecer(ms) {
    el.classList.add("ac-livre");
    fim(anima(el, [{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: "ease-out" }));
  }

  /* Deixa a luz chegar à seta (espera de no máximo 420 ms) e devolve quantos ms faltam. */
  function pousar() {
    var luz = q(".ac-rastro");
    var todas = [q(".ac-bloco"), luz, q(".ac-sobe")].reduce(function (s, no) { return s.concat(no.getAnimations()); }, []);
    var rondas = todas.filter(function (a) { return /ronda/.test(a.animationName); });
    function parar(n) { rondas.forEach(function (a) { a.effect.updateTiming({ iterations: n }); }); }
    function de(nome) { return luz.getAnimations().filter(function (a) { return a.animationName === nome; })[0]; }
    var t = Number((de("ac-passa") || de("ac-ronda") || {}).currentTime) || 0;
    if (t < 860) { parar(0); return 860 - t; }          // ainda na 1ª passada: ela termina
    if (t < 1060) { parar(0); return 0; }
    var voltas = Math.floor((t - 1060) / 1600), fase = (t - 1060) % 1600;
    if (fase >= 1120) { parar(voltas + 1); return 0; }  // a luz já chegou
    if (1120 - fase <= 420) { parar(voltas + 1); return 1120 - fase; }
    // a luz ainda está longe: apaga onde está e sai já
    var brilho = getComputedStyle(luz).opacity;
    rondas.forEach(function (a) { a.pause(); });
    anima(luz, [{ opacity: brilho }, { opacity: 0 }], { duration: 120 });
    return 0;
  }

  function sair() {
    clearTimeout(limite);
    if (ja) return esmaecer(150);   // recarregou na mesma sessão: não repete a coreografia
    if (menos) return esmaecer(220);
    var T = pousar();
    var r = el.getBoundingClientRect(), m = q(".ac-marca").getBoundingClientRect();
    var W = el.clientWidth, H = el.clientHeight;

    /* A borda de baixo da tela que sobe tem os ângulos da ponta da seta; o vértice fica sob a ponta do ícone. */
    var x = m.left - r.left + 28.68;
    var esq = x * 68 / 93, dir = (W - x) * 68 / 62;
    var k = Math.min(1, 0.45 * H / Math.max(esq, dir));
    esq *= k; dir *= k;
    var sobra = Math.ceil(Math.max(esq, dir));
    var forma = "polygon(0px 0px," + W + "px 0px," + W + "px " + (H + dir) + "px," + x + "px " + H + "px,0px " + (H + esq) + "px)";
    var fundo = q(".ac-fundo"), beira = q(".ac-beira");
    [fundo, beira].forEach(function (no) {
      no.style.height = (H + sobra) + "px";
      no.style.webkitClipPath = forma;
      no.style.clipPath = forma;
    });
    beira.style.opacity = "1";

    var texto = q(".ac-texto");
    anima(texto, [{ opacity: getComputedStyle(texto).opacity }, { opacity: 0 }], { duration: 120, delay: T, fill: "forwards" });
    anima(q(".ac-sobe"), [
      { transform: "translate(0px,0px)", opacity: 0.9 },
      { transform: "translate(22px,-36px)", opacity: 0 }
    ], { duration: 300, delay: T + 60, fill: "forwards", easing: "cubic-bezier(.23,1,.32,1)" });

    var toque = anima(el, [{ visibility: "visible" }, { visibility: "visible" }], { duration: 1, delay: T + 110, fill: "none" });
    toque.finished.then(function () { el.classList.add("ac-livre"); }, function () {});

    /* O ícone assenta 8 px e sobe junto com a tela: nunca fica por cima do Início.
       Sem quadro inicial: parte de onde o pulinho estiver, sem salto. */
    var alto = H + sobra + 14;
    var bloco = q(".ac-bloco");
    anima(bloco, [{ transform: "translateY(8px) scale(.95)" }],
      { duration: 110, delay: T, fill: "forwards", easing: "cubic-bezier(.3,0,.3,1)" });
    anima(bloco, [{ transform: "translateY(8px) scale(.95)" }, { transform: "translateY(" + -alto + "px) scale(1)" }],
      { duration: 460, delay: T + 110, fill: "forwards", easing: "cubic-bezier(.6,0,.2,1)" });
    var op = { duration: 460, delay: T + 110, fill: "forwards", easing: "cubic-bezier(.6,0,.2,1)" };
    anima(beira, [{ transform: "translateY(14px)" }, { transform: "translateY(" + (14 - alto) + "px)" }], op);
    fim(anima(fundo, [{ transform: "translateY(0px)" }, { transform: "translateY(" + -alto + "px)" }], op));
  }
})();
