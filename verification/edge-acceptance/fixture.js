window.acceptEvents = [];
const emit = detail => dispatchEvent(new CustomEvent("panel-native",{detail}));
const mk = (id, title, extra={}) => ({id,title,environmentId:"laptop",project:"Pipeline Editor",modelLabel:"GPT-6.2",providerLabel:"OpenAI Codex",providerDriver:"codex",state:"idle",projectId:"base",projectIcon:{kind:"monogram",text:"PE",color:"cyan"},...extra});
const rows = [
 mk("parent","Parent on laptop",{projectIcon:{kind:"lucide",name:"rocket",color:"green"},state:"running"}),
 mk("parent","Parent on mini",{environmentId:"mini",providerDriver:"claudeAgent",providerLabel:"Claude Code",modelLabel:"Opus",project:"Mini docs",projectIcon:{kind:"emoji",emoji:"🍿",color:"green"}}),
 mk("child","Laptop subagent",{state:"running",parentThreadId:"parent",readOnly:true}),
 mk("nested","Nested subagent",{parentThreadId:"child",readOnly:true}),
 mk("orphan","Detached mini subagent",{environmentId:"mini",parentThreadId:"unseen",readOnly:true}),
 ...Array.from({length:32},(_,i)=>mk("rest"+i,"Other project thread "+i,{}))
];
const md = ['## Release notes','', '> Short summary','', '1. First **bold** and *emphasis*','2. Inline `code`','', '- [x] Ship','', '| Key | Value |','| --- | --- |','| abc | xyz |','','```js','const x = "<&>";','  stop();','```','','[Documentation](https://example.invalid/demo)'].join('\n');
const messages = Array.from({length:35},(_,i)=>({id:"m"+i,role:i%2?"user":"assistant",text:'## Step '+i+'\n\nFirst paragraph with some words and repeated content that wraps.\n\nNext steps here.\n\n1. Start\n2. Verify'}));
messages.push({id:"md",role:"assistant",text:md});
window.acceptMessages=messages;
Object.defineProperty(window,'webkit',{configurable:true,value:{messageHandlers:{panel:{postMessage(m){
 acceptEvents.push(m);
 if(m.op==="clipboard.copy"){setTimeout(()=>emit({type:"clipboard",requestId:m.requestId,ok:true}),20);return}
 if(m.op!=="rpc") return;
 const r=m.method==="snapshot"?{environments:[{id:"laptop",name:"MacBook",online:true},{id:"mini",name:"Mini",online:true}],threads:rows}:
 m.method==="thread"?{messages:m.args.environmentId==="mini"?[{id:"mini-msg",role:"user",text:"Remote notes"}]:acceptMessages,approvals:[]}:{data:null};
 setTimeout(()=>emit({type:"rpc",id:m.id,result:r}),0)
}}}}});
