import fcntl, json, os, pty, re, select, signal, struct, sys, tempfile, termios, time
from pathlib import Path
PI=os.environ['PI_BIN']; AGENT=os.path.expanduser('~/.pi/agent'); EXT=os.environ['PI_SUBAGENTS_EXT']
WIDTH=int(sys.argv[1]) if len(sys.argv)>1 else 120; HEIGHT=int(sys.argv[2]) if len(sys.argv)>2 else 40
ROOT=Path(tempfile.mkdtemp(prefix='p0-dash-cancel-')); WORK=ROOT/'work'; SESS=ROOT/'sessions'; WORK.mkdir(); SESS.mkdir()
env=os.environ.copy(); env.update({'PI_CODING_AGENT_DIR':AGENT,'PI_CODING_AGENT_SESSION_DIR':str(SESS),'PI_OFFLINE':'1','TERM':'xterm-256color'})
argv=[PI,'--no-extensions','-e',EXT,'--model','openai-codex/gpt-6-luna','--no-session','--no-mcp','--no-skills','--no-prompt-templates','--no-themes','--no-context-files','--no-builtin-tools','--tools','subagent','--tui-mode','regular']
pid,fd=pty.fork()
if pid==0: os.chdir(WORK); os.execvpe(PI,argv,env)
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',HEIGHT,WIDTH,0,0))
ANSI=re.compile(r'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]'); raw=bytearray(); t=time.time()
sent={'dash':False,'cancel':False,'confirm':False,'close':False,'quit':False}; markers=[]; status=None
while time.time()-t<40:
 r,_,_=select.select([fd],[],[],0.05)
 if r:
  try: raw.extend(os.read(fd,65536))
  except OSError: pass
 text=ANSI.sub('',raw.decode('utf-8','replace'))
 for m in ('Subagents dashboard','Cancel ','cancel:','cancelled'):
  if m in text and m not in markers: markers.append(m)
 if not sent['dash'] and 'gpt-6-luna' in text:
  time.sleep(.5); os.write(fd,b'/subagents dashboard\r'); sent['dash']=True
 if sent['dash'] and not sent['cancel'] and 'Subagents dashboard' in text:
  time.sleep(.4); os.write(fd,b'c'); sent['cancel']=True
 if sent['cancel'] and not sent['confirm'] and 'Cancel ' in text:
  time.sleep(.3); os.write(fd,b'y'); sent['confirm']=True
 if sent['confirm'] and not sent['close'] and ('cancel:' in text or 'cancelled' in text):
  time.sleep(.8); os.write(fd,b'q'); sent['close']=True
 if sent['close'] and not sent['quit']:
  time.sleep(.4); os.write(fd,b'/quit\r'); sent['quit']=True
 done,s=os.waitpid(pid,os.WNOHANG)
 if done==pid: status=s; break
try: os.kill(pid,signal.SIGKILL)
except: pass
try: os.waitpid(pid,0)
except: pass
print(json.dumps({'exit_status':status,'markers':markers,'sent':sent,'tail':ANSI.sub('',raw.decode('utf-8','replace'))[-4000:]},indent=2))
