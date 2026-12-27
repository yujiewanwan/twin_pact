"""Private attachments. Only re-encoded pixels go into SQLite."""
import base64
import io
import struct
try:
    from PIL import Image, features
    ENABLED = features.check("jpg") and features.check("zlib")
except (ImportError, OSError):
    ENABLED = False
from model import Problem, require, find, string

LIMIT = 3 * 1024 * 1024
MAX_BODY = LIMIT * 4 // 3 + 8192


def check_enabled():
    require(ENABLED,'图片功能不可用，服务器需要带 JPEG 和 PNG 支持的 Pillow。请用文字打卡。',503)


def clean_image(encoded):
    check_enabled()
    require(isinstance(encoded,str),'图片格式错误')
    require(len(encoded)<=LIMIT*4//3,'图片不能超过 3 MiB',413)
    try:
        raw=base64.b64decode(encoded,validate=True)
        with Image.open(io.BytesIO(raw),formats=('JPEG','PNG')) as image:
            require(image.width*image.height<=16_000_000 and max(image.size)<=8192,
                    '图片像素过大',413)
            require(not getattr(image,'is_animated',False),'只接受静态图片')
            image.load()
            image.thumbnail((1440,1440))
            # A fresh bitmap cannot inherit EXIF, GPS, ICC or PNG text chunks.
            bitmap=Image.new('RGB',image.size,'white')
            pixels=image.convert('RGBA')
            bitmap.paste(pixels,mask=pixels.getchannel('A'))
            output=io.BytesIO()
            bitmap.save(output,'JPEG',quality=85)
            return output.getvalue()
    except (OSError,ValueError,SyntaxError,struct.error,Image.DecompressionBombError,OverflowError):
        raise Problem('请使用有效的 JPEG 或 PNG 图片')


def read_or_remove(db,room,rid,me,data):
    task=find(room,data.get('id'))
    record=task['records'].get(string(data,'day',10),{}).get(string(data,'at',5),{})
    require(record.get('photo'),'图片不存在或已删除',404)
    key=(rid,record['photo'])
    if data['op']=='removePhoto':
        require(task['who']==me,'仅上传者可删除',403)
        db.execute('DELETE FROM photos WHERE room=? AND id=?',key)
        del record['photo']
        record.pop('kind',None)
        return
    if not record.get("kind"):
        check_enabled()
    row=db.execute('SELECT body FROM photos WHERE room=? AND id=?',key).fetchone()
    require(row,'图片已删除',404)
    return {'clip' if record.get('kind') else 'jpeg':base64.b64encode(row[0]).decode()}


def attach(db,room,rid,data,payload):
    require(data.get('share') is True,'请先确认分享图片')
    task=find(room,data['id'])
    record=task['records'][data['day']][data['at']]
    if 'clip' in data:
        record['kind']=data['kind']
    record['photo']=db.execute('INSERT INTO photos(room,body) VALUES (?,?)',
                               (rid,payload)).lastrowid
