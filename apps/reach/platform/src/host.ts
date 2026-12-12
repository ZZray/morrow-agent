// Copyright (c) Ray Zhang. Product Host over the shared JSONL/Harness/Core process.
import { readFileSync, writeFileSync, mkdirSync, openSync, fsyncSync, closeSync, existsSync } from 'node:fs';
import { resolve, join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { DeskContext, DeskExtension } from '../../src/service/desk-extension.ts';
import type { DeskDevices } from '../../src/service/desk-devices.ts';
import { deviceTargetSchema } from '../../src/contracts/device-target.ts';
import { requireCondition, ReachError } from '../../src/service/errors.ts';
import { DeskStore, digest } from './store.ts';
import type { Turn } from './store.ts';
import { AnswerEvents, foldSteps } from './events.ts';
import { SkillStore, skillPrompt, generateSkillDraft } from './skills.ts';
import { chooseEnvironment, sharedEnvironment } from './environment.ts';
import { MemoryLibrary, MemoryToolsHost, isMemoryTool, memoryTools } from './memory.ts';
import { AttachmentStore, AttachmentToolsHost, attachmentPrompt, attachmentTools, isAttachmentTool } from './attachments.ts';
import type { Attachment } from './attachments.ts';
import { requestSuggestion } from './suggestion.ts';
import type { Skill } from './skills.ts';
import { pinRuntime, baseline, prepareSettlement, executeSettlement, recoverCloseOperation, saveProof, toolsForRuntime, hashBytes, isImageRuntime, queryProvenance } from './settlement.ts';
import {DeviceToolsHost,checkDeviceOperation,isDeviceSubmission} from './device-tools.ts';
import {verifyNativeImages} from './device-images.ts';
import {checkSessionCapacity} from './session-capacity.ts';
import {imageViews,readImage} from './image-preview.ts';

interface LiteHandle { wait():Promise<any>;cancel():void;forceKill():void;guide(messageId:string,text:string):boolean }
interface Active { turn:Turn; valid:()=>boolean; devices?:DeskDevices;handle?:LiteHandle; maxRuns:number; memoryEnabled:boolean; pendingGuidance:{messageId:string;text:string}[]; promise:Promise<void>; owners:number }
// capabilities：设置页为该模型声明的能力（上下文、单次输出上限、图片）。本机回环端点（如服务器上的 OMP 网关）按它声明，供应商目录缺的信息由这份配置补上。
export interface DeskCapabilities { contextWindow:number; maxTokens:number; imageInput:boolean }
export interface DeskConfig { stateDirectory:string; binary:string; endpoint:string; model:string; modelToken:string; capabilities?:DeskCapabilities; developmentLoopback?:boolean; developmentImageInput?:boolean; developmentContextWindow?:number; maxSeconds?:number; maxCalls?:number; maxOutput?:number }
const id=z.string().uuid();
const createSchema=z.strictObject({id,title:z.string().min(1).max(120).default('新对话'),workspaceId:id.optional()});
const updateConversationSchema=z.strictObject({title:z.string().trim().min(1).max(120).optional(),pinned:z.boolean().optional(),workspaceId:id.nullable().optional()}).refine(value=>value.title!==undefined||value.pinned!==undefined||value.workspaceId!==undefined,'至少提供一项更新字段');
const workspaceCreateSchema=z.strictObject({id:id.optional(),name:z.string().trim().min(1).max(80),nodeId:z.string().trim().min(1).max(128).nullable().optional(),cwd:z.string().max(1024).optional()});
const workspaceUpdateSchema=z.strictObject({name:z.string().trim().min(1).max(80).optional(),nodeId:z.string().trim().min(1).max(128).nullable().optional(),cwd:z.string().max(1024).optional()}).refine(value=>value.name!==undefined||value.nodeId!==undefined||value.cwd!==undefined,'至少提供一项更新字段');
const messageSchema=z.strictObject({id,content:z.string().trim().min(1).max(32000),target:deviceTargetSchema.optional(),maxRuns:z.number().int().min(1).max(4).optional(),skills:z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(8).optional(),attachments:z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(6).optional(),options:z.strictObject({memory:z.boolean().optional()}).optional()});
const attachmentSchema=z.strictObject({name:z.string().min(1).max(256),mime:z.string().max(128),data:z.string().min(1).max(1500000)});
const noteSchema=z.strictObject({title:z.string().max(256),content:z.string().max(65536)});
const skillSchema=z.strictObject({name:z.string().max(256),description:z.string().max(4096).default(''),content:z.string().max(131072)});
const skillGenerateSchema=z.strictObject({prompt:z.string().trim().min(1).max(8192)});
const continueSchema=z.strictObject({id,expectedReleasedSha256:z.string().regex(/^[a-f0-9]{64}$/),feedback:z.string().trim().min(1).max(32000)});
const guidanceSchema=z.strictObject({messageId:z.string().trim().min(1).max(256),text:z.string().trim().min(1).max(16000)});
const live=(turn:Turn)=>['starting','running','cancelling'].includes(turn.status);
const publicTurn=(turn:Turn)=>({id:turn.id,conversationId:turn.conversation_id,content:turn.content,status:turn.status,output:turn.output,reason:turn.reason,cancelRequested:!!turn.cancel_requested,taskId:turn.task_id,runId:turn.run_id,taskAccepted:false,createdAt:turn.created_at});
const send=(response:DeskContext['response'],status:number,value:unknown)=>{response.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});response.end(JSON.stringify(value));};
function save(path:string,value:unknown){const fd=openSync(path,'wx');try{writeFileSync(fd,JSON.stringify(value)+'\n');fsyncSync(fd);}finally{closeSync(fd);}}

export class DeskHost implements DeskExtension {
  readonly store:DeskStore;
  readonly skills:SkillStore;
  readonly attachments:AttachmentStore;
  readonly config:Required<Omit<DeskConfig,'capabilities'>>&{capabilities?:DeskCapabilities};
  route:object;
  routeHash:string;
  private active=new Map<string,Active>();
  private streams=new Map<DeskContext['response'],()=>void>();
  private stopping=false;
  private closing?:Promise<void>;
  private recovering:Promise<void>;
  private deviceFactory?: (userId:string)=>DeskDevices;
  constructor(config:DeskConfig){
    requireCondition(isAbsolute(config.stateDirectory)&&isAbsolute(config.binary),500,'desk_config_invalid','Reach Desk 模型与状态配置不完整');
    DeskHost.checkModel(config);
    this.config={developmentLoopback:false,developmentImageInput:false,developmentContextWindow:32768,maxSeconds:120,maxCalls:4,maxOutput:4096,...config,stateDirectory:resolve(config.stateDirectory)};
    requireCondition(Number.isInteger(this.config.maxSeconds)&&this.config.maxSeconds>=1&&this.config.maxSeconds<=600&&Number.isInteger(this.config.maxCalls)&&this.config.maxCalls>=1&&this.config.maxCalls<=32&&Number.isInteger(this.config.maxOutput)&&this.config.maxOutput>=1&&this.config.maxOutput<=8192,500,'desk_budget_invalid','Reach Desk 运行预算无效');
    requireCondition(!this.config.developmentImageInput||config.developmentLoopback,500,'desk_image_relay_invalid','本地图片声明仅适用于显式 loopback Relay');
    requireCondition((config.developmentContextWindow===undefined||config.developmentLoopback===true)&&Number.isSafeInteger(this.config.developmentContextWindow)&&this.config.developmentContextWindow>=32768&&this.config.developmentContextWindow<=131072,500,'desk_context_relay_invalid','本地上下文声明需要显式 loopback Relay，范围为 32768–131072');
    this.route=this.routeFor(config.endpoint,config.model,config.capabilities);
    this.routeHash=digest(this.route);this.store=new DeskStore(join(this.config.stateDirectory,'desk.sqlite'));this.skills=new SkillStore(this.config.stateDirectory);this.attachments=new AttachmentStore(this.config.stateDirectory);
    this.recovering=this.recoverSettlements();
  }
  private static checkModel(config:{endpoint:string;model:string;modelToken:string;developmentLoopback?:boolean}){
    requireCondition(!!config.modelToken&&!!config.model,500,'desk_config_invalid','Reach Desk 模型与状态配置不完整');
    const endpoint=new URL(config.endpoint);
    requireCondition(!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash&&endpoint.pathname.replace(/\/$/,'')==='/v1',500,'desk_endpoint_invalid','Reach Desk 模型地址不符合配置合同');
    const local=['127.0.0.1','[::1]'].includes(endpoint.hostname);
    // 允许本机回环 HTTP（开发 Relay 或服务器上的 OMP 网关），不排斥外部 HTTPS 端点。
    requireCondition(!config.developmentLoopback||endpoint.protocol==='https:'||(endpoint.protocol==='http:'&&local&&!!endpoint.port),500,'desk_relay_invalid','本地端点必须为显式的 loopback HTTP 地址');
    requireCondition(endpoint.protocol==='https:'||(config.developmentLoopback&&endpoint.protocol==='http:'&&local&&!!endpoint.port),500,'desk_https_required','模型服务必须使用 HTTPS 或显式的本地 Relay');
  }
  private static checkCapabilities(caps:DeskCapabilities|undefined){
    if(!caps)return;
    requireCondition(Number.isSafeInteger(caps.contextWindow)&&caps.contextWindow>=1024&&caps.contextWindow<=10_000_000&&Number.isSafeInteger(caps.maxTokens)&&caps.maxTokens>=1&&caps.maxTokens<=caps.contextWindow,500,'desk_capabilities_invalid','模型能力声明无效：上下文 1024–10000000，单次输出不超过上下文');
  }
  private routeFor(endpoint:string,model:string,caps?:DeskCapabilities):object{
    DeskHost.checkCapabilities(caps);
    const local=['127.0.0.1','[::1]'].includes(new URL(endpoint).hostname);
    if(caps&&this.config.developmentLoopback&&local)return {endpoint,model,modelResolution:{kind:'host_declared_loopback',capabilities:{context_window:caps.contextWindow,max_tokens:caps.maxTokens,input:caps.imageInput?['text','image']:['text']}}};
    return {endpoint,model,modelResolution:this.config.developmentLoopback&&local?{kind:'host_declared_loopback',capabilities:{context_window:this.config.developmentContextWindow,max_tokens:8192,input:this.config.developmentImageInput?['text','image']:['text']}}:{kind:'catalog'}};
  }
  // 网页启用新配置后立即替换：新对话用新路由；按旧路由建立的对话按既有合同提示新建对话，已开始的回合沿用开始时的路由和令牌。
  reconfigure(model:{endpoint:string;model:string;token:string;capabilities?:DeskCapabilities}){
    requireCondition(!this.stopping,503,'desk_stopping','Reach Desk 正在停止');
    DeskHost.checkModel({endpoint:model.endpoint,model:model.model,modelToken:model.token,developmentLoopback:this.config.developmentLoopback});
    const route=this.routeFor(model.endpoint,model.model,model.capabilities);
    Object.assign(this.config,{endpoint:model.endpoint,model:model.model,modelToken:model.token});
    this.route=route;this.routeHash=digest(route);
  }
  private cancel(turn:Turn,reason:string){this.store.cancel(turn.user_id,turn.id,reason);this.active.get(turn.id)?.handle?.cancel();}
  bindDevices(factory:(userId:string)=>DeskDevices){requireCondition(!this.deviceFactory,500,'desk_devices_already_bound','设备账本已绑定');this.deviceFactory=factory;this.recovering=this.recovering.then(()=>this.recoverDeviceEffects());}
  private present(turn:Turn,access?:DeskDevices){const calls=this.store.deviceCalls(turn);return {...publicTurn(turn),steps:foldSteps(this.store.stepEvents(turn.id)),guidance:this.store.guidance(turn.user_id,turn.id).map(g=>({messageId:g.message_id,text:g.text,status:g.status})),skills:this.store.turnSkills<Skill>(turn.id).map(({id,name})=>({id,name})),attachments:this.store.turnAttachments<Attachment>(turn.id).map(({id,name,mime,size,kind})=>({id,name,mime,size,kind})),target:turn.target_json?JSON.parse(turn.target_json):null,images:imageViews(calls),deviceCalls:calls.map(call=>{let operation:any=null;if(call.operation_id&&access)try{const op=access.operation(JSON.parse(turn.target_json!),call.operation_id);operation={operationId:op.id,nodeId:op.node_id,epoch:op.epoch,execution:op.execution,delivery:op.delivery,cancelRequested:!!op.cancel_requested};}catch{}return {callId:call.call_id,tool:call.tool,operationId:call.operation_id,status:call.status,operation};})};}
  revoke(sessionId:string){for(const active of this.active.values())if(active.turn.session_hash===sessionId)this.cancel(active.turn,'session_revoked');}
  async handle(c:DeskContext){
    await this.recovering;
    requireCondition(!this.stopping,503,'desk_stopping','Reach Desk 正在停止');
    const method=c.request.method,route=c.url.pathname;
    const image=route.match(/^\/api\/v1\/desk\/messages\/([^/]+)\/images\/([0-9a-f]{64})$/);
    if(image&&method==='GET'){const turn=this.store.turn(c.userId,id.parse(image[1]));requireCondition(c.devices,503,'desk_devices_unavailable','原设备账本暂不可读');const original=readImage(this.store,turn,c.devices,join(this.config.stateDirectory,'tasks',turn.task_id),image[2]);requireCondition(c.sessionValid(),401,'authentication_required','登录已过期');c.response.writeHead(200,{'content-type':'image/png','content-length':original.bytes.length,'cache-control':'no-store','x-content-type-options':'nosniff','content-disposition':'inline; filename="reach-'+original.view.artifactId+'.png"'});c.response.end(original.bytes);return;}
    if(route==='/api/v1/desk/devices'&&method==='GET'){requireCondition(c.devices,503,'desk_devices_unavailable','设备账本尚未连接');return send(c.response,200,{nodes:c.devices.list()});}
    // 记忆与知识库：用户共享 Morrow 环境的 library/。读随时可读；写笔记只在该用户没有进行中的回答时进行。
    if(route==='/api/v1/desk/memory'&&method==='GET')return send(c.response,200,new MemoryLibrary(this.sharedEnvironment(c.userId)).overview());
    if(route==='/api/v1/desk/memory/file'&&method==='GET')return send(c.response,200,{path:c.url.searchParams.get('path')??'',content:new MemoryLibrary(this.sharedEnvironment(c.userId)).read(c.url.searchParams.get('path')??'')});
    if(route==='/api/v1/desk/memory/notes'&&method==='POST'){
      const input=noteSchema.parse(await c.body());requireCondition(!this.store.userBusy(c.userId),409,'memory_busy','有回答正在进行，Agent 可能在写知识库，等它结束后再保存笔记');
      return send(c.response,201,{note:new MemoryLibrary(this.sharedEnvironment(c.userId)).saveNote(null,input.title,input.content)});
    }
    const noteRoute=route.match(/^\/api\/v1\/desk\/memory\/notes\/([0-9a-f]{16})$/);
    if(noteRoute){
      const library=new MemoryLibrary(this.sharedEnvironment(c.userId));
      if(method==='GET')return send(c.response,200,{note:library.note(noteRoute[1])});
      requireCondition(!this.store.userBusy(c.userId),409,'memory_busy','有回答正在进行，Agent 可能在写知识库，等它结束后再修改笔记');
      if(method==='PUT'){const input=noteSchema.parse(await c.body());return send(c.response,200,{note:library.saveNote(noteRoute[1],input.title,input.content)});}
      if(method==='DELETE'){library.removeNote(noteRoute[1]);return send(c.response,200,{ok:true});}
    }
    // 附件：上传（JSON + base64，≤ 1 MB）与按 ID 读取原文件（图片内联显示，其他类型下载）。
    if(route==='/api/v1/desk/attachments'&&method==='POST'){const input=attachmentSchema.parse(await c.body());const item=this.attachments.save(c.userId,input.name,input.mime,input.data);const {text:_text,...meta}=item;return send(c.response,201,{attachment:meta});}
    const attachmentRoute=route.match(/^\/api\/v1\/desk\/attachments\/([0-9a-f]{32})$/);
    if(attachmentRoute&&method==='GET'){
      const {meta,data}=this.attachments.bytes(c.userId,attachmentRoute[1]);
      const inline=meta.kind==='image';
      c.response.writeHead(200,{'content-type':inline?meta.mime:'application/octet-stream','content-length':data.length,'x-content-type-options':'nosniff','cache-control':'private, max-age=3600','content-disposition':`${inline?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(meta.name)}`,'content-security-policy':"default-src 'none'"});
      c.response.end(data);return;
    }
    // 技能库：列、读、建、改、删、AI 生成草稿。写请求由外层统一做 CSRF 校验。
    if(route==='/api/v1/desk/skills/generate'&&method==='POST'){
      const input=skillGenerateSchema.parse(await c.body());
      const draft=await generateSkillDraft(this.config.endpoint,this.config.model,this.config.modelToken,input.prompt,AbortSignal.timeout(60000));
      return send(c.response,200,{draft});
    }
    if(route==='/api/v1/desk/skills'){
      if(method==='GET')return send(c.response,200,{skills:this.skills.list(c.userId)});
      if(method==='POST')return send(c.response,201,{skill:this.skills.create(c.userId,skillSchema.parse(await c.body()))});
    }
    const skillRoute=route.match(/^\/api\/v1\/desk\/skills\/([0-9a-f]{32})$/);
    if(skillRoute){
      if(method==='GET')return send(c.response,200,{skill:this.skills.get(c.userId,skillRoute[1])});
      if(method==='PUT')return send(c.response,200,{skill:this.skills.update(c.userId,skillRoute[1],skillSchema.parse(await c.body()))});
      if(method==='DELETE'){this.skills.remove(c.userId,skillRoute[1]);return send(c.response,200,{ok:true});}
    }
    if(route==='/api/v1/desk/workspaces'){
      if(method==='GET')return send(c.response,200,{workspaces:this.store.workspaces(c.userId)});
      if(method==='POST'){const input=workspaceCreateSchema.parse(await c.body());return send(c.response,201,{workspace:this.store.createWorkspace(c.userId,input.id??randomUUID(),input.name,input.nodeId??null,input.cwd??'')});}
    }
    const workspaceRoute=route.match(/^\/api\/v1\/desk\/workspaces\/([^/]+)$/);
    if(workspaceRoute){
      const wsId=id.parse(workspaceRoute[1]);
      if(method==='PATCH'){const input=workspaceUpdateSchema.parse(await c.body());return send(c.response,200,{workspace:this.store.updateWorkspace(c.userId,wsId,input)});}
      if(method==='DELETE'){this.store.deleteWorkspace(c.userId,wsId);return send(c.response,200,{ok:true});}
    }
    if(route==='/api/v1/desk/conversations'){
      if(method==='GET')return send(c.response,200,{conversations:this.store.conversations(c.userId)});
      if(method==='POST'){const input=createSchema.parse(await c.body());const created=this.store.create(c.userId,input.id,input.title,this.routeHash,input.workspaceId);return send(c.response,201,{...created,workspace_id:input.workspaceId??null,pinned:0,pinned_at:null});}
    }
    const conversation=route.match(/^\/api\/v1\/desk\/conversations\/([^/]+)(?:\/(messages|provenance|suggestion))?$/);
    if(conversation){
      const conversationId=id.parse(conversation[1]);
      if(method==='GET'&&!conversation[2])return send(c.response,200,{conversation:this.store.conversation(c.userId,conversationId),messages:this.store.turns(c.userId,conversationId).map(turn=>this.present(turn,c.devices))});
      if(method==='PATCH'&&!conversation[2]){const input=updateConversationSchema.parse(await c.body());return send(c.response,200,{conversation:this.store.updateConversationMeta(c.userId,conversationId,input)});}
      if(method==='DELETE'&&!conversation[2]){this.store.hide(c.userId,conversationId);return send(c.response,200,{ok:true});}
      // 续写建议：只读最近几轮，用当前对话模型；进行中或失败都返回空建议，不报错。
      if(method==='POST'&&conversation[2]==='suggestion'){
        const turns=this.store.turns(c.userId,conversationId);
        if(!turns.length||turns.some(turn=>['submitting','starting','running','cancelling'].includes(turn.status)))return send(c.response,200,{suggestion:null});
        const suggestion=await requestSuggestion(this.config.endpoint,this.config.model,this.config.modelToken,turns.map(turn=>({content:turn.content,output:turn.output??''})),AbortSignal.timeout(12000));
        return send(c.response,200,{suggestion,basis:turns.at(-1)!.id});
      }
      if(method==='GET'&&conversation[2]==='provenance'){
        this.store.conversation(c.userId,conversationId);
        const turns=this.store.turns(c.userId,conversationId);
        const scopes=turns.flatMap(turn=>{
          const evidenceDir=join(this.config.stateDirectory,'tasks',turn.task_id,'evidence');
          if(!existsSync(evidenceDir))return [];
          const meta=this.store.taskMeta(turn.id);
          return [{task_id:meta?.native_task_id??turn.task_id,session_id:conversationId,evidence_dir:evidenceDir}];
        });
        if(scopes.length===0)return send(c.response,200,{conversationId,taskAccepted:false,entries:[],scopeErrors:[]});
        const image=pinRuntime(this.config.binary,this.config.stateDirectory);
        const statusParam=c.url.searchParams.get('status')??undefined;
        const rawArtifactId=c.url.searchParams.get('artifactId')??undefined;
        const artifactId=rawArtifactId===undefined?undefined:z.string().trim().min(1).max(256).parse(rawArtifactId);
        const runId=c.url.searchParams.get('runId')??undefined;
        const query:Record<string,unknown>={...(statusParam?{status:z.enum(['candidate','verified','revoked','unknown']).parse(statusParam)}:{}),...(artifactId?{artifact_id:artifactId}:{}),...(runId?{run_id:id.parse(runId)}:{})};
        const report=await queryProvenance({binary:image.path,scopes,query});
        return send(c.response,200,{conversationId,taskAccepted:false,entries:report.entries,scopeErrors:report.scope_errors});
      }
      if(method==='POST'&&conversation[2]==='messages'){
        const input=messageSchema.parse(await c.body());requireCondition(c.sessionValid(),401,'authentication_required','登录已过期');
        if(c.request.aborted||c.response.destroyed)return;
        const previous=this.store.db.prepare('SELECT * FROM turns WHERE user_id=? AND id=?').get(c.userId,input.id) as unknown as Turn|undefined;
        if(!previous){this.store.conversation(c.userId,conversationId);checkSessionCapacity(join(this.config.stateDirectory,'sessions',conversationId),isImageRuntime(hashBytes(readFileSync(this.config.binary))));}
        let target=null;
        if(input.target){requireCondition(c.devices,503,'desk_devices_unavailable','设备账本尚未连接');target=previous?{...input.target,...(previous.target_json?JSON.parse(previous.target_json):{name:'',platform:''}),...input.target}:c.devices.target(input.target);}
        const requestedMaxRuns=input.maxRuns??1;
        // 所选技能先整体校验（存在、条数、大小），失败时不接收这条消息。
        const selectedSkills=previous||!input.skills?.length?[]:this.skills.resolve(c.userId,input.skills);
        const selectedAttachments=previous||!input.attachments?.length?[]:this.attachments.resolve(c.userId,input.attachments);
        const memoryEnabled=input.options?.memory!==false;
        const admitted=this.store.admit(c.userId,conversationId,input.id,input.content,c.sessionId,this.routeHash,target,requestedMaxRuns);
        if(admitted.fresh){this.store.saveTurnSkills(admitted.turn.id,selectedSkills);this.store.saveTurnAttachments(admitted.turn.id,selectedAttachments);}
        if(admitted.fresh){
          const active:Active={turn:admitted.turn,valid:c.sessionValid,devices:c.devices,maxRuns:requestedMaxRuns,memoryEnabled,pendingGuidance:[],owners:0,promise:Promise.resolve()};this.active.set(admitted.turn.id,active);
          // Attach the response before asynchronous sidecar admission begins.
          this.stream(c,admitted.turn,0);
          active.promise=this.run(active).finally(()=>this.active.delete(admitted.turn.id));
        }else this.stream(c,admitted.turn,0);
        return;
      }
    }
    const message=route.match(/^\/api\/v1\/desk\/messages\/([^/]+)(?:\/(events|cancel|guidance|continue))?$/);
    if(message){const turn=this.store.turn(c.userId,id.parse(message[1]));
      if(method==='GET'&&!message[2])return send(c.response,200,this.present(turn,c.devices));
      if(method==='GET'&&message[2]==='events'){const after=z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(c.url.searchParams.get('after')??0);return this.stream(c,turn,after);}
      if(method==='POST'&&message[2]==='cancel'){this.cancel(turn,'user_requested');return send(c.response,202,this.present(this.store.turn(c.userId,turn.id),c.devices));}
      if(method==='GET'&&message[2]==='guidance'){return send(c.response,200,{turnId:turn.id,taskAccepted:false,guidance:this.store.guidance(c.userId,turn.id)});}
      if(method==='POST'&&message[2]==='guidance'){
        const input=guidanceSchema.parse(await c.body());requireCondition(c.sessionValid(),401,'authentication_required','登录已过期');
        const added=this.store.addGuidance(c.userId,turn.id,input.messageId,input.text);
        if(!added.duplicate){
          const active=this.active.get(turn.id);
          if(active?.handle){
            const taskRoot=join(this.config.stateDirectory,'tasks',turn.task_id),subPath=join(taskRoot,'guidance-submitted.json');
            const prevSub:Record<string,string>=existsSync(subPath)?JSON.parse(readFileSync(subPath,'utf8')):{};
            prevSub[input.messageId]=input.text;writeFileSync(subPath,JSON.stringify(prevSub)+'\n');
            try{active.handle.guide(input.messageId,input.text);}catch{this.store.ackGuidance(turn.id,input.messageId,'unapplied',{reason:'task_not_running'});}
          }else if(active)active.pendingGuidance.push({messageId:input.messageId,text:input.text});
        }
        return send(c.response,added.duplicate?200:202,{turnId:turn.id,duplicate:added.duplicate,taskAccepted:false,guidance:this.store.guidance(c.userId,turn.id).find(g=>g.message_id===input.messageId)});
      }
      if(method==='POST'&&message[2]==='continue'){
        const input=continueSchema.parse(await c.body());requireCondition(c.sessionValid(),401,'authentication_required','登录已过期');
        if(c.request.aborted||c.response.destroyed)return;
        checkSessionCapacity(join(this.config.stateDirectory,'sessions',turn.conversation_id),isImageRuntime(hashBytes(readFileSync(this.config.binary))));
        const prevEvidence=join(this.config.stateDirectory,'tasks',turn.task_id,'evidence'),releasedPath=join(prevEvidence,'released.json');
        requireCondition(existsSync(releasedPath),409,'desk_continue_released_missing','原释放记录不存在');
        const releasedBytes=readFileSync(releasedPath);
        requireCondition(hashBytes(releasedBytes)===input.expectedReleasedSha256,409,'desk_continue_released_mismatch','原释放记录摘要不匹配，拒绝续作');
        const priorOutcome=JSON.parse(releasedBytes.toString('utf8'));
        requireCondition(priorOutcome?.last_candidate?.basis,409,'desk_continue_basis_missing','原释放候选缺少审查依据');
        const memoryEnabled=this.continuationMemoryEnabled(turn);
        const admitted=this.store.admitContinuation(c.userId,input.id,turn.id,input.expectedReleasedSha256,input.feedback,prevEvidence,c.sessionId,this.routeHash);
        if(admitted.fresh){
          const cont=this.store.continuation(admitted.turn.id)!;
          const active:Active={turn:admitted.turn,valid:c.sessionValid,devices:c.devices,maxRuns:cont.max_runs,memoryEnabled,pendingGuidance:[],owners:0,promise:Promise.resolve()};this.active.set(admitted.turn.id,active);
          this.stream(c,admitted.turn,0);
          active.promise=this.run(active).finally(()=>this.active.delete(admitted.turn.id));
        }else this.stream(c,admitted.turn,0);
        return;
      }
    }
    throw new ReachError(404,'not_found','接口不存在');
  }
  private stream(c:DeskContext,turn:Turn,after:number){
    const {response}=c;let cursor=after,ended=false,timer:ReturnType<typeof setInterval>|undefined;
    const active=this.active.get(turn.id),owner=active?.turn.session_hash===c.sessionId;
    if(response.destroyed||response.writableEnded){if(active&&owner&&active.owners===0)this.cancel(turn,'browser_disconnected');return;}
    if(active&&owner)active.owners++;
    const finish=()=>{if(ended)return;ended=true;clearInterval(timer);this.streams.delete(response);if(active&&owner&&--active.owners===0&&live(this.store.turn(turn.user_id,turn.id)))this.cancel(turn,'browser_disconnected');};
    this.streams.set(response,finish);
    response.once('close',finish);
    response.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store','x-accel-buffering':'no','x-content-type-options':'nosniff'});response.flushHeaders();
    const tick=()=>{
      try{
        if(!c.sessionValid()){if(owner)this.cancel(turn,'session_expired');response.end();return;}
        if(response.writableLength>262144){response.destroy();return;}
        const records=this.store.events(c.userId,turn.id,cursor);
        for(const row of records){response.write(`id: ${row.seq}\nevent: ${row.kind}\ndata: ${row.data_json}\n\n`);cursor=row.seq;}
        if(records.length<100&&!live(this.store.turn(c.userId,turn.id)))response.end();
      }catch{response.destroy();}
    };
    timer=setInterval(tick,75);if(response.destroyed)finish();else tick();
  }
  private async run(active:Active){
    const {turn}=active,conversation=join(this.config.stateDirectory,'sessions',turn.conversation_id),root=join(this.config.stateDirectory,'tasks',turn.task_id),evidence=join(root,'evidence');
    let timer:ReturnType<typeof setInterval>|undefined,observer:AnswerEvents|undefined,streamFailed=false;
    try{
      mkdirSync(conversation,{recursive:true});mkdirSync(root,{recursive:true});mkdirSync(join(conversation,'workspace'),{recursive:true});
      const route=this.route as {endpoint:string;model:string;modelResolution:unknown},modelToken=this.config.modelToken;
      const target=turn.target_json?JSON.parse(turn.target_json):null;
      const image=pinRuntime(this.config.binary,this.config.stateDirectory);save(join(root,'runtime.json'),image);
      const continuation=this.store.continuation(turn.id);
      const nativeTaskId=continuation?continuation.native_task_id:turn.task_id;
      const deadlineUnixMs=continuation?continuation.deadline_unix_ms:Date.now()+this.config.maxSeconds*1000;
      const maxRuns=continuation?continuation.max_runs:active.maxRuns;
      if(!continuation)this.store.recordTaskMeta(turn.id,nativeTaskId,1,maxRuns,deadlineUnixMs);
      let continueReviewed:Record<string,unknown>|undefined;
      if(continuation){
        const releasedPath=join(continuation.previous_evidence_dir,'released.json');
        requireCondition(existsSync(releasedPath),409,'desk_continue_released_missing','原释放记录不存在');
        const priorOutcome=JSON.parse(readFileSync(releasedPath,'utf8'));
        requireCondition(priorOutcome?.last_candidate?.basis,409,'desk_continue_basis_missing','原释放候选缺少审查依据');
        const reviewPath=join(root,'continuation-review.json');
        const review={basis:priorOutcome.last_candidate.basis,committed:true,settlement:'Settled',verdict:{NeedsChanges:{feedback:continuation.feedback}},evidence:[reviewPath]};
        save(reviewPath,{sourceTurnId:continuation.source_turn_id,expectedReleasedSha256:continuation.expected_released_sha256,review,taskAccepted:false});
        continueReviewed={previous_evidence_dir:continuation.previous_evidence_dir,expected_released_sha256:continuation.expected_released_sha256,review};
      }
      const remainingSeconds=Math.max(1,Math.min(this.config.maxSeconds,Math.floor((deadlineUnixMs-Date.now())/1000)));
      const envDir=this.environmentFor(turn.user_id,conversation);
      const turnAttachments=this.store.turnAttachments<Attachment>(turn.id);
      const hasPngAttachment=turnAttachments.some(item=>item.kind==='image'&&item.mime==='image/png');
      const tools=[...(active.memoryEnabled?memoryTools:[]),...(hasPngAttachment?attachmentTools:[]),...(target?toolsForRuntime(target,image.sha256):[])];
      const start={kind:'start_task',version:1,artifact_review:true,guidance:true,...(continueReviewed?{continue_reviewed:continueReviewed}:{}),task:{task_id:nativeTaskId,criteria_revision:'reach-desk-text-v1',authorization_revision:digest({user:turn.user_id,conversation:turn.conversation_id,target}),kind:'Reasoning',evidence_dir:evidence,max_runs:maxRuns,max_calls:this.config.maxCalls,deadline_unix_ms:deadlineUnixMs},run:{run_id:turn.run_id,objective:turn.content+attachmentPrompt(turnAttachments)+skillPrompt(this.store.turnSkills<Skill>(turn.id)),cwd:join(conversation,'workspace'),session_path:join(conversation,'session.json'),environment_state:envDir,device_fp:'reach-desk-cloud',session_key:turn.conversation_id,mode:'execute',endpoint:route.endpoint,model:route.model,max_calls:this.config.maxCalls,max_seconds:remainingSeconds,max_output:this.config.maxOutput,host_output_ceiling:this.config.maxOutput,model_resolution:route.modelResolution,tools},cancel_grace_ms:1000,emit_events:true};
      save(join(root,'request.json'),start);
      const base=await baseline(image,start,root);
      const devices=target?new DeviceToolsHost(this.store,turn,active.devices!,root,active.valid,start.task.deadline_unix_ms):undefined;
      // 只绑定原问题。续作沿用同一范围，附件、技能和模型改写的查询都不能替换用户意图。
      const memoryHost=active.memoryEnabled?new MemoryToolsHost(envDir,{
        id:turn.id,user_id:turn.user_id,task_id:nativeTaskId,run_id:turn.run_id,content:turn.content,
      },root,{binary:image.path,deadlineUnixMs}):undefined;
      const attachmentHost=hasPngAttachment?new AttachmentToolsHost(this.attachments,turn.user_id,turnAttachments,turn,root):undefined;
      const combinedAudit=()=>{
        const dev=devices?.review(),mem=memoryHost?.review(),att=attachmentHost?.review();
        const extraRecords=[...(mem?.records??[]),...(att?.records??[])],extraPaths=[...(mem?.evidencePaths??[]),...(att?.evidencePaths??[])];
        if(!dev)return extraRecords.length?{tools:[],targetDescription:'',records:extraRecords,evidencePaths:extraPaths}:undefined;
        return {...dev,records:[...dev.records,...extraRecords],evidencePaths:[...dev.evidencePaths,...extraPaths]};
      };
      const callbacks={
        tool:async(frame:any,options:{signal:AbortSignal})=>{
          if(isMemoryTool(frame.tool_name)){
            requireCondition(memoryHost,409,'desk_memory_disabled','本次消息已关闭记忆检索');
            requireCondition(!options.signal.aborted&&active.valid(),401,'session_expired','会话已停止');
            return memoryHost.invoke(frame,options.signal);
          }
          if(isAttachmentTool(frame.tool_name)){requireCondition(attachmentHost,409,'desk_attachment_unavailable','当前消息没有可读的 PNG 图片附件');return attachmentHost.invoke(frame);}
          requireCondition(devices,409,'desk_target_required','本次消息没有设备执行目标');return devices.invoke(frame,options);
        },
        reviewArtifacts:async(review:any,{signal}:{signal:AbortSignal})=>{
          requireCondition(!signal.aborted&&active.valid(),401,'session_expired','会话已停止');
          const records=combinedAudit()?.records??[];
          const reviewed=(review.artifacts as Record<string,unknown>[]).flatMap(artifact=>{
            const match=records.find(r=>r.frame.native_call_id===artifact.native_call_id&&r.frame.tool_name===artifact.tool);
            if(match&&match.reply.settlement==='Settled'&&!match.reply.is_error){
              // 记忆回执绝对路径有时会超过 SDK 的 256 字节标识符上限。原件路径保留在回执中。
              const original=match.reply.operation_receipt;
              const receiptId=isMemoryTool(artifact.tool as string)&&Buffer.byteLength(original)>256
                ? 'memory-sha256:'+match.evidenceRef.sha256 : original;
              return [{...artifact,status:'verified',host_receipt:{receipt_id:receiptId,artifact_id:artifact.artifact_id,task_id:artifact.task_id,session_id:artifact.session_id,run_id:artifact.run_id,native_call_id:artifact.native_call_id,input_sha256:artifact.input_sha256,output_sha256:artifact.output_sha256,verifier:'reach-desk-host',verifier_version:'1',verified_at:String(Date.now()),committed:true,settled:true}}];
            }
            if(match&&match.reply.settlement==='Unknown')return [{...artifact,status:'unknown'}];
            return [];
          });
          saveProof(join(root,`artifact-review-${review.basis.run_number}.json`),{basis:review.basis,artifacts:reviewed,taskAccepted:false});
          return reviewed;
        },
        verify:async(candidate:any,{signal,frame}:{signal:AbortSignal;frame:any})=>{
          requireCondition(!signal.aborted&&active.valid(),401,'session_expired','会话已停止');
          requireCondition(candidate.basis.task_id===nativeTaskId&&candidate.basis.run_id===turn.run_id&&typeof candidate.output==='string'&&candidate.output.trim().length>0,500,'desk_candidate_invalid','原回答证据不完整');
          let deviceEvidence:string[]=[],externalTools=0;
          try{const audit=combinedAudit();deviceEvidence=audit?.evidencePaths??[];externalTools=audit?.records.length??0;const native=await verifyNativeImages(frame,candidate.basis,audit,evidence);if(native)deviceEvidence.push(native.path);}catch(error){saveProof(join(root,'reply-review-rejected.json'),{reason:error instanceof Error?error.message:'device_effect_review_failed'});throw error;}
          const path=join(root,'reply-review.json');save(path,{basis:candidate.basis,outputHash:digest(candidate.output),purpose:'reply received and persisted; factual correctness and business task acceptance are not asserted',externalTools,coreSessionTools:true,deviceEvidence});
          return {basis:candidate.basis,committed:true,settlement:'Settled',verdict:'Verified',evidence:[path,...deviceEvidence]};
        },
        prepare:async()=>{throw Error('No automatic feedback continuation for cloud conversation');},
      };
      const {startTask}=await import(new URL('../../../../crates/morrow-agent-jsonl/clients/node/client.mjs',import.meta.url).href);
      if(this.store.turn(turn.user_id,turn.id).cancel_requested||!active.valid()||active.owners===0){
        this.store.finalizeGuidance(turn.id,null,false);
        this.store.finish(turn.id,'cancelled','','cancelled_before_start',null,false);return;
      }
      active.handle=await startTask({binary:image.path,start,modelToken,operationDirectory:join(root,'client'),callbacks,onEvent:(frame:any)=>{
        if(frame?.kind==='guidance_ack'&&typeof frame.message_id==='string'){
          const st=frame.status==='duplicate'?'queued':frame.status;
          if(['queued','applied','unapplied','unknown'].includes(st))this.store.ackGuidance(turn.id,frame.message_id,st,frame);
        }
      }});
      for(const pending of active.pendingGuidance.splice(0)){
        const subPath=join(root,'guidance-submitted.json'),prevSub:Record<string,string>=existsSync(subPath)?JSON.parse(readFileSync(subPath,'utf8')):{};
        prevSub[pending.messageId]=pending.text;writeFileSync(subPath,JSON.stringify(prevSub)+'\n');
        try{active.handle!.guide(pending.messageId,pending.text);}catch{this.store.ackGuidance(turn.id,pending.messageId,'unapplied',{reason:'task_not_running'});}
      }
      this.store.running(turn.id);
      observer=new AnswerEvents(evidence,nativeTaskId,turn.run_id,(text,seq)=>this.store.event(turn.id,'delta',{text,sourceSeq:seq}),(kind,data,seq)=>this.store.event(turn.id,kind,{...data,sourceSeq:seq}));
      const poll=()=>{
        if(!active.valid())this.cancel(turn,'session_expired');
        if(this.store.turn(turn.user_id,turn.id).cancel_requested)active.handle?.cancel();
        if(!streamFailed)try{observer!.poll();}catch{streamFailed=true;this.store.event(turn.id,'stream_unavailable',{reason:'original_event_stream_unavailable'});}
      };
      timer=setInterval(poll,75);poll();
      const result=await active.handle!.wait();clearInterval(timer);poll();
      save(join(root,'result.json'),result);
      const guidanceReceiptPath=join(evidence,'jsonl-guidance.json');
      const guidanceMessages=existsSync(guidanceReceiptPath)?(JSON.parse(readFileSync(guidanceReceiptPath,'utf8')).messages??null):null;
      const unknown=result.delivery!=='validated'||result.reconciliation_required||!result.callbacks_finished;
      this.store.finalizeGuidance(turn.id,guidanceMessages,unknown);
      const completed=!unknown&&result.outcome?.stop==='AwaitingHostAcceptance';
      const cancelled=result.outcome?.stop==='Cancelled';
      const output=result.outcome?.last_candidate?.output||this.partial(turn);
      if(cancelled||result.outcome?.stop==='Informational'){
        // Deadline cancellation is also an explicit terminal stop to the Store.
        if(cancelled)this.store.cancel(turn.user_id,turn.id,this.store.turn(turn.user_id,turn.id).reason??'run_cancelled');
        try{
          const intent=await prepareSettlement(image,start,base,result,turn,root,modelToken,combinedAudit());
          const token=this.store.beginSettlement(turn.id,intent,{output,reason:result.outcome.stop,result});
          await this.settle(this.store.turn(turn.user_id,turn.id),token);return;
        }catch(error){
          if(this.store.turn(turn.user_id,turn.id).close_intent_json)throw Error('settlement already persisted');
          saveProof(join(root,'settlement-rejected.json'),{reason:error instanceof Error?error.message:'original_effects_not_proven'});
          this.store.event(turn.id,'settlement_unavailable',{reason:'original_effects_not_proven'});
        }
      }
      this.store.transaction(()=>this.store.finish(turn.id,completed?'completed':cancelled?'cancelled':unknown?'unknown':'failed',output,completed?null:result.outcome?.stop??'host_result_unknown',{delivery:result.delivery,outcome:result.outcome,process:result.process},unknown));
    }catch{
      active.handle?.cancel();if(active.handle)try{await active.handle.wait();}catch{}
      const current=this.store.turn(turn.user_id,turn.id);
      this.store.finalizeGuidance(turn.id,null,true);
      if(current.close_intent_json)this.store.failSettlement(turn.id,this.store.settlementToken(current),{delivery:'unknown',reason:'host_close_failed'});
      else this.store.transaction(()=>this.store.finish(turn.id,'unknown',this.partial(turn),'host_failed',null,true));
    }finally{clearInterval(timer);}
  }
  // 续作沿用原任务的工具声明。先核对 SDK 的启动回执，避免缺失或被改写的请求重新启用记忆。
  private continuationMemoryEnabled(turn:Turn){
    const root=join(this.config.stateDirectory,'tasks',turn.task_id);
    const nativeTaskId=this.store.taskMeta(turn.id)?.native_task_id??turn.task_id;
    const invalid=new ReachError(409,'desk_continue_tools_mismatch','原记忆工具声明缺失或已变化，无法续作');
    let start,started;
    try{
      start=JSON.parse(readFileSync(join(root,'request.json'),'utf8'));
      started=JSON.parse(readFileSync(join(root,'client','client-started.json'),'utf8'));
    }catch{throw invalid;}
    if(started?.task_id!==nativeTaskId||started.start_sha256!==digest(start)||start?.task?.task_id!==nativeTaskId||
       start.run?.run_id!==turn.run_id||start.run.session_key!==turn.conversation_id||!Array.isArray(start.run.tools))throw invalid;
    const declared=start.run.tools.filter((tool:{name:string})=>isMemoryTool(tool?.name));
    if(declared.length===0)return false;
    if(!isDeepStrictEqual(declared,memoryTools))throw invalid;
    return true;
  }
  environmentFor(userId:string,conversation:string){return chooseEnvironment(conversation,this.sharedEnvironment(userId));}
  sharedEnvironment(userId:string){return sharedEnvironment(this.config.stateDirectory,userId);}
  private partial(turn:Turn){return (this.store.db.prepare("SELECT data_json FROM events WHERE turn_id=? AND kind='delta' ORDER BY seq").all(turn.id) as {data_json:string}[]).map(row=>JSON.parse(row.data_json).text).join('');}
  private async settle(turn:Turn,token:ReturnType<DeskStore['settlementToken']>){
    const root=join(this.config.stateDirectory,'tasks',turn.task_id),intent=JSON.parse(turn.close_intent_json!);
    let last:unknown={delivery:'unknown',reason:'close_attempt_budget_exhausted'};
    // Read original joined proof before spending another attempt, including after attempt 2.
    const expectedTaskId=this.store.taskMeta(turn.id)?.native_task_id??turn.task_id;
    for(let attempt=turn.close_attempts;attempt>0;attempt--)try{
      const prior=await recoverCloseOperation(intent,root,attempt);
      if(prior.result.original_outcome?.task_id===expectedTaskId&&prior.result.original_outcome.stop===(intent.terminalStatus==='completed'?'Informational':'Cancelled')&&this.store.completeSettlement(turn.id,token,prior))return;
    }catch{/* Missing or incomplete original proof never substitutes for a validated close. */}
    for(;;){
      const attempt=this.store.claimSettlement(turn.id,token,2);if(attempt===null)break;
      try{last=await executeSettlement(intent,root,attempt);}catch{last={delivery:'unknown',reason:'original_close_inputs_unavailable'};}
      saveProof(join(root,'close-attempt-'+attempt+'.json'),last);
      if((last as any).delivery==='validated'){
        const result=(last as any).result;
        if(result.original_outcome?.task_id===expectedTaskId&&result.original_outcome.stop===(intent.terminalStatus==='completed'?'Informational':'Cancelled')&&result.task_accepted===false&&this.store.completeSettlement(turn.id,token,last))return;
      }
    }
    this.store.failSettlement(turn.id,token,last);
  }
  private async recoverSettlements(){for(const turn of this.store.pendingSettlements()){
    const token=this.store.settlementToken(turn);
    try{await this.settle(turn,token);}catch{this.store.failSettlement(turn.id,token,{delivery:'unknown',reason:'original_close_recovery_failed'});}
  }}
  private async recoverDeviceEffects(){for(const turn of this.store.interruptedDeviceTurns()){
    const access=this.deviceFactory!(turn.user_id),target=JSON.parse(turn.target_json!),root=join(this.config.stateDirectory,'tasks',turn.task_id);mkdirSync(root,{recursive:true});
    for(const call of this.store.deviceCalls(turn))if(isDeviceSubmission(call.tool)){
      const intent=JSON.parse(call.intent_json);let op:any=null,reason:string|null=null;
      try{op=call.operation_id?access.operation(target,call.operation_id):access.find(target,intent.requestId);if(op){checkDeviceOperation(op,intent);this.store.bindDeviceOperation(turn,call.call_key,op.id);if(!['succeeded','failed','cancelled','unknown'].includes(op.execution))op=access.cancel(target,op.id);}}catch{reason='original_device_operation_unavailable';}
      saveProof(join(root,'device-recovery-'+call.call_key+'-'+randomUUID()+'.json'),{taskId:turn.task_id,callId:call.call_id,requestId:intent.requestId,operation:op,reason,resubmitted:false,taskAccepted:false});
    }
  }}
  close(){return this.closing??=this.stop();}
  private async stop(){this.stopping=true;for(const active of this.active.values())this.cancel(active.turn,'host_stopping');await this.recovering;await Promise.all([...this.active.values()].map(value=>value.promise));for(const [response,finish] of this.streams){finish();response.destroy();}this.store.close();}
}
