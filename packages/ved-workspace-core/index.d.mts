export const workspaceRoot: string;

export interface WorkspaceCore {
  coreRoot: string;
  resolveCore(specifier: string): string | null;
  asset(name: string): string;
}

export function createWorkspaceCoreResolver(repoRoot?: string): WorkspaceCore;

export function workspaceCoreEsbuildPlugin(): {
  name: string;
  setup(build: {
    onResolve(options: { filter: RegExp }, callback: (args: { path: string }) => { path: string | null }): void;
  }): void;
};

export function workspaceCoreVitePlugin(): {
  name: string;
  enforce: "pre";
  resolveId(id: string): string | null;
};
