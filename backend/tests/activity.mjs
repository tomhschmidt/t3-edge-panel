import test from "node:test";
import assert from "node:assert/strict";
import { backgroundWork, detail } from "../model.mjs";

test("tool cards preserve raw values, failure evidence and actual T3 timestamps", () => {
  const startedAt = "2026-11-28T12:35:20Z";
  const {messages} = detail({projection:{turnItems:[
    {id:"cmd",type:"command_execution",input:"npm test",output:"one failure\nverbose detail",exitCode:1,status:"completed",startedAt},
    {id:"bool",type:"dynamic_tool",toolName:"read_flag",output:false,status:"completed",startedAt},
    {id:"error",type:"error",failure:{message:"Provider unavailable"},startedAt},
    {id:"compat",type:"tool_call",toolName:"Legacy tool",result:0,updatedAt:startedAt},
    {id:"partial",type:"command_execution",input:"npm run test",outputOmitted:true,status:"running",startedAt},
    {id:"stderr",type:"command_execution",input:"check",outputIndicatesFailure:true,status:"completed",startedAt},
    {id:"unknown",type:"tool_call",toolName:"Inspect",status:"new provider status",startedAt},
  ]}});
  const [command, flag, error, legacy, partial, stderr, unknown] = messages;
  assert.deepEqual([command.title,command.createdAt,command.status,command.summary],["npm test",startedAt,"failed","one failure"]);
  assert.match(command.text,/verbose detail\nExit code 1/);
  assert.equal(flag.title,"read_flag");
  assert.match(flag.text,/false/);
  assert.equal(error.status,"failed");
  assert.match(error.text,/Provider unavailable/);
  assert.equal(legacy.title,"Legacy tool");
  assert.match(legacy.text,/0/);
  assert.equal(partial.loadDetail,true);
  assert.equal(partial.status,"running");
  assert.equal(stderr.status,"failed");
  assert.equal(unknown.status,"new provider status");
});

test("approval revision changes when the displayed command or options change", () => {
  const get = (prompt, label = "Allow once") => detail({projection: {
    turnItems: [{type:"approval_request", requestId:"same", requestKind:"command",
      title:"Run release checks", prompt, options:[{decision:"accept", label}]}],
    runtimeRequests:[{id:"same", kind:"command",status:"pending",responseCapability:{type:"live"}}],
  }}).approvals[0].revision;
  assert.match(get("test"), /^[0-9a-f]{64}$/);
  assert.equal(get("test"), get("test"));
  assert.notEqual(get("test"), get("different command"));
  assert.notEqual(get("test"), get("test", "Proceed"));
});

test("background work summaries follow T3's wording and hold rules", () => {
  assert.equal(backgroundWork(undefined), null);
  assert.equal(backgroundWork([]), null);
  assert.deepEqual(backgroundWork([{ taskId: "a", kind: "command" }]),
    { count: 1, waiting: false, title: "Running a command" });
  assert.deepEqual(backgroundWork([{ taskId: "a", kind: "monitor", awaited: true, description: "Watching pull request #4" }]),
    { count: 1, waiting: true, title: "Waiting · Watching pull request #4" });
  assert.deepEqual(backgroundWork([{ taskId: "a", kind: "background_task" }]),
    { count: 1, waiting: true, title: "Waiting on a background task" });
  assert.deepEqual(backgroundWork([
    { taskId: "a", kind: "command" }, { taskId: "b", kind: "subagent" }, { taskId: "c", kind: "command" },
  ]), { count: 3, waiting: true, title: "Waiting on 1 subagent and 2 commands" });
  assert.equal(backgroundWork([{ taskId: "a", kind: "command" }, { taskId: "b", kind: "monitor" }]).title,
    "Running 1 command and 1 monitor");
});

test("thoughts with text appear in order, and a superseded one stops streaming, as in T3", () => {
  const {messages} = detail({projection:{turnItems:[
    {id:"empty",type:"reasoning",text:"  ",streaming:false,startedAt:"2026-11-28T12:00:00Z"},
    {id:"first",type:"reasoning",text:"Check the **tests**",streaming:true,startedAt:"2026-11-28T12:00:01Z"},
    {id:"cmd",type:"command_execution",input:"npm test",status:"completed",startedAt:"2026-11-28T12:00:02Z"},
    {id:"last",type:"reasoning",text:"Now the fix",streaming:true,startedAt:"2026-11-28T12:00:03Z"},
  ]}});
  assert.deepEqual(messages.map(m => [m.id, m.role, m.streaming]),
    [["first","reasoning",false],["cmd","tool",undefined],["last","reasoning",true]]);
  assert.equal(messages[0].text, "Check the **tests**");
});
