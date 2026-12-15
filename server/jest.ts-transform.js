// Jest transform for .ts files: strip types and turn ESM into CommonJS with the TypeScript compiler.
// No type checking here; `npm run typecheck` does that.
const ts = require('typescript');

module.exports = {
  process(src, fileName) {
    const { outputText, sourceMapText } = ts.transpileModule(src, {
      fileName,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        sourceMap: true,
      },
    });
    return { code: outputText, map: sourceMapText };
  },
};
