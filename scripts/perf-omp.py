import fcntl,json,os,pty,re,select,signal,struct,subprocess,tempfile,termios,time
ANSI=re.compile(r'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]')
def rss(pid):
    try:return int(subprocess.check_output(['ps','-o','rss=','-p',str(pid)],text=True).strip())
    except:return None
root=tempfile.mkdtemp(prefix='p0-omp-clean-'); env=os.environ.copy(); env['TERM']='xterm-256color'; argv=['omp','--cwd',root]
pid,fd=pty.fork()
if pid==0: os.chdir(root); os.execvpe('omp',argv,env)
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',40,120,0,0)); raw=bytearray(); started=time.time(); first=None; samples=[]; status=None; sent=False
while time.time()-started<20:
    r,_,_=select.select([fd],[],[],0.05)
    if r:
        try:c=os.read(fd,65536)
        except OSError:c=b''
        if c:
            raw.extend(c)
            if first is None and ANSI.sub('',c.decode('utf-8','replace')).strip(): first=round((time.time()-started)*1000)
    if time.time()-started>2:
        v=rss(pid)
        if v:samples.append(v)
    if not sent and time.time()-started>4:
        os.write(fd,b'/quit\r'); sent=True
    done,s=os.waitpid(pid,os.WNOHANG)
    if done==pid:status=s;break
if status is None:
    try:os.kill(pid,signal.SIGKILL)
    except:pass
    _,status=os.waitpid(pid,0)
text=ANSI.sub('',raw.decode('utf-8','replace'))
print(json.dumps({'first_output_ms':first,'median_rss':sorted(samples)[len(samples)//2] if samples else None,'exit_status':status,'tail':text[-1000:]},indent=2))
