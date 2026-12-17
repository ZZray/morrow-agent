// Copyright (c) Ray Zhang. Real shared Rust sidecar and Reach HTTP; controlled provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash, randomUUID } from 'node:crypto';
import { sendManagement } from '../../../../crates/morrow-agent-jsonl/clients/node/management.mjs';
import type { MemorySearchResult } from '../../../../crates/morrow-agent-jsonl/clients/node/management.mjs';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ReachStore } from '../../src/service/store.ts';
import { reachServer } from '../../src/service/server.ts';
import { DeskHost } from '../src/host.ts';
import { createDeskTestRun } from './desk-test-run.ts';

const binary=process.env.REACH_DESK_SIDECAR;
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until<T>(read:()=>T|Promise<T>,accept:(value:T)=>boolean){for(let i=0;i<400;i++){const value=await read();if(accept(value))return value;await delay(50);}throw Error('Desk condition timed out');}
const firstDelta='原生流第一段：这是在上游完成之前就应该能看到的原始回答。';
type ToolCall = {name:string;arguments:unknown};
async function fixture(gated=false,tools?:ToolCall[] | ((request:any)=>ToolCall[]|string)){
  assert.ok(binary);
  const {root,releaseRuntime}=createDeskTestRun('desk-cloud',binary);
  const requests:any[]=[],releases=new Map<number,()=>void>(),finished=new Set<number>();let now=Date.now();
  const provider=createServer(async(request,response)=>{
    try{
      const chunks=[];for await(const chunk of request)chunks.push(chunk);const input=JSON.parse(Buffer.concat(chunks).toString());
      requests.push(input);appendFileSync(join(root,'provider-requests.jsonl'),JSON.stringify({path:request.url,body:input})+'\n');
      assert.equal(request.url,'/v1/chat/completions');assert.equal(request.headers.authorization,'Bearer controlled-desk-token');
      const number=requests.length;
      const waiting=input.messages.filter((m:any)=>m.role==='user'&&typeof m.content==='string'&&!m.content.startsWith('Fresh Host current-Run budget (')&&!m.content.startsWith('Host-derived working context;')).at(-1)?.content.startsWith('wait ');
      appendFileSync(join(root,'provider-lifecycle.jsonl'),JSON.stringify({number,event:'started',waiting})+'\n');
      response.once('close',()=>appendFileSync(join(root,'provider-lifecycle.jsonl'),JSON.stringify({number,event:'closed',finished:finished.has(number)})+'\n'));
      response.writeHead(200,{'content-type':'text/event-stream'});
      const reply=typeof tools==='function' ? tools(input) : number===1 ? tools : undefined;
      if(Array.isArray(reply)){
        response.write('data: '+JSON.stringify({id:'desk-tools',model:'desk-fixture',choices:[{index:0,delta:{role:'assistant',tool_calls:reply.map((tool,index)=>({index,id:typeof tools==='function' ? `actual-tool-${number}-${index}` : 'actual-tool-'+index,type:'function',function:{name:tool.name,arguments:JSON.stringify(tool.arguments)}}))},finish_reason:null}]})+'\n\n');
        response.end('data: '+JSON.stringify({id:'desk-tools',model:'desk-fixture',choices:[{index:0,delta:{},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n');return;
      }
      const chunk=(content:string|null,finish:string|null)=>response.write('data: '+JSON.stringify({id:'desk-response-'+requests.length,object:'chat.completion.chunk',model:'desk-fixture',choices:[{index:0,delta:content===null?{}:{role:'assistant',content},finish_reason:finish}]})+'\n\n');
      if(typeof reply==='string'){chunk(reply,null);chunk(null,'stop');finished.add(number);response.end('data: [DONE]\n\n');return;}
      if(input.messages.some((m:any)=>m.role==='system'&&m.content?.startsWith('Summarize the supplied closed conversation'))){
        chunk(JSON.stringify({summary:'Controlled summary of retained original conversation.',candidates:[{kind:'fact',text:'An unadopted summary candidate.',source_ids:['ref-1']}]}),null);chunk(null,'stop');finished.add(number);response.end('data: [DONE]\n\n');return;
      }
      chunk(firstDelta,null);
      if(waiting){await once(response,'close');return;}
      if(gated){let timer:ReturnType<typeof setTimeout>|undefined;await new Promise<void>((resolve,reject)=>{releases.set(number,()=>{appendFileSync(join(root,'provider-lifecycle.jsonl'),JSON.stringify({number,event:'client_saw_delta'})+'\n');resolve();});timer=setTimeout(()=>reject(Error('Client must observe delta before provider finishes')),6000);}).finally(()=>clearTimeout(timer));}
      else await delay(400);
      chunk('回答 '+number,null);chunk(null,'stop');finished.add(number);appendFileSync(join(root,'provider-lifecycle.jsonl'),JSON.stringify({number,event:'finished'})+'\n');response.write('data: [DONE]\n\n');response.end();
    }catch{response.destroy();}
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');const address=provider.address();assert.ok(address&&typeof address!=='string');
  const store=new ReachStore(join(root,'reach.sqlite'),()=>now);store.bootstrap('desk-test','controlled-desk-password');
  const session=store.login('desk-test','controlled-desk-password');
  const config={stateDirectory:join(root,'desk'),binary,endpoint:`http://127.0.0.1:${address.port}/v1`,model:'desk-fixture',modelToken:'controlled-desk-token',developmentLoopback:true,maxSeconds:25,...(typeof tools==='function'?{maxCalls:8,maxOutput:2048}: {})};
  const desk=new DeskHost(config),server=reachServer({store,desk,publicOrigin:'http://127.0.0.1',allowInsecureLoopback:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');const a=server.address();assert.ok(a&&typeof a!=='string');const base=`http://127.0.0.1:${a.port}`;
  const request=(path:string,method='GET',data?:unknown,token=session.token,signal?:AbortSignal)=>fetch(base+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)}),signal});
  const create=async()=>{const id=randomUUID();const response=await request('/api/v1/desk/conversations','POST',{id});assert.equal(response.status,201);return id;};
  return {root,base,requests,finished,release:(n:number)=>releases.get(n)?.(),store,desk,config,session,request,create,expire:()=>{now+=13*60*60*1000;},async close(childState?:'process-desk'|'restart-desk'){
    try {
      await server.shutdown();
      releaseRuntime();
      if(childState)releaseRuntime(childState);
    } finally {
      const closed=once(provider,'close');provider.close();provider.closeAllConnections();await closed;
      console.log(JSON.stringify({deskEvidence:root}));
    }
  }};
}
async function consume(response:Response,onFrame?:(frame:any)=>void){assert.equal(response.status,200,await(response.status===200?Promise.resolve(''):response.text()));const reader=response.body!.getReader();const decoder=new TextDecoder();let pending='';const events:any[]=[];for(;;){const{value,done}=await reader.read();if(done)break;pending+=decoder.decode(value,{stream:true});for(let p=pending.indexOf('\n\n');p>=0;p=pending.indexOf('\n\n')){const frame=pending.slice(0,p);pending=pending.slice(p+2);const event=frame.split('\n').find(v=>v.startsWith('event: '))?.slice(7),data=frame.split('\n').find(v=>v.startsWith('data: '))?.slice(6);if(data){const item={event,...JSON.parse(data)};events.push(item);onFrame?.(item);}}}return events;}

for (const kind of ['escaped','short'] as const) {
  test(`Desk reads an adopted ${kind} note and refuses its stale page after correction`, {skip:!binary,timeout:90000}, async()=>{
    const label='morrow-e2e-compatibility';
    const source='Synthetic preference for '+label;
    const sourceHash=createHash('sha256').update(source).digest('hex');
    const code='K'+randomUUID().replaceAll('-','').slice(0,12);
    const body=kind==='escaped' ? '"\n'.repeat(3970) : 'Regular text. '.repeat(26);
    const note='Preference '+label+'\n'+body+'Verification code: '+code;
    assert.equal(Buffer.byteLength(note),kind==='escaped'?8008:432);
    let phase:'seed'|'disposable'|'current'|'corrected'='seed', step=0, id='';
    const pages:{offset:number;next_offset:number|null;bytes:number;text:string;sources:unknown}[]=[];
    let providerError:unknown;
    const f=await fixture(false,input=>{
      try {
        const first=step++===0;
        const call=(name:string,args:unknown)=>[{name,arguments:args}];
        const last=input.messages.filter((message:any)=>message.role==='tool').at(-1);
        if(phase==='disposable')return 'Recorded.';
        if(phase==='seed'){
          if(first)return call('memory_propose',{kind:'preference',text:note,source_ids:['ref-1']});
          const candidate=JSON.parse(last.content);
          assert.equal(candidate.status,'candidate');id=candidate.id;
          return 'Proposed.';
        }
        if(first)return call('session_memory_search',{query:label});
        if(step===2){
          const {matches}=JSON.parse(last.content);
          if(phase==='corrected') {
            assert.deepEqual(matches,[]);
            return call('session_memory_read',{id,offset:pages[1]?.offset??1});
          }
          assert.equal(matches[0].id,id);
          assert.equal(matches[0].match_offset,Buffer.byteLength('Preference '));
          if(kind==='escaped')assert.ok(!JSON.stringify(input.messages).includes(code));
          return call('session_memory_read',{id});
        }
        if(phase==='corrected'){
          assert.match(last.content,/current adopted Session note not found/);
          assert.ok(!JSON.stringify(input.messages).includes(code));
          return 'UNAVAILABLE';
        }
        const page=JSON.parse(last.content);
        const offset=pages.at(-1)?.next_offset??0;
        assert.equal(page.offset,offset);
        assert.equal(page.bytes,Buffer.byteLength(note));
        assert.deepEqual(page.sources,[{id:'ref-1',hash:sourceHash}]);
        assert.ok(Buffer.byteLength(page.text)>0);
        const end=offset+Buffer.byteLength(page.text);
        assert.equal(page.next_offset,end===page.bytes ? null : end);
        pages.push(page);
        if(page.next_offset!==null)return call('session_memory_read',{id,offset:page.next_offset});
        assert.equal(pages.map(page=>page.text).join(''),note);
        return page.text.match(/Verification code: (K[0-9a-f]{12})$/)[1];
      } catch(error) {providerError=error;throw error;}
    });
    try {
      const conversation=await f.create(), directory=join(f.config.stateDirectory,'sessions',conversation);
      const request=async(content:string)=>{
        step=0;
        const messageId=randomUUID();
        const events=await consume(await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id:messageId,content}));
        if(providerError)throw providerError;
        assert.equal(events.at(-1).status,'completed',JSON.stringify(events.at(-1)));
        if(phase==='current'||phase==='corrected'){
          const task=f.desk.store.turn(f.session.user.id,messageId).task_id;
          const log=readFileSync(join(f.config.stateDirectory,'tasks',task,'evidence','run-1-events.jsonl'),'utf8');
          const projections=log.trim().split('\n').map(line=>JSON.parse(line).event)
            .filter(event=>event.type==='context_status'&&event.status==='ready');
          assert.equal(projections.length,step);
          for(const event of projections){
            assert.equal(event.projection_limit_bytes,13312);
            assert.ok(event.projection_json_bytes<=event.projection_limit_bytes);
          }
        }
        return events.at(-1).output;
      };
      const manage=(command:string)=>sendManagement({binary:binary!,request:{operation:'context_command',command,compact:true,
        session:join(directory,'session.json'),cwd:join(directory,'workspace')}});
      assert.equal(await request(source),'Proposed.');
      await manage('/memory accept '+id);
      phase='disposable';
      assert.equal(await request('Disposable source without the verification code.'),'Recorded.');
      await manage('/reference revoke ref-2');
      phase='current';
      assert.equal(await request('Retrieve the accepted note using its pages.'),code);
      assert.ok(kind==='escaped'?pages.length>1:pages.length===1);
      await manage('/reference correct ref-1 Replaced synthetic preference.');
      phase='corrected';
      assert.equal(await request('Check the previous note and page.'),'UNAVAILABLE');
    } finally {await f.close();}
  });
}

const searchNote=(query:string):ToolCall=>({name:'reach_memory_search',arguments:{query}});
const readNote=(path:string):ToolCall=>({name:'reach_memory_read',arguments:{path}});
const sha256=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');

async function recallFixture(){
  let pending:ToolCall[]=[];
  const f=await fixture(false,()=>pending.length?pending.splice(0):'Done.');
  async function saveNote(title:string,content:string){
    const response=await f.request('/api/v1/desk/memory/notes','POST',{title,content});
    assert.equal(response.status,201);
    const {note:{id}}=await response.json() as {note:{id:string}};
    return {id,path:`reach-notes/${id}.md`,body:`# ${title}\n\n${content}\n`};
  }
  // Each request starts with an empty Session unless it explicitly continues a released task.
  async function run(calls:ToolCall[],{session=f.session,memory=true,previous,content='Check saved notes.'}:{
    session?:typeof f.session;memory?:boolean;previous?:string;content?:string;
  }={}){
    const id=randomUUID(),first=f.requests.length;
    const taskDir=(message:string)=>join(f.config.stateDirectory,'tasks',f.desk.store.turn(session.user.id,message).task_id);
    pending=[...calls];
    let response:Response;
    if(previous){
      const expectedReleasedSha256=sha256(readFileSync(join(taskDir(previous),'evidence','released.json')));
      response=await f.request(`/api/v1/desk/messages/${previous}/continue`,'POST',{id,expectedReleasedSha256,feedback:'Check again.'},session.token);
    }else{
      const conversation=randomUUID();
      assert.equal((await f.request('/api/v1/desk/conversations','POST',{id:conversation},session.token)).status,201);
      response=await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id,content,maxRuns:2,options:{memory}},session.token);
    }
    const events=await consume(response);
    assert.equal(events.at(-1).status,'completed',JSON.stringify(events.at(-1)));
    assert.equal(f.requests.length-first,calls.length?2:1);
    const tools=f.requests[first].tools.map((t:any)=>t.function.name).filter((name:string)=>name.startsWith('reach_memory_'));
    assert.deepEqual(tools.sort(),memory?['reach_memory_read','reach_memory_search']:[]);
    const review=JSON.parse(readFileSync(join(taskDir(id),'reply-review.json'),'utf8'));
    assert.equal(review.externalTools,calls.length);
    const receipts=review.deviceEvidence.filter((file:string)=>!file.endsWith('-intent.json'))
      .map((file:string)=>JSON.parse(readFileSync(file,'utf8')));
    assert.equal(receipts.length,calls.length);
    const replies=calls.map(call=>{
      const receipt=receipts.find((r:any)=>r.intent.tool===call.name&&JSON.stringify(r.intent.arguments)===JSON.stringify(call.arguments));
      assert.ok(receipt);
      assert.equal(receipt.intent.userId,session.user.id);
      assert.equal(receipt.intent.messageId,id);
      assert.equal(receipt.taskAccepted,false);
      assert.equal(receipt.reply.settlement,'Settled');
      const delivered=f.requests.at(-1).messages.find((m:any)=>m.role==='tool'&&m.tool_call_id===receipt.intent.callId);
      assert.ok(delivered,'the provider must receive the recorded result');
      assert.deepEqual(JSON.parse(delivered.content.replace(/^tool error: /,'')),receipt.reply.value);
      return receipt.reply;
    });
    return {id,replies,requests:f.requests.slice(first)};
  }
  return {...f,run,saveNote};
}

test('Desk Rust recall ranks shared notes across conversations and isolates other users and deleted notes',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const notes='/api/v1/desk/memory/notes',title='RyDev 升级记录',content='更新失败，改用离线包恢复。';
    const created=await f.request(notes,'POST',{title,content});
    assert.equal(created.status,201);
    const {note}=await created.json() as {note:{id:string}};
    const path=`reach-notes/${note.id}.md`,body=`# ${title}\n\n${content}\n`;
    assert.equal((await f.request(notes,'POST',{title:'Ray 维护',content:'更新失败后怎么恢复'})).status,201);
    const [search]=(await f.run([searchNote('RyDev的更新失败后怎么恢复')])).replies;
    assert.equal(search.is_error,false);
    const hit=search.value.hits[0];
    assert.equal(hit.path,path);
    assert.equal(hit.status,'personal');
    assert.equal(hit.sha256,sha256(body));
    const [read]=(await f.run([readNote(hit.path)])).replies;
    assert.equal(read.is_error,false);
    assert.equal(read.value.content,body);
    assert.equal(read.value.sha256,hit.sha256);
    assert.equal(read.value.status,hit.status);

    const foreignId=randomUUID();
    f.store.db.prepare('INSERT INTO users SELECT ?,?,salt,password_hash FROM users WHERE id=?').run(foreignId,'other-reader',f.session.user.id);
    const foreign=f.store.login('other-reader','controlled-desk-password');
    const check=[searchNote('离线包'),readNote(path)];
    const isolated=await f.run(check,{session:foreign});
    assert.deepEqual(isolated.replies[0].value.hits,[]);
    assert.equal(isolated.replies[1].is_error,true);
    assert.ok(!JSON.stringify(isolated.requests).includes(content));
    assert.equal((await f.request(notes+'/'+note.id,'DELETE')).status,200);
    const deleted=await f.run(check);
    assert.deepEqual(deleted.replies[0].value.hits,[]);
    assert.equal(deleted.replies[1].is_error,true);
    assert.ok(!JSON.stringify(deleted.requests).includes(content));
  }finally{await f.close();}
});

test('Desk Rust recall checks current managed revisions on both search and direct read',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const root=join(f.desk.sharedEnvironment(f.session.user.id),'library','knowledge');
    mkdirSync(join(root,'notes'),{recursive:true});
    const revision=(id:string,text:string,status='observed')=>{
      const body='DeskMarker '+text,hash=sha256(body),path=`notes/${id}-${hash}.md`;
      writeFileSync(join(root,path),body);
      return {id,title:id,path,sha256:hash,status};
    };
    const revoked=revision('n1','withdrawn','revoked'),changed=revision('n2','original');
    const old=revision('n3','superseded'),current=revision('n3','current');
    writeFileSync(join(root,changed.path),'DeskMarker tampered');
    const entries=[revoked,changed,current];
    writeFileSync(join(root,'INDEX.md'),`<!-- handwave-knowledge-v1:begin -->\n<!-- manifest:${JSON.stringify(entries)} -->\n<!-- handwave-knowledge-v1:end -->\n`);
    const {replies}=await f.run([searchNote('DeskMarker'),readNote(current.path),readNote(revoked.path),readNote(changed.path),readNote(old.path)]);
    const [search,read,...rejected]=replies;
    assert.equal(search.is_error,false);
    assert.equal(search.value.partial,true);
    assert.equal(search.value.unavailable,1,'only the changed active body is unreadable');
    assert.deepEqual(search.value.hits.map((hit:any)=>hit.path),[current.path]);
    assert.equal(search.value.hits[0].sha256,current.sha256);
    assert.equal(read.is_error,false);
    assert.equal(read.value.status,'observed');
    assert.equal(read.value.content,'DeskMarker current');
    assert.equal(read.value.sha256,current.sha256);
    for(const denial of rejected){
      assert.equal(denial.is_error,true);
      assert.ok(!JSON.stringify(denial.value).includes('DeskMarker'));
    }
  }finally{await f.close();}
});

test('Desk Rust recall bounds escaped text and many hits in the actual provider request',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const title='预算检查',content='长笔记'+('"\n\\💡'.repeat(2400));
    const body=`# ${title}\n\n${content}\n`;
    const dir=join(f.desk.sharedEnvironment(f.session.user.id),'library','knowledge','reach-notes');
    mkdirSync(dir,{recursive:true});
    for(let i=0;i<20;i++)writeFileSync(join(dir,i.toString(16).padStart(16,'0')+'.md'),body);
    const {id,replies}=await f.run([{name:'reach_memory_search',arguments:{query:'长笔记',limit:20}},readNote('reach-notes/0000000000000000.md')]);
    const [search,read]=replies.map(reply=>reply.value);
    assert.ok(search.partial&&search.count>0&&search.count<20);
    assert.equal(search.count,search.hits.length);
    assert.ok(read.truncated&&read.content.length>0&&body.startsWith(read.content));
    assert.equal(read.totalBytes,Buffer.byteLength(body));
    assert.equal(read.sha256,sha256(body));
    const task=f.desk.store.turn(f.session.user.id,id).task_id;
    const log=readFileSync(join(f.config.stateDirectory,'tasks',task,'evidence','run-1-events.jsonl'),'utf8');
    const ready=log.trim().split('\n').map(line=>JSON.parse(line).event)
      .filter(event=>event.type==='context_status'&&event.status==='ready');
    assert.equal(ready.length,2);
    assert.equal(ready[1].projection_limit_bytes,13312);
    assert.ok(ready[1].projection_json_bytes<=ready[1].projection_limit_bytes);
  }finally{await f.close();}
});

test('Desk Rust recall fits two history reads without changing hashes or splitting UTF-8',{skip:!binary,timeout:90000},async()=>{
  const question='Cedar 设备的维修记录 '+ '例证'.repeat(730);
  let step=0,receipt:{id:string;hash:string;bytes:number}|undefined;
  const f=await fixture(false,(input)=>{
    step++;
    if(step===1)return [{name:'history_search',arguments:{query:'Cedar'}}];
    if(step===2){
      const page=JSON.parse(input.messages.filter((m:any)=>m.role==='tool').at(-1).content);
      receipt=page.matches.find((m:any)=>m.id==='raw-1');
      if(receipt){
        const {id,hash}=receipt;
        return [0,1].map(offset=>({name:'history_read',arguments:{id,hash,offset}}));
      }
    }
    return 'Done.';
  });
  try{
    const id=randomUUID(),conversation=await f.create();
    await consume(await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id,content:question,maxRuns:1}));
    assert.equal(f.desk.store.turn(f.session.user.id,id).status,'completed');
    assert.equal(step,3);
    assert.ok(receipt);
    const reads=f.requests.at(-1).messages.filter((m:any)=>m.role==='tool').slice(-2).map((m:any)=>JSON.parse(m.content));
    for(const [offset,page] of reads.entries()){
      assert.equal(page.id,receipt.id);
      assert.equal(page.hash,receipt.hash);
      assert.equal(page.bytes,receipt.bytes);
      assert.equal(page.truncated,true);
      assert.equal(page.offset,offset);
      assert.equal(page.next_offset,offset+Buffer.byteLength(page.text));
      assert.ok(page.next_offset<page.bytes&&page.text.includes('Cedar')&&!page.text.includes('�'));
    }
  }finally{await f.close();}
});

test('Desk Rust recall folds repeated evidence only when the projection fills',{skip:!binary,timeout:90000},async()=>{
  const terms=['Nimbus','磁盘','存储空间','照片存不下','Nimbus 照片'];
  let step=0;
  const f=await fixture(false,()=>step<terms.length?[searchNote(terms[step++])]:'Done.');
  try{
    for(let i=0;i<4;i++){
      const saved=await f.request('/api/v1/desk/memory/notes','POST',{
        title:'设备：Nimbus',content:'磁盘容量不足时归档旧日志。记录 '+i+'\n'+'现场核对已经完成。'.repeat(30),
      });
      assert.equal(saved.status,201);
    }
    const id=randomUUID(),conversation=await f.create();
    await consume(await f.request('/api/v1/desk/conversations/'+conversation+'/messages','POST',
      {id,content:'设备 Nimbus 连新照片都存不下，之前怎么处理？',maxRuns:1}));
    const turn=f.desk.store.turn(f.session.user.id,id);
    assert.equal(turn.status,'completed');
    assert.equal(f.requests.length,terms.length+1);
    const root=join(f.config.stateDirectory,'tasks',turn.task_id);
    const review=JSON.parse(readFileSync(join(root,'reply-review.json'),'utf8'));
    assert.equal(review.externalTools,terms.length);
    for(const [i,term] of terms.entries()){
      const delivered=f.requests[i+1].messages.filter((m:any)=>m.role==='tool');
      const last=JSON.parse(delivered.at(-1).content);
      assert.equal(last.query,term);
      assert.equal(last.count,4);
      assert.ok(last.hits.every((h:any)=>h.sha256.length===64&&h.snippet.includes('归档旧日志')));
    }
    const final=f.requests.at(-1).messages.filter((m:any)=>m.role==='tool');
    assert.ok(final.length>0&&final.length<terms.length);
    const log=readFileSync(join(root,'evidence','run-1-events.jsonl'),'utf8');
    const ready=log.trim().split('\n').map(line=>JSON.parse(line).event).filter(e=>e.type==='context_status'&&e.status==='ready');
    assert.equal(ready.length,terms.length+1);
    assert.ok(ready.every(e=>e.projection_limit_bytes===13312&&e.projection_json_bytes<=e.projection_limit_bytes));
  }finally{await f.close();}
});

test('Desk Rust recall keeps repeated journal searches within the projection after evidence is withdrawn',{skip:!binary,timeout:90000},async()=>{
  const question='设备 Cedar 更新失败了。至少有两个任务支持的处理办法是什么？';
  const history={name:'history_search',arguments:{query:'Cedar'}};
  const rounds=[
    [searchNote('Cedar'),{name:'session_memory_search',arguments:{query:'Cedar'}}],
    [searchNote('Cedar 更新失败'),history],
    [searchNote('Cedar 恢复'),history],
    [searchNote('WP-'),{name:'session_memory_search',arguments:{query:'Cedar'}}],
    [searchNote('设备')],
  ];
  let step=0;
  const f=await fixture(false,()=>rounds[step++]??'依据不足');
  try{
    for(const task of ['WP-11','WP-12']){
      const saved=await f.request('/api/v1/desk/memory/notes','POST',{
        title:'设备：Cedar',content:'任务：'+task+'\n条件：更新失败\n措施：离线恢复\n结果：成功',
      });
      assert.equal(saved.status,201);
      const {note}=await saved.json() as {note:{id:string}};
      if(task==='WP-12')assert.ok((await f.request('/api/v1/desk/memory/notes/'+note.id,'DELETE')).ok);
    }
    const id=randomUUID(),conversation=await f.create();
    await consume(await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id,content:question,maxRuns:1}));
    const turn=f.desk.store.turn(f.session.user.id,id);
    const root=join(f.config.stateDirectory,'tasks',turn.task_id);
    const outcome=JSON.parse(readFileSync(join(root,'result.json'),'utf8')).outcome;
    assert.equal(turn.status,'completed',outcome.detail);
    assert.equal(step,6);
    const tools=f.requests.at(-1).messages.filter((m:any)=>m.role==='tool').map((m:any)=>JSON.parse(m.content));
    assert.equal(tools.filter((v:any)=>v.hits).length,5);
    assert.ok(tools.some((v:any)=>v.hits?.some((h:any)=>h.supporting_tasks===1)));
    assert.ok(tools.every((v:any)=>!v.hits?.some((h:any)=>h.lesson)));
    assert.ok(f.requests[3].messages.some((m:any)=>m.role==='tool'&&JSON.parse(m.content).excerpts_omitted));
    const log=readFileSync(join(root,'evidence','run-1-events.jsonl'),'utf8');
    const ready=log.trim().split('\n').map(line=>JSON.parse(line).event).filter(e=>e.type==='context_status'&&e.status==='ready');
    assert.equal(ready.length,6);
    assert.ok(ready.every(e=>e.projection_limit_bytes===13312&&e.projection_json_bytes<=e.projection_limit_bytes));
  }finally{await f.close();}
});

test('Desk Rust recall keeps the memory tool declaration on reviewed continuation',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const disabled=await f.run([],{memory:false});
    // A modified request must not silently re-enable tools or consume the continuation.
    const task=f.desk.store.turn(f.session.user.id,disabled.id).task_id;
    const root=join(f.config.stateDirectory,'tasks',task),path=join(root,'request.json');
    const original=readFileSync(path),changed=JSON.parse(original.toString('utf8'));
    changed.run.tools.push({name:'reach_memory_read'});
    writeFileSync(path,JSON.stringify(changed));
    const denied=await f.request(`/api/v1/desk/messages/${disabled.id}/continue`,'POST',{
      id:randomUUID(),feedback:'Check again.',expectedReleasedSha256:sha256(readFileSync(join(root,'evidence','released.json'))),
    });
    assert.equal(denied.status,409);
    assert.match(await denied.text(),/desk_continue_tools_mismatch/);
    assert.equal(f.requests.length,1);
    writeFileSync(path,original);
    await f.run([],{previous:disabled.id,memory:false});
    const enabled=await f.run([]);
    const continued=await f.run([searchNote('unused')],{previous:enabled.id});
    assert.equal(continued.replies[0].is_error,false);
    assert.deepEqual(continued.replies[0].value.hits,[]);
  }finally{await f.close();}
});

test('Desk Rust recall scopes a generic tool query and direct reads to the device in the user question',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const device=await f.saveNote('设备：Atlas','端口：1234');
    const project=await f.saveNote('项目：Atlas','端口：2345');
    const person=await f.saveNote('人员：Atlas','端口：3456');
    const {replies,requests}=await f.run([
      searchNote('端口'),readNote(device.path),readNote(project.path),readNote(person.path),
    ],{content:'设备 Atlas 的端口是多少'});
    const [search,allowed,...denied]=replies;
    assert.equal(search.is_error,false);
    const result:MemorySearchResult=search.value;
    assert.deepEqual(result.hits.map(hit=>hit.path),[device.path]);
    assert.match(result.hits[0].snippet,/端口：1234/);
    assert.equal(allowed.is_error,false);
    assert.equal(allowed.value.content,device.body);
    for(const reply of denied)assert.equal(reply.is_error,true);
    assert.doesNotMatch(JSON.stringify(requests),/端口：(2345|3456)/);
  }finally{await f.close();}
});

test('Desk Rust recall supersedes an older fact and withholds both equally dated conflicting notes',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const question={content:'设备 Saffron 的端口是多少'};
    const old=await f.saveNote('初始设置','设备：Saffron\n端口：8111\n生效日期：2025-01-01');
    const [original]=(await f.run([readNote(old.path)],question)).replies;
    assert.equal(original.value.content,old.body);
    const current=await f.saveNote('更新设置','设备：Saffron\n端口：8222\n生效日期：2025-02-01');
    const updated=await f.run([searchNote('端口'),readNote(old.path),readNote(current.path)],question);
    const [search,obsolete,active]=updated.replies;
    assert.equal(search.is_error,false);
    const result:MemorySearchResult=search.value;
    assert.deepEqual(result.hits.map(hit=>hit.path),[current.path]);
    assert.equal(obsolete.is_error,true);
    assert.equal(active.value.content,current.body);
    assert.doesNotMatch(JSON.stringify(updated.requests),/端口：8111/);

    const other=await f.saveNote('复核记录','设备：Saffron\n端口：8333\n生效日期：2025-02-01');
    const disputed=await f.run([searchNote('端口'),readNote(current.path),readNote(other.path),readNote(old.path)],question);
    const [conflict,...denied]=disputed.replies;
    assert.equal(conflict.is_error,false);
    const {hits,conflicts}:MemorySearchResult=conflict.value;
    assert.deepEqual(hits,[]);
    assert.equal(conflicts?.length,1);
    assert.match(conflicts[0].subject,/Saffron/i);
    assert.equal(conflicts[0].field,'端口');
    assert.deepEqual(new Set(conflicts[0].paths),new Set([current.path,other.path]));
    for(const reply of denied)assert.equal(reply.is_error,true);
    assert.doesNotMatch(JSON.stringify(disputed.requests),/端口：(8111|8222|8333)/);
  }finally{await f.close();}
});

test('Desk Rust recall withdraws a cross-task lesson after one saved report is deleted',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const report=(task:string)=>f.saveNote('设备：Saffron',`任务：${task}\n条件：更新失败\n措施：离线恢复\n结果：成功`);
    const first=await report('CASE-1'),second=await report('CASE-2');
    const question={content:'设备 Saffron 更新失败怎么办'};
    const [search]=(await f.run([searchNote('更新失败')],question)).replies;
    assert.equal(search.is_error,false);
    const result:MemorySearchResult=search.value;
    const lesson=result.hits.find(hit=>hit.lesson)?.lesson;
    assert.ok(lesson);
    assert.equal(result.hits[0].supporting_tasks,2);
    assert.equal(lesson.condition,'更新失败');
    assert.equal(lesson.action,'离线恢复');
    assert.equal(lesson.sources.length,2);
    assert.equal(new Set(lesson.sources.map(source=>source.task)).size,2);
    for(const source of lesson.sources)assert.match(source.task,/^[a-f0-9]{64}$/);
    assert.deepEqual(new Map(lesson.sources.map(source=>[source.path,source.sha256])),
      new Map([first,second].map(note=>[note.path,sha256(note.body)])));

    assert.equal((await f.request('/api/v1/desk/memory/notes/'+second.id,'DELETE')).status,200);
    const {replies,requests}=await f.run([searchNote('更新失败')],question);
    assert.equal(replies[0].is_error,false);
    const remaining:MemorySearchResult=replies[0].value;
    assert.deepEqual(remaining.hits.map(hit=>hit.path),[first.path]);
    assert.equal(remaining.hits[0].lesson,undefined);
    assert.equal(remaining.hits[0].supporting_tasks,1);
    assert.ok(!JSON.stringify(requests).includes(second.path));
    assert.ok(!JSON.stringify(requests).includes('CASE-2'));
  }finally{await f.close();}
});

test('Desk Rust recall stops resolving a removed device alias on both search and direct read',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const title='设备：Alder';
    const device=await f.saveNote(title,'别名：青松\n端口：7421');
    const other=await f.saveNote('设备：Birch','别名：白桦\n端口：8532');
    const question={content:'设备青松的端口是多少？'};
    const calls=[searchNote('青松 端口'),readNote(device.path)];
    const before=await f.run(calls,question);
    const [search,read]=before.replies;
    assert.equal(search.is_error,false);
    const result:MemorySearchResult=search.value;
    assert.deepEqual(result.hits.map(hit=>hit.path),[device.path]);
    assert.equal(read.is_error,false);
    assert.equal(read.value.content,device.body);
    assert.ok(!JSON.stringify(before.requests).includes(other.path));
    assert.doesNotMatch(JSON.stringify(before.requests),/端口：8532/);

    // Same device, path and port. Only its alias changes.
    const content='别名：银杉\n端口：7421';
    const renamed=await f.request('/api/v1/desk/memory/notes/'+device.id,'PUT',{title,content});
    assert.equal(renamed.status,200);
    const {note}=await renamed.json() as {note:{id:string;content:string}};
    assert.equal(note.id,device.id);
    assert.equal(note.content.trimEnd(),content);
    const after=await f.run(calls,question);
    const [stale,denied]=after.replies;
    assert.equal(stale.is_error,false);
    assert.deepEqual(stale.value.hits,[]);
    assert.equal(denied.is_error,true);
    assert.doesNotMatch(JSON.stringify(after.requests),/端口：(7421|8532)|银杉/);
  }finally{await f.close();}
});

test('Desk Rust recall keeps the original symptom on broad retries and reads after deletion',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const network=await f.saveNote('设备：Raven7','无法连接时优先排查网线是否松动。\n核验码：NET347');
    const disk=await f.saveNote('设备：Raven7','磁盘容量不足时归档历史日志。\n核验码：DISK925');
    const question={content:'设备 Raven7 上不了网了，该从哪儿查起？只回复对应记录的核验码。'};
    const before=await f.run([searchNote('Raven7')],question);
    assert.deepEqual((before.replies[0].value as MemorySearchResult).hits.map(hit=>hit.path),[network.path]);
    assert.equal((await f.request('/api/v1/desk/memory/notes/'+network.id,'DELETE')).status,200);
    // Replay the permissive retry observed after four narrower searches failed.
    const after=await f.run([searchNote('设备 记录 核验码'),readNote(disk.path)],question);
    const [search,read]=after.replies;
    assert.equal(search.is_error,false);
    assert.equal((search.value as MemorySearchResult).count,0);
    assert.equal(read.is_error,true);
    assert.doesNotMatch(JSON.stringify(after.requests),/NET347|DISK925/);
    const storage=await f.run([readNote(disk.path)],{content:'设备 Raven7 没有地方放新文件了。'});
    assert.equal(storage.replies[0].value.content,disk.body);
  }finally{await f.close();}
});

test('Desk Rust recall requires a current project owner link to retrieve the owner email',{skip:!binary,timeout:90000},async()=>{
  const f=await recallFixture();
  try{
    const project=await f.saveNote('项目：Iris','负责人：Lin');
    const owner=await f.saveNote('人员：Lin','邮箱：lin@example.test');
    const other=await f.saveNote('人员：Mira','邮箱：mira@example.test');
    const question={content:'项目 Iris 的负责人邮箱是什么？'};
    const before=await f.run([searchNote('邮箱')],question);
    const [search]=before.replies;
    assert.equal(search.is_error,false);
    const result:MemorySearchResult=search.value;
    const paths=new Set(result.hits.map(hit=>hit.path));
    assert.ok(paths.has(project.path));
    assert.ok(paths.has(owner.path));
    assert.ok(!JSON.stringify(before.requests).includes(other.path));
    assert.doesNotMatch(JSON.stringify(before.requests),/人员：Mira|mira@example\.test/i);

    // Only remove the relationship. The owner's note is still saved and readable in the panel.
    const notes='/api/v1/desk/memory/notes/';
    assert.equal((await f.request(notes+project.id,'DELETE')).status,200);
    assert.equal((await f.request(notes+owner.id)).status,200);
    const after=await f.run([searchNote('邮箱'),readNote(owner.path)],question);
    const [unlinked,denied]=after.replies;
    assert.equal(unlinked.is_error,false);
    const remaining:MemorySearchResult=unlinked.value;
    assert.ok(!remaining.hits.some(hit=>hit.path===owner.path||hit.path===other.path));
    assert.equal(denied.is_error,true);
    assert.doesNotMatch(JSON.stringify(after.requests),/(lin|mira)@example\.test/i);
  }finally{await f.close();}
});

test('Desk streams actual native output, deduplicates POST and retains one Session across two tasks',{skip:!binary,timeout:60000},async()=>{
  const f=await fixture(true);
  try{
    const conversation=await f.create(),id=randomUUID(),path=`/api/v1/desk/conversations/${conversation}/messages`,input={id,content:'First native message'};
    let liveDelta=false;
    const first=await f.request(path,'POST',input);
    const a=consume(first,item=>{if(item.event==='delta'&&item.text===firstDelta){assert.ok(!f.finished.has(1));liveDelta=true;f.release(1);}});
    const b=consume(await f.request(path,'POST',input));
    const [one,two]=await Promise.all([a,b]);
    assert.equal(f.requests.length,1);assert.ok(liveDelta,'text must arrive before native Task settlement');
    assert.equal(one.at(-1).status,'completed',JSON.stringify(one));assert.equal(two.at(-1).output,firstDelta+'回答 1');
    assert.equal(f.desk.store.turn(f.session.user.id,id).cancel_requested,0,'normal stream completion must not cancel the Task');
    assert.equal((await f.request(path,'POST',{...input,content:'changed'})).status,409);
    const secondId=randomUUID();
    const secondResponse=await f.request(path,'POST',{id:secondId,content:'Second native message',options:{memory:false}});
    const second=await consume(secondResponse,item=>{if(item.event==='delta'&&item.text===firstDelta){assert.ok(!f.finished.has(2));f.release(2);}});
    assert.equal(second.at(-1).status,'completed',JSON.stringify(second));assert.equal(f.requests.length,2);
    const users=f.requests[1].messages.filter((m:any)=>m.role==='user');
    assert.ok(JSON.stringify(users).includes('First native message'));assert.ok(JSON.stringify(users).includes('Second native message'));
    assert.equal(users.filter((m:any)=>m.content==='First native message').length,1,'history must not be replayed as a new prompt');
    const sessionTools=['experience_propose','experience_search','history_read','history_search','memory_propose',
      'reference_read','reference_search','session_memory_read','session_memory_search','task_update'];
    assert.deepEqual(f.requests[0].tools.map((tool:any)=>tool.function.name).sort(),
      [...sessionTools,'reach_memory_read','reach_memory_search'].sort(),
      'default cloud turn exposes only Core Session tools and Reach read-only memory tools');
    assert.deepEqual(f.requests[1].tools.map((tool:any)=>tool.function.name).sort(),sessionTools,
      'disabling Reach memory for the next turn exposes only Core Session tools');
    const original=await (await f.request('/api/v1/desk/messages/'+id)).json();assert.equal((original as any).output,firstDelta+'回答 1');
    writeFileSync(join(f.root,'asserted.json'),JSON.stringify({first:one,second,liveDelta,providerCalls:f.requests.length},null,2));
  }finally{await f.close();}
});

test('Desk reconciles actual candidate persistence, failed proposal and Session reads before continuing',{skip:!binary,timeout:60000},async()=>{
  const f=await fixture(false,[{name:'memory_propose',arguments:{kind:'fact',text:'This is an unadopted local candidate.',source_ids:['ref-1']}},{name:'memory_propose',arguments:{kind:'fact',text:'Must not persist without a source.',source_ids:['ref-missing']}},{name:'reference_read',arguments:{id:'ref-1'}},{name:'history_search',arguments:{query:'proposal'}}]);
  try{
    const conversation=await f.create(),id=randomUUID(),path=`/api/v1/desk/conversations/${conversation}/messages`;
    const reading=consume(await f.request(path,'POST',{id,content:'wait proposal receipt then cancellation'}));
    await until(()=>f.desk.store.events(f.session.user.id,id,0),rows=>rows.some(row=>row.kind==='delta'));
    await f.request('/api/v1/desk/messages/'+id+'/cancel','POST',{});const events=await reading;assert.equal(events.at(-1).status,'cancelled');
    const turn=f.desk.store.turn(f.session.user.id,id);assert.equal(f.desk.store.conversation(f.session.user.id,conversation).blocked,0);
    const root=join(f.config.stateDirectory,'tasks',turn.task_id),review=JSON.parse(readFileSync(join(root,'effects-review.json'),'utf8'));
    assert.deepEqual(review.effects.calls.map((c:any)=>c.effect),['persisted-candidate','absent','native-receipt','native-receipt']);
    const context=JSON.parse(readFileSync(join(f.config.stateDirectory,'sessions',conversation,'session.context.json'),'utf8'));
    assert.equal(context.memories.length,1);assert.equal(context.memories[0].status,'candidate');assert.equal(context.memories[0].adoption,null);
    const adopt=await consume(await f.request(path,'POST',{id:randomUUID(),content:'/memory accept mem-1'}));assert.equal(adopt.at(-1).status,'completed');assert.equal(f.requests.length,2);
    const corrected=await consume(await f.request(path,'POST',{id:randomUUID(),content:'/reference correct ref-1 Replacement source from the user.'}));assert.equal(corrected.at(-1).status,'completed');assert.equal(f.requests.length,2);
    const afterCommandId=randomUUID(),afterCommand=consume(await f.request(path,'POST',{id:afterCommandId,content:'wait after management effects'}));
    await until(()=>f.requests.length,n=>n===3);await f.request('/api/v1/desk/messages/'+afterCommandId+'/cancel','POST',{});await afterCommand;
    assert.equal(f.desk.store.conversation(f.session.user.id,conversation).blocked,0,'already accepted memory and corrected source survive a later cancellation');
    const next=await consume(await f.request(path,'POST',{id:randomUUID(),content:'Continue using the original receipt history.'}));
    assert.equal(next.at(-1).status,'completed');assert.equal(f.requests.length,4);assert.ok(JSON.stringify(f.requests[3].messages).includes('Replacement source from the user.'));
    writeFileSync(join(f.root,'proposal-asserted.json'),JSON.stringify({review,next,providerCalls:f.requests.length},null,2));
  }finally{await f.close();}
});

test('Desk disconnect and explicit stop reconcile native effects and continue the original Session',{skip:!binary,timeout:60000},async()=>{
  const f=await fixture();
  try{
    const conversation=await f.create(),id=randomUUID(),controller=new AbortController();
    const response=await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id,content:'wait until stopped'},f.session.token,controller.signal);
    const reading=consume(response).catch(()=>[]);
    await until(()=>f.desk.store.events(f.session.user.id,id,0),rows=>rows.some(row=>row.kind==='delta'));
    controller.abort();await reading;
    const done=await until(()=>f.desk.store.turn(f.session.user.id,id),turn=>!['starting','running','cancelling'].includes(turn.status));
    assert.equal(done.cancel_requested,1);assert.equal(done.status,'cancelled');assert.equal(f.requests.length,1);
    assert.equal(f.desk.store.conversation(f.session.user.id,conversation).blocked,0);
    assert.ok(done.close_intent_json);assert.ok(done.close_result_json);assert.ok(done.output.includes(firstDelta));
    const next=await consume(await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id:randomUUID(),content:'continue the original session'}));
    assert.equal(next.at(-1).status,'completed');assert.equal(f.requests.length,2);
    assert.ok(JSON.stringify(f.requests[1].messages).includes('wait until stopped'),'the next Task uses original native history');
    const retry=await consume(await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id,content:'wait until stopped'}));assert.equal(retry.at(-1).status,'cancelled');assert.equal(f.requests.length,2);
    const other=await f.create(),otherId=randomUUID(),otherResponse=await f.request(`/api/v1/desk/conversations/${other}/messages`,'POST',{id:otherId,content:'wait explicit cancel'}),otherReading=consume(otherResponse);
    await until(()=>f.requests.length,n=>n===3);
    assert.equal((await f.request('/api/v1/desk/messages/'+otherId+'/cancel','POST',{})).status,202);
    assert.equal((await otherReading).at(-1).status,'cancelled');
    assert.equal(f.desk.store.conversation(f.session.user.id,other).blocked,0);
    writeFileSync(join(f.root,'cancel-asserted.json'),JSON.stringify({first:done,originalRequests:f.requests.length},null,2));
  }finally{await f.close();}
});

test('Desk reconciles real summary and unadopted summary candidates on cancellation',{skip:!binary,timeout:90000},async()=>{
  const f=await fixture();
  try{
    const conversation=await f.create(),path=`/api/v1/desk/conversations/${conversation}/messages`;
    for(let n=0;n<2;n++){const done=await consume(await f.request(path,'POST',{id:randomUUID(),content:'Original source '+n+' '+String(n).repeat(3400)}));assert.equal(done.at(-1).status,'completed');}
    const id=randomUUID(),reading=consume(await f.request(path,'POST',{id,content:'wait after summary '+ 's'.repeat(3400)}));
    await until(()=>f.desk.store.events(f.session.user.id,id,0),rows=>rows.some(row=>row.kind==='delta'));
    await f.request('/api/v1/desk/messages/'+id+'/cancel','POST',{});await reading;
    const turn=f.desk.store.turn(f.session.user.id,id);assert.equal(f.desk.store.conversation(f.session.user.id,conversation).blocked,0);
    const context=JSON.parse(readFileSync(join(f.config.stateDirectory,'sessions',conversation,'session.context.json'),'utf8'));
    assert.equal(context.summary?.run,turn.run_id);assert.ok(context.memories.length>0);assert.ok(context.memories.every((m:any)=>m.status==='candidate'&&m.adoption===null));
    const review=JSON.parse(readFileSync(join(f.config.stateDirectory,'tasks',turn.task_id,'effects-review.json'),'utf8'));assert.equal(review.effects.context.summaryChanged,true);
    const next=await consume(await f.request(path,'POST',{id:randomUUID(),content:'Continue the compacted original conversation.'}));assert.equal(next.at(-1).status,'completed');
    writeFileSync(join(f.root,'summary-asserted.json'),JSON.stringify({review,summary:context.summary,candidates:context.memories,providerCalls:f.requests.length},null,2));
  }finally{await f.close();}
});

test('Desk cookie CSRF, account ownership, logout and expiry use the Reach session',{skip:!binary,timeout:60000},async()=>{
  const f=await fixture();
  try{
    const conversation=await f.create();
    const user=f.store.db.prepare('SELECT * FROM users LIMIT 1').get() as any;
    f.store.db.prepare('INSERT INTO users VALUES(?,?,?,?)').run(randomUUID(),'another',user.salt,user.password_hash);
    const foreign=f.store.login('another','controlled-desk-password');
    assert.equal((await f.request('/api/v1/desk/conversations/'+conversation,'GET',undefined,foreign.token)).status,404);
    assert.equal((await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id:randomUUID(),content:'not owned'},foreign.token)).status,404);
    const cookieHeaders={cookie:'reach_session='+f.session.token,origin:'http://127.0.0.1','content-type':'application/json'};
    assert.equal((await fetch(f.base+'/api/v1/desk/conversations',{method:'POST',headers:cookieHeaders,body:JSON.stringify({id:randomUUID()})})).status,403);
    const firstId=randomUUID();
    const first=consume(await fetch(f.base+`/api/v1/desk/conversations/${conversation}/messages`,{method:'POST',headers:{...cookieHeaders,'x-reach-csrf':f.session.csrf},body:JSON.stringify({id:firstId,content:'wait logout'})}));
    const secondSession=f.store.login('desk-test','controlled-desk-password'),otherConversation=randomUUID(),secondId=randomUUID();
    assert.equal((await f.request('/api/v1/desk/conversations','POST',{id:otherConversation},secondSession.token)).status,201);
    const second=consume(await f.request(`/api/v1/desk/conversations/${otherConversation}/messages`,'POST',{id:secondId,content:'wait expiry'},secondSession.token));
    await until(()=>f.requests.length,n=>n===2);
    assert.equal((await f.request('/api/v1/auth/logout','POST',{})).status,200);await first;
    const one=await until(()=>f.desk.store.turn(f.session.user.id,firstId),turn=>!['starting','running','cancelling'].includes(turn.status));assert.equal(one.status,'cancelled');
    assert.equal(f.desk.store.turn(f.session.user.id,secondId).cancel_requested,0,'another login of the same account must retain its own running task');
    f.expire();await second;
    const two=await until(()=>f.desk.store.turn(f.session.user.id,secondId),turn=>!['starting','running','cancelling'].includes(turn.status));assert.equal(two.status,'cancelled');
    assert.equal((await f.request('/api/v1/desk/conversations','GET',undefined,secondSession.token)).status,401);
    writeFileSync(join(f.root,'auth-asserted.json'),JSON.stringify({logout:one.status,expiry:two.status,providerCalls:f.requests.length}));
  }finally{await f.close();}
});

test('Desk process crash preserves original task identity and restart never resubmits it',{skip:!binary,timeout:90000},async()=>{
  const f=await fixture();let child:ReturnType<typeof spawn>|undefined;
  const environment={...process.env,REACH_PORT:'0',REACH_DEVELOPMENT:'1',REACH_LISTEN_HOST:'127.0.0.1',REACH_PUBLIC_ORIGIN:'http://127.0.0.1',REACH_DATA_DIR:join(f.root,'process-reach'),REACH_BOOTSTRAP_USERNAME:'process-desk',REACH_BOOTSTRAP_PASSWORD:'controlled-process-password',REACH_DESK_STATE_DIR:join(f.root,'process-desk'),REACH_DESK_SIDECAR:binary!,REACH_DESK_ENDPOINT:f.config.endpoint,REACH_DESK_MODEL:'desk-fixture',REACH_DESK_MODEL_TOKEN:'controlled-desk-token',REACH_DESK_LOOPBACK_RELAY:'1'};
  async function launch(){
    child=spawn(process.execPath,['platform/src/main.ts'],{cwd:resolve('.'),windowsHide:true,env:environment,stdio:['ignore','pipe','pipe']});
    let errors='';child.stderr!.on('data',chunk=>{errors+=chunk;writeFileSync(join(f.root,'process-stderr.log'),errors);});
    const lines=createInterface({input:child.stdout!});let base='';const deadline=setTimeout(()=>child?.kill(),15000);
    try{for await(const line of lines){const event=JSON.parse(line);if(event.event==='reach_listening'){base=`http://127.0.0.1:${event.port}`;break;}}}finally{clearTimeout(deadline);lines.close();}
    assert.ok(base,errors);return base;
  }
  async function crash(){if(child&&child.exitCode===null&&child.signalCode===null){const stopped=once(child,'exit');if(process.platform==='win32')spawnSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});else child.kill('SIGKILL');await stopped;}}
  try{
    let base=await launch();
    const login=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'process-desk',password:'controlled-process-password'})});assert.equal(login.status,200);const token=(await login.json() as any).token;
    const request=(path:string,method='GET',data?:unknown)=>fetch(base+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});
    const conversation=randomUUID(),id=randomUUID(),path=`/api/v1/desk/conversations/${conversation}/messages`,input={id,content:'wait crash'};
    assert.equal((await request('/api/v1/desk/conversations','POST',{id:conversation})).status,201);
    const original=consume(await request(path,'POST',input)).catch(()=>[]);
    await until(()=>f.requests.length,n=>n===1);const before=await(await request('/api/v1/desk/messages/'+id)).json() as any;
    await crash();await original;base=await launch();
    const after=await(await request('/api/v1/desk/messages/'+id)).json() as any;assert.equal(after.status,'unknown');assert.equal(after.taskId,before.taskId);assert.equal(after.runId,before.runId);
    const retry=await consume(await request(path,'POST',input));assert.equal(retry.at(-1).status,'unknown');assert.equal(f.requests.length,1);
    assert.equal((await request(path,'POST',{id:randomUUID(),content:'blocked original session'})).status,409);
    const freshConversation=randomUUID();assert.equal((await request('/api/v1/desk/conversations','POST',{id:freshConversation})).status,201);
    const fresh=await consume(await request(`/api/v1/desk/conversations/${freshConversation}/messages`,'POST',{id:randomUUID(),content:'fresh explicit conversation'}));assert.equal(fresh.at(-1).status,'completed');assert.equal(f.requests.length,2);
    writeFileSync(join(f.root,'process-asserted.json'),JSON.stringify({before,after,providerCalls:f.requests.length},null,2));
  }finally{await crash();await f.close('process-desk');}
});

test('Desk close joins an active reply, closes its SSE and is idempotent',{skip:!binary,timeout:45000},async()=>{
  const f=await fixture();
  try{
    const conversation=await f.create(),id=randomUUID();const response=await f.request(`/api/v1/desk/conversations/${conversation}/messages`,'POST',{id,content:'wait shutdown'}),reading=consume(response).catch(()=>[]);
    await until(()=>f.requests.length,n=>n===1);
    await Promise.all([f.desk.close(),f.desk.close()]);await reading;
    assert.equal((await f.request('/api/v1/desk/conversations')).status,503);
  }finally{await f.close();}
});

test('Desk restarts after joined second close before database release without resetting attempt budget',{skip:!binary,timeout:90000},async()=>{
  const f=await fixture();let child:ReturnType<typeof spawn>|undefined;
  const script=join(f.root,'crash-after-close.mjs'),state=join(f.root,'restart-desk');
  writeFileSync(script,`import {DeskHost} from ${JSON.stringify(pathToFileURL(resolve('platform/src/host.ts')).href)};
import {ReachStore} from ${JSON.stringify(pathToFileURL(resolve('src/service/store.ts')).href)};
import {reachServer} from ${JSON.stringify(pathToFileURL(resolve('src/service/server.ts')).href)};
const desk=new DeskHost(${JSON.stringify({...f.config,stateDirectory:state})});
if(process.env.LOCAL_CRASH_CAS==='1')desk.store.completeSettlement=(id)=>{const t=desk.store.db.prepare('SELECT close_attempts FROM turns WHERE id=?').get(id);if(t.close_attempts===2)process.exit(37);return false;};
const store=new ReachStore(${JSON.stringify(join(f.root,'restart-reach.sqlite'))});store.bootstrap('restart-test','local-restart-password');
const server=reachServer({store,desk,publicOrigin:'http://127.0.0.1',allowInsecureLoopback:true});server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));`);
  async function launch(crash:boolean){child=spawn(process.execPath,[script],{windowsHide:true,env:{...process.env,LOCAL_CRASH_CAS:crash?'1':'0'},stdio:['ignore','pipe','pipe']});let errors='';child.stderr!.on('data',b=>{errors+=b;writeFileSync(join(f.root,'restart-stderr.log'),errors);});const lines=createInterface({input:child.stdout!});const timeout=setTimeout(()=>child?.kill(),15000);try{for await(const line of lines){const v=JSON.parse(line);if(v.port)return `http://127.0.0.1:${v.port}`;}throw Error(errors||'restart process unavailable');}finally{clearTimeout(timeout);lines.close();}}
  try{
    let base=await launch(true);const login=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'restart-test',password:'local-restart-password'})});const token=(await login.json() as any).token;
    const request=(path:string,method='GET',body?:unknown)=>fetch(base+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const conversation=randomUUID(),id=randomUUID(),path=`/api/v1/desk/conversations/${conversation}`;
    assert.equal((await request('/api/v1/desk/conversations','POST',{id:conversation})).status,201);
    const reading=consume(await request(path+'/messages','POST',{id,content:'wait until joined close before CAS'})).catch(()=>[]);
    await until(()=>f.requests.length,n=>n===1);const exited=once(child!,'exit');await request('/api/v1/desk/messages/'+id+'/cancel','POST',{});const[code]=await exited;assert.equal(code,37);await reading;
    base=await launch(false);const restored=await(await request(path)).json() as any;
    assert.equal(restored.conversation.blocked,0);assert.equal(restored.messages[0].status,'cancelled');assert.equal(restored.messages[0].taskAccepted,false);
    const taskId=restored.messages[0].taskId,operation=JSON.parse(readFileSync(join(state,'tasks',taskId,'close-2','client-result.json'),'utf8'));assert.equal(operation.delivery,'validated');
    const result=await consume(await request(path+'/messages','POST',{id:randomUUID(),content:'continue after process recovery'}));assert.equal(result.at(-1).status,'completed');assert.equal(f.requests.length,2);
    writeFileSync(join(f.root,'restart-asserted.json'),JSON.stringify({exitCode:code,restored,secondOperation:operation,providerCalls:f.requests.length},null,2));
  }finally{if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}await f.close('restart-desk');}
});
