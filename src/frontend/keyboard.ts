/**
 * The iPhone only opens the keyboard when `focus()` runs inside the tap itself. When the field that will
 * take it is not on the page yet, an unseen one holds the keyboard until then.
 * Returns how to hand it over; without a field (the person went elsewhere) the keyboard just closes.
 */
export function holdKeyboard(): (field?: HTMLElement | null) => void {
  const input = document.createElement("input");
  input.setAttribute("aria-label", "Abrindo a conversa com o Nix");
  input.tabIndex = -1;
  // 16 px: a smaller field makes the iPhone zoom in.
  input.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none";
  document.body.append(input);
  input.focus({ preventScroll: true });
  return (field) => {
    // The person already moved on to something else: the focus stays there.
    if (document.activeElement === input) field?.focus({ preventScroll: true });
    input.remove();
  };
}
