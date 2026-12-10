import { fileURLToPath } from "node:url";

const root = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

/** Resolve workspace packages to their TypeScript sources so tests never depend on dist/. */
export const workspaceAliases = [
  { find: /^@hyperstage\/core\/jsx-runtime$/, replacement: root("./packages/core/src/jsx-runtime.ts") },
  { find: /^@hyperstage\/core\/jsx-dev-runtime$/, replacement: root("./packages/core/src/jsx-dev-runtime.ts") },
  { find: /^@hyperstage\/core$/, replacement: root("./packages/core/src/index.ts") },
  { find: /^@hyperstage\/audio$/, replacement: root("./packages/audio/src/index.ts") },
  { find: /^@hyperstage\/interop\/bridge$/, replacement: root("./packages/interop/src/bridge-server.ts") },
  { find: /^@hyperstage\/interop\/loaders$/, replacement: root("./packages/interop/src/loaders/index.ts") },
  { find: /^@hyperstage\/interop\/three$/, replacement: root("./packages/interop/src/loaders/three.ts") },
  { find: /^@hyperstage\/interop\/babylon$/, replacement: root("./packages/interop/src/loaders/babylon.ts") },
  { find: /^@hyperstage\/interop\/playcanvas$/, replacement: root("./packages/interop/src/loaders/playcanvas.ts") },
  { find: /^@hyperstage\/interop$/, replacement: root("./packages/interop/src/index.ts") },
  { find: /^@hyperstage\/spatial-linter$/, replacement: root("./packages/spatial-linter/src/index.ts") },
  { find: /^@hyperstage\/mcp-server\/html-exporter$/, replacement: root("./packages/mcp-server/src/html-exporter.ts") },
  { find: /^@hyperstage\/mcp-server\/game-view$/, replacement: root("./packages/mcp-server/src/game-view.ts") },
  { find: /^@hyperstage\/mcp-server\/three-sources$/, replacement: root("./packages/mcp-server/src/three-sources.ts") },
  { find: /^@hyperstage\/mcp-server$/, replacement: root("./packages/mcp-server/src/tools.ts") },
];
