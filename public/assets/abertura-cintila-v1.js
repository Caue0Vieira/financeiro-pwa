/* Abertura do Cintila: só a saída. O app chama window.aberturaCintila.pronto() quando tem tela para mostrar.
   Mudou algo aqui? Troque o v1 do nome: o aparelho guarda este arquivo para sempre. */
(function () {
  "use strict";
  var el = document.getElementById("abertura");
  var pedido = false;
  window.aberturaCintila = { pronto: function () {
    if (pedido) return;
    pedido = true;
    // dois quadros: o app pinta a tela de baixo antes de a abertura abrir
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

  /* Leva a faísca de volta à abertura do C sem salto e devolve em quantos ms ela chega. */
  function pousar() {
    var orbita = q(".ac-orbita"), alvos = [orbita, q(".ac-gira"), q(".ac-rastro")];
    var todas = alvos.reduce(function (s, no) { return s.concat(no.getAnimations()); }, []);
    var volta = orbita.getAnimations().filter(function (a) { return a.animationName === "ac-volta"; })[0];
    var rondas = todas.filter(function (a) { return /ronda/.test(a.animationName); });
    function parar(n) { rondas.forEach(function (a) { a.effect.updateTiming({ iterations: n }); }); }
    var ronda = orbita.getAnimations().filter(function (a) { return a.animationName === "ac-ronda"; })[0];
    var t = Number((volta || ronda || {}).currentTime) || 0;
    if (t < 860) { parar(0); return 860 - t; }          // ainda na 1ª volta: ela termina
    if (t < 1060) { parar(0); return 0; }               // parada na abertura
    var voltas = Math.floor((t - 1060) / 1600), fase = (t - 1060) % 1600;
    if (fase >= 1280) { parar(voltas + 0.8); return 0; }
    if (1280 - fase <= 320) { parar(voltas + 0.8); return 1280 - fase; }
    // no meio de uma ronda longa: completa o caminho a partir de onde está, em 200 a 420 ms
    var m = getComputedStyle(orbita).transform.match(/matrix\(([^,]+),\s*([^,]+)/);
    var g = m ? Math.atan2(+m[2], +m[1]) * 180 / Math.PI : 0;
    if (g > 0) g -= 360;
    var luz = getComputedStyle(q(".ac-rastro")).opacity;
    todas.forEach(function (a) { a.cancel(); });
    var dur = Math.round(200 + 220 * (360 + g) / 360);
    var op = { duration: dur, easing: "cubic-bezier(.3,.1,.2,1)" };
    anima(orbita, [{ transform: "rotate(" + g + "deg)" }, { transform: "rotate(-360deg)" }], op);
    anima(q(".ac-gira"), [{ transform: "rotate(" + -g + "deg)" }, { transform: "rotate(360deg)" }], op);
    anima(q(".ac-rastro"), [{ transform: "rotate(" + g + "deg)", opacity: luz }, { transform: "rotate(-360deg)", opacity: 0 }], op);
    return dur;
  }

  /* Estrela da marca como janela: retângulo inteiro menos a estrela na escala s. */
  function janela(W, H, x, y, s) {
    var P = [[0, -37.44], [5.76, -5.76], [28.8, 0], [5.76, 5.76], [0, 37.44], [-5.76, 5.76], [-28.8, 0], [-5.76, -5.76]];
    var pts = ["0px 0px", W + "px 0px", W + "px " + H + "px", "0px " + H + "px", "0px 0px"];
    for (var q4 = 0; q4 < 4; q4++) {
      var a = P[q4 * 2], c = P[q4 * 2 + 1], b = P[(q4 * 2 + 2) % 8];
      for (var i = 0; i <= 10; i++) {
        var u = i / 10, v = 1 - u;
        pts.push((x + s * (v * v * a[0] + 2 * v * u * c[0] + u * u * b[0])).toFixed(1) + "px " + (y + s * (v * v * a[1] + 2 * v * u * c[1] + u * u * b[1])).toFixed(1) + "px");
      }
    }
    pts.push("0px 0px");
    return "polygon(evenodd," + pts.join(",") + ")";
  }

  function sair() {
    clearTimeout(limite);
    if (ja) return esmaecer(150);   // recarregou na mesma sessão: não repete a coreografia
    if (menos) return esmaecer(220);
    var T = pousar();
    var r = el.getBoundingClientRect(), p = q(".ac-ponto");
    var marca = q(".ac-marca").getBoundingClientRect();
    var x = marca.left - r.left + p.offsetLeft, y = marca.top - r.top;
    var W = el.clientWidth, H = el.clientHeight;
    var canto = Math.hypot(Math.max(x, W - x), Math.max(y, H - y));
    var S = canto * 1.12 / 15.8;    // 15,8 px = menor raio da estrela na escala 1
    var quadros = [], N = 28;
    for (var i = 0; i <= N; i++) quadros.push({ clipPath: janela(W, H, x, y, 0.001 + S * Math.pow(i / N, 2)) });

    anima(q(".ac-texto"), [{ opacity: getComputedStyle(q(".ac-texto")).opacity }, { opacity: 0 }], { duration: 120, delay: T, fill: "forwards" });
    anima(q(".ac-halo"), [{ opacity: 0.6, transform: "scale(1)" }, { opacity: 1, transform: "scale(1.35)", offset: 0.35 }, { opacity: 0, transform: "scale(2.1)" }],
      { duration: 340, delay: T, fill: "forwards", easing: "ease-out" });
    anima(q(".ac-faisca"), [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(1.45)", opacity: 1, offset: 0.4 }, { transform: "scale(2.3)", opacity: 0 }],
      { duration: 270, delay: T, fill: "forwards", easing: "cubic-bezier(.3,0,.2,1)" });
    var c = q(".ac-c"), corpo = q(".ac-recorte");
    [c, corpo].forEach(function (no) {
      no.style.transformOrigin = (60 + 45.36) + "px 60px";
      anima(no, [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(1.3)", opacity: 0 }],
        { duration: 170, delay: T + 70, fill: "forwards", easing: "cubic-bezier(.3,0,.6,1)" });
    });
    var toque = anima(el, [{ visibility: "visible" }, { visibility: "visible" }], { duration: 1, delay: T + 110, fill: "none" });
    toque.finished.then(function () { el.classList.add("ac-livre"); }, function () {});
    fim(anima(q(".ac-fundo"), quadros, { duration: 460, delay: T + 110, fill: "forwards", easing: "linear" }));
  }
})();
