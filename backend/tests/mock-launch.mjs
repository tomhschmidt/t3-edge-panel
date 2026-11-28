// In-memory HTTP/WebSocket transport, with remote acceptance state shared across child restarts.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const base = process.env.T3_EDGE_DATA_DIR;
const requests = path.join(base,"launch-wire.jsonl");
const hostId = url => new URL(url).port === "3801" ? "first" : "second";
const item = (host,id) => path.join(base, host + "-" + id + ".json");
const projects = host => [
  {id:"empty",title:"Empty " + host,workspaceRoot:"/example/" + host},
  {id:"closed",title:"Closed",workspaceRoot:"/closed",archivedAt:"2026-01-01"},
];
const shell = host => ({projects:projects(host),threads:[],snapshotSequence:1});
globalThis.fetch = async address => {
  const url = new URL(address), host = hostId(url);
  if (url.pathname === "/.well-known/t3/environment") return Response.json({environmentId:host,orchestrationProtocolVersion:2});
  if (url.pathname === "/api/auth/websocket-ticket") return Response.json({ticket:"fake"});
  if (url.pathname === "/api/orchestration/shell") return Response.json(shell(host));
  const file = item(host,url.pathname.split("/").at(-1));
  if (!existsSync(file) || existsSync(path.join(base,"hide-confirmation"))) return new Response("",{status:404});
  return Response.json({projection:JSON.parse(readFileSync(file)),snapshotSequence:1});
};
globalThis.WebSocket = class extends EventTarget {
  readyState=1;
  constructor(url) { super();this.host=hostId(url);queueMicrotask(()=>this.dispatchEvent(new Event("open"))); }
  close() { this.readyState=3;this.dispatchEvent(new Event("close")); }
  send(raw) {
    const p=JSON.parse(raw);
    if(p._tag!=="Request")return;
    const {tag,payload:a}=p;
    const report = exit => queueMicrotask(()=>this.dispatchEvent(new MessageEvent("message",{
      data:JSON.stringify({_tag:"Exit",requestId:p.id,exit}),
    })));
    const ok = value => report({_tag:"Success",value});
    appendFileSync(requests,JSON.stringify({host:this.host,tag,payload:a})+"\n");
    if(tag==="server.getConfig") return ok({
      providers:existsSync(path.join(base,"no-catalog")) ? [] : [
        {instanceId:"custom",displayName:"Agent",driver:"codex",enabled:true,installed:true,status:"ready",
         supportedRuntimeModes:["approval-required","auto","full-access"],models:[
           {slug:"m",name:"Model " + this.host,isDefault:true,capabilities:{optionDescriptors:[
             {id:"effort",label:"Effort",type:"select",options:[{id:"high",label:"High"}]},
             {id:"fast",label:"Fast",type:"boolean",currentValue:false}]}},
           {slug:"hidden",name:"Hidden"}
         ]},
        {instanceId:"disabled",driver:"codex",enabled:true,installed:true,status:"ready",models:[{slug:"a",name:"A"}]}
      ],
      managedPolicy:{limits:{maxRuntimeMode:"auto"}},
      settings:{providerModelPreferences:{custom:{hiddenModels:["hidden"]}},
        projectSettingsOverrides:{empty:{providerInstances:{disabled:{enabled:false}},
          defaultModelSelection:{instanceId:"custom",model:"m",options:[{id:"effort",value:"high"}]},
          defaultRuntimeMode:"auto",defaultThreadEnvMode:"worktree"}}
      }
    });
    if(tag==="server.getProviderRuntimeModeLimits")return ok({limits:[]});
    if(tag==="vcs.listRefs") {
      if(existsSync(path.join(base,"refs-failed")))return report({_tag:"Failure",cause:[{error:{_tag:"VcsCommandError",message:"Temporary fetch failure"}}]});
      if(existsSync(path.join(base,"non-repo")))return ok({isRepo:false,nextCursor:null,refs:[]});
      return ok({isRepo:true,nextCursor:null,refs:[{name:"main",isDefault:true,current:true}]});
    }
    if(tag!=="orchestration.launchThread")return;
    if(a.initialMessage.text==="definite rejection" || existsSync(path.join(base,"refuse-retry")))return report({_tag:"Failure",cause:[{error:{
      _tag:"OrchestrationV2ThreadLaunchError",message:"Worktree base is unavailable",cause:{_tag:"ThreadLaunchBaseRefError"}
    }}]});
    const file=item(this.host,a.threadId);
    if(!existsSync(file))writeFileSync(file,JSON.stringify({thread:{id:a.threadId,projectId:a.projectId,
      title:a.title,modelSelection:a.modelSelection},messages:[{id:a.initialMessage.messageId,text:a.initialMessage.text,role:"user"}]}));
    if(existsSync(path.join(base,"lose-ack")))return queueMicrotask(()=>this.close());
    return ok({threadId:a.threadId,projection:JSON.parse(readFileSync(file)),resumed:false});
  }
};
