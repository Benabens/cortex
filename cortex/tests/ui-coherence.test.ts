/**
 * Passe d'ensemble de la refonte : ce que les composants partagés doivent tenir dans les deux
 * thèmes. Les seuils sont ceux de WCAG 2.1 AA ; les couleurs sont celles que le composant rend,
 * composées sur les surfaces de l'app (tests/helpers/theme-colors.ts).
 */
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppShell } from "../components/shell/AppShell";
import { Badge } from "../components/ui/Badge";
import type { Tone } from "../lib/ux/labels";
import { color, contrast, luminance, over, type Theme } from "./helpers/theme-colors";
import { renderIntl } from "./helpers/intl";

const THEMES: Theme[] = ["dark", "light"];
const SURFACES = ["bg", "surface-1", "surface-2"];
const TONES: Tone[] = ["neutral", "accent", "info", "success", "warning", "danger"];

test("Badge : le texte tient 4,5:1 sur son voile, dans chaque teinte, thème et surface", () => {
  const weak: string[] = [];
  for (const tone of TONES) {
    for (const emphasis of [false, true]) {
      const html = renderIntl(h(Badge, { tone, emphasis, children: "État" }));
      const ink = html.match(/ text-((?:accent|cyan|emerald|danger)-hi|ink-\d|warning)\b/)?.[1];
      const fill = html.match(/background:(color-mix\(.+?\)\)|color-mix\([^;"]+\))/)?.[1];
      assert.ok(ink && fill, html);
      for (const theme of THEMES) {
        for (const surface of SURFACES) {
          const under = over(color(fill, theme), color(`var(--color-${surface})`, theme));
          const ratio = contrast(color(`var(--color-${ink})`, theme), under);
          if (ratio < 4.5) weak.push(`${theme} ${tone}${emphasis ? " appuyé" : ""} sur ${surface} : ${ratio.toFixed(2)}`);
        }
      }
    }
  }
  assert.deepEqual(weak, []);
});

test("Badge neutre : en clair, son voile n'est pas plus sombre que la page (gris sur gris, il se lirait comme désactivé)", () => {
  const html = renderIntl(h(Badge, null, "État"));
  const fill = html.match(/background:(color-mix\([^;"]+\))/)?.[1];
  assert.ok(fill, html);
  const page = color("var(--color-bg)", "light");
  assert.ok(contrast(over(color(fill, "light"), page), page) < 1.05, html);
});

test("Segmented : l'option choisie est plus claire que son rail, dans les deux thèmes (posée, jamais enfoncée)", () => {
  for (const theme of THEMES) {
    for (const surface of SURFACES) {
      const rail = over(color("var(--color-wash)", theme), color(`var(--color-${surface})`, theme));
      const thumb = over(color("var(--seg-thumb-bg)", theme), rail);
      assert.ok(luminance(thumb) > luminance(rail) * 1.1, `${theme} sur ${surface}`);
      assert.ok(contrast(color("var(--color-ink-1)", theme), thumb) >= 4.5, `${theme} sur ${surface} : libellé`);
    }
  }
});

test("interrupteur : la pastille blanche se détache de son rail (3:1), éteint comme allumé sans bleu", () => {
  for (const theme of THEMES) {
    for (const rail of ["--switch-off-bg", "--switch-quiet-bg"]) {
      const ratio = contrast(color("#ffffff", theme), color(`var(${rail})`, theme));
      assert.ok(ratio >= 3, `${theme} ${rail} : ${ratio.toFixed(2)}`);
    }
  }
});

test("interrupteur discret : allumé, il ressort plus sur la carte qu'éteint, dans les deux thèmes", () => {
  for (const theme of THEMES) {
    const card = color("var(--color-surface-1)", theme);
    const [off, on] = ["--switch-off-bg", "--switch-quiet-bg"].map((rail) => contrast(color(`var(${rail})`, theme), card));
    assert.ok(on > off * 1.2, `${theme} : allumé ${on.toFixed(2)}, éteint ${off.toFixed(2)}`);
  }
});

test("navigation : l'entrée active se lit, et en clair son fond est teinté de bleu", () => {
  for (const theme of THEMES) {
    const under = over(color("var(--nav-active-bg)", theme), color("var(--color-surface-1)", theme));
    for (const ink of ["ink-1", "accent-hi"]) assert.ok(contrast(color(`var(--color-${ink})`, theme), under) >= 4.5, `${theme} ${ink}`);
  }
  const [r, , b] = over(color("var(--nav-active-bg)", "light"), color("var(--color-surface-1)", "light"));
  assert.ok(b - r > 25, "voile bleu trop faible");
});

test("textes légaux : le pied de la coquille les porte une fois, /compte compris, avec le contact", () => {
  const legal = { terms: "https://x.test/cgv", privacy: "https://x.test/priv", refund: "https://x.test/remb", notice: "https://x.test/mentions" };
  const router = { back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, prefetch() {} };
  for (const pathname of ["/", "/compte", "/examens"]) {
    const shell = h(AppShell, { legal, contact: "contact@x.test", children: h("p", null, "Page") });
    const html = renderIntl(h(AppRouterContext.Provider, { value: router as never }, h(PathnameContext.Provider, { value: pathname }, shell)));
    const footer = html.match(/<footer.*?<\/footer>/)?.[0] ?? "";
    for (const href of [...Object.values(legal), "mailto:contact@x.test"]) {
      assert.equal(html.split(`href="${href}"`).length - 1, 1, `${href} sur ${pathname}`);
      assert.ok(footer.includes(`href="${href}"`), `${href} est dans le pied`);
    }
  }
});
