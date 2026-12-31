import { test } from "node:test";
import { badLink } from "./support/bad-link.js";

// In files of their own so they run side by side.
for (const seed of [1, 2]) test(`a bad connection, run ${seed}: every message once, in one piece`, () => badLink(seed));
