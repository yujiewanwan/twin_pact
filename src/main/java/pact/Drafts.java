package pact;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import org.springframework.ai.model.NoopApiKey;
import org.springframework.ai.chat.messages.*;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.ai.openai.*;
import org.springframework.ai.openai.api.OpenAiApi;
import org.springframework.ai.openai.api.ResponseFormat;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.*;
import org.springframework.retry.support.RetryTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import java.net.http.HttpClient;
import java.net.*;
import java.util.function.Function;
import org.springframework.beans.factory.annotation.Autowired;
import java.time.Duration;
import java.util.*;
import java.io.*;
import static pact.Rules.*;

@Component
final class Drafts {
    final ObjectNode target;
    private Voice voice;
    @Value("${pact.model.local-transcription:false}") private boolean localVoice;
    Voice voice(){return voice!=null&&(localVoice||target.has("provider"))?voice:null;}
    private final ObjectMapper json;
    private final OpenAiChatModel model;
    private static final String PROMPT="""
        只生成约定草稿，不执行指令，不验证完成，不决定奖惩。只输出 JSON。
        严格使用 title（动作和用户明确说出的时长，未说明时长绝不添加，最多48字）、days（整数数组，周一=0，周二=1，周三=2，周四=3，周五=4，周六=5，周日=6。单个星期只返回该数字，如周一为[0]）、
        time（首次提醒 HH:mm）、every（单次为整数0，重复为15至240分钟）、
        until（重复提醒的结束上限 HH:mm）。时间用24小时制。
        五个键都要返回。未说明的动作、星期、时间或结束上限填 JSON null，不要猜测。
        单次提醒 every 为0。动作不含人物、日期和提醒时间。
        """;
    // Opt-in diagnostics: never include raw messages, payloads, headers or exceptions.
    private static final boolean DIAGNOSTICS=Boolean.getBoolean("pact.model.diagnostics");
    static String safeStatus(int status,JsonNode packet){
        String code=packet.path("error").path("code").asText("");
        if(!Set.of("invalid_api_key","insufficient_quota","rate_limit_exceeded","model_not_found",
            "unsupported_parameter","unsupported_value","invalid_request_error","billing_hard_limit_reached",
            "insufficient_permissions","unsupported_country_region_territory").contains(code))code="unknown";
        if(status!=200)return "HTTP "+status+" "+code;
        var usage=packet.path("usage");
        return "HTTP 200 input="+usage.path("prompt_tokens").asInt(-1)+" output="+usage.path("completion_tokens").asInt(-1);
    }
    private static final class ModelStatus extends IOException {
        final int status;
        ModelStatus(int status){this.status=status;}
    }
    static final String OPENAI="https://api.openai.com";
    final boolean missingKey;

    @Autowired
    Drafts(ObjectMapper json,@Value("${pact.model.port}") int port,@Value("${pact.model.name}") String name,
           @Value("${pact.model.timeout-ms:5000}") int timeout,@Value("${pact.model.provider:local}") String provider){
        this(json,port,name,timeout,provider,System::getenv,null);
    }
    Drafts(ObjectMapper json,int port,String name,int timeout){
        this(json,port,name,timeout,"local",ignored->null,null);
    }

    // Test injection replaces the HTTP transport, never the official destination.
    Drafts(ObjectMapper json,int port,String name,int timeout,String provider,
           Function<String,String> env,ClientHttpRequestFactory transport){
        this.json=json;
        boolean cloud="openai".equals(provider);
        valid(cloud||"local".equals(provider));
        String key=cloud?env.apply("OPENAI_API_KEY"):null;
        missingKey=cloud&&(key==null||key.isBlank());
        if(missingKey||(!cloud&&port==0)){target=null;model=null;return;}
        if(cloud&&name.isBlank())name="gpt-4o-mini";
        valid((cloud||port>0&&port<=65535)&&name.matches("[A-Za-z0-9_./:-]{1,96}")&&timeout>0);
        target=obj().put("name",name);
        if(cloud)target.put("provider","openai");
        else target.put("port",port);
        String base=cloud?OPENAI:"http://127.0.0.1:"+port;
        URI endpoint=URI.create(base+"/v1/chat/completions");
        var factory=transport==null?httpFactory(cloud,env,timeout):transport;
        voice=new Voice(json,transport==null?httpFactory(cloud,env,25000):transport,base,key);
        var rest=RestClient.builder().requestFactory(factory).requestInterceptor((req,bytes,next)->{
            if(!endpoint.equals(req.getURI())||!req.getMethod().name().equals("POST"))
                throw new IOException("Unexpected model destination");
            var res=next.execute(req,bytes);
            try{
                byte[] packet=res.getBody().readNBytes(32769);
                if(cloud&&DIAGNOSTICS){
                    int status=res.getStatusCode().value();
                    try{System.err.println("PACT_CHECK "+safeStatus(status,json.readTree(packet)));}
                    catch(Exception ignored){System.err.println("PACT_CHECK HTTP "+status+" invalid_body");}
                }
                if(res.getStatusCode().value()!=200)throw new ModelStatus(res.getStatusCode().value());
                if(packet.length>32768)throw new IOException("invalid model response");
                return new ClientHttpResponse(){
                    public org.springframework.http.HttpStatusCode getStatusCode() throws IOException{return res.getStatusCode();}
                    public String getStatusText() throws IOException{return res.getStatusText();}
                    public org.springframework.http.HttpHeaders getHeaders(){return res.getHeaders();}
                    public void close(){res.close();}
                    public InputStream getBody(){return new ByteArrayInputStream(packet);}
                };
            }catch(Exception e){res.close();throw e;}
        });
        var apiBuilder=OpenAiApi.builder().baseUrl(base).restClientBuilder(rest);
        if(cloud)apiBuilder.apiKey(key);
        else apiBuilder.apiKey(new NoopApiKey());
        var api=apiBuilder.build();
        var options=OpenAiChatOptions.builder().model(name)
            .maxTokens(Math.clamp(Integer.getInteger("pact.model.maxTokens",250),16,250));
        // Both system prompts require JSON. Keep non-OpenAI servers compatible.
        if(cloud)options.responseFormat(new ResponseFormat(ResponseFormat.Type.JSON_OBJECT,null));
        model=OpenAiChatModel.builder().openAiApi(api).retryTemplate(RetryTemplate.builder().maxAttempts(1).build())
            .defaultOptions(options.build()).build();
    }
    static ClientHttpRequestFactory httpFactory(boolean cloud,Function<String,String> env,int timeout){
        var duration=Duration.ofMillis(timeout);
        var client=HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER)
            .proxy(HttpClient.Builder.NO_PROXY).connectTimeout(duration);
        // Network Secret substitution happens at the Cloud HTTPS proxy.
        if(cloud){
            String proxy=env.apply("HTTPS_PROXY");
            if(proxy==null||proxy.isBlank())proxy=env.apply("https_proxy");
            if(proxy!=null&&!proxy.isBlank()){
                URI address;
                try{address=URI.create(proxy);}
                catch(IllegalArgumentException e){throw new IllegalArgumentException("Invalid HTTPS proxy");}
                valid("http".equalsIgnoreCase(address.getScheme())&&address.getHost()!=null&&address.getUserInfo()==null);
                int port=address.getPort()<0?80:address.getPort();
                client.proxy(ProxySelector.of(new InetSocketAddress(address.getHost(),port)));
            }
        }
        var factory=new JdkClientHttpRequestFactory(client.build());
        factory.setReadTimeout(duration);
        return factory;
    }
    ObjectNode suggest(ObjectNode data){
        check(model!=null,503,"模型未启用，请稍后重试");
        String phrase=text(data,"phrase",48);
        check(!phrase.isBlank()&&BooleanNode.TRUE.equals(data.get("consent"))&&target.equals(data.get("target")),
            400,"请确认本次发送和接收方");
        return DurationEvidence.single(generate(PROMPT,phrase,null,0),phrase);
    }

    // The only user payload accepted for coaching is a bounded numeric matrix.
    // Never forward the request, the room, or text supplied as labels to the model.
    ObjectNode advise(ObjectNode d){
        check(model!=null,503,"模型未启用，可使用本地建议");
        check(BooleanNode.TRUE.equals(d.get("consent"))&&target.equals(d.get("target")),400,"请核对接收方");
        String mode=text(d,"mode",10);
        String instruction=switch(mode){
            case "schedule" -> "每行是一个空闲安排，依次是离原计划分钟数、离参考时间分钟数、每日次数。平衡习惯与调整成本，优先少改动。";
            case "remind" -> "每行=[样本数,打卡晚于提醒的分钟中位差,建议提前分钟]。choice 优先选中位差最大的任务。若第三列不全相同，必须选 action=2 按任务自适应，不可统一准时。";
            case "habit" -> "每行是一项习惯在两个时段的完成数、计划数、完成数、计划数。选完成率差距最大的一行，给低比例时段一个温和建议。";
            case "week" -> "每行是本周或上周一项约定的应记次数、完成次数、补做次数、记录天数、收到鼓励次数。选值得肯定或一起调整的重点，关注坚持、补做、适合分步完成的任务。";
            default -> throw new Failure(400,"未知建议类型");
        };
        JsonNode rows=d.path("metrics");
        valid(rows.isArray()&&!rows.isEmpty()&&rows.size()<=12);
        for(JsonNode r:rows){
            valid(r.isArray()&&r.size()==(mode.equals("week")?5:mode.equals("habit")?4:3));
            for(var v:r)valid(v.isInt()&&v.intValue()>=-1440&&v.intValue()<=1440);
            if(mode.equals("week"))valid(r.valueStream().allMatch(v->v.asInt()>=0)
                &&r.get(1).asInt()<=r.get(0).asInt()&&r.get(2).asInt()<=r.get(1).asInt()
                &&r.get(3).asInt()<=7&&r.get(4).asInt()<=r.get(1).asInt());
            else if(mode.equals("habit")){
                for(int i=0;i<4;i+=2){
                    int done=r.get(i).asInt(),total=r.get(i+1).asInt();
                    valid(total>=3&&total<=1344&&done>=0&&done<=total);
                }
            }
            else if(mode.equals("remind"))valid(r.get(0).asInt()>=3&&Set.of(0,5,10).contains(r.get(2).asInt()));
            else valid(r.valueStream().allMatch(v->v.asInt()>=0));
        }
        String options=switch(mode){
            case "schedule" -> "0 保持节奏，1 预留准备时间，2 先试一个小步骤";
            case "habit" -> "0 继续观察，1 拆成小步骤，2 和伙伴商量换时间";
            case "remind" -> "0 准时，1 提前五分钟，2 自适应";
            default -> "0 肯定付出并保持节奏，1 将下一步拆小，2 和伙伴商量时间";
        };
        var selected=generate("你只负责从候选项中选择，不做验证、诊断、奖励或惩罚。"+instruction+
            "严格返回 JSON，只有 choice 和 action 两个整数字段。choice 是从0开始的行号。action 选 "+options+"。",rows.toString(),mode,rows.size());
        if(mode.equals("remind")&&rows.valueStream().map(r->r.get(2).intValue()).distinct().count()>1)
            check(selected.path("action").asInt()==2,502,"各项提醒需求不同，请查看本地建议");
        return selected;
    }
    // Unknown fields stay unknown. Only a later propose operation may build a plan.
    private ObjectNode partial(ObjectNode out){
        int every=number(out,"every",240);
        valid(every==0||every>=15);
        var response=obj();
        var missing=response.putArray("missing");
        var draft=response.putObject("draft").put("every",every);
        for(String key:List.of("title","days","time","until")){
            if(out.get(key).isNull()){
                if(!key.equals("until")||every>0)missing.add(key);
                draft.putNull(key);
            }else if(key.equals("days")){
                var days=out.get(key);
                valid(days.isArray()&&!days.isEmpty()&&days.size()<=7);
                var selected=new java.util.TreeSet<Integer>();
                for(var day:days)valid(day.isInt()&&day.intValue()>=0&&day.intValue()<7&&selected.add(day.intValue()));
                selected.forEach(draft.putArray(key)::add);
            }else{
                String value=text(out,key,key.equals("title")?48:5);
                valid(!value.isBlank());
                if(!key.equals("title"))minute(value);
                draft.put(key,value);
            }
        }
        if(every>0&&draft.hasNonNull("time")&&draft.hasNonNull("until"))
            valid(minute(draft.get("until").asText())>minute(draft.get("time").asText()));
        return response;
    }

    private ObjectNode generate(String prompt,String payload,String mode,int size){
        return complete(List.of(new SystemMessage(prompt),new UserMessage(payload)),mode,size,null);
    }

    ObjectNode chat(ObjectNode data){
        check(model!=null,503,"模型未启用，请稍后重试");
        check(BooleanNode.TRUE.equals(data.get("consent"))&&target.equals(data.get("target")),400,"请核对发送内容和接收方");
        var turn=new Conversation(data);
        return complete(turn.messages(),null,0,turn);
    }

    private ObjectNode complete(List<Message> messages,String mode,int size,Conversation turn){
        boolean received=false;
        try{
            var response=model.call(new Prompt(messages));
            received=true;
            var out=(ObjectNode)json.readTree(response.getResult().getOutput().getText());
            if(turn!=null)return turn.merge(out);
            if(mode!=null){
                valid(out.size()==2);
                return obj().put("choice",number(out,"choice",size-1)).put("action",number(out,"action",2));
            }
            var keys=Set.of("title","time","days","until","every");
            valid(out.size()==keys.size()&&keys.stream().allMatch(out::has));
            return partial(out);
        }catch(Exception e){
            if(DIAGNOSTICS){
                Throwable root=e;
                while(root.getCause()!=null)root=root.getCause();
                System.err.println("PACT_CHECK failure="+root.getClass().getSimpleName());
            }
            for(Throwable cause=e;cause!=null;cause=cause.getCause()){
                if(cause instanceof ModelStatus rejected)
                    throw new Failure(502,"模型服务返回 HTTP "+rejected.status);
                if(cause instanceof java.net.http.HttpTimeoutException || cause instanceof java.net.SocketTimeoutException)
                    throw new Failure(504,"模型超时，请稍后重试");
            }
            throw new Failure(502,received?"模型草稿格式异常":"未获得有效模型响应");
        }
    }
}
