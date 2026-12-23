export declare function startLink(o: {
  base?: string;
  key?: string;
  fetch?: typeof fetch;
}): Promise<{ code: number; lines: string[] }>;
