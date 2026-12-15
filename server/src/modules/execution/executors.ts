// Executors for node types in the registry (workflows/nodes.ts). The engine validates the definition
// before any executor runs, so `config` is already the parsed, valid config for that type.
import type { NodeResult, WorkflowContext } from '../workflows/nodes.ts';
import { evaluateCondition, type Condition } from '../workflows/conditions.ts';

// none: pure, safe to re-run. transactional: its write commits with the step result, so re-running an
// unfinished attempt is safe. external: a call we cannot roll back; an unfinished attempt needs review.
export type SideEffect = 'none' | 'transactional' | 'external';

export type ExecutionRuntime = { projectId: string; workflowId: string; runId: string; stepRunId: string; depth: number };

// BLUEPRINT 6.4 execute(context, config), plus the runtime ids side effects need (idempotency keys, scoping).
export type NodeExecutor = {
  sideEffect: SideEffect;
  timeoutMs?: number;
  maxAttempts?: number;
  execute(context: WorkflowContext, config: unknown, runtime: ExecutionRuntime): Promise<NodeResult>;
};

export const executors: Record<string, NodeExecutor> = {
  condition: {
    sideEffect: 'none',
    maxAttempts: 1,
    async execute(context, config) {
      const result = evaluateCondition(config as Condition, context);
      return { status: 'succeeded', output: { result }, handle: result ? 'true' : 'false' };
    },
  },
  // Parks the run; a delayed queue job resumes it, so no worker sleeps.
  'flow.delay': {
    sideEffect: 'none',
    maxAttempts: 1,
    async execute(_context, config) {
      const { seconds } = config as { seconds: number };
      return { status: 'waiting', resumeAt: new Date(Date.now() + seconds * 1000).toISOString() };
    },
  },
  end: {
    sideEffect: 'none',
    async execute() {
      return { status: 'succeeded' };
    },
  },
};
