import os
#!/usr/bin/env python3
"""A07 loopback contract fixture. Records authenticated requests and accepted state, not a deployment."""
import base64
import argparse, hashlib, json, re, socket, threading, time, uuid
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from pathlib import Path
import task_card_states
import composer_refs_fixture
import assistant_fixture

SESSION='01a0cca7-8609-70ed-a0e2-d4b55b832b60'
CREATED='01a0cca7-8609-70ed-a0e2-d4b55b832b70'
WORKSPACE='01a0cca7-8609-70ed-a0e2-d4b55b832b61'
RUNNER='01a0cca7-8609-70ed-a0e2-d4b55b832b68'
PROJECT='01a0cca7-8609-70ed-a0e2-d4b55b832b69'
def encoded(x): return json.dumps(x,ensure_ascii=False,separators=(',',':')).encode()
class State:
    lock=threading.RLock()
    def __init__(self): self.reset()
    def reset(self):
        self.rows=[]; self.turns={}; self.attachments={}; self.calls=[]; self.attempts={}; self.controls=[]
        self.losses=0; self.uploadFailures=0; self.uploadDelay=0; self.denial=0; self.config={}; self.expired=False; self.rotation=0
        self.status='AWAITING_INPUT'; self.revision=0; self.creations=[]; self.downloads=[]; self.discussion=False
        self.rejectTurnOnce=False; self.rejectTurnStatus=409; self.postDelay=0; self.createDelay=0; self.sendEvents=[]
        # A07c scenarios: fields over the session, the runner, the account's providers/pools, the retry door's answer.
        self.extraDetail={}; self.runnerExtra={}; self.providers=None; self.pools=[]; self.retryMessage={'text':'last failed message'}
        # GET /free-model-trial's `orbitModels`: Orbit's own models, offered to a person with no model. None: this server has none.
        self.orbitModels=None
        # GET /users/me, for a scenario that needs the account's preferences (translation): None answers as before.
        self.me=None
        # Rows the turns listing carries as the server placed them (`placement` accepted/queued), beside the turns this fixture took.
        self.queuedTurns=[]
        # Drive and its chat (board docs/mocks/drive-chat/02-native.html frames 9–12): the chats read's chats and button counts, each
        # chat's change groups and overwrite questions, and the chats made and presses taken through /api/drive/chats.
        self.driveChats=[]; self.driveFab={'needsYou':0,'working':False}; self.driveGroups=[]; self.driveQuestions=[]; self.drivePosts=[]
        # The chats read's `cloud` (docs/drive-chat-runs-on-cloud.md S4): the Orbit Cloud runner's state and the hidden workspace once a chat made it.
        self.driveCloud={'state':'READY'}; self.driveHidden=False
        # Files → Storage's two reads (GET /drive/usage, GET /attachments/usage), which a scenario sets.
        self.driveUsage={'totalBytes':0,'driveBytes':0,'trashBytes':0,'otherBytes':0}; self.storageUsage={'totalBytes':0,'fileCount':0,'projects':[],'tasks':[],'weeks':[]}
        # The task card's state (task_card_states.STATES): the task the conversation runs, and the reads beside it, by path.
        self.taskReads={}
        self.machineTargets=None
        # The main checkout (docs/mocks/main-checkout-unpushed-commits): `{'files':N}` makes the workspace report it, 4 commits not pushed.
        self.mainCheckout=None
        # The project's landing candidates (GET /projects/:id/landings), which a scenario sets.
        self.landings={'projectId':PROJECT,'candidates':[]}
        # The Orbit Assistant (assistant_fixture): None is a server without one.
        self.assistant=None
    def detail(self):
        return {'id':SESSION,'title':'Composer conversation','workspaceId':WORKSPACE,'assignedRunnerId':RUNNER,
            'status':self.status,'runState':self.status,'lifecycleState':'OPEN','provider':'codex','model':'fixture-model',
            'permissionMode':'default','effort':'high','capabilities':{'canSend':self.status!='FAILED','canResume':self.status=='FAILED','canComplete':True},
            **({'projectId':PROJECT} if self.discussion else {}),**self.extraDetail,**self.config}
    def stats(self):
        return {'drivePosts':self.drivePosts,'scope':'controlled HTTP fixture; not deployed backend','uniqueTurns':len(self.turns),'attempts':self.attempts,
            'turns':self.turns,'attachments':{k:{a:b for a,b in v.items() if a!='bytes'} for k,v in self.attachments.items()},
            'calls':self.calls,'controls':self.controls,'config':self.config,'rotations':self.rotation,'creations':self.creations,'downloads':self.downloads}
# The runner's real answers for 21 commits not pushed with 3 dirty files and for one commit's read, as the web task captured them
# (src/shared/src/main-checkout-unpushed.fixture.json): served as they are, but for the files list, which `files:0` empties.
MC=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','shared','src','main-checkout-unpushed.fixture.json')))
MC_COMMITS=MC['plain']['snapshot']['commits']
def main_checkout_snapshot():
    snap=dict(MC['plain']['snapshot']); n=state.mainCheckout['files']
    if n==0: snap.update(files=[],fileCount=0,state='clean')
    return snap
def main_checkout_view(q):
    commit=q.get('commit',[None])[0]
    if commit is None: return {'snapshot':main_checkout_snapshot(),'actionsSupported':True}
    paths=q.get('diff',[])
    return {**MC['commit'],'snapshot':main_checkout_snapshot(),'diffs':[x for x in MC['commit']['diffs'] if x['path'] in paths],'actionsSupported':True}
state=State()
class Handler(BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(self,fmt,*args): print(fmt%args,flush=True)
    def reply(self,value,status=200,mime='application/json'):
        data=value if isinstance(value,bytes) else encoded(value)
        self.send_response(status); self.send_header('Content-Type',mime); self.send_header('Content-Length',str(len(data))); self.end_headers()
        try: self.wfile.write(data)
        except (BrokenPipeError,ConnectionResetError): pass
    def authorized(self):
        token='Bearer a07-fixture-access'+str(state.rotation)
        if state.expired or self.headers.get('Authorization')!=token:
            self.reply({'message':'expired'},401); return False
        if state.denial and self.path.startswith('/api/sessions/'):
            self.reply({'message':'permission revoked'},state.denial); return False
        return True
    def do_POST(self): self.mutate('POST')
    def do_PATCH(self): self.mutate('PATCH')
    def do_DELETE(self): self.mutate('DELETE')
    def mutate(self,method):
        url=urlparse(self.path); path=url.path
        raw=self.rfile.read(int(self.headers.get('Content-Length',0)))
        multipart=self.headers.get('Content-Type','').startswith('multipart/')
        body={} if multipart else json.loads(raw or b'{}')
        if path=='/__control':
            with state.lock:
                if body.get('reset'): state.reset()
                for k in ['losses','uploadFailures','uploadDelay','denial','status','expired','discussion','rejectTurnOnce','rejectTurnStatus','postDelay','createDelay',
                          'extraDetail','runnerExtra','orbitModels','providers','pools','retryMessage','rows','me','queuedTurns',
                          'driveChats','driveFab','driveCloud','driveHidden','driveGroups','driveQuestions','mainCheckout','driveUsage','storageUsage','landings','machineTargets']:
                    if k in body: setattr(state,k,body[k])
                if 'assistant' in body: state.assistant=assistant_fixture.Assistant(body['assistant'])
                # The task card: this conversation becomes a run of a task in that state, on a branch of its own.
                if body.get('taskCard'):
                    card=task_card_states.scenarios(SESSION,WORKSPACE)[body['taskCard']]
                    state.extraDetail={**state.extraDetail,**card['session']}
                    state.taskReads=task_card_states.reads(body['taskCard'],SESSION,WORKSPACE)
                # Account events (a clone's `agent.changed` frame) to relay once on the next poll of /api/events.
                state.sendEvents=state.sendEvents+body.get('events',[])
                # Files a scenario's transcript links to, served as the attachments the app downloads.
                for key,f in body.get('files',{}).items():
                    data=base64.b64decode(f['base64']) if 'base64' in f else f['text'].encode()
                    state.attachments[key]={'name':f['name'],'mime':f['mime'],'size':len(data),'sha256':hashlib.sha256(data).hexdigest(),
                        'sessionId':SESSION,'bytes':data,'references':[]}
            return self.reply({'ok':True})
        if path in ['/api/auth/login','/api/auth/refresh']:
            if path.endswith('refresh'): state.rotation+=1; state.expired=False
            return self.reply({'accessToken':'a07-fixture-access'+str(state.rotation),'refreshToken':'a07-fixture-refresh'+str(state.rotation),
                'user':{'id':'a07-user','email':'a07@example.test','name':'A07'}})
        if path=='/api/auth/logout': return self.reply({})
        if not self.authorized(): return
        state.revision+=1
        state.calls.append({'method':method,'path':self.path,'bodySha256':hashlib.sha256(raw).hexdigest(),
            'body':body if not multipart else {'multipartBytes':len(raw)}})
        # A file's download or play link (board drive-video-player 02): a path the player streams with no login header.
        if path.startswith('/api/drive/entries/') and path.endswith('/download-link'):
            key=path.split('/')[4]
            return self.reply({'path':f'/api/drive/dl/tok-{key}','expiresAt':'2026-11-26T20:30:00Z'})
        if path=='/api/orbit-models/credit' and state.orbitModels:
            state.orbitModels={**state.orbitModels,'accepted':True}
            return self.reply({'currency':'USD','amount':'500000','acceptedAt':'2026-12-31T08:00:00Z','endsAt':'2027-01-30T08:00:00Z'})
        if state.assistant and path.startswith('/api/help/'):
            with state.lock: answer=state.assistant.write(path,body)
            return self.reply(answer) if answer is not None else self.reply({'message':'no such question'},404)
        if state.assistant and path=='/api/users/me/preferences': return self.reply({})
        if path.startswith('/api/drive/chats'):
            rest=[x for x in path[len('/api/drive/chats'):].split('/') if x]
            state.drivePosts.append({'path':'/'.join(rest),'body':body})
            if not rest:
                chat={'sessionId':SESSION,'title':body.get('text','')[:40],'status':'RUNNING','open':True,'completed':False,'working':True,'needsYou':0,
                    'workspaceId':WORKSPACE,'createdAt':'2026-11-26T14:30:00Z','updatedAt':'2026-11-26T14:30:00Z','lastActiveAt':'2026-11-26T14:30:00Z'}
                state.driveChats=[chat]+state.driveChats
                return self.reply({'sessionId':SESSION,'chat':chat,'workspace':{'id':WORKSPACE,'name':'Drive'}})
            if len(rest)==4 and rest[3] in ('undo','apply'):
                for g in state.driveGroups:
                    if g['id']==rest[2]: g['status']='UNDONE' if rest[3]=='undo' else 'DONE'; return self.reply(g)
            if len(rest)==3 and rest[1]=='questions':
                for q in state.driveQuestions:
                    if q['id']==rest[2]:
                        q['status']='ANSWERED'; q['choice']=body.get('choice')
                        q['outcome']={'entryId':q['moving']['entryId'],'path':'/Documents/Home/lease-2026 (2).pdf','name':'lease-2026 (2).pdf'}
                        return self.reply(q)
            return self.reply({'message':'no such chat'},404)
        if path=='/api/sessions' and method=='POST':
            for field in ['codexAccount','claudeAccount']:
                if field in body and not re.fullmatch(r'default|[0-9a-f]{8}',body[field]):
                    return self.reply({'message':f'{field} must be default or an account id'},400)
            # An answer on its way (seconds), as for a turn; a repeat of a clientRequestId is answered with the session the first made.
            time.sleep(state.createDelay)
            with state.lock:
                if not any(c.get('clientRequestId')==body.get('clientRequestId') for c in state.creations): state.creations.append(body)
            return self.reply({'id':CREATED})
        if path=='/api/attachments':
            time.sleep(state.uploadDelay)
            if state.uploadFailures>0: state.uploadFailures-=1; return self.reply({'message':'injected upload failure'},503)
            msg=BytesParser(policy=default).parsebytes(('Content-Type: '+self.headers['Content-Type']+'\r\nMIME-Version: 1.0\r\n\r\n').encode()+raw)
            part=next(p for p in msg.iter_parts() if p.get_param('name',header='content-disposition')=='file')
            data=part.get_payload(decode=True)
            if not data or len(data)>25*1024*1024: return self.reply({'message':'invalid size'},400)
            key=str(uuid.uuid4()); state.attachments[key]={'name':part.get_filename(),'mime':part.get_content_type(),'size':len(data),
                'sha256':hashlib.sha256(data).hexdigest(),'sessionId':parse_qs(url.query).get('sessionId',[None])[0], 'bytes':data,'references':[]}
            return self.reply({'id':key})
        if path=='/api/link-previews': return self.reply(composer_refs_fixture.previews(body.get('refs',[]),SESSION,'Composer conversation'))
        if path.endswith('/turns') and method=='POST' or path.endswith('/resume'):
            key=body['clientTurnId']
            # An answer on its way (seconds): the Sending… bubble's wait, or — past 20 s — one the device ends.
            time.sleep(state.postDelay)
            with state.lock:
                state.attempts[key]=state.attempts.get(key,0)+1
                if key in state.turns and state.turns[key]['request']!=body: return self.reply({'message':'same key changed body'},409)
                if key not in state.turns and path.endswith('/turns') and state.rejectTurnOnce:
                    state.rejectTurnOnce=False
                    if state.rejectTurnStatus==409: state.status='FAILED'
                    return self.reply({'message':'the session has ended' if state.rejectTurnStatus==409 else 'request entity too large'},state.rejectTurnStatus)
                if key not in state.turns:
                    # Queued for the next turn while one runs (Send held, intent NEXT_TURN): it waits on the queue unread, with no
                    # echo, until it is withdrawn.
                    queued=state.status=='RUNNING' and body.get('intent')=='NEXT_TURN'
                    turn=str(uuid.uuid4()); state.turns[key]={'turnId':turn,'request':body,'endpoint':path,
                        'kind':'steer' if state.status=='RUNNING' and not queued else 'message'}
                    atts=[]
                    for aid in body.get('attachmentIds',[]):
                        att=state.attachments[aid]; att['references'].append(turn)
                        atts.append({'id':aid,'name':att['name'],'mime':att['mime']})
                    if not queued: state.rows.append({'seq':len(state.rows)+1,'type':'user','turnId':turn,'payload':{'text':body['content'],'attachments':atts}})
                answer=state.turns[key]
                if state.attempts[key]<=state.losses:
                    self.close_connection=True
                    try: self.connection.shutdown(socket.SHUT_RDWR)
                    except OSError: pass
                    return
            return self.reply({'turnId':answer['turnId'],'status':'PENDING','kind':answer['kind']})
        if path.endswith('/config') or path.endswith('/account'):
            state.config.update(body)
            # A move reads back as the server records it: the account by its engine's field, pinned unless it is Automatic.
            if path.endswith('/account') and 'account' in body:
                pinned=body['account']!='automatic'; state.config['codexAccountPinned']=pinned
                if pinned: state.config['codexAccount']=body['account']
            return self.reply({'ok':True})
        # Run now (docs/mocks/queued-run-now): the queued message starts over the limit, and the row says so while it runs.
        if path.endswith('/run-now'):
            state.controls.append({'action':'run-now','method':method})
            turn=state.queuedTurns.pop(0)
            state.rows.append({'seq':len(state.rows)+1,'type':'user','turnId':turn['turnId'],'payload':{'text':turn['content']}})
            state.status='RUNNING'; state.extraDetail={'runState':'RUNNING','runningOverLimit':{'active':17,'limit':16,'runnerName':'HPC'}}
            return self.reply({'ok':True,'turnId':turn['turnId'],'alreadyPassed':False})
        if path.endswith('/interrupt'):
            state.status='AWAITING_INPUT'; state.controls.append({'action':'interrupt'}); return self.reply({'ok':True})
        if '/turns/' in path and method=='DELETE':
            turn=path.split('/')[-1]; state.controls.append({'action':'withdraw','turnId':turn})
            state.turns={k:v for k,v in state.turns.items() if v['turnId']!=turn}
            state.queuedTurns=[t for t in state.queuedTurns if t.get('turnId')!=turn]; return self.reply({'ok':True})
        if path.endswith('/retry-message') or path.endswith('/auto-retry'):
            state.controls.append({'action':path.split('/')[-1],'method':method,'body':body})
            # The armed retry is the session's: turning it off clears it, putting it back arms it at the moment sent.
            if path.endswith('/auto-retry'): state.extraDetail={**state.extraDetail,'retryAt':body.get('retryAt') if method=='POST' else None}
            return self.reply({'turnId':'retry-turn'})
        if path==f'/api/runners/{RUNNER}/install':
            state.controls.append({'action':'install','method':method,'body':body})
            state.runnerExtra={**state.runnerExtra,'install':{'status':'installing','engine':body.get('engine'),'mode':'install'}}
            return self.reply({'status':'pending','engine':body.get('engine'),'mode':'install'})
        if path==f'/api/runners/{RUNNER}/codex-rate-limit-reset':
            state.controls.append({'action':'codex-rate-limit-reset','method':method,'body':body})
            return self.reply({'replayed':False,'operation':{'id':'a07c-reset-1','runnerId':RUNNER,'clientRequestId':body.get('clientRequestId'),
                'accountFingerprint':body.get('accountFingerprint'),'status':'PENDING','consumeState':'PENDING','refreshState':'PENDING',
                'createdAt':'2026-10-09T00:00:00Z','updatedAt':'2026-10-09T00:00:00Z'}})
        return self.reply({'message':'unsupported path'},404)
    def do_GET(self):
        url=urlparse(self.path); path=url.path
        if path=='/__stats': return self.reply(state.stats())
        # A link's bytes, as /api/drive/dl/<token> serves them: no login, in ranges, under the video's own type.
        if path.startswith('/api/drive/dl/tok-'): return self.video(path[len('/api/drive/dl/tok-'):])
        if not self.authorized(): return
        if path=='/api/events' or path in [f'/api/sessions/{SESSION}/events',f'/api/sessions/{CREATED}/events']:
            self.send_response(200); self.send_header('Content-Type','text/event-stream'); self.end_headers()
            try:
                revision=-1; last_seq=0
                for i in range(120):
                    if path!='/api/events':
                        for row in list(state.rows):
                            if row['seq']>last_seq:
                                self.wfile.write(b'data: '+encoded(row)+b'\n\n'); last_seq=row['seq']
                    if path=='/api/events':
                        with state.lock: pending,state.sendEvents=state.sendEvents,[]
                        for event in pending: self.wfile.write(b'data: '+encoded(event)+b'\n\n')
                    value={'type':'session.updated','sessionId':SESSION,'data':{}} if path=='/api/events' and revision!=state.revision else {'type':'ping','seq':9007199254740991,'payload':{}}
                    revision=state.revision
                    self.wfile.write(b'data: '+encoded(value)+b'\n\n'); self.wfile.flush(); time.sleep(1)
            except (BrokenPipeError,ConnectionResetError): pass
            self.close_connection=True; return
        if path.startswith('/api/drive/'): return self.drive(url)
        if state.assistant:
            with state.lock: answer=state.assistant.get(path)
            if answer is not None: return self.reply(answer)
        if path in state.taskReads: return self.reply(state.taskReads[path])
        if path=='/api/users/me' and state.me is not None: return self.reply(state.me)
        if path=='/api/workspaces': return self.reply([{'id':WORKSPACE,'name':'Composer fixture','runnerId':RUNNER,'enabled':True}])
        if path==f'/api/workspaces/{WORKSPACE}/main-checkout' and state.mainCheckout is not None: return self.reply(main_checkout_view(parse_qs(url.query)))
        if path==f'/api/workspaces/{WORKSPACE}': return self.reply({'id':WORKSPACE,'name':'Composer fixture','runnerId':RUNNER,'provider':'codex','model':'fixture-model',
            **({'mainCheckoutActions':True,'repoHealth':{k:v for k,v in main_checkout_snapshot().items() if k in ('root','branch','head','state','upstream','ahead','behind','fileCount','fingerprint')}} if state.mainCheckout is not None else {})})
        if path=='/api/sessions': return self.reply([state.detail()] if parse_qs(url.query).get('view',['open'])[0]=='open' else [])
        if path==f'/api/sessions/{SESSION}/move-targets' and state.machineTargets is not None: return self.reply(state.machineTargets)
        if path==f'/api/sessions/{SESSION}': return self.reply(state.detail())
        if path==f'/api/sessions/{CREATED}': return self.reply({**state.detail(),'id':CREATED,'title':'Created conversation'})
        if path.endswith('/events/page'): return self.reply({'events':state.rows[-200:],'hasMore':False})
        if path.endswith('/turns'): return self.reply(state.queuedTurns+[{'id':v['turnId'],'turnId':v['turnId'],'content':v['request']['content'],'kind':v['kind']} for v in state.turns.values() if v['kind']!='steer'])
        if path.endswith('/retry-message'): return self.reply(state.retryMessage)
        if path==f'/api/runners/{RUNNER}/codex-rate-limit-reset': return self.reply({'active':None,'latest':None})
        if path.startswith(f'/api/runners/{RUNNER}/codex-rate-limit-reset/'): return self.reply({'id':'a07c-reset-1','runnerId':RUNNER,
            'clientRequestId':'x','accountFingerprint':'x','status':'PENDING','consumeState':'PENDING','refreshState':'PENDING',
            'createdAt':'2026-10-09T00:00:00Z','updatedAt':'2026-10-09T00:00:00Z'})
        if path=='/api/free-model-trial': return self.reply({'eligible':state.orbitModels is not None,'consented':False,
            **({'orbitModels':state.orbitModels} if state.orbitModels else {})})
        if path=='/api/providers/pools': return self.reply(state.pools)
        if path=='/api/attachments/usage': return self.reply(state.storageUsage)
        if path.startswith('/api/attachments/'):
            att=state.attachments.get(path.split('/')[-1])
            if att: state.downloads.append({'path':path,'sha256':att['sha256']})
            return self.reply(att['bytes'],mime=att['mime']) if att else self.reply({},404)
        if path=='/api/runners': return self.reply([{**{'id':RUNNER,'name':'Fixture runner','online':True,'runsAsRoot':False,'capabilities':['codex-account-move/v1'],
            'planUsage':{'codex':{'primary':{'utilization':23},'secondary':{'utilization':42},'fetchedAt':'2026-10-04T00:00:00Z','accounts':{'1a2b3c4d':{'primary':{'utilization':71}}}},'claude':{'primary':{'utilization':11}}},
            'modelCatalog':{'codex':[{'value':'fixture-model','label':'Fixture One','reasoningLevels':['low','high'],'serviceTiers':['priority'],'permissionModes':['default','plan']},{'value':'fixture-model-2','label':'Fixture Two'}],'claude':[{'value':'claude-model','label':'Claude model'}]},
            'engines':[{'engine':'codex','installed':True,'auth':'yes','accounts':[{'id':'default','name':'Default','auth':'yes'},{'id':'1a2b3c4d','name':'Second account','auth':'yes'},{'id':'deadbeef','name':'Expired account','auth':'no'}]}, {'engine':'claude','installed':True,'auth':'yes','accounts':[{'id':'default','name':'Default','auth':'yes'},{'id':'abcd1234','name':'Claude account','auth':'yes'}]}]},**state.runnerExtra}])
        if path=='/api/providers': return self.reply(state.providers if state.providers is not None else
            [{'slug':'custom-codex','label':'Custom account','runtime':'codex','models':[{'value':'custom-model','label':'Custom model'}]}])
        if path==f'/api/projects/{PROJECT}/landings': return self.reply(state.landings)
        if path==f'/api/projects/{PROJECT}': return self.reply({'id':PROJECT,'title':'Composer discussion','acceptanceCriteriaItems':[{'ordinal':0,'text':'Keep the discussion draft'}]})
        if path==f'/api/projects/{PROJECT}/acceptance/confirmation': return self.reply({'state':'UNCONFIRMED','currentVersion':{'digest':'fixture-criteria-seal'}})
        if path.endswith('/confirmation-under-review'): return self.reply(None)
        # The composer's `@` and `#` menus (composer_refs_fixture).
        if path=='/api/sessions/search': return self.reply(composer_refs_fixture.hits(SESSION,'Composer conversation',parse_qs(url.query).get('q',[''])[0]))
        if path=='/api/projects/sidebar': return self.reply(composer_refs_fixture.projects(PROJECT))
        if path=='/api/tasks/page': return self.reply(composer_refs_fixture.tasks(parse_qs(url.query).get('q',[''])[0]))
        return self.reply([])
    def video(self,key):
        if key not in VIDEOS: return self.reply({'message':'no such link'},404)
        data,mime=VIDEOS[key]; start,end=0,len(data)-1
        m=re.fullmatch(r'bytes=(\d+)-(\d*)',self.headers.get('Range',''))
        if m: start=int(m.group(1)); end=min(int(m.group(2)),end) if m.group(2) else end
        self.send_response(206 if m else 200); self.send_header('Content-Type',mime); self.send_header('Accept-Ranges','bytes')
        if m: self.send_header('Content-Range',f'bytes {start}-{end}/{len(data)}')
        self.send_header('Content-Length',str(end-start+1)); self.end_headers()
        try: self.wfile.write(data[start:end+1])
        except (BrokenPipeError,ConnectionResetError): pass
    def drive(self,url):
        path=url.path[len('/api/drive/'):]; query=parse_qs(url.query)
        if path=='chats':
            cloud={'state':'READY','runner':'Orbit Cloud','online':True,'runnerId':RUNNER,
                'seed':{'engine':'claude','provider':'claude','providerBuiltin':True,'model':'claude-opus-5-5','effort':None},**state.driveCloud}
            return self.reply({'workspace':{'id':WORKSPACE,'name':'Drive'} if state.driveHidden else None,
                'workspaceFrom':'ORBIT_CLOUD' if state.driveHidden else None,'cloud':cloud,'fab':state.driveFab,'chats':state.driveChats,'more':False})
        if path.startswith('chats/') and path.endswith('/groups'): return self.reply({'groups':state.driveGroups})
        if path.startswith('chats/') and path.endswith('/questions'): return self.reply({'questions':state.driveQuestions})
        if path=='entries':
            folder=query.get('parentId',['root'])[0]
            return self.reply({'folder':drive_entry(folder),'entries':[drive_entry(k) for k,v in DRIVE.items() if v[0]==folder],'nextCursor':None})
        if path.startswith('entries/') and path.count('/')==1: return self.reply(drive_entry(path.split('/')[1]))
        if path.startswith('entries/') and path.endswith('/versions'): return self.reply({'entry':drive_entry(path.split('/')[1]),'versions':[]})
        if path=='trash': return self.reply({'groups':[],'nextCursor':None})
        if path=='syncs': return self.reply({'syncs':[]})
        if path=='usage': return self.reply(state.driveUsage)
        return self.reply({'message':'unsupported drive path'},404)

# The drive the Drive chat's captures browse, as the board draws it: id → (parent, kind, name, size, writer session or None, when).
DRIVE={
    'root':(None,'FOLDER','',0,None,'2026-09-01T09:00:00Z'),
    'scans':('root','FOLDER','Scans',0,None,'2026-11-06T09:00:00Z'),
    'receipts':('root','FOLDER','Receipts 2026',0,None,'2026-11-26T14:32:00Z'),
    'documents':('root','FOLDER','Documents',0,None,'2026-01-04T09:00:00Z'),
    'img4821':('scans','FILE','IMG_4821.jpg',240000,None,'2026-10-03T09:00:00Z'),
    'scan12':('scans','FILE','scan 12.pdf',88000,None,'2026-10-09T09:00:00Z'),
    'scan13':('scans','FILE','scan 13.pdf',1100000,None,'2026-10-11T09:00:00Z'),
    'img4907':('scans','FILE','IMG_4907.jpg',240000,None,'2026-10-18T09:00:00Z'),
    'receipt2':('scans','FILE','receipt (2).pdf',88000,None,'2026-10-24T09:00:00Z'),
    'img5011':('scans','FILE','IMG_5011.jpg',1100000,None,'2026-11-02T09:00:00Z'),
    'scan14':('scans','FILE','scan 14.pdf',240000,None,'2026-11-06T09:00:00Z'),
    'lease':('scans','FILE','lease-2026.pdf',2300000,None,'2026-09-30T09:00:00Z'),
    'r10':('receipts','FOLDER','2026-10',0,None,'2026-11-26T14:32:00Z'),
    'r11':('receipts','FOLDER','2026-11',0,None,'2026-11-26T14:32:00Z'),
    'r09':('receipts','FOLDER','2026-09',0,None,'2026-10-02T09:00:00Z'),
    'r08':('receipts','FOLDER','2026-08',0,None,'2026-09-01T09:00:00Z'),
    'totals':('receipts','FILE','2026 totals.xlsx',44000,SESSION,'2026-11-26T14:32:00Z'),
    'shop':('receipts','FILE','shop index.pdf',88000,SESSION,'2026-11-26T14:32:00Z'),
    'bluebottle':('r10','FILE','2026-10-03 Blue Bottle.pdf',88000,SESSION,'2026-11-26T14:32:00Z'),
    # Videos the player opens (board drive-video-player 02): one that plays, and an .mkv whose bytes no player reads.
    'videos':('root','FOLDER','Video',0,None,'2026-11-24T01:51:00Z'),
    'ep1':('videos','FILE','Episode 01.mkv',882_900_000,None,'2026-11-24T01:51:00Z'),
    'ep2':('videos','FILE','Episode 02.webm',42_553,None,'2026-11-24T01:51:00Z'),
}
VIDEOS={'ep1':(bytes(range(256))*64,'video/x-matroska'),
    'ep2':(Path(os.path.dirname(os.path.abspath(__file__)),'drive-video-fixture.webm').read_bytes(),'video/webm')}
def drive_path(key):
    names=[]
    while key and DRIVE[key][0] is not None: names.append(DRIVE[key][2]); key=DRIVE[key][0]
    return '/'+'/'.join(reversed(names))
def drive_entry(key):
    parent,kind,name,size,writer,when=DRIVE[key]
    return {'id':key,'parentId':parent,'kind':kind,'name':name,'sizeBytes':size,'mtime':when,'currentVersionId':'v-'+key,'seq':1,
        'createdAt':when,'updatedAt':when,'lastWriter':{'kind':'AGENT','sessionId':writer,'at':when} if writer else {'kind':'OWNER','at':when},
        'path':drive_path(key)}

if __name__=='__main__':
    p=argparse.ArgumentParser(); p.add_argument('--port',type=int,default=18767); p.add_argument('--manifest'); a=p.parse_args()
    if a.manifest:
        Path(a.manifest).mkdir(parents=True,exist_ok=True); Path(a.manifest,'scope.json').write_text(json.dumps({'scope':'A07 controlled HTTP','session':SESSION,'workspace':WORKSPACE,'fixtureSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()})); raise SystemExit
    ThreadingHTTPServer(('127.0.0.1',a.port),Handler).serve_forever()
