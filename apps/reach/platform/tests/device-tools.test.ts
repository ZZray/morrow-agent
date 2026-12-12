// Copyright (c) Ray Zhang. Real stores and Host callbacks; synthetic Node receipts, no OS effects.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {ReachStore,digest as operationDigest} from '../../src/service/store.ts';
import {deskDevices,deviceCommand} from '../../src/service/desk-devices.ts';
import {reachServer} from '../../src/service/server.ts';
import {DeskStore} from '../src/store.ts';
import {DeskHost} from '../src/host.ts';
import {DeviceToolsHost} from '../src/device-tools.ts';
import {PNG} from 'pngjs';
import {createHash} from 'node:crypto';
import {verifyNativeImages} from '../src/device-images.ts';
function fixture(){const root=resolve('work/desk-device-policy-'+randomUUID());mkdirSync(root,{recursive:true});const reach=new ReachStore(join(root,'reach.sqlite'));reach.bootstrap('policy','local-policy-password');const session=reach.login('policy','local-policy-password'),secret=randomBytes(32).toString('base64url'),code=reach.createPairing(session.user.id).code,binding=reach.pair({attemptId:randomUUID(),code,installationId:randomUUID(),installationSecret:secret,name:'Fixture',platform:'windows',version:'fixture-only'});reach.hello(reach.node(secret),'fixture-only',['command.run','file.read']);const access=deskDevices(reach,session.user.id),target=access.target({nodeId:binding.nodeId,epoch:binding.epoch,cwd:'E:\\fixture'}),state=join(root,'desk'),store=new DeskStore(join(state,'desk.sqlite')),conversation=randomUUID(),id=randomUUID();store.create(session.user.id,conversation,'Policy fixture','route');const turn=store.admit(session.user.id,conversation,id,'No actual OS execution','login','route',target).turn;store.running(id);const directory=join(state,'tasks',turn.task_id),host=new DeviceToolsHost(store,turn,access,directory,()=>true,Date.now()+30000),signal=new AbortController().signal;console.log(JSON.stringify({devicePolicyEvidence:root}));return {root,reach,store,host,access,target,turn,conversation,session,secret,state,directory,signal};}
function frame(f:ReturnType<typeof fixture>,id:string,tool:string,args:unknown){return {kind:'tool_call',version:1,rpc_id:'rpc-'+id,task_id:f.turn.task_id,run_id:f.turn.run_id,native_call_id:id,tool_name:tool,args_sha256:operationDigest(args),arguments:args};}
function imageArtifact(f:ReturnType<typeof fixture>,bytes:Buffer,width=16,height=12,complete=true){
  const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex'),op=f.access.submit(randomUUID(),f.target,{kind:'file.read',path:'fixture-image'}),node=f.reach.node(f.secret),dispatch=f.reach.claim(node)!,artifactId=randomUUID();let sequence=0;
  const record=(kind:any,data:any)=>f.reach.record(node,{operationId:op.id,dispatchId:dispatch.dispatchId,payloadHash:dispatch.payloadHash,eventId:randomUUID(),sequence:++sequence,kind,data});record('received',{});record('running',{});
  const manifest={type:'artifact.manifest',version:1,artifactId,mimeType:'image/png',byteLength:bytes.length,sha256:hash(bytes),contentIndex:0,chunkBytes:65536,chunkCount:Math.ceil(bytes.length/65536),width,height};record('output',manifest);
  for(let offset=0;offset<bytes.length;offset+=65536){const part=bytes.subarray(offset,offset+65536);record('output',{type:'artifact.chunk',artifactId,index:offset/65536,dataBase64:part.toString('base64'),sha256:hash(part)});}
  if(complete){record('output',{type:'artifact.complete',artifactId});const ref={type:'artifact',artifactId,mimeType:'image/png',sha256:manifest.sha256,contentIndex:0};record('succeeded',{content:[ref],images:[ref]});}
  return {op,artifactId,manifest,record};
}

test('complete original PNG becomes a typed reference; duplicates never retrieve or capture it again',async()=>{const f=fixture();try{const png=new PNG({width:16,height:12});png.data.fill(127);const bytes=PNG.sync.write(png),original=imageArtifact(f,bytes),request=frame(f,'image','reach_image',{operationId:original.op.id,artifactId:original.artifactId});const reply=await f.host.invoke(request,{signal:f.signal});assert.equal(reply.is_error,false);assert.equal(reply.images?.length,1);assert.deepEqual(readFileSync(reply.images![0].path),bytes);assert.equal(reply.value.source.binding.operationId,original.op.id);assert.equal(reply.value.source.manifest.sha256,original.manifest.sha256);assert.ok(Buffer.byteLength(JSON.stringify(reply))<16384);assert.equal(f.host.review().records.length,1);
  f.access.artifact=()=>{throw Error('duplicate must return original');};assert.deepEqual(await f.host.invoke(request,{signal:f.signal}),reply);assert.equal(f.reach.operations(f.session.user.id).length,1);writeFileSync(reply.images![0].path,Buffer.alloc(bytes.length));assert.throws(()=>f.host.review(),/摘要/);
}finally{f.store.close();f.reach.close();}});

test('incomplete, corrupt and cancelled image reads preserve the original operation and never attach pixels',async()=>{const f=fixture();try{const png=new PNG({width:16,height:12});png.data.fill(32);const valid=PNG.sync.write(png),incomplete=imageArtifact(f,valid,16,12,false);const a=await f.host.invoke(frame(f,'incomplete','reach_image',{operationId:incomplete.op.id,artifactId:incomplete.artifactId}),{signal:f.signal});assert.equal(a.is_error,true);assert.equal(a.settlement,'Settled');assert.equal(a.value.error,'desk_image_incomplete');assert.equal(a.images,undefined);assert.equal(f.access.operation(f.target,incomplete.op.id).cancel_requested,0);
  incomplete.record('failed',{reason:'fixture incomplete upload'});const corrupt=imageArtifact(f,Buffer.from('not png'));const b=await f.host.invoke(frame(f,'corrupt','reach_image',{operationId:corrupt.op.id,artifactId:corrupt.artifactId}),{signal:f.signal});assert.equal(b.value.error,'desk_image_invalid');assert.equal(b.settlement,'Settled');assert.equal(f.access.operation(f.target,corrupt.op.id).execution,'succeeded');
  const signal=AbortSignal.abort();const c=await f.host.invoke(frame(f,'cancelled','reach_image',{operationId:corrupt.op.id,artifactId:corrupt.artifactId}),{signal});assert.equal(c.value.error,'desk_tool_stopped');assert.equal(c.images,undefined);assert.equal(f.reach.operations(f.session.user.id).length,2);
}finally{f.store.close();f.reach.close();}});

test('ordinary candidate image proof binds native bytes, call and original basis',async()=>{const f=fixture();try{const png=new PNG({width:16,height:12});png.data.fill(128);const original=imageArtifact(f,PNG.sync.write(png));const request=frame(f,'native-image','reach_image',{operationId:original.op.id,artifactId:original.artifactId}),reply=await f.host.invoke(request,{signal:f.signal}),audit=f.host.review(),basis={task_id:f.turn.task_id,run_id:f.turn.run_id,raw_start:2,raw_end:7};const proof={kind:'jsonl-native-images-v1',basis,calls:[{id:request.native_call_id,name:request.tool_name,arguments:request.arguments,result_raw_index:5,is_error:false,text:JSON.stringify(reply.value),images:reply.images!.map(({mime_type,bytes,sha256})=>({mime_type,bytes,sha256}))}]};const path=join(f.directory,'evidence','proof.json'),persist=()=>{const bytes=JSON.stringify(proof)+'\n';writeFileSync(path,bytes);return {tool_images_ref:{path,sha256:createHash('sha256').update(bytes).digest('hex')}};};assert.ok(await verifyNativeImages(persist(),basis,audit,join(f.directory,'evidence')));proof.calls[0].images[0].sha256='0'.repeat(64);await assert.rejects(verifyNativeImages(persist(),basis,audit,join(f.directory,'evidence')),/模型图片/);await assert.rejects(verifyNativeImages({},basis,audit,join(f.directory,'evidence')),/缺少/);
}finally{f.store.close();f.reach.close();}});
test('duplicate callback returns its original receipt and changed arguments cannot reuse the call identity',async()=>{const f=fixture();try{const op=f.access.submit(randomUUID(),f.target,{kind:'file.read',path:'fixture.txt'}),request=frame(f,'read','reach_operation',{operationId:op.id}),one=await f.host.invoke(request,{signal:f.signal}),two=await f.host.invoke(request,{signal:f.signal});assert.deepEqual(one,two);assert.equal(f.store.deviceCalls(f.turn).length,1);await assert.rejects(f.host.invoke({...request,arguments:{operationId:randomUUID()}},{signal:f.signal}),/内容已变化/);assert.equal(f.reach.operations(f.session.user.id).length,1);}finally{f.store.close();f.reach.close();}});

test('Desk delegation pins the selected device and budget, and reuses the original Reach receipt',async()=>{
  const f=fixture();
  try{
    const name='reach_agent_delegate',objective='Read the hostname on this device.';
    const forged=await f.host.invoke(frame(f,'invalid',name,{objective,cwd:'C:\\other',nodeId:randomUUID(),maxRuns:4}),{signal:f.signal});
    assert.equal(forged.value.error,'invalid_device_tool_arguments');
    const unavailable=await f.host.invoke(frame(f,'unavailable',name,{objective}),{signal:f.signal});
    assert.equal(unavailable.value.error,'capability_unavailable');
    assert.equal(f.reach.operations(f.session.user.id).length,0);

    const node=f.reach.node(f.secret);
    f.reach.hello(node,'fixture-only',['agent.delegate']);
    const call=frame(f,'delegated',name,{objective}),pending=f.host.invoke(call,{signal:f.signal});
    const dispatch=f.reach.claim(f.reach.node(f.secret))!;
    assert.equal(dispatch.nodeId,f.target.nodeId);
    assert.equal(dispatch.epoch,f.target.epoch);
    const operation=f.access.operation(f.target,dispatch.operationId);
    assert.deepEqual(dispatch.command,{kind:'agent.delegate',sessionId:operation.request_id,cwd:f.target.cwd,objective,sources:[],maxRuns:1,maxCalls:8,maxToolCalls:8,maxSeconds:120,maxOutput:4096});
    const output='\0"\\🙂'.repeat(128),childOperationIds=Array.from({length:17},()=>randomUUID());
    for(const [index,kind] of ['received','running','failed'].entries()){
      const data:Parameters<ReachStore['record']>[1]['data']=kind==='failed'?{error:'controlled failure',childOperationIds,outcome:{last_candidate:{output}}}:{fixture:true};
      f.reach.record(node,{operationId:dispatch.operationId,dispatchId:dispatch.dispatchId,payloadHash:dispatch.payloadHash,eventId:randomUUID(),sequence:index+1,kind:kind as 'received'|'running'|'failed',data});
    }
    const receipt=await pending;
    assert.equal(receipt.value.operation.operationId,dispatch.operationId);
    assert.equal(receipt.value.operation.execution,'failed');
    assert.equal(receipt.value.taskAccepted,false);
    assert.equal(receipt.settlement,'Settled');
    const compact=receipt.value.operation.result;
    const raw=f.access.operation(f.target,dispatch.operationId).result_json!;
    assert.equal(compact.totalBytes,Buffer.byteLength(raw));
    assert.equal(compact.nextOffset,0);
    assert.equal(compact.text,undefined);
    assert.equal(compact.reason,'controlled failure');
    assert.equal(compact.outputTruncated,true);
    assert.ok(output.startsWith(compact.output));
    assert.ok(Buffer.byteLength(JSON.stringify(JSON.stringify(compact.output)))<=774);
    assert.deepEqual(compact.childOperationIds,childOperationIds.slice(0,16));
    assert.equal(compact.childOperationIdsTruncated,true);
    const page=await f.host.invoke(frame(f,'delegated-result','reach_result',{operationId:dispatch.operationId,offset:compact.nextOffset}),{signal:f.signal});
    assert.equal(page.value.result.text,raw);
    assert.equal(page.value.result.sha256,compact.sha256);
    assert.deepEqual(await f.host.invoke(call,{signal:f.signal}),receipt);
    await assert.rejects(f.host.invoke({...call,arguments:{objective:'Change the task'}},{signal:f.signal}),/内容已变化/);
    assert.equal(f.reach.operations(f.session.user.id).length,1);
    assert.equal(f.host.review().records.length,4);
  }finally{f.store.close();f.reach.close();}
});
test('large event windows advance on UTF-8 and a too-small read rejects without cancelling the original running operation',async()=>{const f=fixture();try{const op=f.access.submit(randomUUID(),f.target,{kind:'command.run',command:'ledger fixture only'}),node=f.reach.node(f.secret),dispatch=f.reach.claim(node)!;const record=(sequence:number,kind:any,data:any)=>f.reach.record(node,{operationId:op.id,dispatchId:dispatch.dispatchId,payloadHash:dispatch.payloadHash,eventId:randomUUID(),sequence,kind,data});record(1,'received',{});record(2,'running',{});const data={text:'中😀'.repeat(6000)};record(3,'output',data);const expected=Buffer.from(JSON.stringify(data)),at=expected.indexOf(Buffer.from('中'));
    const tiny=await f.host.invoke(frame(f,'tiny','reach_event',{operationId:op.id,sequence:3,offset:at,length:1}),{signal:f.signal});assert.equal(tiny.settlement,'Settled');assert.equal(tiny.is_error,true);assert.equal(tiny.value.error,'desk_utf8_window_too_small');assert.equal(f.access.operation(f.target,op.id).cancel_requested,0);
    let offset=0;const parts:Buffer[]=[];while(offset<expected.length){const reply=await f.host.invoke(frame(f,'page-'+offset,'reach_event',{operationId:op.id,sequence:3,offset,length:8192}),{signal:f.signal});assert.equal(reply.is_error,false);assert.ok(Buffer.byteLength(JSON.stringify(reply))<128*1024);const window=reply.value.data;assert.ok(window.nextOffset>offset);parts.push(Buffer.from(window.text));offset=window.nextOffset;}assert.deepEqual(Buffer.concat(parts),expected);assert.equal(f.access.operation(f.target,op.id).cancel_requested,0);
  }finally{f.store.close();f.reach.close();}});
test('restart recovers a missing operation mapping for cancelled blocked tasks without submitting the intent again',async()=>{const f=fixture();let replacement:DeskHost|undefined,server:ReturnType<typeof reachServer>|undefined;try{f.store.bindDeviceOperation=()=>{throw Error('fixture: failure after Reach commit before Desk mapping');};const request=frame(f,'original','reach_execute',{command:{kind:'file.read',path:'fixture.txt'}}),reply=await f.host.invoke(request,{signal:f.signal});assert.equal(reply.settlement,'Unknown');const op=f.reach.operations(f.session.user.id)[0] as any;assert.ok(op);assert.equal(f.store.deviceCalls(f.turn)[0].operation_id,null);f.store.cancel(f.session.user.id,f.turn.id,'fixture_cancel');f.store.finish(f.turn.id,'cancelled','','Cancelled',{fixtureOnly:true},true);f.store.close();
    replacement=new DeskHost({stateDirectory:f.state,binary:process.execPath,endpoint:'http://127.0.0.1:1/v1',model:'never-called',modelToken:'never-used',developmentLoopback:true});server=reachServer({store:f.reach,desk:replacement,publicOrigin:'http://127.0.0.1',allowInsecureLoopback:true});server.listen(0,'127.0.0.1');await once(server,'listening');const a=server.address();assert.ok(a&&typeof a!=='string');const response=await fetch(`http://127.0.0.1:${a.port}/api/v1/desk/conversations/${f.conversation}`,{headers:{authorization:'Bearer '+f.session.token}});assert.equal(response.status,200);const restored=await response.json() as any;assert.equal(restored.messages[0].status,'cancelled');assert.equal(restored.conversation.blocked,1);assert.equal(restored.messages[0].deviceCalls[0].operationId,op.id);assert.equal(replacement.store.deviceCalls(f.turn)[0].operation_id,op.id);assert.equal(f.reach.operations(f.session.user.id).length,1);assert.equal(f.access.operation(f.target,op.id).execution,'cancelled');const proofFile=readdirSync(f.directory).find(n=>n.startsWith('device-recovery-'))!;assert.equal(JSON.parse(readFileSync(join(f.directory,proofFile),'utf8')).resubmitted,false);
  }finally{if(server)await server.shutdown();else{if(replacement)await replacement.close();else try{f.store.close();}catch{}f.reach.close();}}});
