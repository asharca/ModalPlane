// Syntax-only inspection. This is NOT dependency-aware TypeScript typechecking.
const fs = require("node:fs");
const path = require("node:path");
const ts = require(process.env.TYPESCRIPT_PATH || "typescript");
function walk(root) {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", ".git", "dist"].includes(entry.name)) return [];
    const file = path.join(root, entry.name);
    return entry.isDirectory() ? walk(file) : /\.(ts|tsx)$/.test(file) ? [file] : [];
  });
}
let failed = 0;
const files = walk(process.cwd());
for (const file of files) {
  const sf = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  for (const d of sf.parseDiagnostics) {
    failed++;
    console.error(file, ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  }
}
console.log(`Syntax inspection: ${files.length} TypeScript/TSX files; ${failed} parse errors.`);
process.exitCode = failed ? 1 : 0;
