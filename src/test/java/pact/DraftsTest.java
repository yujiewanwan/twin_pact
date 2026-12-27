package pact;

import com.fasterxml.jackson.databind.node.*;
import com.sun.net.httpserver.HttpServer;
import java.net.*;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.*;
import static org.junit.jupiter.api.Assertions.*;
import static pact.Rules.*;

class DraftsTest {
    final com.fasterxml.jackson.databind.ObjectMapper json=new TwinPact().mapper();
    HttpServer server;
    Drafts drafts;
    final CopyOnWriteArrayList<String> calls=new CopyOnWriteArrayList<>();
    final String good="""
      {"title":"读故事","time":"18:30","days":[1,2],"every":0,"until":"19:00"}
      """;
    volatile String output=good;
    @BeforeEach void start()throws Exception{
        server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/v1/chat/completions",ex->{
            try(ex){
                calls.add(new String(ex.getRequestBody().readAllBytes(),java.nio.charset.StandardCharsets.UTF_8));
                if(ex.getRequestHeaders().containsKey("Authorization"))calls.add("unexpected credential");
                if("slow".equals(output))try{Thread.sleep(700);}catch(InterruptedException ignored){}
                var response=obj().put("id","fiction").put("model","fixture").put("created",1).put("object","chat.completion");
                response.putArray("choices").addObject().put("finish_reason","stop").put("index",0)
                    .putObject("message").put("role","assistant").put("content",output);
                var bytes=json.writeValueAsBytes(response);
                ex.getResponseHeaders().add("Content-Type","application/json");
                ex.sendResponseHeaders(200,bytes.length);
                ex.getResponseBody().write(bytes);
            }
        });
        server.start();
        drafts=new Drafts(json,server.getAddress().getPort(),"fixture",3000);
    }
    @AfterEach void stop(){server.stop(0);}
    ObjectNode input(){
        var d=obj().put("consent",true).put("phrase","读故事").put("note","PRIVATE_TEST");
        return d.set("target",drafts.target.deepCopy());
    }
    @Test void explicitConsent()throws Exception{
        assertThrows(Failure.class,()->drafts.suggest(input().put("consent",false)));
        assertThrows(Failure.class,()->drafts.suggest(input().put("target","other")));
        assertTrue(calls.isEmpty());
        assertEquals(json.readTree(good),drafts.suggest(input()).get("draft"));
        assertEquals(1,calls.size());
        assertFalse(calls.getFirst().contains("PRIVATE_TEST"));
        assertEquals("读故事",json.readTree(calls.getFirst()).path("messages").get(1).get("content").asText());
    }
    @Test void malformed(){
        for(String bad:new String[]{"bad",good.replace("18:30","29:00"),good.replace("1,2","true"),good.replace("{","{\"op\":\"done\","),"x".repeat(33000)}){
            output=bad;
            assertEquals(502,assertThrows(Failure.class,()->drafts.suggest(input())).status);
        }
    }
    @Test void unavailable(){
        server.stop(0);
        assertEquals(502,assertThrows(Failure.class,()->drafts.suggest(input())).status);
    }
    @Test void timeout(){
        output="slow";
        drafts=new Drafts(json,server.getAddress().getPort(),"fixture",150);
        assertEquals(504,assertThrows(Failure.class,()->drafts.suggest(input())).status);
    }

    ObjectNode advice(String mode,String rows)throws Exception{
        var request=input().put("mode",mode);
        request.set("metrics",json.readTree(rows));
        return request;
    }
    @Test void numericOnly()throws Exception{
        output="{\"choice\":0,\"action\":2}";
        for(String mode:new String[]{"week","schedule","remind","habit"}){
            String rows=switch(mode){
                case "week" -> "[[4,3,1,3,2]]";
                case "habit" -> "[[9,10,2,4]]";
                case "schedule" -> "[[15,30,2]]";
                default -> "[[3,-5,0]]";
            };
            assertEquals(2,drafts.advise(advice(mode,rows)).path("action").intValue());
            var sent=json.readTree(calls.getLast()).get("messages");
            assertEquals(rows,sent.get(1).get("content").asText());
            assertFalse(sent.toString().contains("PRIVATE_TEST"));
            assertFalse(sent.toString().contains("读故事"));
        }
        assertEquals(4,calls.size());
    }
    @Test void rejectPrivateOrInvalidMetrics()throws Exception{
        var d=advice("week","[[4,3,1,3,2]]");
        assertThrows(Failure.class,()->drafts.advise(d.deepCopy().put("consent",false)));
        assertThrows(Failure.class,()->drafts.advise(d.deepCopy().put("target","changed")));
        for(String raw:new String[]{"[[2,2,3,4]]","[[4,3,1,4]]","[[3,4,-1,3]]","[[1,3,2]]"})
            assertThrows(Failure.class,()->drafts.advise(advice("habit",raw)));
        for(String raw:new String[]{"[]","[[1,2,3,1,0]]","[[4,3,1,3,\"name\"]]","[[4,3,true,3,0]]"})
            assertThrows(Failure.class,()->drafts.advise(advice("week",raw)));
        assertTrue(calls.isEmpty());
    }
    @Test void mixedRemindersNeedAdaptiveMode()throws Exception{
        var d=advice("remind","[[10,20,10],[8,2,0]]");
        output="{\"choice\":0,\"action\":0}";
        assertEquals(502,assertThrows(Failure.class,()->drafts.advise(d)).status);
        output="{\"choice\":0,\"action\":2}";
        assertEquals(2,drafts.advise(d).get("action").asInt());
    }
    @Test void rejectInventedDecision()throws Exception{
        var d=advice("week","[[4,3,1,3,2]]");
        for(String bad:new String[]{"{\"choice\":1,\"action\":0}","{\"choice\":0,\"action\":3}",
                 "{\"choice\":0,\"action\":0,\"op\":\"done\"}","{}"}){
            output=bad;
            assertEquals(502,assertThrows(Failure.class,()->drafts.advise(d)).status);
        }
    }
}
