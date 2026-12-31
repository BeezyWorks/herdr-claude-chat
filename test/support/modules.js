// Lets Node load the panel's own files as Herdr would, with stand-ins for the modules Herdr provides.
// Each `?copy=N` is a separate copy of the whole panel, so two windows never share module state.
import { registerHooks } from "node:module";

const STAND_INS = {
  "gpui-kit": new URL("./gpui.js", import.meta.url).href,
  "gpui-base": new URL("./gpui.js", import.meta.url).href,
  herdr: new URL("./herdr.js", import.meta.url).href,
  "fs/promises": new URL("./herdr-fs.js", import.meta.url).href,
};
const MODS = new URL("../../mods/", import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(MODS)) return next(specifier, context);
    const copy = new URL(context.parentURL).search;
    if (STAND_INS[specifier]) return { url: `${STAND_INS[specifier]}${copy}`, shortCircuit: true };
    const found = next(specifier, context);
    return { ...found, url: `${found.url}${copy}` };
  },
});

export const loadMod = (path, copy = 0) => import(`${MODS}${path}?copy=${copy}`);
