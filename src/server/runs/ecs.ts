import { redactSecrets } from '../security/redact';

export interface RunnerConfig {
  cluster: string;
  taskDefinition: string;
  subnets: string[];
  securityGroups: string[];
  containerName: string;
  publicUrl: string;
  repoUrl?: string;
  repoRef?: string;
}

export function runnerConfig(): RunnerConfig | null {
  const cluster = process.env.DEVCONTINUITY_RUNNER_CLUSTER?.trim();
  const taskDefinition = process.env.DEVCONTINUITY_RUNNER_TASK_DEFINITION?.trim();
  const subnets = (process.env.DEVCONTINUITY_RUNNER_SUBNETS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const securityGroups = (process.env.DEVCONTINUITY_RUNNER_SECURITY_GROUPS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!cluster || !taskDefinition || !subnets.length || !securityGroups.length) return null;
  const publicUrl = (process.env.DEVCONTINUITY_PUBLIC_URL ?? '').trim().replace(/\/+$/, '') || 'http://localhost:3210';
  return {
    cluster,
    taskDefinition,
    subnets,
    securityGroups,
    containerName: process.env.DEVCONTINUITY_RUNNER_CONTAINER?.trim() || 'runner',
    publicUrl,
    repoUrl: process.env.DEVCONTINUITY_RUNNER_REPO_URL?.trim() || undefined,
    repoRef: process.env.DEVCONTINUITY_RUNNER_REPO_REF?.trim() || undefined,
  };
}

export function ecsConfigured(): boolean {
  return !!runnerConfig();
}

export interface EcsClientLike {
  send(command: { input?: Record<string, unknown>; constructor: { name: string } }): Promise<Record<string, unknown>>;
}

const g = globalThis as unknown as { __dcEcsClient?: EcsClientLike; __dcEcsTestClient?: EcsClientLike | null };

export function setEcsClientForTests(client: EcsClientLike | null): void {
  g.__dcEcsTestClient = client;
}

async function getEcsClient(): Promise<EcsClientLike> {
  if (g.__dcEcsTestClient) return g.__dcEcsTestClient;
  if (!g.__dcEcsClient) {
    const mod = await import('@aws-sdk/client-ecs');
    g.__dcEcsClient = new mod.ECSClient({ region: process.env.AWS_REGION?.trim() || process.env.AWS_DEFAULT_REGION?.trim() || 'eu-west-1' }) as unknown as EcsClientLike;
  }
  return g.__dcEcsClient;
}

/** Starts one isolated Fargate task for a run; API keys come from the task definition's Secrets Manager entries. */
export async function startEcsRunTask(input: { runId: string; token: string; executor: string }): Promise<{ taskArn: string }> {
  const cfg = runnerConfig();
  if (!cfg) throw new Error('Server-side agent runs need DEVCONTINUITY_RUNNER_CLUSTER, _TASK_DEFINITION, _SUBNETS and _SECURITY_GROUPS.');
  const mod = await import('@aws-sdk/client-ecs');
  const client = await getEcsClient();
  const res = await client.send(
    new mod.RunTaskCommand({
      cluster: cfg.cluster,
      taskDefinition: cfg.taskDefinition,
      launchType: 'FARGATE',
      count: 1,
      startedBy: `devcontinuity-run-${input.runId}`.slice(0, 36),
      networkConfiguration: { awsvpcConfiguration: { subnets: cfg.subnets, securityGroups: cfg.securityGroups, assignPublicIp: 'DISABLED' } },
      overrides: {
        containerOverrides: [
          {
            name: cfg.containerName,
            environment: [
              { name: 'DC_RUN_ID', value: input.runId },
              { name: 'DC_RUN_TOKEN', value: input.token },
              { name: 'DC_SERVER_URL', value: cfg.publicUrl },
              { name: 'DC_EXECUTOR', value: input.executor },
            ],
          },
        ],
      },
    }) as never,
  );
  const out = res as { tasks?: { taskArn?: string }[]; failures?: { reason?: string; arn?: string }[] };
  const taskArn = out.tasks?.[0]?.taskArn;
  if (!taskArn) {
    const why = out.failures?.map((f) => f.reason ?? f.arn ?? 'unknown').join('; ') || 'no task was started';
    throw new Error(`Could not start the isolated agent task: ${redactSecrets(why)}`);
  }
  return { taskArn };
}

export async function stopEcsRunTask(taskArn: string | null | undefined, reason: string): Promise<boolean> {
  if (!taskArn) return false;
  const cfg = runnerConfig();
  if (!cfg) return false;
  try {
    const mod = await import('@aws-sdk/client-ecs');
    const client = await getEcsClient();
    await client.send(new mod.StopTaskCommand({ cluster: cfg.cluster, task: taskArn, reason: redactSecrets(reason).slice(0, 120) }) as never);
    return true;
  } catch {
    return false;
  }
}
