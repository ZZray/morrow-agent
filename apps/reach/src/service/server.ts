// Copyright (c) Ray Zhang. Reach network boundary.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { pairingSchema, nodeHelloSchema, operationEventSchema, protocolDocument, reconciliationSchema, submitSchema, identifier } from '../contracts/protocol.ts';
import { ReachError, requireCondition } from './errors.ts';
import { ReachStore, extractRawJsonMember, DEFAULT_OPERATION_RETENTION_DAYS } from './store.ts';
import { serveAdmin } from './admin.ts';
import type { RayLoginBridge } from './ray-login.ts';
import type { DeskExtension } from './desk-extension.ts';
import { deskDevices } from './desk-devices.ts';
import {AgentModelBroker} from './agent-model.ts';
import {modelBindingSchema} from './agent-model-store.ts';
import { readReleases, serveReleaseFile } from './releases.ts';
import { computeStats } from './stats.ts';
import { ModelSettings, purposeSchema } from './model-settings.ts';
import type { ModelConfig, ModelPurpose, RunningModel } from './model-settings.ts';
import { PinLogin, DEFAULT_PIN } from './pin-login.ts';

interface Options { store: ReachStore; publicOrigin: string; releaseManifest?: string; releaseAssetDir?: string; pin?: { initial?: string; reset?: boolean }; pinOnly?: boolean; cookiePath?: string; rayLogin?: RayLoginBridge; desk?: DeskExtension; agentModel?:AgentModelBroker; modelSettings?: ModelSettings; modelRuntime?: Partial<Record<ModelPurpose, RunningModel>>; deskAvailable?: boolean; deskUnavailable?: string; modelLoopback?: boolean; createDesk?: (model: ModelConfig) => DeskExtension; allowInsecureLoopback?: boolean; trustedProxyAddresses?: string[]; operationRetentionDays?: number | null; operationPruneIntervalMs?: number }
const loginSchema = z.strictObject({ username: z.string().min(1).max(128), password: z.string().min(1).max(1024) });
const cleanupSchema = z.strictObject({ scope: z.enum(['failed_cancelled', 'older_7d', 'older_30d', 'done']) });
const operationsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  filter: z.enum(['all', 'active', 'attention', 'done']).default('all'),
  q: z.string().max(200).default(''),
});
const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" };
function send(response: ServerResponse, status: number, data: unknown, headers: Record<string, string | string[]> = {}) {
  response.writeHead(status, { ...jsonHeaders, ...headers });
  response.end(JSON.stringify(data));
}
async function rawJsonBody(request: IncomingMessage): Promise<{ raw: string; parsed: unknown }> {
  requireCondition(request.headers['content-type']?.split(';')[0] === 'application/json', 415, 'json_required', '请求必须使用 JSON');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += Buffer.byteLength(chunk);
    requireCondition(size <= 2_097_152, 413, 'request_too_large', '请求超过 2 MiB，请分段读取或传输');
    chunks.push(Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return { raw, parsed: JSON.parse(raw) }; }
  catch { throw new ReachError(400, 'invalid_json', 'JSON 格式无效'); }
}
async function body(request: IncomingMessage): Promise<unknown> {
  return (await rawJsonBody(request)).parsed;
}
function bearer(request: IncomingMessage) {
  const value = request.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7) : undefined;
}
function cookieToken(request: IncomingMessage) {
  return request.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith('reach_session='))?.slice('reach_session='.length);
}
class RateLimit {
  entries = new Map<string, { count: number; until: number }>();
  take(key: string) {
    const now = Date.now();
    for (const [id, entry] of this.entries) if (entry.until <= now) this.entries.delete(id);
    requireCondition(this.entries.size < 10000 || this.entries.has(key), 429, 'rate_limited', '请求过多，请稍后重试');
    const entry = this.entries.get(key) ?? { count: 0, until: now + 60000 };
    entry.count++;
    this.entries.set(key, entry);
    requireCondition(entry.count <= 10, 429, 'rate_limited', '尝试次数过多，请稍后重试');
  }
}

export function reachServer(options: Options) {
  const origin = new URL(options.publicOrigin);
  requireCondition(origin.origin === options.publicOrigin, 500, 'invalid_public_origin', 'PUBLIC_ORIGIN must be an origin without a path');
  requireCondition(origin.protocol === 'https:' || (options.allowInsecureLoopback && ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname)), 500, 'https_required', 'Public deployments require HTTPS');
  const { store } = options;
  let desk = options.desk, agentModel = options.agentModel;
  const modelRuntime: Partial<Record<ModelPurpose, RunningModel>> = { ...options.modelRuntime };
  // 启用即切换：先在内存里替换，失败则整个启用回滚，已启用的旧配置不受影响。
  function applyModel(purpose: ModelPurpose, config: ModelConfig, generation: number) {
    if (purpose === 'agent') {
      const broker = { endpoint: config.endpoint, token: config.token, model: config.model, contextWindow: config.contextWindow!, maxOutput: config.maxOutput!, imageInput: !!config.imageInput, development: !!options.allowInsecureLoopback || !!options.modelLoopback };
      if (agentModel) agentModel.reconfigure(broker); else { const created = new AgentModelBroker(broker); created.bind(store); agentModel = created; }
    } else if (desk) {
      requireCondition(desk.reconfigure, 503, 'desk_reconfigure_unavailable', '当前 Reach Desk 不支持运行中替换模型');
      desk.reconfigure!({ ...config, capabilities: config.contextWindow !== undefined ? { contextWindow: config.contextWindow, maxTokens: config.maxOutput!, imageInput: !!config.imageInput } : undefined });
    } else if (options.createDesk) {
      const created = options.createDesk(config); created.bindDevices?.(userId => deskDevices(store, userId)); desk = created; extensionsClosed = false;
    } else return;
    modelRuntime[purpose] = { generation, source: 'settings', endpoint: config.endpoint, model: config.model };
    console.log(JSON.stringify({ event: 'reach_model_switched', purpose, generation, model: config.model }));
  }
  desk?.bindDevices?.(userId=>deskDevices(store,userId));
  const rate = new RateLimit();
  const configuredPin = options.pin?.initial;
  const requirePrivatePin = options.pinOnly && configuredPin !== DEFAULT_PIN;
  const modelSettings = options.modelSettings ?? new ModelSettings(store, !!options.allowInsecureLoopback);
  const pin = new PinLogin(store, configuredPin ?? DEFAULT_PIN, options.pin?.reset ?? false, requirePrivatePin);
  const secure = origin.protocol === 'https:';
  const cookiePath = options.cookiePath ?? '/';
  requireCondition(['/', '/reach/'].includes(cookiePath), 500, 'invalid_cookie_path', 'Cookie path must be / or /reach/');
  function sessionCookies(token: string, maxAge: number) {
    const cookie = `reach_session=${token}; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
    return cookiePath === '/' ? [cookie] : [cookie, `reach_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`];
  }
  function clientAddress(request: IncomingMessage) {
    const remote = request.socket.remoteAddress ?? 'unknown';
    if (!options.trustedProxyAddresses?.includes(remote)) return remote;
    // The configured ingress must replace this header, never append/pass it through.
    const forwarded = request.headers['x-reach-client-ip'];
    requireCondition(typeof forwarded === 'string' && isIP(forwarded), 503, 'proxy_source_missing', '入口代理未提供有效客户端地址');
    return forwarded;
  }
  function actor(request: IncomingMessage, mutation = false) {
    const token = bearer(request) ?? cookieToken(request);
    requireCondition(token, 401, 'authentication_required', '请先登录 Reach');
    if (options.rayLogin) requireCondition(bearer(request) ? !options.rayLogin.isRayToken(token) : options.rayLogin.isRayToken(token), 401, 'authentication_kind_mismatch', '登录凭据不能切换浏览器与原生客户端用途');
    const user = store.session(token);
    if (mutation && !bearer(request)) {
      requireCondition(request.headers.origin === origin.origin && request.headers['x-reach-csrf'] === user.csrf, 403, 'csrf_rejected', '页面登录状态已变化，请刷新后重试');
    }
    return { ...user, token };
  }
  agentModel?.bind(store);
  let stopping=false,extensionsClosed=!desk,shutdownPromise:Promise<void>|undefined,listenPending=false,listenDone:Promise<void>|undefined;
  const retentionDays = options.operationRetentionDays === undefined ? DEFAULT_OPERATION_RETENTION_DAYS : options.operationRetentionDays;
  const runOperationRetention = () => {
    if (!retentionDays || retentionDays <= 0 || stopping || !store.isOpen) return;
    try {
      const result = store.pruneExpiredOperations(retentionDays);
      if (result.deleted) console.log(JSON.stringify({ event: 'reach_operations_pruned', ...result }));
    } catch (error) {
      console.error(JSON.stringify({ event: 'reach_operations_prune_failed', type: error instanceof Error ? error.name : 'UnknownError' }));
    }
  };
  runOperationRetention();
  const pruneTimer = retentionDays && retentionDays > 0
    ? setInterval(runOperationRetention, Math.max(10, Math.floor(options.operationPruneIntervalMs ?? 3_600_000)))
    : undefined;
  pruneTimer?.unref();
  const active=new Set<Promise<void>>();
  const server = createServer(async (request, response) => {
    let finished!:()=>void;const done=new Promise<void>(resolve=>finished=resolve);active.add(done);
    try {
      if(stopping)return send(response,503,{error:{code:'service_stopping',message:'服务正在关闭，原操作记录保留'}});
      store.owner.assertCurrent();
      const url = new URL(request.url ?? '/', origin.origin);
      const route = url.pathname;
      const method = request.method ?? 'GET';
      if (await serveAdmin(route, method, response, !!options.rayLogin, !!desk, url.search)) return;
      if (method === 'GET' && route === '/healthz') return send(response, 200, { service: 'Reach', version: '0.1.0-dev.1', protocol: 1 });
      if (method === 'POST' && route === '/api/v1/auth/ray') {
        requireCondition(!options.pinOnly, 404, 'not_found', '接口不存在');
        requireCondition(options.rayLogin && request.socket.remoteAddress === '127.0.0.1' && !request.headers.origin, 401, 'ray_bridge_required', '需要可信 Ray 登录入口');
        const signed = z.strictObject({ assertion: z.string().max(4096) }).parse(await body(request));
        const identity = options.rayLogin.consume(signed.assertion);
        const candidateToken = identity.purpose === 'login' ? options.rayLogin.tokenForSession(identity.sessionHash) : identity.reachToken;
        if (candidateToken) {
          const prior = options.rayLogin.reusable(candidateToken, identity.sessionHash);
          if (prior) {
            let username: string | undefined;
            try { username = store.session(candidateToken).username; } catch (error) { if (!(error instanceof ReachError) || error.status !== 401) throw error; }
            if (username === identity.username) return send(response, 200, { loggedIn: true }, { 'set-cookie': sessionCookies(candidateToken, Math.max(1, Math.floor((prior.expires_at - Date.now()) / 1000))) });
          }
        }
        requireCondition(identity.purpose === 'login', 401, 'reach_session_refresh', '请重新连接 Reach 会话');
        const session = store.loginFromRay(identity.username, identity.expiresAt, identity.sessionHash, candidateToken!);
        options.rayLogin.bind(session.token, identity.sessionHash, identity.expiresAt);
        return send(response, 200, { loggedIn: true }, { 'set-cookie': sessionCookies(session.token, Math.max(1, Math.floor((identity.expiresAt - Date.now()) / 1000))) });
      }
      if (method === 'GET' && route === '/api/v1/protocol') { actor(request); return send(response, 200, protocolDocument()); }
      if (method === 'POST' && route === '/api/v1/auth/login') {
        requireCondition(!options.pinOnly, 404, 'not_found', '接口不存在');
        requireCondition(!request.headers.origin || request.headers.origin === origin.origin, 403, 'origin_rejected', '登录来源不匹配');
        rate.take(`login:${clientAddress(request)}`);
        const input = loginSchema.parse(await body(request));
        const result = store.login(input.username, input.password);
        return send(response, 200, result, { 'set-cookie': sessionCookies(result.token, 43200) });
      }
      if (method === 'POST' && route === '/api/v1/auth/pin') {
        requireCondition(!request.headers.origin || request.headers.origin === origin.origin, 403, 'origin_rejected', '登录来源不匹配');
        if (options.rayLogin) requireCondition(!request.headers.origin && !request.headers.cookie && !request.headers.authorization, 403, 'native_client_required', '请在本机 Reach Controller 登录');
        rate.take(`pin:${clientAddress(request)}`);
        const input = z.strictObject({ pin: z.string().max(64) }).parse(await body(request));
        const result = pin.login(input.pin, options.rayLogin?.username);
        if (options.rayLogin) return send(response, 200, result, { 'cache-control': 'no-store' });
        return send(response, 200, { ...result, pinIsDefault: pin.isDefault(result.user.id) }, { 'set-cookie': sessionCookies(result.token, 43200) });
      }
      if (method === 'POST' && route === '/api/v1/auth/pin/change') { const user = actor(request, true); return send(response, 200, pin.change(user.id, await body(request))); }
      if (method === 'GET' && route === '/api/v1/auth/me') { const user = actor(request); return send(response, 200, { id: user.id, username: user.username, csrf: user.csrf, pinIsDefault: pin.isDefault(user.id) }); }
      if(route==='/api/v1/library'&&method==='POST'){const user=actor(request,true);return send(response,200,store.library.propose(user.id,await body(request)));}
      if(route==='/api/v1/library'&&method==='GET'){const user=actor(request);return send(response,200,store.library.list(user.id,{nodeId:url.searchParams.get('nodeId'),epoch:Number(url.searchParams.get('epoch')),state:url.searchParams.get('state')??'adopted'}));}
      const library=route.match(/^\/api\/v1\/library\/([^/]+)(?:\/(source|validate|review))?$/);
      if(library){const user=actor(request,method!=='GET'),id=identifier.parse(library[1]);if(method==='GET'&&!library[2])return send(response,200,store.library.read(user.id,id));if(method==='POST'){const input=await body(request);if(library[2]==='source')return send(response,200,store.library.source(user.id,id,input));if(library[2]==='validate')return send(response,200,store.library.validate(user.id,id,input));if(library[2]==='review')return send(response,200,store.library.review(user.id,id,input));}}
      if (method === 'POST' && route === '/api/v1/auth/logout') { const user = actor(request, true); store.logout(user.token); desk?.revoke(createHash('sha256').update(user.token).digest('hex')); return send(response, 200, { loggedOut: true }, { 'set-cookie': sessionCookies('', 0) }); }
      if (desk && route.startsWith('/api/v1/desk/')) {
        const user = actor(request, method !== 'GET');
        return await desk.handle({ request, response, url, userId: user.id, sessionId: createHash('sha256').update(user.token).digest('hex'),
          sessionValid: () => { try { return store.session(user.token).id === user.id; } catch { return false; } }, body: () => body(request),devices:deskDevices(store,user.id) });
      }
      if (method === 'POST' && route === '/api/v1/pairing-codes') { const user = actor(request, true); return send(response, 201, store.createPairing(user.id)); }
      const pairingStatus = route.match(/^\/api\/v1\/pairing-codes\/([^/]+)$/);
      if (method === 'GET' && pairingStatus) return send(response, 200, store.pairingStatus(actor(request).id, identifier.parse(pairingStatus[1])));
      if (method === 'POST' && route === '/api/v1/node/pair') {
        requireCondition(!request.headers.origin, 403, 'native_client_required', '配对需要使用本机 Reach CLI');
        rate.take(`pair:${clientAddress(request)}`);
        const input = pairingSchema.parse(await body(request));
        return send(response, 200, store.pair(input, bearer(request)));
      }
      if (route.startsWith('/api/v1/node/')) {
        const credential = bearer(request);
        requireCondition(credential, 401, 'node_authentication_required', '需要节点身份');
        const receiptOnly = route === '/api/v1/node/events' || route === '/api/v1/node/pending' || route.startsWith('/api/v1/node/control/') || route.startsWith('/api/v1/node/agents/');
        const node = store.node(credential, receiptOnly);
        if (method === 'GET' && route === '/api/v1/node/update') return send(response, 200, await readReleases(options.releaseManifest));
        const updateFile = route.match(/^\/api\/v1\/node\/update\/files\/([^/]+)\/([^/]+)$/);
        if (method === 'GET' && updateFile) return await serveReleaseFile(options.releaseManifest, options.releaseAssetDir, updateFile[1], updateFile[2], response);
        if(method==='GET'&&route==='/api/v1/node/agent-model')return send(response,200,agentModel?{configured:true,descriptor:agentModel.descriptor()}:{configured:false});
        const agentContext=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/context$/);
        if(method==='POST'&&agentContext){const binding=modelBindingSchema.parse(await body(request));return send(response,200,store.executions.context(node,identifier.parse(agentContext[1]),binding.dispatchId,binding.payloadHash));}
        const agentFinalize=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/finalize\/(context|snapshot)$/);
        if(method==='POST'&&agentFinalize){const id=identifier.parse(agentFinalize[1]),input=await body(request);return send(response,200,agentFinalize[2]==='context'?store.finalizations.contextReply(node,id,input):store.finalizations.snapshot(node,id,input));}
        const agentResume=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/resume\/(plan|snapshot|arguments|reconcile|admit|final-snapshot)$/);
        const agentContinuePlan=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/continue\/plan$/);
        if(method==='POST'&&agentContinuePlan)return send(response,200,store.guidance.plan(node,identifier.parse(agentContinuePlan[1]),await body(request)));
        const agentNodeGuidance=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/guidance\/(poll|report)$/);
        if(method==='POST'&&agentNodeGuidance){const id=identifier.parse(agentNodeGuidance[1]),input=await body(request);return send(response,200,agentNodeGuidance[2]==='poll'?store.guidance.poll(node,id,input):store.guidance.report(node,id,input));}
        if(method==='POST'&&agentResume){const id=identifier.parse(agentResume[1]),input=await body(request);switch(agentResume[2]){case 'plan':return send(response,200,store.resumes.plan(node,id,input));case 'snapshot':return send(response,200,store.resumes.snapshot(node,id,input));case 'arguments':return send(response,200,store.resumes.arguments(node,id,input));case 'reconcile':return send(response,200,store.resumes.reconcile(node,id,input));case 'admit':return send(response,200,store.resumes.admit(node,id,input));case 'final-snapshot':return send(response,200,store.resumes.finalSnapshot(node,id,input));}}
        const agentReviews=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/reviews(?:\/([^/]+))?$/),agentRuns=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/runs$/);
        if(method==='POST'&&agentRuns)return send(response,200,store.reviews.register(node,identifier.parse(agentRuns[1]),await body(request)));
        if(method==='POST'&&agentReviews)return send(response,200,agentReviews[2]?store.reviews.poll(node,identifier.parse(agentReviews[1]),identifier.parse(agentReviews[2]),await body(request)):store.reviews.publish(node,identifier.parse(agentReviews[1]),await body(request)));
        const modelStatus=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/model\/requests\/([^/]+)\/status$/);
        if(method==='POST'&&modelStatus)return send(response,200,store.models.status(node,identifier.parse(modelStatus[1]),identifier.parse(modelStatus[2]),await body(request)));
        const modelRoute=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/model\/route$/),modelRequest=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/model\/requests\/([^/]+)$/);
        if(method==='POST'&&(modelRoute||modelRequest)){
          requireCondition(agentModel,503,'agent_model_unconfigured','组织尚未配置现场委托模型');
          if(modelRoute)return send(response,200,{...store.models.bind(node,identifier.parse(modelRoute[1]),await body(request),agentModel.descriptor()),nativeClosureVersion:1});
          return await agentModel.stream(store,node,identifier.parse(modelRequest![1]),identifier.parse(modelRequest![2]),request,response);
        }
        const closure=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/closure\/snapshot$/);
        if(closure&&method==='POST')return send(response,200,store.closures.snapshot(node,identifier.parse(closure[1]),await body(request)));
        const agent=route.match(/^\/api\/v1\/node\/agents\/([^/]+)\/calls$/);
        if(agent&&method==='POST')return send(response,200,store.agents.create(node,identifier.parse(agent[1]),await body(request)));
        const nodeTunnel = route.match(/^\/api\/v1\/node\/tunnels\/([^/]+)\/(ready|relay)$/);
        if (method === 'POST' && nodeTunnel) {
          const tid = identifier.parse(nodeTunnel[1]), input = await body(request);
          return send(response, 200, nodeTunnel[2] === 'ready' ? store.starferry.nodeReady(node, tid, input) : store.starferry.nodeRelayExchange(node, tid, input));
        }
        if (method === 'POST' && route === '/api/v1/node/heartbeat') {
          return send(response, 200, store.nodeRuntime.recordHeartbeat(node, await body(request)));
        }
        if (method === 'POST' && route === '/api/v1/node/poll') {
          const input = nodeHelloSchema.parse(await body(request));
          store.hello(node, input.version, input.capabilities);
          store.observeStaleClaims();
          // Immediate control polling is decoupled from minute-level status heartbeats.
          return send(response, 200, { operation: store.claim(node), pollAfterMs: 1000, desiredConfig: store.nodeRuntime.desiredForNode(node) });
        }
        if (method === 'GET' && route === '/api/v1/node/pending') return send(response, 200, { revoked: !!node.revoked, operations: store.pending(node) });
        if (method === 'GET' && route.startsWith('/api/v1/node/control/')) return send(response, 200, { revoked: !!node.revoked, operation: store.control(node, identifier.parse(route.slice('/api/v1/node/control/'.length))) });
        if (method === 'POST' && route === '/api/v1/node/events') {
          const { raw, parsed } = await rawJsonBody(request);
          return send(response, 200, store.record(node, operationEventSchema.parse(parsed), extractRawJsonMember(raw, 'data')));
        }
        throw new ReachError(404, 'not_found', '接口不存在');
      }
      if (method === 'GET' && route === '/api/v1/nodes') return send(response, 200, { nodes: store.nodes(actor(request).id) });
      if (method === 'GET' && route === '/api/v1/overview') return send(response, 200, store.overview(actor(request).id));
      if (method === 'GET' && route === '/api/v1/device-events') return send(response, 200, store.deviceEvents.list(actor(request).id, Object.fromEntries(url.searchParams)));
      if (method === 'POST' && route === '/api/v1/device-events/read') { const user = actor(request, true); return send(response, 200, store.deviceEvents.markRead(user.id, await body(request))); }
      if (method === 'GET' && route === '/api/v1/stats') return send(response, 200, computeStats(store, actor(request).id, Object.fromEntries(url.searchParams)));
      if (method === 'GET' && route === '/api/v1/settings/models') { actor(request); return send(response, 200, { deskAvailable: !!options.deskAvailable || !!desk, deskRunning: !!desk, deskUnavailable: desk || options.deskAvailable ? null : options.deskUnavailable ?? null, providers: modelSettings.providers(), desk: modelSettings.view('desk', modelRuntime.desk), agent: modelSettings.view('agent', modelRuntime.agent) }); }
      if (method === 'POST' && route === '/api/v1/settings/providers') { const user = actor(request, true); return send(response, 201, modelSettings.createProvider(user.id, await body(request))); }
      const providerRoute = route.match(/^\/api\/v1\/settings\/providers\/([^/]+)(?:\/(models|models\/fetch))?$/);
      if (providerRoute) {
        const user = actor(request, method !== 'GET'), id = identifier.parse(providerRoute[1]);
        if (method === 'PUT' && !providerRoute[2]) return send(response, 200, modelSettings.updateProvider(user.id, id, await body(request)));
        if (method === 'DELETE' && !providerRoute[2]) return send(response, 200, modelSettings.deleteProvider(user.id, id));
        if (method === 'PUT' && providerRoute[2] === 'models') return send(response, 200, modelSettings.setModels(user.id, id, await body(request)));
        if (method === 'POST' && providerRoute[2] === 'models/fetch') { rate.take(`model-list:${user.id}`); return send(response, 200, await modelSettings.fetchModels(user.id, id)); }
      }
      const modelSetting = route.match(/^\/api\/v1\/settings\/models\/([^/]+)(?:\/(test|enable))?$/);
      if (modelSetting) {
        const purpose = purposeSchema.parse(modelSetting[1]);
        if (method === 'PUT' && !modelSetting[2]) { const user = actor(request, true); return send(response, 200, modelSettings.save(user.id, purpose, await body(request))); }
        if (method === 'POST' && modelSetting[2] === 'test') { const user = actor(request, true); rate.take(`model-test:${user.id}`); return send(response, 200, await modelSettings.test(user.id, purpose)); }
        if (method === 'POST' && modelSetting[2] === 'enable') { const user = actor(request, true); return send(response, 200, modelSettings.enable(user.id, purpose, await body(request), applyModel)); }
      }
      if (method === 'GET' && route === '/api/v1/releases') { actor(request); return send(response, 200, await readReleases(options.releaseManifest)); }
      const releaseFile = route.match(/^\/api\/v1\/releases\/files\/([^/]+)\/([^/]+)$/);
      if (method === 'GET' && releaseFile) { actor(request); return await serveReleaseFile(options.releaseManifest, options.releaseAssetDir, releaseFile[1], releaseFile[2], response); }
      const revoke = route.match(/^\/api\/v1\/nodes\/([^/]+)\/unpair$/);
      const manageRoute = route.match(/^\/api\/v1\/nodes\/([^/]+)\/manage$/);
      if (method === 'POST' && manageRoute) {
        const user = actor(request, true);
        const epoch = z.number().int().positive();
        const change = z.union([
          z.strictObject({ epoch, action: z.literal('rename'), alias: z.string().trim().max(48).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u) }),
          z.strictObject({ epoch, action: z.enum(['pin','unpin','disable','enable','remove','restore']) }),
        ]).parse(await body(request));
        return send(response, 200, store.manageNode(user.id, identifier.parse(manageRoute[1]), change));
      }
      if (method === 'POST' && revoke) { store.revoke(actor(request, true).id, identifier.parse(revoke[1])); return send(response, 200, { unpaired: true }); }
      const nodeRuntimeRoute = route.match(/^\/api\/v1\/nodes\/([^/]+)\/(runtime|config)$/);
      if (nodeRuntimeRoute) {
        const user = actor(request, method !== 'GET'), nodeId = identifier.parse(nodeRuntimeRoute[1]);
        if (method === 'GET' && nodeRuntimeRoute[2] === 'runtime') return send(response, 200, store.nodeRuntime.readRuntime(user.id, nodeId));
        if (method === 'POST' && nodeRuntimeRoute[2] === 'config') return send(response, 200, store.nodeRuntime.updateConfig(user.id, nodeId, await body(request)));
      }
      if (method === 'POST' && route === '/api/v1/tunnels') {
        const user = actor(request, true);
        return send(response, 201, store.starferry.createSession(user.id, await body(request)));
      }
      const tunnelRoute = route.match(/^\/api\/v1\/tunnels\/([^/]+)(?:\/(relay|path|close))?$/);
      if (tunnelRoute) {
        const user = actor(request, method !== 'GET'), tid = identifier.parse(tunnelRoute[1]);
        if (method === 'GET' && !tunnelRoute[2]) return send(response, 200, store.starferry.readForController(user.id, tid));
        if (method === 'POST' && tunnelRoute[2] === 'relay') return send(response, 200, store.starferry.controllerRelayExchange(user.id, tid, await body(request)));
        if (method === 'POST' && tunnelRoute[2] === 'path') {
          const parsedPath = z.strictObject({ selectedPath: z.enum(['udp_direct', 'cloud_relay']) }).parse(await body(request));
          return send(response, 200, store.starferry.recordSelectedPath(user.id, tid, parsedPath.selectedPath));
        }
        if (method === 'POST' && tunnelRoute[2] === 'close') return send(response, 200, store.starferry.closeSession(user.id, tid));
      }
      if (method === 'POST' && route === '/api/v1/operations') {
        const user = actor(request, true);
        const input = submitSchema.parse(await body(request));
        return send(response, 201, store.submit(user.id, input.requestId, input.nodeId, input.command));
      }
      if (method === 'GET' && route === '/api/v1/operations') {
        const user = actor(request);
        const query = operationsQuerySchema.parse(Object.fromEntries(url.searchParams));
        return send(response, 200, store.operationsPage(user.id, query));
      }
      if (route === '/api/v1/operations/cleanup') {
        if (method === 'GET') {
          const user = actor(request);
          const { scope } = cleanupSchema.parse({ scope: url.searchParams.get('scope') ?? 'failed_cancelled' });
          return send(response, 200, store.previewCleanupOperations(user.id, scope));
        }
        if (method === 'POST') {
          const user = actor(request, true);
          const { scope } = cleanupSchema.parse(await body(request));
          return send(response, 200, store.cleanupOperations(user.id, scope));
        }
      }
      const artifact = route.match(/^\/api\/v1\/operations\/([^/]+)\/artifacts(?:\/([^/]+))?$/);
      if (method === 'GET' && artifact) {
        const user = actor(request), op = identifier.parse(artifact[1]);
        if (!artifact[2]) return send(response, 200, store.artifacts(user.id, op));
        const offset = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(url.searchParams.get('offset') ?? 0);
        const length = z.coerce.number().int().min(1).max(65536).parse(url.searchParams.get('length') ?? 65536);
        return send(response, 200, store.artifact(user.id, op, identifier.parse(artifact[2]), offset, length));
      }
      const operation = route.match(/^\/api\/v1\/operations\/([^/]+)(?:\/(events|cancel|reconcile|reconciliations))?$/);
      if (operation) {
        const user = actor(request, method === 'POST' || method === 'DELETE');
        const id = identifier.parse(operation[1]);
        if (method === 'GET' && !operation[2]) return send(response, 200, store.operation(user.id, id));
        if (method === 'DELETE' && !operation[2]) return send(response, 200, store.deleteOperation(user.id, id));
        if (method === 'GET' && operation[2] === 'events') {
          const after = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(url.searchParams.get('after') ?? 0);
          const limit = z.coerce.number().int().min(1).max(200).parse(url.searchParams.get('limit') ?? 64);
          const events = store.events(user.id, id, after, limit);
          const nextAfter = events.length ? Number(events.at(-1)!.sequence) : after;
          return send(response, 200, { events, nextAfter, hasMore: store.events(user.id, id, nextAfter, 1).length > 0 });
        }
        if (method === 'POST' && operation[2] === 'cancel') return send(response, 200, store.cancel(user.id, id));
        if (method === 'GET' && operation[2] === 'reconciliations') return send(response, 200, { reconciliations: store.reconciliations(user.id, id) });
        if (method === 'POST' && operation[2] === 'reconcile') return send(response, 200, store.reconcile(user.id, id, reconciliationSchema.parse(await body(request))));
      }
      const children=route.match(/^\/api\/v1\/operations\/([^/]+)\/children$/);
      const task=route.match(/^\/api\/v1\/operations\/([^/]+)\/agent-task$/);
      if(task&&method==='GET')return send(response,200,store.executions.projection(actor(request).id,identifier.parse(task[1])));
      const models=route.match(/^\/api\/v1\/operations\/([^/]+)\/agent-models$/);
      if(models&&['GET','POST'].includes(method)){const user=actor(request,method==='POST'),id=identifier.parse(models[1]);if(method==='GET')return send(response,200,store.models.list(user.id,id));const input=await body(request);return send(response,200,agentModel?await agentModel.stop(user.id,id,input):store.models.recordStopped(user.id,id,input));}
      const reviews=route.match(/^\/api\/v1\/operations\/([^/]+)\/agent-reviews$/);
      if(reviews&&['GET','POST'].includes(method)){const user=actor(request,method==='POST'),id=identifier.parse(reviews[1]);return send(response,200,method==='GET'?store.reviews.list(user.id,id):store.reviews.decision(user.id,id,await body(request)));}
      const guidance=route.match(/^\/api\/v1\/operations\/([^/]+)\/agent-guidance$/);
      if(guidance&&['GET','POST'].includes(method)){const user=actor(request,method==='POST'),id=identifier.parse(guidance[1]);return send(response,200,method==='GET'?store.guidance.list(user.id,id):store.guidance.submit(user.id,id,await body(request)));}
      if(children&&method==='GET'){const user=actor(request),parent=store.operation(user.id,identifier.parse(children[1]));return send(response,200,{parentOperationId:parent.id,calls:store.agents.list(parent)});}
      throw new ReachError(404, 'not_found', '接口不存在');
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      if (error instanceof ReachError) return send(response, error.status, { error: { code: error.code, message: error.message } });
      if (error instanceof z.ZodError) return send(response, 400, { error: { code: 'invalid_request', message: '请求字段不符合 Reach 协议', fields: error.issues.map(issue => ({ path: issue.path, code: issue.code })) } });
      // Never expose request bodies, credentials, SQL statements, or stack traces.
      console.error(JSON.stringify({ event: 'request_failed', type: error instanceof Error ? error.name : 'UnknownError' }));
      send(response, 500, { error: { code: 'internal_error', message: '服务处理失败，原操作记录保留' } });
    }finally{active.delete(done);finished();}
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const listen=server.listen;
  server.listen=function(...args:unknown[]){
    requireCondition(!stopping,503,'service_stopping','已关闭的服务实例不能重新监听');
    store.owner.assertCurrent();
    if(server.listening||listenPending)return Reflect.apply(listen,server,args);
    listenPending=true;let bound!:()=>void;listenDone=new Promise<void>(resolve=>bound=resolve);
    const settled=()=>{listenPending=false;server.off('listening',settled);server.off('error',settled);bound();};
    server.once('listening',settled);server.once('error',settled);
    try{return Reflect.apply(listen,server,args);}catch(error){settled();throw error;}
  }as typeof server.listen;
  store.bindHttpOwner(server,()=>!server.listening&&!listenPending&&active.size===0&&extensionsClosed);
  const shutdown=()=>{
    if(shutdownPromise)return shutdownPromise;stopping=true;if(pruneTimer)clearInterval(pruneTimer);let complete!:()=>void,failed!:(error:unknown)=>void;
    shutdownPromise=new Promise<void>((resolve,reject)=>{complete=resolve;failed=reject;});
    void(async()=>{const startClose=(close:()=>Promise<void>|undefined)=>{try{return close();}catch(error){return Promise.reject(error);}};
      const modelClosed=startClose(()=>agentModel?.close()),deskClosed=startClose(()=>desk?.close());
      const httpClosed=(async()=>{if(listenPending)await listenDone;await new Promise<void>((resolve,reject)=>{if(!server.listening)return resolve();server.close(error=>error?reject(error):resolve());server.closeAllConnections();});})();
      await Promise.all([httpClosed,modelClosed,deskClosed]);extensionsClosed=true;while(active.size)await Promise.allSettled([...active]);options.rayLogin?.close();store.close();
    })().then(complete,failed);return shutdownPromise;
  };
  return Object.assign(server,{shutdown});
}
