import ts from 'typescript';

// Inspect the same table used at startup, without loading scenes, Three.js or browser APIs.
function objectLiteral(source, variable) {
  const tree = ts.createSourceFile('worlds.ts', source, ts.ScriptTarget.Latest, true);
  const declaration = tree.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .find(node => node.name.getText(tree) === variable);
  let value = declaration?.initializer;
  while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value))) value = value.expression;
  if (tree.parseDiagnostics.length || !value || !ts.isObjectLiteralExpression(value)) {
    throw new Error('Missing or malformed world registry: ' + variable);
  }
  return value.properties;
}

export function readWorldProfiles(source) {
  const profiles = new Map();
  for (const property of objectLiteral(source, 'profiles')) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)
      || !ts.isObjectLiteralExpression(property.initializer)) throw new Error('Expected a literal world definition');
    const id = property.name.text;
    if (!/^[a-z][a-z0-9]*$/.test(id) || profiles.has(id)) throw new Error('Invalid or duplicate world');
    const fields = property.initializer.properties.filter(node => node.name?.getText() === 'score');
    const score = fields[0]?.initializer;
    if (fields.length !== 1 || !score || !(ts.isStringLiteral(score) || score.kind === ts.SyntaxKind.NullKeyword)) {
      throw new Error('Expected an explicit world score');
    }
    profiles.set(id, { score: score.kind === ts.SyntaxKind.NullKeyword ? null : score.text });
  }
  if (!profiles.size) throw new Error('Empty world registry');
  return profiles;
}

export function readSceneEntries(source) {
  const properties = objectLiteral(source, 'loaders');
  const tree = properties[0]?.getSourceFile();
  const entries = new Map();
  for (const property of properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) throw new Error('Invalid scene loader');
    const id = property.name.text;
    const modules = [];
    function inspect(node) {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
        && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) modules.push(node.arguments[0].text);
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'create' && ts.isIdentifier(node.expression)) {
        for (const statement of tree.statements.filter(ts.isImportDeclaration)) {
          const bindings = statement.importClause?.namedBindings;
          if (bindings && ts.isNamedImports(bindings) && bindings.elements.some(b => b.name.text === node.expression.text)) {
            modules.push(statement.moduleSpecifier.text);
          }
        }
      }
      ts.forEachChild(node, inspect);
    }
    inspect(property.initializer);
    if (entries.has(id) || modules.length !== 1 || !modules[0].startsWith('./')) {
      throw new Error('Expected one local scene per loader: ' + id);
    }
    entries.set(id, 'src/coast/' + modules[0].slice(2) + '.ts');
  }
  return entries;
}
