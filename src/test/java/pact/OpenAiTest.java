package pact;

import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;
import org.springframework.http.*;
import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.mock.http.client.*;
import java.util.concurrent.atomic.AtomicInteger;
import static org.junit.jupiter.api.Assertions.*;
import static pact.Rules.*;

class OpenAiTest {
    private final com.fasterxml.jackson.databind.ObjectMapper json=new TwinPact().mapper();
    private final AtomicInteger calls=new AtomicInteger();
    // In-memory transport. No external connection or real environment variable access.
    private static final String MARKER="offline-test-marker";
    private ClientHttpRequestFactory transport(HttpStatus status){
        return (uri,method)->new MockClientHttpRequest(method,uri){
            @Override protected org.springframework.http.client.ClientHttpResponse executeInternal(){
                calls.incrementAndGet();
                assertEquals("https://api.openai.com/v1/chat/completions",getURI().toString());
                assertEquals(HttpMethod.POST,getMethod());
                assertTrue(("Bearer "+MARKER).equals(getHeaders().getFirst("Authorization")));
                assertFalse(getBodyAsString().contains(MARKER));
                assertFalse(getBodyAsString().contains("PRIVATE_TEST"));
                assertTrue(getBodyAsString().contains("json_object"));
                String content=getBodyAsString().contains("patch")?
                    "{\"patch\":{\"time\":\"19:30\"},\"ask\":\"none\"}":
                    getBodyAsString().contains("读故事")?
                    "{\"title\":\"读故事\",\"days\":[0],\"every\":0,\"time\":\"10:00\",\"until\":\"12:00\"}":
                    "{\"choice\":0,\"action\":1}";
                var packet=obj().put("id","offline").put("model","fixture").put("created",1).put("object","chat.completion");
                packet.putArray("choices").addObject().put("index",0).put("finish_reason","stop")
                    .putObject("message").put("role","assistant").put("content",content);
                var r=new MockClientHttpResponse(packet.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8),status);
                r.getHeaders().setContentType(MediaType.APPLICATION_JSON);
                return r;
            }
        };
    }
    private Drafts cloud(HttpStatus status){
        return new Drafts(json,0,"",5000,"openai",name->{
            assertEquals("OPENAI_API_KEY",name);
            return MARKER;
        },transport(status));
    }
    private ObjectNode request(Drafts d){
        return obj().put("phrase","读故事").put("note","PRIVATE_TEST").put("consent",true).set("target",d.target);
    }
    @Test void conversationUsesSameCloudTransport(){
        var d=cloud(HttpStatus.OK);
        var data=request(d).put("input","晚半小时").put("zone","Asia/Shanghai");
        data.putObject("draft").put("time","19:00");
        data.putArray("history").addObject().put("user","每晚七点").put("reply","想做什么？");
        assertEquals("19:30",d.chat(data).path("draft").path("time").asText());
        assertEquals(1,calls.get());
    }
    @Test void officialDestinationAndConsent()throws Exception{
        var d=cloud(HttpStatus.OK);
        assertEquals(obj().put("provider","openai").put("name","gpt-4o-mini"),d.target);
        assertThrows(Failure.class,()->d.suggest(request(d).put("consent",false)));
        assertThrows(Failure.class,()->d.suggest(request(d).set("target",obj().put("port",1234))));
        assertEquals(0,calls.get());
        assertEquals("读故事",d.suggest(request(d)).path("draft").path("title").asText());
        var advice=request(d).put("mode","schedule");
        advice.set("metrics",json.readTree("[[1,2,3]]"));
        assertEquals(1,d.advise(advice).path("action").asInt());
        assertEquals(2,calls.get());
    }
    @Test void missingKeyDisablesRequests(){
        var d=new Drafts(json,0,"",5000,"openai",name->null,transport(HttpStatus.OK));
        assertTrue(d.missingKey);
        assertNull(d.target);
        assertEquals(503,assertThrows(Failure.class,()->d.suggest(obj())).status);
        assertEquals(0,calls.get());
    }
    @Test void localNeverReadsKeyOrProxy(){
        var d=new Drafts(json,8888,"fixture",5000,"local",name->fail("Unexpected environment read"),null);
        assertEquals(8888,d.target.path("port").asInt());
    }
    @Test void diagnosticRedaction(){
        var packet=obj();
        packet.putObject("error").put("message","PRIVATE_TEST").put("code","PRIVATE_TEST");
        assertEquals("HTTP 401 unknown",Drafts.safeStatus(401,packet));
        packet.withObjectProperty("error").put("code","insufficient_quota");
        assertEquals("HTTP 429 insufficient_quota",Drafts.safeStatus(429,packet));
    }
    @Test void noRedirectOrRetry(){
        for(var status:new HttpStatus[]{HttpStatus.FOUND,HttpStatus.UNAUTHORIZED,HttpStatus.TOO_MANY_REQUESTS}){
            var d=cloud(status);
            var err=assertThrows(Failure.class,()->d.suggest(request(d)));
            assertEquals(502,err.status);
            assertFalse(err.getMessage().contains(MARKER));
        }
        assertEquals(3,calls.get());
    }
}
