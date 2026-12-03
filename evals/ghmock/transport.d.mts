export const helper: string, candidate: string;
export const schemas: { graphql: string; rest: string };
export function scratch(): Promise<string>;
export function isolated(executable: string, work: string, socket: string, serve?: boolean, tree?: string): Promise<{
  executable: string; prefix: string[]; address: string; cwd: string; env: NodeJS.ProcessEnv;
}>;
export function mockSetup(gh?: string): Promise<{ missing: string[]; canPrepare: boolean; needsSchemas: boolean }>;
