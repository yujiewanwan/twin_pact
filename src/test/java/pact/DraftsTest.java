package pact;

import com.fasterxml.jackson.databind.node.*;
import com.sun.net.httpserver.HttpServer;
import java.net.*;
import java.util.List;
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
        var response=drafts.suggest(input());
        assertTrue(response.path("draft").path("days").isNull());
        assertTrue(response.path("draft").path("time").isNull());
        assertTrue(response.path("askDuration").asBoolean());
        assertEquals(1,calls.size());
        assertFalse(calls.getFirst().contains("PRIVATE_TEST"));
        assertEquals("读故事",json.readTree(calls.getFirst()).path("messages").get(1).get("content").asText());
    }
    @Test void partialDraft()throws Exception{
        output=good.replace("[1,2]","null").replace("\"18:30\"","null").replace("\"19:00\"","null");
        var r=drafts.suggest(input());
        assertEquals(json.readTree("[\"days\",\"time\"]"),r.get("missing"));
        assertTrue(r.path("draft").path("time").isNull());
        output=output.replace(":0,",":60,");
        assertEquals(3,drafts.suggest(input().put("phrase","每隔一小时读故事")).path("missing").size());
        output=output.replace(":60,",":3,");
        assertEquals(502,assertThrows(Failure.class,()->drafts.suggest(input())).status);
    }
    ObjectNode chatInput(){
        var data=input().put("input","晚半小时").put("zone","Asia/Shanghai");
        var draft=data.putObject("draft").put("time","19:00").put("who","me").put("title","阅读").put("duration","20分钟");
        draft.putArray("days").add(2);
        data.putArray("history").addObject().put("user","晚上七点").put("reply","还要调整吗？");
        return data;
    }
    @Test void contextAndAmbiguity()throws Exception{
        output="""
            {"patch":{"time":"19:30"},"ask":"none"}
            """;
        var response=drafts.chat(chatInput());
        assertEquals("none",response.path("ask").asText());
        assertEquals("阅读",response.path("draft").path("title").asText());
        var sent=json.readTree(calls.getFirst()).path("messages");
        assertEquals(4,sent.size());
        assertEquals("assistant",sent.get(2).path("role").asText());
        assertFalse(sent.toString().contains("PRIVATE_TEST"));
        for(String phrase:List.of("改到七点","早些，8点","纽约时间晚上九点","明天晚上七点")){
            var r=drafts.chat(chatInput().put("input",phrase));
            assertNotEquals("none",r.path("ask").asText());
        }
    }
    @Test void chatGuards(){
        var tooMany=chatInput();
        var h=tooMany.withArray("history");
        for(int i=0;i<3;i++)h.add(h.get(0));
        for(var bad:List.of(tooMany,chatInput().put("consent",false),chatInput().put("target","wrong"),
                chatInput().put("input"," ")) )assertThrows(Failure.class,()->drafts.chat(bad));
        assertTrue(calls.isEmpty());
        for(String bad:List.of("not json","{\"ask\":\"none\",\"patch\":{\"op\":\"done\"}}",
            "{\"ask\":\"none\",\"patch\":{\"days\":[7]}}","{\"ask\":\"accept\",\"patch\":{}}")){
            output=bad;
            assertEquals(502,assertThrows(Failure.class,()->drafts.chat(chatInput())).status);
        }
    }
    @Test void inventedDuration()throws Exception{
        for(String madeUp:List.of("1小时","一个小时","60分钟","半小时","1h","一刻钟")){
            output=good.replace("读故事","练琴"+madeUp);
            var r=drafts.suggest(input().put("phrase","小月每周一、三、五晚上七点练琴"));
            assertEquals("练琴",r.path("draft").path("title").asText());
            assertTrue(r.path("askDuration").asBoolean());
        }
        assertEquals("练琴20分钟",drafts.suggest(input().put("phrase","练琴20分钟")).path("draft").path("title").asText());
        for(String s:List.of("晚半小时","每隔一小时","七点三十分","建议20分钟？","20分钟还是30分钟"))
            assertNull(DurationEvidence.explicit(s));
        assertEquals("",DurationEvidence.explicit("不设时长"));
    }

    @Test void chatTimeout(){
        output="slow";
        drafts=new Drafts(json,server.getAddress().getPort(),"fixture",150);
        assertEquals(504,assertThrows(Failure.class,()->drafts.chat(chatInput())).status);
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
