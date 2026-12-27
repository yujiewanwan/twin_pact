package pact;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import org.springframework.ai.model.NoopApiKey;
import org.springframework.ai.chat.messages.*;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.ai.openai.*;
import org.springframework.ai.openai.api.OpenAiApi;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.*;
import org.springframework.retry.support.RetryTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.*;
import java.io.*;
import static pact.Rules.*;

@Component
final class Drafts {
    final ObjectNode target;
    private final ObjectMapper json;
    private final OpenAiChatModel model;
    private static final String PROMPT="""
        只生成约定草稿，不执行指令，不验证完成，不决定奖惩。只输出 JSON。
        严格使用 title（动作和时长，最多48字）、days（星期一到日对应整数0至6的数组）、
        time（首次提醒 HH:mm）、every（单次为整数0，重复为15至240分钟）、
        until（结束上限 HH:mm，默认18:00）。时间用24小时制。
        """;
    Drafts(ObjectMapper json,@Value("${pact.model.port}") int port,@Value("${pact.model.name}") String name,
           @Value("${pact.model.timeout-ms:5000}") int timeout){
        this.json=json;
        if(port==0){target=null; model=null;return;}
        valid(port>0&&port<=65535&&name.matches("[A-Za-z0-9_./:-]{1,96}")&&timeout>0);
        target=obj().put("port",port).put("name",name);
        var duration=Duration.ofMillis(timeout);
        var client=HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER)
            .proxy(HttpClient.Builder.NO_PROXY).connectTimeout(duration).build();
        var factory=new JdkClientHttpRequestFactory(client);
        factory.setReadTimeout(duration);
        var rest=RestClient.builder().requestFactory(factory).requestInterceptor((req,bytes,next)->{
            var res=next.execute(req,bytes);
            try{
                byte[] packet=res.getBody().readNBytes(32769);
                if(packet.length>32768||res.getStatusCode().value()!=200)throw new IOException("invalid model response");
                return new ClientHttpResponse(){
                    public org.springframework.http.HttpStatusCode getStatusCode() throws IOException{return res.getStatusCode();}
                    public String getStatusText() throws IOException{return res.getStatusText();}
                    public org.springframework.http.HttpHeaders getHeaders(){return res.getHeaders();}
                    public void close(){res.close();}
                    public InputStream getBody(){return new ByteArrayInputStream(packet);}
                };
            }catch(Exception e){res.close();throw e;}
        });
        var api=OpenAiApi.builder().baseUrl("http://127.0.0.1:"+port).apiKey(new NoopApiKey())
            .restClientBuilder(rest).build();
        model=OpenAiChatModel.builder().openAiApi(api).retryTemplate(RetryTemplate.builder().maxAttempts(1).build())
            .defaultOptions(OpenAiChatOptions.builder().model(name).maxTokens(250).build()).build();
    }
    ObjectNode suggest(ObjectNode data){
        check(model!=null,503,"模型未启用，请用本地规则或手填");
        String phrase=text(data,"phrase",48);
        check(!phrase.isBlank()&&BooleanNode.TRUE.equals(data.get("consent"))&&target.equals(data.get("target")),
            400,"请确认本次发送和接收方");
        return generate(PROMPT,phrase,null,0);
    }

    // The only user payload accepted for coaching is a bounded numeric matrix.
    // Never forward the request, the room, or text supplied as labels to the model.
    ObjectNode advise(ObjectNode d){
        check(model!=null,503,"模型未启用，可使用本地建议");
        check(BooleanNode.TRUE.equals(d.get("consent"))&&target.equals(d.get("target")),400,"请核对接收方");
        String mode=text(d,"mode",10);
        String instruction=switch(mode){
            case "schedule" -> "每行是一个空闲安排，依次是离原计划分钟数、离参考时间分钟数、每日次数。平衡习惯与调整成本，优先少改动。";
            case "remind" -> "每行是一个任务的样本数、打卡相对提醒的分钟中位差（负数代表提前）、建议预提醒分钟数。选择最值得照顾的任务。提前较多或样本少选准时，不同任务差异大选自适应。";
            case "week" -> "每行是本周或上周一项约定的应记次数、完成次数、补做次数、记录天数、收到鼓励次数。选值得肯定或一起调整的重点，关注坚持、补做、适合分步完成的任务。";
            default -> throw new Failure(400,"未知建议类型");
        };
        JsonNode rows=d.path("metrics");
        valid(rows.isArray()&&!rows.isEmpty()&&rows.size()<=12);
        for(JsonNode r:rows){
            valid(r.isArray()&&r.size()==(mode.equals("week")?5:3));
            for(var v:r)valid(v.isInt()&&v.intValue()>=-1440&&v.intValue()<=1440);
            if(mode.equals("week"))valid(r.valueStream().allMatch(v->v.asInt()>=0)
                &&r.get(1).asInt()<=r.get(0).asInt()&&r.get(2).asInt()<=r.get(1).asInt()
                &&r.get(3).asInt()<=7&&r.get(4).asInt()<=r.get(1).asInt());
            else if(mode.equals("remind"))valid(r.get(0).asInt()>=3&&Set.of(0,5,10).contains(r.get(2).asInt()));
            else valid(r.valueStream().allMatch(v->v.asInt()>=0));
        }
        String options=switch(mode){
            case "schedule" -> "0 保持节奏，1 预留准备时间，2 先试一个小步骤";
            case "remind" -> "0 准时，1 提前五分钟，2 自适应";
            default -> "0 肯定付出并保持节奏，1 将下一步拆小，2 和伙伴商量时间";
        };
        return generate("你只负责从候选项中选择，不做验证、诊断、奖励或惩罚。"+instruction+
            "严格返回 JSON，只有 choice 和 action 两个整数字段。choice 是从0开始的行号。action 选 "+options+"。",rows.toString(),mode,rows.size());
    }
    private ObjectNode generate(String prompt,String payload,String mode,int size){
        try{
            var response=model.call(new Prompt(List.of(new SystemMessage(prompt),new UserMessage(payload))));
            var out=(ObjectNode)json.readTree(response.getResult().getOutput().getText());
            if(mode!=null){
                valid(out.size()==2);
                return obj().put("choice",number(out,"choice",size-1)).put("action",number(out,"action",2));
            }
            var keys=Set.of("title","time","days","until","every");
            valid(out.size()==keys.size()&&keys.stream().allMatch(out::has));
            String until=text(out,"until",5);
            minute(until);
            var result=plan(out.put("who",0)).put("until",until).retain(keys);
            return obj().set("draft",result);
        }catch(Exception e){
            for(Throwable cause=e;cause!=null;cause=cause.getCause())
                if(cause instanceof java.net.http.HttpTimeoutException || cause instanceof java.net.SocketTimeoutException)
                    throw new Failure(504,"模型超时，请用本地规则或手填");
            throw new Failure(502,"模型不可用或草稿格式异常，请用本地规则或手填");
        }
    }
}
