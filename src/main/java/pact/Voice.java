package pact;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.*;
import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.web.client.RestClient;
import java.util.*;
import static pact.Rules.*;

/** One audio clip per explicit request. No redirects, disk, logs, transcript history or chat forwarding. */
final class Voice {
    private static final String MODEL="gpt-4o-mini-transcribe";
    private final RestClient client;
    private final ObjectMapper json;
    final ObjectNode target;

    Voice(ObjectMapper json,ClientHttpRequestFactory factory,String url,String key){
        this.json=json;
        target=obj().put("model",MODEL).put("url",url+"/v1/audio/transcriptions");
        var builder=RestClient.builder().requestFactory(factory);
        if(key!=null)builder.defaultHeaders(h->h.setBearerAuth(key));
        client=builder.build();
    }

    ObjectNode transcribe(ObjectNode data){
        check(data.path("audioConsent").isBoolean()&&data.path("audioConsent").asBoolean()
            &&target.equals(data.get("audioTarget")),400,"请单独确认本段录音的接收方");
        var format=text(data,"format",4);
        String encoded=text(data,"audio",4194304);
        byte[] clip;
        try{clip=Base64.getDecoder().decode(encoded);}
        catch(IllegalArgumentException invalid){throw new Failure(400,"录音无效");}
        valid(clip.length>=12&&clip.length<=3145728);
        boolean mp4=format.equals("mp4")&&clip[4]=='f'&&clip[5]=='t'&&clip[6]=='y'&&clip[7]=='p';
        boolean webm=format.equals("webm")&&clip[0]==0x1a&&clip[1]==0x45&&clip[2]==(byte)0xdf&&clip[3]==(byte)0xa3;
        valid(mp4||webm);
        var form=new LinkedMultiValueMap<String,Object>();
        form.add("model",MODEL);
        form.add("language","zh");
        var headers=new HttpHeaders();
        headers.setContentType(MediaType.parseMediaType("audio/"+format));
        form.add("file",new HttpEntity<>(new ByteArrayResource(clip){
            @Override public String getFilename(){return "voice."+format;}
        },headers));
        try{
            return client.post().uri(target.path("url").asText()).contentType(MediaType.MULTIPART_FORM_DATA)
                .body(form).exchange((req,res)->{
                    int status=res.getStatusCode().value();
                    if(status!=200)throw new Failure(502,"转写服务返回 HTTP "+status);
                    byte[] body=res.getBody().readNBytes(16385);
                    check(body.length<=16384,502,"转写结果过长");
                    var node=json.readTree(body);
                    check(node!=null&&node.path("text").isTextual()&&!node.path("text").asText().isBlank()
                        &&node.path("text").asText().length()<=120,502,"没有可用转写，请说简短的一句话");
                    return obj().put("text",node.get("text").asText().strip());
                });
        }catch(Failure e){throw e;}
        catch(Exception e){throw new Failure(502,"转写没有成功，可重新录音或继续打字");}
        finally{Arrays.fill(clip,(byte)0);}
    }
}
