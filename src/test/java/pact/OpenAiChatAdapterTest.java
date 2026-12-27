package pact;

import java.io.UncheckedIOException;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.*;
import org.springframework.ai.chat.prompt.Prompt;

import static org.junit.jupiter.api.Assertions.*;
import static pact.Rules.obj;

class OpenAiChatAdapterTest {
    private final Prompt prompt = new Prompt(List.of(new SystemMessage("仅 JSON"),
        new UserMessage("周一"), new AssistantMessage("几点？"), new UserMessage("19:30")));

    private byte[] reply(String finish, boolean refusal) {
        var packet = obj();
        var message = packet.putArray("choices").addObject().put("finish_reason", finish)
            .putObject("message").put("role", "assistant").put("content", "{}");
        if (refusal) message.put("refusal","declined");
        return new TwinPact().mapper().writeValueAsBytes(packet);
    }

    @Test void sdk5SerializesOnlyExpectedFieldsAndOrderedHistory() {
        var model = new OpenAiChatAdapter("fixture", true, bytes -> {
            var data = new TwinPact().mapper().readTree(bytes);
            assertEquals(4, data.size());
            assertEquals("fixture", data.path("model").asString());
            assertEquals("json_object", data.at("/response_format/type").asString());
            assertEquals(250, data.path("max_completion_tokens").asInt());
            var messages = data.path("messages");
            assertEquals(4, messages.size());
            var roles = List.of("system","user","assistant","user");
            for (int i=0; i<4; i++) {
                assertEquals(roles.get(i), messages.get(i).path("role").asString());
                assertEquals(prompt.getInstructions().get(i).getText(), messages.get(i).path("content").asString());
            }
            return reply("stop",false);
        });
        assertEquals("{}",model.call(prompt).getResult().getOutput().getText());
    }

    @Test void rejectRefusalOrTruncationEvenWithParseableContent() {
        for (String finish : List.of("length","content_filter","stop")) {
            var model = new OpenAiChatAdapter("fixture",true, b -> reply(finish, finish.equals("stop")));
            assertThrows(UncheckedIOException.class, () -> model.call(prompt));
        }
    }

    @Test void rejectAmbiguousJsonInApplicationMapper() {
        var json = new TwinPact().mapper();
        for (String malformed : List.of("{\"a\":1,\"a\":2}","{} {}"))
            assertThrows(tools.jackson.core.JacksonException.class, () -> json.readTree(malformed));
    }
}
