const environments = [{id:"local",name:"MacBook",online:true},{id:"remote",name:"Build Mac",online:true}];
const rows = [
  ["local","nav","Trace navigation latency","Relay","running"],
  ["remote","contrast","Review contrast tokens","Workbench","running"],
  ["remote","release","Verify release candidate","Relay","needs_input"],
  ["local","badges","Tune status badges","Workbench","waiting"],
  ["local","docs","Publish interface notes","Docs","needs_input"],
  ["remote","perf","Measure cold startup","Relay","idle"],
  ["local","relay","Update retry hints","Relay","idle"],
].map(([environmentId,id,title,project,state])=>({environmentId,id,title,project,projectId:project.toLowerCase(),state,providerDriver:"codex",modelLabel:"GPT-6.2",providerLabel:"OpenAI Codex",projectIcon:{kind:"monogram",text:project.slice(0,2).toUpperCase(),color:project==="Relay"?"green":"cyan"}}));
const requests = [
  {id:"check",title:"Run release checks",detail:"npm run check:release",options:[{id:"accept",label:"Allow once"},{id:"decline",label:"Deny"}]},
  {id:"manifest",title:"Read the build manifest",detail:"Inspect dist/manifest.json to compare asset sizes.",options:[{id:"accept",label:"Allow once"},{id:"decline",label:"Deny"}]}
];
for (const [index,row] of rows.entries()) row.updatedAt = new Date(Date.now()-(9-index)*60000).toISOString();
const docsRequests = [{id:"check",title:"Publish interface reference",detail:"Write docs/interface-reference.md using the checked API table.",options:requests[0].options}];
const msg=(id,role,text)=>({id,role,text});
const conversation = [
  msg("intro","user","Compare navigation timing across the two builds."),
  msg("find","assistant","The slow path starts in the route resolver. I’ll rerun the sample with a warm cache."),
  ...(sessionStorage.readOmitted==="yes" ? [window.omittedTool,window.fixtureTools[1]] : window.fixtureTools),
  msg("result","assistant","The second run passed. The first sample still shows a **cold-start regression**.")
];
const reviewHistory = [msg("scope","user","Check the release candidate before I tag it."),msg("reason","assistant","The staging build is ready. I need to run the release checks and compare the manifest before tagging.")];
const perfHistory = [msg("baseline","user","Measure cold startup on the build machine."),msg("cold","assistant","**Cold startup: 480 ms.** The build machine loads the manifest in 32 ms. The next sample will measure process launch separately.")];
const otherHistory = Object.fromEntries(rows.map(row => [row.id,[msg("context-"+row.id,"user",row.title+" in "+row.project+"."),msg("status-"+row.id,"assistant","I’ve collected the notes for this thread.")]]));
window.fixtureRequests=requests;
window.fixtureRows=rows;
window.fixtureEvents=[];
window.fixtureEnvironment = environments;
Object.defineProperty(window,"webkit",{configurable:true,value:{messageHandlers:{panel:{postMessage(m){
  fixtureEvents.push(m);
  if(m.op!=="rpc")return;
  const id=m.args?.threadId;
  if (m.method==="snapshot" && window.offlineRestore) {
    environments[1].online=false;
    for (let i=rows.length-1;i>=0;i--) if(rows[i].environmentId==="remote") rows.splice(i,1);
  }
  if (m.method==="snapshot" && window.removeFixtureThread) {
    const index=rows.findIndex(row=>row.id==="perf");
    if(index>=0) rows.splice(index,1);
  }
  if (m.method==="approval" && id==="release") {
    const index=requests.findIndex(r=>r.id===m.args.requestId);
    if (index>=0) requests.splice(index,1);
  }
  const result=m.method==="toolDetail" ? {text:window.fullOutput} : m.method==="snapshot"?{environments,threads:rows}:m.method==="thread"?{messages:id==="release"?reviewHistory:id==="perf"?perfHistory:id==="nav"?conversation:otherHistory[id],approvals:id==="release"?requests:id==="docs"?docsRequests:[]}:null;
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),0);
}}}}});
