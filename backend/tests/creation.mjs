import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
const origins={first:"http://127.0.0.1:3801",second:"http://127.0.0.1:3802"};
function launchBackend(dir) {
  const child=spawn(process.execPath,["--import",fileURLToPath(new URL("./mock-launch.mjs",import.meta.url)),fileURLToPath(new URL("../backend.mjs",import.meta.url))],{
    env:{...process.env,T3_EDGE_DATA_DIR:dir},stdio:["pipe","pipe","inherit"],
  });
  const callbacks=new Map();
  const write=data=>child.stdin.write(JSON.stringify(data)+"\n");
  let next=0;
  createInterface({input:child.stdout}).on("line",line=>{
    const response=JSON.parse(line);
    if(response.event==="credential")return write({credentialResult:response.id,value:JSON.stringify({
      origin:origins[response.key.split(":")[1]],name:"fake",value:"fake",
    })});
    callbacks.get(response.id)?.(response);
    callbacks.delete(response.id);
  });
  return {
    call(op,args){return new Promise((resolve,reject)=>{
      const id=++next; callbacks.set(id,r=>r.error?reject(new Error(r.error)):resolve(r.result));write({id,op,args});
    });},
    async close(){const exited=once(child,"exit");child.stdin.end();await exited;}
  };
}

test("new thread uses host catalog, immutable launch receipt, and one atomic native first send",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"t3-edge-launch-"));
  await writeFile(path.join(dir,"environments.json"),JSON.stringify(Object.entries(origins).map(([id,origin])=>({id,origin,name:id,threads:[]}))));
  const events=async()=>(await readFile(path.join(dir,"launch-wire.jsonl"),"utf8")).trim().split("\n").map(JSON.parse);
  const launches=async()=>(await events()).filter(e=>e.tag==="orchestration.launchThread");
  let backend=launchBackend(dir);
  try {
    const menu=await backend.call("creationOptions",{environmentId:"first"});
    assert.deepEqual(menu.projects,[{id:"empty",title:"Empty first"}]);
    assert.deepEqual(menu.providers.map(p=>p.id),["custom"]);
    assert.deepEqual(menu.providers[0].models.map(m=>m.id),["m"]);
    assert.deepEqual(menu.providers[0].runtimeModes,["approval-required","auto"]);
    assert.equal(menu.defaults.workspace,"worktree");assert.equal(menu.defaults.baseRef,"main");
    assert.equal(menu.defaults.runtimeMode,"auto");assert.deepEqual(menu.defaults.options,[{id:"effort",value:"high"}]);
    const wrong=await backend.call("creationOptions",{environmentId:"first",projectId:"closed"});
    assert.equal(wrong.projectId,null);assert.equal(wrong.providers.length,0);
    const draft={clientId:"123",environmentId:"first",projectId:"empty",instanceId:"custom",model:"m",
      options:[{id:"effort",value:"high"},{id:"fast",value:false}],workspace:"worktree",baseRef:"main",
      startFromOrigin:false,runtimeMode:"auto",interactionMode:"default",text:"Compare release builds.\nKeep whitespace."};
    for(const overrides of [{projectId:"absent"},{model:"missing"},{runtimeMode:"full-access"},{baseRef:"gone"},{options:[{id:"fast",value:"false"}]}])
      assert.equal((await backend.call("launchThread",{...draft,...overrides})).status,"rejected");
    assert.equal((await launches()).length,0);
    const [created,double]=await Promise.all([backend.call("launchThread",draft),backend.call("launchThread",draft)]);
    assert.deepEqual(created,double);assert.equal(created.status,"created");
    assert.equal(created.thread.environmentId,"first");assert.equal(created.thread.project,"Empty first");
    const written=await launches();assert.equal(written.length,1);
    const c=written[0].payload;
    assert.equal(c.threadId,created.threadId);assert.deepEqual(c.workspaceStrategy,{type:"worktree",baseRef:"main",startFromOrigin:false});
    assert.deepEqual(c.modelSelection,{instanceId:"custom",model:"m",options:draft.options});
    assert.equal(c.initialMessage.text,draft.text);assert.equal(c.title,"Compare release builds.");assert.equal(c.generateTitle,true);
    assert.equal((await backend.call("launchThread",{...draft,text:"Edited after submission"})).status,"unknown");
    const local={...draft,environmentId:"second",workspace:"local",title:"My title"};
    const other=await backend.call("launchThread",local);
    assert.equal(other.status,"created");assert.notEqual(other.threadId,created.threadId);
    const cmd=(await launches()).at(-1).payload;
    assert.deepEqual(cmd.workspaceStrategy,{type:"root"});assert.equal(cmd.generateTitle,false);
    assert.equal((await backend.call("launchThread",{...draft,clientId:"rejected",text:"definite rejection"})).status,"rejected");
    await writeFile(path.join(dir,"refs-failed"),"");
    const uncertainGit=await backend.call("creationOptions",{environmentId:"first"});
    assert.equal(uncertainGit.isRepo,null);assert.match(uncertainGit.refsError,/Retry/);
    assert.deepEqual(uncertainGit.refs,[]);assert.equal(uncertainGit.defaults.workspace,"worktree");
    const beforeRefsFailure=(await launches()).length;
    for(const workspace of ["local","worktree"]){
      const refusal=await backend.call("launchThread",{...draft,clientId:"refs",workspace});
      assert.equal(refusal.status,"rejected");assert.match(refusal.error,/Retry/);
    }
    assert.equal((await launches()).length,beforeRefsFailure);
    const explicitLocal=await backend.call("launchThread",{...draft,clientId:"refs",workspace:"local",localExplicit:true});
    assert.equal(explicitLocal.status,"created");assert.deepEqual((await launches()).at(-1).payload.workspaceStrategy,{type:"root"});
    await rm(path.join(dir,"refs-failed"));
    assert.equal((await backend.call("creationOptions",{environmentId:"first"})).defaults.workspace,"worktree");
    await writeFile(path.join(dir,"non-repo"),"");
    const nonRepo=await backend.call("creationOptions",{environmentId:"first"});
    assert.equal(nonRepo.isRepo,false);assert.equal(nonRepo.defaults.workspace,"local");assert.equal(nonRepo.refsError,undefined);
    await rm(path.join(dir,"non-repo"));
    await writeFile(path.join(dir,"lose-ack"),"");
    await writeFile(path.join(dir,"hide-confirmation"),"");
    const interrupted={...draft,clientId:"interrupted"};
    const unknown=await backend.call("launchThread",interrupted);
    assert.equal(unknown.status,"unknown");
    await backend.close();backend=launchBackend(dir);
    await rm(path.join(dir,"lose-ack"));await writeFile(path.join(dir,"refuse-retry"),"");
    const retry=await backend.call("launchThread",interrupted);
    assert.equal(retry.status,"unknown");assert.equal(retry.threadId,unknown.threadId);
    assert.equal((await backend.call("launchThread",{...interrupted,text:"Changed"})).status,"unknown");
    const interruptedAttempts=(await launches()).filter(l=>l.payload.threadId===unknown.threadId);
    assert.equal(interruptedAttempts.length,2);
    assert.deepEqual(interruptedAttempts[0].payload,interruptedAttempts[1].payload);
    await rm(path.join(dir,"refuse-retry"));await rm(path.join(dir,"hide-confirmation"));
    await writeFile(path.join(dir,"no-catalog"),"");
    const recovered=await backend.call("launchThread",interrupted);
    assert.equal(recovered.status,"created");assert.equal(recovered.threadId,unknown.threadId);
    assert.equal((await launches()).filter(l=>l.payload.threadId===unknown.threadId).length,2);
  } finally {await backend.close();await rm(dir,{recursive:true,force:true});}
});
