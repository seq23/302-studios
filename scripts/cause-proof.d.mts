export const CAUSE: string;
export function causeProof(o: { base: string; harnessKey: string; adminKey: string; fetch?: (input: string, init?: RequestInit) => Promise<Response> }): Promise<{ code: number; lines: string[] }>;
