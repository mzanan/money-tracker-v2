import ts from "typescript";
import { expect, it } from "vitest";
import type { TableNames } from "./_generated/dataModel";

const protectedTables = new Set<string>([
  "ledgerAccounts",
  "ledgerTransactions",
  "ledgerEntries",
  "ledgerExternalIds",
  "ledgerSubmissions",
  "ledgerRevisions",
  "accountMonthTotals",
] satisfies TableNames[]);
const modules = import.meta.glob<string>(
  [
    "./**/*.{ts,js,mts,mjs,tsx,jsx,cts,cjs}",
    "!./**/*.*.*",
    "!./_generated/**",
    "!./model/ledgerWrite.ts",
    "!./model/reconcile.ts",
  ],
  { query: "?raw", import: "default", eager: true, exhaustive: true },
);

function writers(program: ts.Program, source: ts.SourceFile) {
  const checker = program.getTypeChecker();
  const violations: string[] = [];
  function allowed(type: ts.Type): boolean {
    if (type.isUnion()) return type.types.every(allowed);
    if (type.isStringLiteral()) return !protectedTables.has(type.value);
    const table = type.getProperty("__tableName");
    return !!table && allowed(checker.getTypeOfSymbolAtLocation(table, source));
  }
  const methods = new Set(["insert", "delete", "patch", "replace"]);
  function writeMethod(
    expr: ts.Expression,
    seen = new Set<ts.Node>(),
  ): boolean {
    if (seen.has(expr)) return false;
    seen.add(expr);
    if (ts.isPropertyAccessExpression(expr)) return methods.has(expr.name.text);
    if (ts.isElementAccessExpression(expr))
      return (
        ts.isStringLiteralLike(expr.argumentExpression) &&
        methods.has(expr.argumentExpression.text)
      );
    if (ts.isIdentifier(expr)) {
      const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer)
        return writeMethod(decl.initializer, seen);
    }
    return false;
  }
  function isWrite(call: ts.CallExpression) {
    const decl = checker.getResolvedSignature(call)?.declaration;
    if (decl && program.isSourceFileDefaultLibrary(decl.getSourceFile()))
      return false;
    return (
      writeMethod(call.expression) ||
      !!(decl && ts.isMethodSignature(decl) && methods.has(decl.name.getText()))
    );
  }
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && isWrite(node)) {
      const first = node.arguments[0];
      if (!first || !allowed(checker.getTypeAtLocation(first))) {
        const line =
          source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        violations.push(source.fileName + ":" + line);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return violations;
}

it("checks typed table names, ID-only writes and method aliases outside ledger models", () => {
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    allowJs: true,
    strict: true,
    skipLibCheck: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  const fixture = "convex/guard.fixture.ts";
  host.readFile = (path) =>
    path.endsWith(fixture)
      ? `
import type {MutationCtx} from "./_generated/server"
import type {Id} from "./_generated/dataModel"
declare const ctx:MutationCtx, id:Id<"ledgerEntries">, other:Id<"probe">
ctx.db.delete(id)
ctx.db.patch(id,{amount:1n})
ctx.db.replace(id,{} as never)
ctx.db.insert("ledgerEntries",{} as never)
const remove=ctx.db.delete
remove("accountMonthTotals",{} as never)
declare const helper:{delete(table:"ledgerEntries",id:Id<"ledgerEntries">):Promise<void>}
helper.delete("ledgerEntries",id)
const erase:(key:Id<"ledgerEntries">)=>Promise<void>=ctx.db.delete
erase(id)
function removeEntry(db:{delete(id:Id<"ledgerEntries">):Promise<void>}){return db.delete(id)}
removeEntry(ctx.db)
ctx.db.delete(other)
new Map().delete(id)
ctx.db.insert("ledgerSubmissions",{} as never)
`
      : read(path);
  const files = Object.keys(modules).map((name) => "convex/" + name.slice(2));
  expect(files).toContain("convex/ledger.ts");
  const program = ts.createProgram([...files, fixture], options, host);

  function scan(path: string) {
    const source = program.getSourceFile(path);
    if (!source) throw new Error("Missing source " + path);
    return writers(program, source);
  }
  expect(scan(fixture)).toEqual(
    [5, 6, 7, 8, 10, 12, 14, 15, 19].map((n) => fixture + ":" + n),
  );
  expect(files.flatMap(scan)).toEqual([]);
}, 30000);
