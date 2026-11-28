import json,subprocess
from collections import Counter
q={'op':'snapshot','args':{}}
r=subprocess.run(['/Applications/T3 Edge Panel.app/Contents/MacOS/T3Panel','--rpc-once'],input=json.dumps(q),capture_output=True,text=True,timeout=50)
j=json.loads(r.stdout)
if j.get('error'):raise RuntimeError(j['error'])
s=j['result']
for env in s['environments']:
 print(env['name'],env['online'],dict(Counter(t['state'] for t in s['threads'] if t['environmentId']==env['id'])),str(env.get('error',''))[:130])
