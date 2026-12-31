// The `herdr` module as one window sees it. The rig puts that window's version in place before the panel loads.
const api = () => {
  const found = globalThis.herdrWindows?.get(new URL(import.meta.url).searchParams.get("copy"));
  if (!found) throw new Error("no pretend Herdr window for this copy of the panel");
  return found.api;
};
const via = (name) => (...args) => api()[name](...args);

export const [appHome, closeOverlay, openOverlay, props, theme, terminals, agents, panes, spaces, settings, shared, setShared, run, hc, exec, home,
  watchFolder, writeTextFile, readTextFile, checking, pickFiles, window] = ["appHome", "closeOverlay", "openOverlay", "props", "theme", "terminals",
  "agents", "panes", "spaces", "settings", "shared", "setShared", "run", "hc", "exec", "home", "watchFolder", "writeTextFile", "readTextFile",
  "checking", "pickFiles", "window"].map(via);
