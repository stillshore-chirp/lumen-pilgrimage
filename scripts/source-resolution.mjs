import { registerHooks } from 'node:module';

// Match relative source imports during a fixture's dynamic imports only.
// The caller owns deregistration. Keep custom transforms and stubs local to their suites.
export function registerSourceImports(root, shouldAppend = specifier => !specifier.endsWith('.ts')) {
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const internal = context.parentURL?.startsWith(root) && specifier.startsWith('.') && shouldAppend(specifier);
      return nextResolve(internal ? `${specifier}.ts` : specifier, context);
    },
  });
}
