// Stand-in for the Workers runtime module "cloudflare:workers" under Node (vitest.config.ts alias):
// only what the Worker imports from it, the Durable Object base class.
export class DurableObject<E = unknown> {
  constructor(
    public ctx: DurableObjectState,
    public env: E,
  ) {}
}
