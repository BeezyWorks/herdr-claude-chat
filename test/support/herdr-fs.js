// The three file calls the panel uses, counted by the rig so its clock waits for them.
import fs from "node:fs/promises";

const counted = (work) => globalThis.herdrWindows.get(new URL(import.meta.url).searchParams.get("copy")).fleet.track(work);
export const exists = (path) => counted(fs.access(path).then(() => true, () => false));
export const readdir = (path) => counted(fs.readdir(path));
export const readFile = (path, encoding) => counted(fs.readFile(path, encoding));
