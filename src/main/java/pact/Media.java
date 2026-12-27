package pact;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import java.io.*;
import java.awt.image.BufferedImage;
import javax.imageio.*;
import javax.imageio.stream.MemoryCacheImageInputStream;
import java.nio.file.*;
import java.sql.*;
import java.util.concurrent.*;
import static java.nio.charset.StandardCharsets.ISO_8859_1;
import static pact.Rules.*;

final class Media {
    private static final int MB=1048576;
    private static final Semaphore LIMIT=new Semaphore(2);
    private static class Capabilities { static final boolean CLIPS=detect(); }
    static boolean enabled(){return Capabilities.CLIPS;}
    private static boolean detect(){
        try{
            String enc=new String(run(null,List.of("ffmpeg","-hide_banner","-encoders")),ISO_8859_1);
            run(null,List.of("ffprobe","-version"));
            return enc.contains("libx264 ")&&enc.contains(" aac ")&&
                new String(run(null,List.of("ffmpeg","-hide_banner","-protocols")),ISO_8859_1).contains("  fd\n");
        }catch(Exception ex){return false;}
    }
    static ObjectNode record(ObjectNode task,ObjectNode d){
        var r=task.path("records").path(text(d,"day",10)).path(text(d,"at",5));
        check(r.isObject(),404,"附件不存在");
        return (ObjectNode)r;
    }
    static ObjectNode access(Connection db,long id,ObjectNode room,int me,ObjectNode d,boolean remove)throws SQLException{
        var t=find(room,number(d,"id",Integer.MAX_VALUE));
        var rec=record(t,d);
        check(rec.has("photo"),404,"附件不存在或已删除");
        long key=rec.get("photo").asLong();
        if(remove){
            check(t.get("who").asInt()==me,403,"仅上传者可删除");
            Store.update(db,"DELETE FROM photos WHERE room=? AND id=?",id,key);
            rec.remove(List.of("photo","kind"));
            return null;
        }
        try(var s=db.prepareStatement("SELECT body FROM photos WHERE room=? AND id=?")){
            s.setLong(1,id);s.setLong(2,key);
            try(var r=s.executeQuery()){
                check(r.next(),404,"附件已删除");
                return obj().put(rec.has("kind")?"clip":"jpeg",r.getBytes(1));
            }
        }
    }
    static void attach(Connection db,long id,ObjectNode room,ObjectNode d,byte[] payload)throws SQLException{
        check(payload!=null,409,"请重新提交");
        var rec=record(find(room,d.get("id").asInt()),d);
        Store.update(db,"INSERT INTO photos(room,body) VALUES(?,?)",id,payload);
        rec.put("photo",Store.lastId(db));
        if(d.has("clip"))rec.put("kind",d.get("kind").asText());
    }
    static byte[] clean(ObjectNode d){
        valid(BooleanNode.TRUE.equals(d.get("share"))&&d.has("image")!=d.has("clip"));
        check(LIMIT.tryAcquire(),503,"请稍后再试");
        try{
            boolean img=d.has("image");
            var value=d.get(img?"image":"clip");
            valid(value.isTextual());
            byte[] raw=Base64.getDecoder().decode(value.asText());
            check(raw.length<=(img?3:8)*MB,413,"文件过大");
            return img?picture(raw):clip(raw,text(d,"kind",5));
        }catch(Failure e){throw e;}
        catch(Exception e){throw new Failure(400,"附件无效或转码失败，请换文件或用文字打卡");}
        finally{LIMIT.release();}
    }
    static byte[] picture(byte[] raw)throws Exception{
        boolean png=raw.length>=8&&raw[0]==(byte)137 && raw[1]==80 && raw[2]==78 && raw[3]==71;
        valid(png||(raw.length>3&&raw[0]==(byte)255&&raw[1]==(byte)216&&raw[2]==(byte)255));
        if(png){
            var buf=java.nio.ByteBuffer.wrap(raw);
            int i=8;
            while(i<=raw.length-12){
                int n=buf.getInt(i);
                valid(n>=0&&n<=raw.length-i-12&&buf.getInt(i+4)!=0x6163544c); // acTL
                i+=12+n;
            }
        }
        var reader=ImageIO.getImageReadersByFormatName(png?"PNG":"JPEG").next();
        try(var input=new MemoryCacheImageInputStream(new ByteArrayInputStream(raw))){
            reader.setInput(input,true,true);
            reader.addIIOReadWarningListener((source,message)->{throw new Failure(400,"图片损坏");});
            int w=reader.getWidth(0),h=reader.getHeight(0);
            check(w>0&&h>0&&Math.max(w,h)<=8192&&(long)w*h<=16000000,413,"图片像素过大");
            double scale=Math.min(1,1440.0/Math.max(w,h));
            var clean=new BufferedImage(Math.max(1,(int)(w*scale)),Math.max(1,(int)(h*scale)),BufferedImage.TYPE_INT_RGB);
            var g=clean.createGraphics();
            try{
                g.setRenderingHint(java.awt.RenderingHints.KEY_INTERPOLATION,java.awt.RenderingHints.VALUE_INTERPOLATION_BILINEAR);
                g.drawImage(reader.read(0),0,0,clean.getWidth(),clean.getHeight(),java.awt.Color.WHITE,null);
            }finally{g.dispose();}
            var out=new ByteArrayOutputStream();
            valid(ImageIO.write(clean,"JPEG",out));
            return out.toByteArray();
        }finally{reader.dispose();}
    }
    static byte[] run(Path input,List<String> cmd)throws Exception{
        var builder=new ProcessBuilder(cmd).redirectError(ProcessBuilder.Redirect.DISCARD);
        builder.environment().remove("OPENAI_API_KEY");
        if(input!=null)builder.redirectInput(input.toFile());
        var proc=builder.start();
        try{
            var output=new FutureTask<>(()->proc.getInputStream().readNBytes(8*MB+1));
            Thread.startVirtualThread(output);
            valid(proc.waitFor(12,TimeUnit.SECONDS)&&proc.exitValue()==0);
            byte[] bytes=output.get(2,TimeUnit.SECONDS);
            valid(bytes.length>0&&bytes.length<=8*MB);
            return bytes;
        }finally{proc.destroyForcibly();proc.getInputStream().close();}
    }
    static byte[] clip(byte[] raw,String kind)throws Exception{
        check(enabled(),503,"服务器暂不支持音视频");
        valid(Set.of("audio","video").contains(kind)&&raw.length>=12);
        String header=new String(raw,0,12,ISO_8859_1);
        boolean wav=header.startsWith("RIFF")&&header.endsWith("WAVE");
        valid(wav||header.startsWith("ftyp",4));
        Path file=Files.createTempFile("pact-",".media");
        try{
            Files.write(file,raw);
            var opts=List.of("-v","error","-max_alloc","67108864","-protocol_whitelist","fd","-f",wav?"wav":"mov","-i","fd:");
            var probe=new ArrayList<>(List.of("ffprobe"));
            probe.addAll(opts);
            probe.addAll(List.of("-show_entries","format=duration:stream=codec_type,codec_name,width,height,channels","-of","json"));
            var meta=new ObjectMapper().readTree(run(file,probe));
            double seconds=meta.path("format").path("duration").asDouble();
            valid(seconds>0&&seconds<=30);
            int video=0,audio=0;
            for(var stream:meta.path("streams")){
                String codec=stream.path("codec_name").asText();
                if(stream.path("codec_type").asText().equals("video")){
                    video++;
                    int w=stream.path("width").asInt(),h=stream.path("height").asInt();
                    valid(codec.equals("h264")&&w>0&&h>0&&w<=1920&&h<=1920&&w*h<=2073600);
                }else{
                    audio++;
                    valid(stream.path("codec_type").asText().equals("audio")&&Set.of("aac","pcm_s16le").contains(codec)
                        &&Set.of(1,2).contains(stream.path("channels").asInt()));
                }
            }
            valid(video==(kind.equals("video")?1:0)&&audio<=1&&video+audio>0);
            var cmd=new ArrayList<>(List.of("ffmpeg","-nostdin","-xerror","-threads","1","-max_pixels","2073600"));
            cmd.addAll(opts);
            cmd.addAll(List.of("-map_metadata","-1","-map_metadata:s","-1","-map_chapters","-1","-t","30","-sn","-dn"));
            if(video==1)cmd.addAll(List.of("-map","0:v:0","-vf","fps=20,scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2",
                "-c:v","libx264","-preset","veryfast","-pix_fmt","yuv420p","-b:v","650k","-maxrate","850k","-bufsize","1M","-g","40"));
            if(audio==1)cmd.addAll(List.of("-map","0:a:0","-c:a","aac","-ac","1","-ar","44100","-b:a","80k"));
            cmd.addAll(List.of("-threads","1","-movflags","frag_keyframe+empty_moov+default_base_moof","-f","mp4","pipe:1"));
            byte[] output=run(file,cmd);
            valid(new String(output,ISO_8859_1).contains("mdat"));
            return output;
        }finally{Files.deleteIfExists(file);}
    }
}
