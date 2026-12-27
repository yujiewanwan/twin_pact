package pact;

import java.time.DateTimeException;
import jakarta.servlet.http.*;
import tools.jackson.databind.*;
import tools.jackson.databind.node.*;
import tools.jackson.core.*;
import org.springframework.boot.*;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.web.bind.annotation.*;
import org.springframework.http.*;
import org.springframework.context.annotation.Bean;
import java.sql.SQLException;
import static pact.Rules.*;

@SpringBootApplication
public class TwinPact {
    public static void main(String[] args){SpringApplication.run(TwinPact.class,args);}
    @Bean ObjectMapper mapper(){
        return tools.jackson.databind.json.JsonMapper.builder().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY).build();
    }
    @Bean org.springframework.boot.web.servlet.FilterRegistrationBean<jakarta.servlet.Filter> headers(){
        return new org.springframework.boot.web.servlet.FilterRegistrationBean<>((request,response,chain)->{
            var r=(HttpServletResponse)response;
            r.setHeader("Content-Security-Policy","default-src 'self'; img-src 'self' data: blob:; media-src data: blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
            r.setHeader("X-Content-Type-Options","nosniff");
            r.setHeader("Cache-Control","no-store");
            r.setHeader("Referrer-Policy","no-referrer");
            chain.doFilter(request,response);
        });
    }
}

@RestController
class Api {
    private final Previews previews=new Previews();
    private final Store store;
    private final ObjectMapper json;
    private final Drafts drafts;
    Api(Store store,ObjectMapper json,Drafts drafts){
        this.store=store;this.json=json;this.drafts=drafts;
    }
    @PostMapping("/api")
    JsonNode post(HttpServletRequest req,HttpServletResponse res,@CookieValue(name="tp",defaultValue="")String token)
            throws Exception {
        String host=req.getHeader("Host");
        check(host!=null && req.getContentType()!=null && (req.getScheme()+"://"+host).equals(req.getHeader("Origin")) &&
            "application/json".equalsIgnoreCase(req.getContentType().split(";")[0]),403,"来源不允许");
        int n=req.getContentLength();
        check(n>0 && n<=11_193_004,413,"请求过长");
        var body=json.readTree(req.getInputStream());
        valid(body!=null && body.isObject());
        var d=(ObjectNode)body;
        String op=text(d,"op",24);
        check(n<=8192 || (op.equals("transcribe")&&n<=4200000) || (op.equals("done")&&(d.has("image")||d.has("clip"))),413,"请求过长");
        check(!op.equals("suggest"),410,"请使用约定对话");
        if(op.equals("propose"))check(d.path("retire").isBoolean()&&d.path("retire").asBoolean()
            &&number(d,"base",Integer.MAX_VALUE)>0,403,"只能确认对话预览");
        if(op.equals("approveDraft"))return store.execute(token,previews.proposal(d),"propose").body();
        var result=store.execute(token,d,op);
        if(op.equals("chat"))return previews.turn(d,result.body(),drafts);
        if(op.equals("transcribe")){
            check(drafts.voice()!=null,503,"未启用语音转写");
            return drafts.voice().transcribe(d);
        }
        if(op.equals("advise"))return drafts.advise(d);
        if(result.token()!=null){
            res.setHeader("Set-Cookie",ResponseCookie.from("tp",result.token()).httpOnly(true).secure(req.isSecure())
                .sameSite("Strict").path("/").maxAge(result.token().isEmpty()?0:7776000).build().toString());
        }
        return result.body();
    }
    @ExceptionHandler(Failure.class)
    ResponseEntity<JsonNode> problem(Failure ex){
        return ResponseEntity.status(ex.status).body(obj().put("error",ex.getMessage()));
    }
    @ExceptionHandler({DateTimeException.class,JacksonException.class,IllegalArgumentException.class})
    ResponseEntity<JsonNode> bad(){return problem(new Failure(400,"请检查输入"));}
    @ExceptionHandler(SQLException.class)
    ResponseEntity<JsonNode> busy(){return problem(new Failure(503,"数据库暂不可用，请重试"));}
}
