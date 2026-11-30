import fcntl,json,os,pty,re,select,signal,struct,tempfile,termios,time
from pathlib import Path
PI=os.environ['PI_BIN']; AGENT=os.environ.get('PI_SUBAGENTS_TEST_AGENT_DIR') or os.path.expanduser('~/.pi/agent'); EXT=os.environ['PI_SUBAGENTS_EXT']
ROOT=Path(tempfile.mkdtemp(prefix='p0-pure-ui-')); WORK=ROOT/'work'; SESS=ROOT/'sessions'; WORK.mkdir(); SESS.mkdir()
env=os.environ.copy(); env.update({'PI_CODING_AGENT_DIR':AGENT,'PI_CODING_AGENT_SESSION_DIR':str(SESS),'PI_OFFLINE':'1','TERM':'xterm-256color'})
argv=[PI,'--no-extensions','-e',EXT,'--no-skills','--no-prompt-templates','--no-themes','--no-context-files','--no-mcp','--session-dir',str(SESS),'--tui-mode','regular','--model','openai-codex/gpt-6-luna']
pid,fd=pty.fork()
if pid==0: os.chdir(WORK); os.execvpe(PI,argv,env)
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',40,120,0,0)); raw=bytearray(); t=time.time(); sent=False
while time.time()-t<15:
 r,_,_=select.select([fd],[],[],0.05)
 if r:
  try: raw.extend(os.read(fd,65536))
  except OSError: pass
 text=re.sub(r'\x1b\[[0-9;?]*[ -/]*[@-~]','',raw.decode('utf-8','replace'))
 if not sent and 'gpt-6-luna' in text:
  time.sleep(1); os.write(fd,b'/quit\r'); sent=True
 if sent and time.time()-t>3: break
try: os.kill(pid,signal.SIGKILL)
except: pass
try: os.waitpid(pid,0)
except: pass
files=list(SESS.glob('*.jsonl')); assistants=[]; usage=[]
for f in files:
 for line in f.read_text(errors='replace').splitlines():
  try: obj=json.loads(line)
  except: continue
  if obj.get('type')=='message' and obj.get('message',{}).get('role')=='assistant':
   assistants.append(obj['message']); usage.append(obj['message'].get('usage'))
print(json.dumps({'sessionFiles':len(files),'assistantMessages':len(assistants),'usage':usage,'input':sum((u or {}).get('input',0) for u in usage),'output':sum((u or {}).get('output',0) for u in usage)},indent=2))
