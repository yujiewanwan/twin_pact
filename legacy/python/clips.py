"""Optional short audio/video. Allow only a seekable input fd, never a URL or playlist."""
import base64
import json
import math
import shutil
import subprocess
import tempfile
import threading
from model import Problem, require

LIMIT = 8 * 1024 * 1024
FF = shutil.which('ffmpeg')
PROBE = shutil.which('ffprobe')
LOCK = threading.BoundedSemaphore(2)


def available():
    if not FF or not PROBE:
        return False
    try:
        def query(flag):
            return subprocess.check_output([FF,'-hide_banner',flag],timeout=3,
                                           stderr=subprocess.DEVNULL).decode()
        encoders=query('-encoders')
        return 'libx264 ' in encoders and ' aac ' in encoders and '  fd\n' in query('-protocols')
    except (OSError,subprocess.SubprocessError):
        return False


ENABLED=available()


def transcode(encoded,kind):
    require(ENABLED,'服务器暂不支持音视频，请用文字打卡',503)
    require(kind in ('video','audio') and isinstance(encoded,str),'附件类型无效')
    require(len(encoded)<=4*((LIMIT+2)//3),'文件不能超过 8 MiB',413)
    require(LOCK.acquire(blocking=False),'正在处理其他附件，请稍后再试',503)
    try:
        raw=base64.b64decode(encoded,validate=True)
        require(len(raw)<=LIMIT,'文件过大',413)
        wav=raw[:4]==b'RIFF' and raw[8:12]==b'WAVE'
        require(wav or raw[4:8]==b'ftyp','仅支持 WAV、M4A 或 MP4')
        opts=['-v','error','-max_alloc','67108864','-protocol_whitelist','fd',
              '-f','wav' if wav else 'mov','-i','fd:']
        with tempfile.TemporaryFile() as src:
            src.write(raw)
            def run(command):
                src.seek(0)
                return subprocess.run(command,stdin=src,stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL,timeout=12,check=True).stdout
            meta=json.loads(run([PROBE,*opts,'-show_entries',
                'format=duration:stream=codec_type,codec_name,width,height,channels',
                '-of','json']))
            seconds=float(meta['format']['duration'])
            require(math.isfinite(seconds) and 0<seconds<=30,'请选择 30 秒以内的片段')
            streams=meta['streams']
            video=[s for s in streams if s['codec_type']=='video']
            audio=[s for s in streams if s['codec_type']=='audio']
            require(len(streams)==len(video)+len(audio) and len(audio)<=1 and
                    len(video)==int(kind=='video') and (video or audio),'轨道与附件类型不符')
            if video:
                v=video[0]
                require(v['codec_name']=='h264' and 0<v['width']<=1920 and 0<v['height']<=1920
                        and v['width']*v['height']<=2073600,'仅支持 1080p 以内 H.264')
            if audio:
                require(audio[0]['codec_name'] in ('aac','pcm_s16le') and
                        audio[0]['channels'] in (1,2),'仅支持 AAC 或 16 位 PCM')
            args=[FF,'-nostdin','-xerror','-threads','1','-max_pixels','2073600',*opts,
                  '-map_metadata','-1','-map_metadata:s','-1','-map_chapters','-1',
                  '-t','30','-sn','-dn']
            if video:
                args+=['-map','0:v:0','-vf',
                       'fps=20,scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2',
                       '-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p',
                       '-b:v','650k','-maxrate','850k','-bufsize','1M','-g','40']
            if audio:
                args+=['-map','0:a:0','-c:a','aac','-ac','1','-ar','44100','-b:a','80k']
            out=run([*args,'-threads','1','-movflags','frag_keyframe+empty_moov+default_base_moof',
                     '-f','mp4','pipe:1'])
            require(0<len(out)<=LIMIT and b'mdat' in out,'转换失败')
            return out
    except (ValueError,TypeError,KeyError,OSError,subprocess.SubprocessError):
        raise Problem('片段无效或转换失败，请换文件或用文字打卡')
    finally:
        LOCK.release()
