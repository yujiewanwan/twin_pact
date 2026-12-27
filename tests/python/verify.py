"""One reproducible, offline acceptance run. Stop on failure, retain output."""
from repo_paths import TARGET, WEB
import platform
import subprocess
import sys
from pathlib import Path
from importlib.metadata import version

ROOT=Path(__file__).resolve().parent
if __name__=='__main__':
    py=sys.executable
    steps=[['node','--check',str(WEB / 'app.js')],[py,'-m','unittest','-v'],
           [py,'-S','-m','unittest','-v']]+[[py,'-u',file+'.py']
                    for file in ('race','e2e','regression','companion_e2e','screenshots')]
    TARGET.mkdir(exist_ok=True)
    with (TARGET/'verification.txt').open('w',encoding='utf8') as file:
        def emit(line):
            print(line,flush=True)
            print(line,file=file,flush=True)
        emit('Synthetic local acceptance / '+platform.system()+' Python '+platform.python_version())
        for pkg in ['Pillow','playwright']:
            emit(pkg+' '+version(pkg))
        for tool in [['chromium','--version'],['ffmpeg','-version'],['node','--version']]:
            emit(subprocess.check_output(tool,text=True).splitlines()[0])
        for cmd in steps:
            emit('\n$ '+' '.join(['python' if v==py else v for v in cmd]))
            with subprocess.Popen(cmd,cwd=ROOT,text=True,stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT) as process:
                for line in process.stdout:
                    emit(line.rstrip())
                if process.wait():
                    raise SystemExit(process.returncode)
        emit('All local acceptance commands exited successfully.')
