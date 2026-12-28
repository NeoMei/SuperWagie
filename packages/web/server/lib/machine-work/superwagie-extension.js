import { z } from 'zod';
import { areRemoteMachineFilesBlocked, areRemoteMachinesBlocked, REMOTE_MACHINES_BLOCKED_ERROR } from '../enterprise-mode.js';
import { failureCode } from '../nodes/errors.js';
import { machineKeyChanged, MachineFileSealError } from '../nodes/file-sealing.js';
import { NODES_ROUTE } from '../nodes/http.js';
import { NODE_SESSION_READ_TIMEOUT_MS } from '../nodes/host.js';
import { NODE_ID } from '../nodes/registry.js';
import { bindingsOf } from '../nodes/satellites.js';
import { identifyHubCaller } from '../nodes/wiring.js';
import { IntakeError, moveDestinationSchema, registerMachineIntakeRoutes } from './intake.js';
import { createMoveCoordinator } from './move-coordinator.js';
import { answerMovePeer, createMoveParticipant, guardSessionMoves, MOVE_PEER_ROUTE } from './move-participant.js';
import { createMovedSessions, MoveJournalWriteError, moveSessionId } from './moved-sessions.js';
import { MOVE_WIRE_BYTES } from './move-security.js';
import { registerHubSecretRoutes, registerMachineSecretRoutes } from './secret-answer.js';
import { createProjectSender, listCarryCandidates } from './send-project.js';

export { createOpenCodeMoveAccess } from './opencode-move.js';

const sendSchema = z.object({
  directory: z.string().min(1).max(4096),
  files: z.array(z.string().min(1).max(1024)).max(500),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('existing'), directory: z.string().min(1).max(4096) }),
    z.object({ kind: z.literal('clone') }),
  ]),
});

const moveSchema = z.object({ projectDirectory: z.string().min(1).max(4096), push: z.boolean(), destination: moveDestinationSchema.optional() });
const queryTextSchema = z.string().optional().catch(undefined);
const moveSourceSchema = z.union([z.literal('local'), z.string().regex(NODE_ID)]).optional();

const sessionIdOf = (value) => {
  const id = moveSessionId.safeParse(value).data;
  if (!id) throw new IntakeError('invalid_session', 'Name a session', 400);
  return id;
};

/**
 * Non-account machine-work extension for SuperWagie: project sending,
 * cross-machine session move, intake routes, and sealed secret card replies.
 * Intentionally excludes upstream OpenChamber account provisioning/sync.
 */
export const superwagieMachineWorkExtension = ({
  validateDirectory,
  sessions,
  registerProject,
  secrets,
  logger = console,
}) => (hub) => {
  const projects = createProjectSender({
    requestNode: hub.requestNode,
    prepareMachineFileSeal: hub.prepareMachineFileSeal,
  });
  const journal = createMovedSessions(hub.dataDir);
  const writes = guardSessionMoves(journal);
  const participant = createMoveParticipant(journal, {
    ...sessions,
    readProjects: hub.readProjectPaths,
    getRelayIdentity: hub.getRelayIdentity,
    openMachineFilePayload: hub.openMachineFilePayload,
    machine: async () => ({ serverId: await hub.getServerId(), label: hub.readServerLabel() }),
    assertIdle: async (id) => {
      if (writes.hasWrite(id)) throw new IntakeError('session_busy', 'A change to this session is still in progress');
      await sessions.assertIdle(id);
    },
  });
  const targetCapabilities = async (nodeId) => {
    if (!hub.liveOfNode) return null;
    const live = hub.liveOfNode(nodeId);
    if (live.status) return live.status.capabilities;
    if (live.reach === 'needs_update') return [];
    if (!hub.demandNodeStatus) return null;
    const probed = await hub.demandNodeStatus(nodeId, NODE_SESSION_READ_TIMEOUT_MS);
    if (probed) return probed.capabilities;
    const after = hub.liveOfNode(nodeId);
    if (after.status) return after.status.capabilities;
    return after.reach === 'needs_update' ? [] : null;
  };
  const mover = createMoveCoordinator({
    journal,
    requestNode: hub.requestNode,
    prepareMachineFileSeal: hub.prepareMachineFileSeal,
    logger,
    targetCapabilities,
    rereadNodeProjects: hub.rereadNodeProjects,
    getRelayIdentity: hub.getRelayIdentity,
    openMachineFilePayload: hub.openMachineFilePayload,
    nodeServerId: async (id) => (await hub.knownNodes()).find((node) => node.id === id)?.serverId ?? null,
    local: async (wire) => {
      const identity = await hub.getRelayIdentity();
      return answerMovePeer(identity, identity.serverId, 'local', wire, participant);
    },
  });

  const withNode = (handler) => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (areRemoteMachinesBlocked()) {
      res.status(403).json({ error: REMOTE_MACHINES_BLOCKED_ERROR, code: 'enterprise_mode' });
      return;
    }
    const requested = req.params.id;
    const nodeId = requested !== undefined && NODE_ID.test(requested) ? requested : null;
    if (!nodeId || !(await hub.isKnownNode(nodeId))) {
      res.status(404).json({ error: 'There is no such machine', code: 'node_not_found' });
      return;
    }
    try {
      await handler(req, res, nodeId);
    } catch (error) {
      if (error instanceof IntakeError || error instanceof MachineFileSealError) {
        if (!res.headersSent) res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      logger.warn?.(`[machine-work] ${req.method} ${req.path} failed: ${error instanceof Error ? error.message : error}`);
      if (!res.headersSent) res.status(502).json({ error: error instanceof Error ? error.message : String(error), code: 'machine_work_failed' });
    }
  };

  const localDirectory = async (value) => {
    const directory = value?.trim() ? await validateDirectory(value.trim()) : null;
    if (!directory) throw new IntakeError('invalid_directory', 'Name a project folder on this computer', 400);
    return directory;
  };

  const moveContext = async (res, run) => {
    res.setHeader('Cache-Control', 'no-store');
    if (areRemoteMachinesBlocked()) return res.status(403).json({ error: REMOTE_MACHINES_BLOCKED_ERROR, code: 'enterprise_mode' });
    try {
      await run();
    } catch (error) {
      if (error instanceof IntakeError || error instanceof MachineFileSealError) return res.status(error.status).json({ error: error.message, code: error.code });
      if (error instanceof MoveJournalWriteError) return res.status(503).json({ error: 'Restart the computer whose move journal could not be saved', code: 'move_journal_unavailable' });
      return res.status(502).json({ error: 'The session move could not reach one of its computers', code: failureCode(error) });
    }
  };

  const places = async (sourceName, targetName) => {
    const nodes = await hub.knownNodes();
    const place = async (value) => {
      if (value === 'local' || value === undefined) return { id: null, name: hub.readServerLabel() };
      const node = nodes.find((entry) => entry.id === value);
      if (!node) throw new IntakeError('node_not_found', 'There is no such machine', 404);
      return { id: node.id, name: node.name };
    };
    const [source, target] = await Promise.all([place(sourceName), place(targetName)]);
    if (source.id === target.id) throw new IntakeError('invalid_request', 'Choose a different machine', 400);
    return { source, target };
  };

  const movePlaces = (req) => {
    const source = moveSourceSchema.safeParse(req.query.source);
    if (!source.success) throw new IntakeError('invalid_request', 'Name the source computer', 400);
    return places(source.data, req.params.id);
  };

  return {
    close: () => {
      mover.close();
      writes.close();
    },
    guard: writes.guard,
    hiddenSources: ['account'],
    registerRoutes: (app, express) => {
      if (secrets) {
        registerHubSecretRoutes(app, express, {
          requestNode: hub.requestNode,
          prepareMachineFileSeal: hub.prepareMachineFileSeal,
          hubOf: identifyHubCaller,
          knownNodes: hub.knownNodes,
          liveOf: hub.liveOfNode,
          demandStatus: hub.demandNodeStatus,
        });
        registerMachineSecretRoutes(app, express, {
          secrets,
          hubOf: identifyHubCaller,
          openSealed: hub.openMachineFilePayload,
        });
      }

      const moveRoute = `${NODES_ROUTE}/:id/sessions/:sessionId/move`;
      app.get(moveRoute, (req, res) => moveContext(res, async () => {
        if (await identifyHubCaller(req)) throw new IntakeError('no_transit', 'Start a move from the window that sees both computers', 403);
        const { source, target } = await movePlaces(req);
        res.json(await mover.plan(source, target, sessionIdOf(req.params.sessionId)));
      }));
      app.post(moveRoute, express.json({ limit: '8kb' }), (req, res) => moveContext(res, async () => {
        if (await identifyHubCaller(req)) throw new IntakeError('no_transit', 'Start a move from the window that sees both computers', 403);
        const parsed = moveSchema.safeParse(req.body);
        if (!parsed.success) throw new IntakeError('invalid_request', 'Name the project folder there', 400);
        const { source, target } = await movePlaces(req);
        res.json(await mover.move(source, target, sessionIdOf(req.params.sessionId), parsed.data.projectDirectory, parsed.data.push, parsed.data.destination ?? 'existing'));
      }));
      app.post(MOVE_PEER_ROUTE, async (req, res, next) => {
        if (areRemoteMachinesBlocked()) return res.status(403).json({ error: REMOTE_MACHINES_BLOCKED_ERROR, code: 'enterprise_mode' });
        if (!(await identifyHubCaller(req))) return res.status(403).json({ error: 'Only a connected hub can move sessions', code: 'hub_internal_only' });
        next();
      }, express.json({ limit: MOVE_WIRE_BYTES }), (req, res) => moveContext(res, async () => {
        const caller = await identifyHubCaller(req);
        if (!caller) throw new IntakeError('hub_internal_only', 'Only a connected hub can move sessions', 403);
        const parsed = z.json().safeParse(req.body);
        if (!parsed.success) throw new IntakeError('invalid_request', 'The session move step is invalid', 400);
        res.json(await answerMovePeer(await hub.getRelayIdentity(), caller.hub, caller.hub, parsed.data, participant));
      }));
      app.get(`${NODES_ROUTE}/session-moves/:sessionId`, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const id = moveSessionId.safeParse(req.params.sessionId).data;
        const redirect = id ? journal.get(id) : null;
        if (redirect && (areRemoteMachinesBlocked() || (redirect.nodeId !== null && !(await hub.isKnownNode(redirect.nodeId))))) {
          return res.json({ redirect: { ...redirect, key: null } });
        }
        return res.json({ redirect });
      });

      app.get(`${NODES_ROUTE}/carry-candidates`, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        if (areRemoteMachinesBlocked()) return res.status(403).json({ error: REMOTE_MACHINES_BLOCKED_ERROR, code: 'enterprise_mode' });
        try {
          return res.json(await listCarryCandidates(await localDirectory(queryTextSchema.parse(req.query.directory))));
        } catch (error) {
          if (error instanceof IntakeError) return res.status(error.status).json({ error: error.message, code: error.code });
          return res.status(500).json({ error: error instanceof Error ? error.message : String(error), code: 'machine_work_failed' });
        }
      });
      app.get(`${NODES_ROUTE}/:id/projects/match`, withNode(async (req, res, nodeId) => {
        const record = (await hub.knownNodes()).find((node) => node.id === nodeId) ?? null;
        const match = await projects.match(nodeId, await localDirectory(queryTextSchema.parse(req.query.directory))).catch((error) => {
          if (record && failureCode(error) === 'server_mismatch') throw machineKeyChanged(record.name);
          throw error;
        });
        const kept = record !== null && bindingsOf(record).some((binding) => binding.identity === match.identity && !binding.removing);
        let fileSealError;
        const routeIsSecure = !areRemoteMachineFilesBlocked() && await hub.prepareMachineFileSeal(nodeId).then(() => true, (error) => {
          const code = failureCode(error);
          if (code !== 'insecure_route') fileSealError = code === 'machine_key_changed' ? code : 'unavailable';
          return false;
        });
        res.json({ ...match, kept, routeIsSecure, fileSealError });
      }));
      app.post(`${NODES_ROUTE}/:id/projects/send`, express.json({ limit: '64kb' }), withNode(async (req, res, nodeId) => {
        const parsed = sendSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Name the project, the files and where it goes', code: 'invalid_request' });
          return;
        }
        const record = (await hub.knownNodes()).find((node) => node.id === nodeId) ?? null;
        res.json(await projects.send(nodeId, {
          directory: await localDirectory(parsed.data.directory),
          files: parsed.data.files,
          target: parsed.data.target,
          machine: record?.name ?? nodeId,
        }));
      }));

      registerMachineIntakeRoutes(app, { express, registerProject });
    },
  };
};
