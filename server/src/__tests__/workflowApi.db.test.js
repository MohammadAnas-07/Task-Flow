// Workflow and run HTTP API against real Postgres + Redis (RUN_DB_TESTS=1 and RUN_REDIS_TESTS=1), through the
// real app (auth, Origin check, role middleware, rate limits). Slack (axios) and other transports are mocked.
jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../lib/socket', () => ({ ...jest.requireActual('../lib/socket'), emitToUser: jest.fn(), emitToProject: jest.fn(), emitToTask: jest.fn() }));
jest.mock('../services/googleCalendar.service', () => ({
  syncTaskToGoogleCalendar: jest.fn(),
  removeGoogleCalendarTaskEvent: jest.fn(),
}));
jest.mock('../services/email.service', () => ({ sendEmail: jest.fn() }));

const describeDbRedis = process.env.RUN_DB_TESTS === '1' && process.env.RUN_REDIS_TESTS === '1' ? describe : describe.skip;

jest.setTimeout(60_000);
const tag = `wfapi-${Date.now()}`;
const ORIGIN = process.env.CLIENT_URL;
const WEBHOOK = 'https://hooks.slack.com/services/T000/B000/SECRETapi999';
const TOKEN = 'xoxb-999-888-apisecrettoken';

let request;
let app;
let axios;
let prisma;
let crypto;
let slackService;
let repo;
let engine;
let outbox;
let queues;
let taskService;
let api;
let signToken;
const users = {};
let projectA;
let projectB;
let projectC;
let slackA;
let slackB;
let slackOff;
const bodies = []; // every response body, checked for secrets at the end

if (process.env.RUN_DB_TESTS === '1' && process.env.RUN_REDIS_TESTS === '1') {
  beforeAll(async () => {
    request = require('supertest');
    ({ app } = require('../index'));
    ({ signToken } = require('../lib/token'));
    axios = require('axios');
    prisma = require('../lib/prisma');
    crypto = require('../lib/crypto');
    slackService = require('../services/slack.service');
    repo = require('../modules/workflows/repository.ts');
    engine = require('../modules/execution/engine.ts');
    outbox = require('../modules/events/outbox.ts');
    queues = require('../modules/queues/index.ts');
    taskService = require('../services/task.service');
    api = require('../modules/workflowApi/routes.ts');
    for (const n of ['owner', 'admin', 'member', 'outsider', 'ownerB']) {
      users[n] = await prisma.user.create({ data: { name: n, email: `${n}-${tag}@example.test` } });
    }
    projectA = await prisma.project.create({ data: { name: `${tag}-A`, ownerId: users.owner.id } });
    projectB = await prisma.project.create({ data: { name: `${tag}-B`, ownerId: users.ownerB.id } });
    projectC = await prisma.project.create({ data: { name: `${tag}-C`, ownerId: users.owner.id } });
    await prisma.projectMember.createMany({
      data: [
        { projectId: projectA.id, userId: users.admin.id, role: 'ADMIN' },
        { projectId: projectA.id, userId: users.member.id, role: 'MEMBER' },
      ],
    });
    const slack = (projectId, connected = true) =>
      prisma.integration.create({
        data: {
          type: 'SLACK',
          projectId,
          userId: users.owner.id,
          webhookUrl: connected ? WEBHOOK : null,
          encryptedAccessToken: crypto.encryptToken(TOKEN),
          events: ['DEADLINE'],
        },
      });
    [slackA, slackB, slackOff] = await Promise.all([slack(projectA.id), slack(projectB.id), slack(projectA.id, false)]);
  });

  afterAll(async () => {
    // No obliterate: the execution queue is shared with suites running in parallel. Leftover retry jobs find
    // their run deleted with the project and end as no-ops.
    await queues.closeQueues();
    await prisma.project.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.user.deleteMany({ where: { email: { endsWith: `-${tag}@example.test` } } });
    await prisma.$disconnect();
  });
}

beforeEach(async () => {
  if (axios) axios.post.mockReset().mockResolvedValue({ status: 200, data: 'ok' });
  // The suite makes more writes as `owner` than one user's 15-minute budget; the limiter test below uses `admin`.
  if (users.owner) {
    const { limits } = require('../middleware/security.middleware');
    await Promise.all(['workflowWrite', 'workflowPublish', 'workflowTest'].map((l) => limits[l].resetKey(`u:${users.owner.id}`)));
  }
});
afterEach(() => jest.restoreAllMocks());

// One HTTP call as `who`, with the allowed Origin so authz (not the CSRF check) decides the answer.
const call = async (who, method, path, body) => {
  let req = request(app)[method](`/api/projects${path}`).set('Cookie', `token=${signToken(users[who])}`).set('Origin', ORIGIN);
  if (body !== undefined) req = req.send(body);
  const res = await req;
  bodies.push(JSON.stringify(res.body));
  return res;
};

const def = (nodes, { trigger = 'task.created', config = {} } = {}) => ({
  schemaVersion: 1,
  trigger: { type: trigger, config },
  nodes,
  edges: nodes.map((n, i) => ({ source: i === 0 ? 'trigger' : nodes[i - 1].id, target: n.id })),
});
const endOnly = () => def([{ id: 'done', type: 'end', config: {} }]);

const createWf = async (projectId = projectA.id, definition = endOnly(), who = 'owner', name = 'flow') => {
  const res = await call(who, 'post', `/${projectId}/workflows`, { name, definition });
  expect(res.status).toBe(201);
  return res.body.workflow;
};
const publishAndActivate = async (projectId, workflowId) => {
  expect((await call('owner', 'post', `/${projectId}/workflows/${workflowId}/publish`, {})).status).toBe(201);
  expect((await call('owner', 'post', `/${projectId}/workflows/${workflowId}/activate`, {})).status).toBe(200);
};
// A run row as the engine would leave it, without going through a worker.
const makeRun = async (workflowId, projectId, status, key) => {
  const version = await prisma.workflowVersion.findFirst({ where: { workflowId }, orderBy: { versionNumber: 'desc' } });
  const { run } = await repo.createRun(projectId, { workflowVersionId: version.id, idempotencyKey: key, context: { task: { id: 't' } } });
  return prisma.workflowRun.update({ where: { id: run.id }, data: { status } });
};

const sampleTask = (projectId, overrides = {}) => ({
  projectId,
  actorId: 'someone',
  task: { id: 'sample-task', title: 'Sample', status: 'TODO', priority: 'HIGH', projectId, ...overrides },
});

// Every route, for the authz sweeps. wf/run are ids in project A.
const routes = (wf, run) => [
  ['get', '/workflows'],
  ['post', '/workflows', { name: 'x' }],
  ['get', `/workflows/${wf}`],
  ['put', `/workflows/${wf}`, { name: 'y' }],
  ['post', `/workflows/${wf}/publish`, {}],
  ['post', `/workflows/${wf}/activate`, {}],
  ['post', `/workflows/${wf}/deactivate`, {}],
  ['post', `/workflows/${wf}/test`, { payload: {} }],
  ['get', `/workflows/${wf}/runs`],
  ['get', '/runs'],
  ['get', `/runs/${run}`],
  ['get', `/runs/${run}/steps`],
  ['post', `/runs/${run}/retry`, {}],
  ['post', `/runs/${run}/cancel`, {}],
];
const WRITES = new Set(['post', 'put']);

describeDbRedis('workflow API', () => {
  let wfA;
  let runA;
  beforeAll(async () => {
    wfA = await createWf(projectA.id, endOnly(), 'owner', 'authz-target');
    await call('owner', 'post', `/${projectA.id}/workflows/${wfA.id}/publish`, {});
    runA = await makeRun(wfA.id, projectA.id, 'FAILED', 'authz-run');
  });

  describe('authorization', () => {
    it('a non-member gets 403 on every route, an unknown project 404', async () => {
      for (const [method, path, body] of routes(wfA.id, runA.id)) {
        const res = await call('outsider', method, `/${projectA.id}${path}`, body);
        expect([method, path, res.status, res.body.error]).toEqual([method, path, 403, 'You are not a member of this project']);
        const unknown = await call('outsider', method, `/nope${path}`, body);
        expect([method, path, unknown.status]).toEqual([method, path, 404]);
      }
    });

    it('a write without the allowed Origin is refused before authz', async () => {
      const res = await request(app).post(`/api/projects/${projectA.id}/workflows`)
        .set('Cookie', `token=${signToken(users.owner)}`).set('Origin', 'https://evil.example').send({ name: 'x' });
      expect(res.status).toBe(403);
      expect(await prisma.workflow.count({ where: { projectId: projectA.id, name: 'x' } })).toBe(0);
    });

    it('a MEMBER can read every resource but write none', async () => {
      for (const [method, path, body] of routes(wfA.id, runA.id)) {
        const res = await call('member', method, `/${projectA.id}${path}`, body);
        if (WRITES.has(method)) {
          expect([method, path, res.status, res.body.error]).toEqual([method, path, 403, 'Insufficient permissions for this action']);
        } else {
          expect([method, path, res.status]).toEqual([method, path, 200]);
        }
      }
      const after = await prisma.workflow.findUnique({ where: { id: wfA.id } });
      expect(after.name).toBe('authz-target');
    });

    it('an ADMIN (not owner) can write', async () => {
      const res = await call('admin', 'put', `/${projectA.id}/workflows/${wfA.id}`, { description: 'by admin' });
      expect(res.status).toBe(200);
    });

    it('IDOR: project B owner gets 404 for project A ids under project B, and nothing changes', async () => {
      for (const [method, path, body] of routes(wfA.id, runA.id)) {
        if (path === '/workflows' || path === '/runs') continue; // collection routes are B's own
        const res = await call('ownerB', method, `/${projectB.id}${path}`, body);
        expect([method, path, res.status]).toEqual([method, path, 404]);
      }
      const run = await prisma.workflowRun.findUnique({ where: { id: runA.id } });
      expect(run.status).toBe('FAILED');
      expect(await prisma.workflowRun.count({ where: { retryOfId: runA.id } })).toBe(0);
      const list = await call('ownerB', 'get', `/${projectB.id}/runs?workflowId=${wfA.id}`);
      expect(list.body.items).toEqual([]);
    });
  });

  describe('builder lookups', () => {
    it('catalog and integrations: any member reads, a non-member or unknown project gets 404', async () => {
      for (const path of ['/workflow-catalog', '/workflow-integrations']) {
        for (const who of ['owner', 'admin', 'member']) {
          expect([path, who, (await call(who, 'get', `/${projectA.id}${path}`)).status]).toEqual([path, who, 200]);
        }
        expect((await call('outsider', 'get', `/${projectA.id}${path}`)).status).toBe(404);
        expect((await call('outsider', 'get', `/nope${path}`)).status).toBe(404);
        expect((await call('ownerB', 'get', `/${projectA.id}${path}`)).status).toBe(404);
      }
    });

    it('catalog lists node types with JSON Schemas and trigger variables', async () => {
      const res = await call('member', 'get', `/${projectA.id}/workflow-catalog`);
      expect(res.body.nodes.find((n) => n.type === 'condition').handles).toEqual(['true', 'false']);
      expect(res.body.triggers.find((t) => t.type === 'task.created').variables).toContain('task.title');
    });

    it('integrations list only connected Slack of this project, without credentials', async () => {
      const res = await call('member', 'get', `/${projectA.id}/workflow-integrations`);
      expect(res.body.items.map((i) => i.id)).toEqual([slackA.id]);
      expect(Object.keys(res.body.items[0]).sort()).toEqual(['displayName', 'id', 'provider']);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(slackOff.id);
      expect(text).not.toContain(slackB.id);
      expect(text).not.toMatch(/hooks\.slack|encrypted|token/i);
    });
  });

  describe('validation', () => {
    it('saves an incomplete draft with validation warnings; refuses unsafe drafts and unknown body keys', async () => {
      const wf = await createWf(projectC.id, endOnly(), 'owner', 'lenient');
      const incomplete = { schemaVersion: 1, nodes: [{ id: 'msg', type: 'action.slack.send_message', config: {}, position: { x: 1, y: 2 } }], edges: [] };
      const saved = await call('owner', 'put', `/${projectC.id}/workflows/${wf.id}`, { definition: incomplete });
      expect(saved.status).toBe(200);
      expect(saved.body.workflow.draft).toEqual(incomplete);
      expect(saved.body.validation.map((e) => e.code)).toEqual(expect.arrayContaining(['MISSING_TRIGGER', 'INVALID_CONFIG']));
      expect(saved.body.validation.find((e) => e.code === 'INVALID_CONFIG').nodeId).toBe('msg');
      const reopened = await call('owner', 'get', `/${projectC.id}/workflows/${wf.id}`);
      expect(reopened.body.validation).toEqual(saved.body.validation);
      const extraKey = await call('owner', 'put', `/${projectC.id}/workflows/${wf.id}`, { definition: { ...incomplete, foo: 1 } });
      expect([extraKey.status, extraKey.body.errors[0].code]).toEqual([400, 'INVALID_SHAPE']);
      const unknownTrigger = await call('owner', 'put', `/${projectC.id}/workflows/${wf.id}`, { definition: { schemaVersion: 1, trigger: { type: 'nope' }, nodes: [], edges: [] } });
      expect(unknownTrigger.status).toBe(200);
      expect(unknownTrigger.body.validation.map((e) => e.code)).toEqual(['INVALID_TRIGGER']);
      // publish stays strict on the same draft
      const pub = await call('owner', 'post', `/${projectC.id}/workflows/${wf.id}/publish`, {});
      expect(pub.status).toBe(400);
      expect(pub.body.errors[0].code).toBe('INVALID_TRIGGER');

      const bad = await call('owner', 'put', `/${projectA.id}/workflows/${wfA.id}`, { definition: { schemaVersion: 2, nodes: [], edges: [] } });
      expect(bad.status).toBe(400);
      expect(bad.body.errors[0]).toEqual(expect.objectContaining({ code: expect.any(String), message: expect.any(String) }));
      const dup = await call('owner', 'put', `/${projectA.id}/workflows/${wfA.id}`, {
        definition: { schemaVersion: 1, nodes: [{ id: 'a', type: 'end' }, { id: 'a', type: 'end' }], edges: [] },
      });
      expect([dup.status, dup.body.errors[0].code]).toEqual([400, 'DUPLICATE_NODE_ID']);
      const proto = await call('owner', 'put', `/${projectA.id}/workflows/${wfA.id}`, {
        definition: JSON.parse('{"schemaVersion":1,"nodes":[],"edges":[],"__proto__":{"x":1}}'),
      });
      expect(proto.status).toBe(400);
      const extra = await call('owner', 'put', `/${projectA.id}/workflows/${wfA.id}`, { name: 'n', projectId: projectB.id });
      expect(extra.status).toBe(400);
      const big = await call('owner', 'put', `/${projectA.id}/workflows/${wfA.id}`, { definition: { pad: 'x'.repeat(70 * 1024) } });
      expect(big.status).toBe(400);
      const badQuery = await call('member', 'get', `/${projectA.id}/runs?status=EXPLODED`);
      expect(badQuery.status).toBe(400);
      expect((await call('member', 'get', `/${projectA.id}/runs?cursor=garbage`)).status).toBe(400);
    });

    it('returns the delay warning on publish and the task.updated filter warning on save', async () => {
      const day = 24 * 3600;
      const delays = def([
        { id: 'd1', type: 'flow.delay', config: { seconds: 7 * day } },
        { id: 'd2', type: 'flow.delay', config: { seconds: 7 * day } },
      ]);
      const wf = await createWf(projectC.id, delays);
      const pub = await call('owner', 'post', `/${projectC.id}/workflows/${wf.id}/publish`, {});
      expect(pub.status).toBe(201);
      expect(pub.body.warnings.map((w) => w.code)).toContain('DELAY_EXCEEDS_RUN_DURATION');
      const unfiltered = await call('owner', 'put', `/${projectC.id}/workflows/${wf.id}`, { definition: def([{ id: 'e', type: 'end', config: {} }], { trigger: 'task.updated' }) });
      expect(unfiltered.body.warnings.map((w) => w.code)).toEqual(['TASK_UPDATED_WITHOUT_FILTER']);
      const filtered = await call('owner', 'put', `/${projectC.id}/workflows/${wf.id}`, {
        definition: def([{ id: 'e', type: 'end', config: {} }], { trigger: 'task.updated', config: { changedFields: ['status'] } }),
      });
      expect(filtered.body.warnings).toEqual([]);
      const badField = await call('owner', 'put', `/${projectC.id}/workflows/${wf.id}`, {
        definition: def([{ id: 'e', type: 'end', config: {} }], { trigger: 'task.updated', config: { changedFields: ['order'] } }),
      });
      // a bad config saves as a draft (lenient) but comes back in validation, and publish refuses it
      expect(badField.status).toBe(200);
      expect(badField.body.validation.map((e) => [e.code, e.nodeId])).toEqual([['INVALID_CONFIG', 'trigger']]);
      expect((await call('owner', 'post', `/${projectC.id}/workflows/${wf.id}/publish`, {})).status).toBe(400);
    });
  });

  describe('publish', () => {
    it('creates immutable versions; later drafts never change a published one', async () => {
      const wf = await createWf(projectA.id, endOnly());
      expect((await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/publish`, {})).body.version.versionNumber).toBe(1);
      const v2 = def([{ id: 'other', type: 'end', config: {} }]);
      await call('owner', 'put', `/${projectA.id}/workflows/${wf.id}`, { definition: v2 });
      expect((await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/publish`, {})).body.version.versionNumber).toBe(2);
      const v1 = await repo.getVersion(projectA.id, wf.id, 1);
      expect(v1.definition.nodes[0].id).toBe('done');
      await expect(prisma.workflowVersion.update({ where: { id: v1.id }, data: { definition: v2 } })).rejects.toThrow();
      const activity = await prisma.activity.findMany({ where: { projectId: projectA.id, action: 'WORKFLOW_PUBLISHED', details: 'Published workflow "flow" version 2' } });
      expect(activity.length).toBeGreaterThan(0);
    });

    it('concurrent publishes through the API get distinct version numbers', async () => {
      const wf = await createWf(projectA.id, endOnly());
      const results = await Promise.all(Array.from({ length: 6 }, () => call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/publish`, {})));
      expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
      expect(results.map((r) => r.body.version.versionNumber).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('refuses to publish without a draft', async () => {
      const res = await call('owner', 'post', `/${projectA.id}/workflows`, { name: 'empty' });
      expect((await call('owner', 'post', `/${projectA.id}/workflows/${res.body.workflow.id}/publish`, {})).status).toBe(409);
    });
  });

  describe('activate / deactivate', () => {
    const slackDef = (integrationId) => def([{ id: 'say', type: 'action.slack.send_message', config: { integrationId, message: 'hi' } }]);

    it('refuses without a published version', async () => {
      const wf = await createWf();
      const res = await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/activate`, {});
      expect([res.status, res.body.error]).toEqual([409, 'Publish a version before activating']);
    });

    it('refuses a foreign or disconnected integration', async () => {
      for (const integration of [slackB, slackOff]) {
        const wf = await createWf(projectA.id, slackDef(integration.id));
        await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/publish`, {});
        const res = await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/activate`, {});
        expect([res.status, res.body.integrations]).toEqual([409, [integration.id]]);
        expect((await prisma.workflow.findUnique({ where: { id: wf.id } })).status).toBe('DRAFT');
      }
    });

    it('activates and deactivates with activity entries', async () => {
      const wf = await createWf(projectA.id, slackDef(slackA.id));
      await publishAndActivate(projectA.id, wf.id);
      expect((await prisma.workflow.findUnique({ where: { id: wf.id } })).status).toBe('ACTIVE');
      expect((await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/deactivate`, {})).status).toBe(200);
      expect((await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/deactivate`, {})).status).toBe(409);
      const actions = await prisma.activity.findMany({ where: { projectId: projectA.id, details: { contains: 'workflow "flow"' } }, select: { action: true } });
      expect(actions.map((a) => a.action)).toEqual(expect.arrayContaining(['WORKFLOW_ACTIVATED', 'WORKFLOW_DEACTIVATED']));
    });

    it('refuses to publish a broken integration into an ACTIVE workflow', async () => {
      const wf = await createWf(projectA.id, slackDef(slackA.id));
      await publishAndActivate(projectA.id, wf.id);
      await call('owner', 'put', `/${projectA.id}/workflows/${wf.id}`, { definition: slackDef(slackB.id) });
      expect((await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/publish`, {})).status).toBe(409);
      await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/deactivate`, {});
    });
  });

  describe('test endpoint (dry run)', () => {
    it('has zero side effects: no task, no Slack call, no decrypt, no run row', async () => {
      const task = await prisma.task.create({ data: { title: 'existing', projectId: projectA.id, creatorId: users.owner.id } });
      const wf = await createWf(projectA.id, def([
        { id: 'make', type: 'action.task.create', config: { title: 'Follow up {{task.title}}' } },
        { id: 'edit', type: 'action.task.update', config: { taskId: task.id, status: 'DONE' } },
        { id: 'say', type: 'action.slack.send_message', config: { integrationId: slackA.id, message: 'New {{task.title}}' } },
        { id: 'wait', type: 'flow.delay', config: { seconds: 60 } },
      ]));
      const decrypt = jest.spyOn(crypto, 'decryptToken');
      const send = jest.spyOn(slackService, 'sendSlackMessage');
      const count = () => Promise.all([
        prisma.task.count({ where: { projectId: projectA.id } }),
        prisma.workflowRun.count({ where: { projectId: projectA.id } }),
        prisma.activity.count({ where: { projectId: projectA.id } }),
        prisma.eventOutbox.count(),
      ]);
      const before = await count();
      const res = await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: sampleTask(projectB.id) });
      expect(res.status).toBe(200);
      expect(res.body.steps.map((s) => `${s.nodeId}:${s.status}`)).toEqual(['make:SUCCEEDED', 'edit:SUCCEEDED', 'say:SUCCEEDED', 'wait:SUCCEEDED']);
      expect(res.body.steps[0].output.wouldCreateTask.title).toBe('Follow up Sample');
      expect(res.body.steps[2].output).toEqual(expect.objectContaining({ simulated: true, message: 'New Sample' }));
      expect(await count()).toEqual(before);
      expect((await prisma.task.findUnique({ where: { id: task.id } })).status).toBe('TODO');
      expect(axios.post).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(decrypt).not.toHaveBeenCalled();
    });

    it('fails the step for a foreign integration or task, and rejects a bad sample', async () => {
      const foreignTask = await prisma.task.create({ data: { title: 'b', projectId: projectB.id, creatorId: users.ownerB.id } });
      const wf = await createWf(projectA.id, def([{ id: 'say', type: 'action.slack.send_message', config: { integrationId: slackB.id, message: 'x' } }]));
      const res = await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: sampleTask(projectA.id) });
      expect(res.body.steps).toEqual([expect.objectContaining({ nodeId: 'say', status: 'FAILED' })]);
      await call('owner', 'put', `/${projectA.id}/workflows/${wf.id}`, { definition: def([{ id: 'edit', type: 'action.task.update', config: { taskId: foreignTask.id, status: 'DONE' } }]) });
      const edit = await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: sampleTask(projectA.id) });
      expect(edit.body.steps[0].status).toBe('FAILED');
      expect((await prisma.task.findUnique({ where: { id: foreignTask.id } })).status).toBe('TODO');
      expect((await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: { nope: 1 } })).status).toBe(400);
      expect((await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: { pad: 'x'.repeat(17 * 1024) } })).status).toBe(400);
    });

    it('honours the changedFields filter in the sample', async () => {
      const wf = await createWf(projectA.id, def([{ id: 'e', type: 'end', config: {} }], { trigger: 'task.updated', config: { changedFields: ['status'] } }));
      const drag = await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: { ...sampleTask(projectA.id), changedFields: ['order'] } });
      expect(drag.body).toEqual(expect.objectContaining({ triggered: false, steps: [] }));
      const moved = await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: { ...sampleTask(projectA.id), changedFields: ['status'] } });
      expect(moved.body.triggered).toBe(true);
    });
  });

  it('the dry run has its own per-user rate limit', async () => {
    const wf = await createWf(projectA.id, endOnly(), 'admin');
    const statuses = [];
    for (let i = 0; i < 21; i += 1) {
      statuses.push((await call('admin', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: sampleTask(projectA.id) })).status);
    }
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(200));
    expect(statuses[20]).toBe(429);
  });

  describe('changedFields trigger filter (real events)', () => {
    it('a drag reorder does not start a run, a status change does', async () => {
      const wf = await createWf(projectC.id, def([{ id: 'e', type: 'end', config: {} }], { trigger: 'task.updated', config: { changedFields: ['status'] } }));
      await publishAndActivate(projectC.id, wf.id);
      const task = await prisma.task.create({ data: { title: 't', projectId: projectC.id, creatorId: users.owner.id, order: 0 } });
      // What the task controller sends on a drag: every body key, only `order` really different.
      const update = async (data) => {
        const previous = await prisma.task.findUnique({ where: { id: task.id } });
        const { eventId } = await prisma.$transaction((tx) => taskService.updateTaskInTx(tx, { projectId: projectC.id, actorId: users.owner.id, previous, data }));
        await outbox.dispatchEvent(eventId);
        return prisma.eventOutbox.findUnique({ where: { id: eventId } });
      };
      const drag = await update({ order: 5, status: 'TODO', title: 't', tags: [] });
      expect(drag.payload.changedFields).toEqual(['order']);
      expect(await prisma.workflowRun.count({ where: { workflowId: wf.id } })).toBe(0);
      const moved = await update({ status: 'IN_PROGRESS', order: 5 });
      expect(moved.payload.changedFields).toEqual(['status']);
      expect(await prisma.workflowRun.count({ where: { workflowId: wf.id } })).toBe(1);
      await call('owner', 'post', `/${projectC.id}/workflows/${wf.id}/deactivate`, {});
    });

    it('changedFieldsOf compares values, not key presence', () => {
      const due = new Date('2026-01-01T00:00:00Z');
      const previous = { title: 'a', tags: ['x'], dueDate: due, assigneeId: null, status: 'TODO' };
      expect(taskService.changedFieldsOf(previous, { title: 'a', tags: ['x'], dueDate: new Date(due), assigneeId: undefined, status: 'DONE' })).toEqual(['status']);
      expect(taskService.changedFieldsOf(previous, { tags: ['x', 'y'], dueDate: null })).toEqual(['tags', 'dueDate']);
    });
  });

  describe('retry / cancel', () => {
    let wf;
    beforeAll(async () => {
      wf = await createWf(projectA.id, endOnly());
      await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/publish`, {});
    });

    it('retries only FAILED runs, as a new linked run on the same version, once', async () => {
      const ok = await makeRun(wf.id, projectA.id, 'SUCCEEDED', 'r-ok');
      expect((await call('owner', 'post', `/${projectA.id}/runs/${ok.id}/retry`, {})).status).toBe(409);
      const failed = await makeRun(wf.id, projectA.id, 'FAILED', 'r-failed');
      const res = await call('owner', 'post', `/${projectA.id}/runs/${failed.id}/retry`, {});
      expect(res.status).toBe(201);
      expect(res.body.run).toEqual(expect.objectContaining({ retryOfId: failed.id, versionNumber: 1 }));
      expect(res.body.run.id).not.toBe(failed.id);
      const stored = await prisma.workflowRun.findUnique({ where: { id: res.body.run.id } });
      expect([stored.workflowVersionId, stored.idempotencyKey]).toEqual([failed.workflowVersionId, `retry:${failed.id}`]);
      const again = await Promise.all([1, 2].map(() => call('owner', 'post', `/${projectA.id}/runs/${failed.id}/retry`, {})));
      expect(again.map((r) => r.status)).toEqual([409, 409]);
      expect(await prisma.workflowRun.count({ where: { retryOfId: failed.id } })).toBe(1);
    });

    it('needs an explicit confirm when a step is NEEDS_REVIEW', async () => {
      const failed = await makeRun(wf.id, projectA.id, 'FAILED', 'r-review');
      await repo.recordStepRun(projectA.id, failed.id, { nodeId: 'done', attempt: 1, status: 'NEEDS_REVIEW' });
      const refused = await call('owner', 'post', `/${projectA.id}/runs/${failed.id}/retry`, {});
      expect([refused.status, refused.body.code, refused.body.nodeIds]).toEqual([409, 'NEEDS_REVIEW_CONFIRM', ['done']]);
      expect((await call('owner', 'post', `/${projectA.id}/runs/${failed.id}/retry`, { confirm: true })).status).toBe(201);
    });

    it('cancels only non-terminal runs', async () => {
      const queued = await makeRun(wf.id, projectA.id, 'QUEUED', 'c-queued');
      const res = await call('owner', 'post', `/${projectA.id}/runs/${queued.id}/cancel`, {});
      expect([res.status, res.body.run.status]).toEqual([202, 'CANCELLED']);
      expect((await call('owner', 'post', `/${projectA.id}/runs/${queued.id}/cancel`, {})).status).toBe(409);
    });
  });

  describe('quotas', () => {
    it('caps workflows per project, also under concurrent creates', async () => {
      const project = await prisma.project.create({ data: { name: `${tag}-quota`, ownerId: users.owner.id } });
      const old = api.WORKFLOW_API_LIMITS.maxWorkflowsPerProject;
      api.WORKFLOW_API_LIMITS.maxWorkflowsPerProject = 3;
      try {
        const results = await Promise.all(Array.from({ length: 6 }, (_, i) => call('owner', 'post', `/${project.id}/workflows`, { name: `q${i}` })));
        expect(results.filter((r) => r.status === 201)).toHaveLength(3);
        expect(results.filter((r) => r.status === 409)[0].body.error).toMatch(/at most 3 workflows/);
        expect(await prisma.workflow.count({ where: { projectId: project.id } })).toBe(3);
      } finally {
        api.WORKFLOW_API_LIMITS.maxWorkflowsPerProject = old;
      }
    });

    it('caps active workflows per project, also under concurrent activations', async () => {
      const project = await prisma.project.create({ data: { name: `${tag}-active`, ownerId: users.owner.id } });
      const wfs = [];
      for (let i = 0; i < 4; i += 1) {
        const wf = await createWf(project.id);
        await call('owner', 'post', `/${project.id}/workflows/${wf.id}/publish`, {});
        wfs.push(wf);
      }
      const old = api.WORKFLOW_API_LIMITS.maxActiveWorkflowsPerProject;
      api.WORKFLOW_API_LIMITS.maxActiveWorkflowsPerProject = 2;
      try {
        const results = await Promise.all(wfs.map((wf) => call('owner', 'post', `/${project.id}/workflows/${wf.id}/activate`, {})));
        expect(results.filter((r) => r.status === 200)).toHaveLength(2);
        expect(await prisma.workflow.count({ where: { projectId: project.id, status: 'ACTIVE' } })).toBe(2);
      } finally {
        api.WORKFLOW_API_LIMITS.maxActiveWorkflowsPerProject = old;
        await prisma.workflow.updateMany({ where: { projectId: project.id }, data: { status: 'INACTIVE' } });
      }
    });
  });

  describe('pagination', () => {
    it('walks every workflow once with stable cursors, even when rows are added mid-walk', async () => {
      const project = await prisma.project.create({ data: { name: `${tag}-pages`, ownerId: users.owner.id } });
      const created = [];
      for (let i = 0; i < 5; i += 1) created.push((await createWf(project.id, endOnly(), 'owner', `p${i}`)).id);
      const seen = [];
      let cursor;
      for (let page = 0; page < 10; page += 1) {
        const res = await call('owner', 'get', `/${project.id}/workflows?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
        expect(res.status).toBe(200);
        expect(res.body.items.length).toBeLessThanOrEqual(2);
        seen.push(...res.body.items.map((w) => w.id));
        if (page === 0) await createWf(project.id, endOnly(), 'owner', 'late'); // newer than the cursor: not in this walk
        cursor = res.body.nextCursor;
        if (!cursor) break;
      }
      expect(seen).toEqual([...created].reverse());
      expect((await call('owner', 'get', `/${project.id}/workflows?limit=500`)).status).toBe(400);
    });

    it('filters runs by status, workflow and date range and pages them', async () => {
      const project = await prisma.project.create({ data: { name: `${tag}-runs`, ownerId: users.owner.id } });
      const wf = await createWf(project.id);
      await call('owner', 'post', `/${project.id}/workflows/${wf.id}/publish`, {});
      const runs = [];
      for (let i = 0; i < 5; i += 1) runs.push(await makeRun(wf.id, project.id, i % 2 ? 'FAILED' : 'SUCCEEDED', `p-${i}`));
      const failed = await call('member', 'get', `/${project.id}/runs?status=FAILED&workflowId=${wf.id}`);
      expect(failed.status).toBe(403); // member of A only
      const all = [];
      let cursor;
      do {
        const res = await call('owner', 'get', `/${project.id}/workflows/${wf.id}/runs?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
        all.push(...res.body.items.map((r) => r.id));
        cursor = res.body.nextCursor;
      } while (cursor);
      expect(all).toEqual(runs.map((r) => r.id).reverse());
      const onlyFailed = await call('owner', 'get', `/${project.id}/runs?status=FAILED&workflowId=${wf.id}`);
      expect(onlyFailed.body.items.map((r) => r.id).sort()).toEqual([runs[1].id, runs[3].id].sort());
      const future = new Date(Date.now() + 3_600_000).toISOString();
      expect((await call('owner', 'get', `/${project.id}/runs?from=${encodeURIComponent(future)}`)).body.items).toEqual([]);
      const past = new Date(Date.now() - 3_600_000).toISOString();
      expect((await call('owner', 'get', `/${project.id}/runs?from=${encodeURIComponent(past)}&to=${encodeURIComponent(future)}`)).body.items).toHaveLength(5);
    });
  });

  describe('responses', () => {
    it('never include credentials, encrypted fields or the run context', async () => {
      const wf = await createWf(projectA.id, def([{ id: 'say', type: 'action.slack.send_message', config: { integrationId: slackA.id, message: 'New {{task.title}}' } }]));
      await call('owner', 'post', `/${projectA.id}/workflows/${wf.id}/test`, { payload: sampleTask(projectA.id, { title: `secret ${TOKEN}` }) });
      const run = await makeRun(wfA.id, projectA.id, 'FAILED', 'secrets');
      await prisma.workflowRun.update({ where: { id: run.id }, data: { context: { task: { title: TOKEN } } } });
      const detail = await call('owner', 'get', `/${projectA.id}/runs/${run.id}`);
      expect(detail.body.run).not.toHaveProperty('context');
      expect(detail.body.run).not.toHaveProperty('idempotencyKey');
      const all = bodies.join('\n');
      for (const secret of [WEBHOOK, TOKEN, 'encryptedAccessToken', 'SECRETapi999', '"context"']) expect(all).not.toContain(secret);
    });
  });
});
