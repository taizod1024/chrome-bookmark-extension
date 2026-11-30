import { readFileSync, writeFileSync } from "node:fs";

const manifestPath = new URL("../extension/manifest.json", import.meta.url);
const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
// Replace only the version line to preserve the file's existing formatting.
const text = readFileSync(manifestPath, "utf8");
writeFileSync(
  manifestPath,
  text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`),
);
