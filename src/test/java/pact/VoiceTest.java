package pact;

import org.junit.jupiter.api.Test;
import org.springframework.http.*;
import org.springframework.http.client.*;
import org.springframework.mock.http.client.*;
import java.util.Base64;
import java.util.concurrent.atomic.AtomicInteger;
import static org.junit.jupiter.api.Assertions.*;
import static pact.Rules.*;

class VoiceTest {
    @Test void officialEndpointIsolatedFromChatAndDiagnostics(){
        var calls=new AtomicInteger();
        ClientHttpRequestFactory transport=(uri,method)->new MockClientHttpRequest(method,uri){
            @Override protected ClientHttpResponse executeInternal(){
                assertEquals("https://api.openai.com/v1/audio/transcriptions",getURI().toString());
                assertEquals(HttpMethod.POST,getMethod());
                assertTrue(getHeaders().containsHeader(HttpHeaders.AUTHORIZATION));
                assertTrue(getHeaders().getContentType().isCompatibleWith(MediaType.MULTIPART_FORM_DATA));
                String body=getBodyAsString();
                for(String part:new String[]{"voice.webm","gpt-4o-mini-transcribe","name=\"language\"","name=\"file\""})
                    assertTrue(body.contains(part));
                for(String part:new String[]{"PRIVATE","scope","audioConsent","history","Authorization","offline-marker"})
                    assertFalse(body.contains(part));
                int n=calls.incrementAndGet();
                var response=new MockClientHttpResponse((n==1?"{\"text\":\"fiction\"}":"PRIVATE_ERROR").getBytes(),
                    n==1?HttpStatus.OK:HttpStatus.TOO_MANY_REQUESTS);
                response.getHeaders().setContentType(MediaType.APPLICATION_JSON);
                return response;
            }
        };
        var drafts=new Drafts(new TwinPact().mapper(),0,"",3000,"openai",ignored->"offline-marker",transport);
        var voice=drafts.voice();
        assertNotNull(voice);
        byte[] bytes={0x1a,0x45,(byte)0xdf,(byte)0xa3,1,2,3,4,5,6,7,8};
        var data=obj().put("format","webm").put("audio",Base64.getEncoder().encodeToString(bytes))
            .put("scope","PRIVATE").put("consent",true);
        data.set("audioTarget",voice.target);
        assertThrows(Failure.class,()->voice.transcribe(data));
        assertEquals(0,calls.get());
        data.put("audioConsent",true);
        assertEquals("fiction",voice.transcribe(data).get("text").asText());
        var error=assertThrows(Failure.class,()->voice.transcribe(data));
        assertEquals("转写服务返回 HTTP 429",error.getMessage());
        assertEquals(2,calls.get());
    }
}
