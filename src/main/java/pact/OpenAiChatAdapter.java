package pact;

import com.openai.core.ObjectMappers;
import com.openai.models.ResponseFormatJsonObject;
import com.openai.models.chat.completions.ChatCompletion;
import com.openai.models.chat.completions.ChatCompletionCreateParams;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.model.Generation;
import org.springframework.ai.chat.prompt.Prompt;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.List;

/** Bridge Spring AI 2 prompts to OpenAI SDK 5. No environment discovery, tools or retries. */
final class OpenAiChatAdapter implements ChatModel {
    interface Transport {
        byte[] post(byte[] body) throws IOException;
    }

    private final String name;
    private final boolean official;
    private final Transport transport;

    OpenAiChatAdapter(String name, boolean official, Transport transport) {
        this.name = name;
        this.official = official;
        this.transport = transport;
    }

    @Override
    public ChatResponse call(Prompt prompt) {
        var request = ChatCompletionCreateParams.builder().model(name);
        int limit = Math.clamp(Integer.getInteger("pact.model.maxTokens", 250), 16, 250);
        if (official) {
            request.maxCompletionTokens(limit).responseFormat(ResponseFormatJsonObject.builder().build());
        } else {
            // The loopback protocol predates max_completion_tokens.
            request.maxTokens(limit);
        }
        for (var message : prompt.getInstructions()) {
            switch (message.getMessageType()) {
                case SYSTEM -> request.addSystemMessage(message.getText());
                case USER -> request.addUserMessage(message.getText());
                case ASSISTANT -> request.addAssistantMessage(message.getText());
                default -> throw new IllegalArgumentException("Unsupported message type");
            }
        }
        // The SDK supplies its own Jackson 2 codec. Spring MVC uses Jackson 3.
        var codec = ObjectMappers.jsonMapper();
        try {
            var bytes = codec.writeValueAsBytes(request.build()._body());
            var result = codec.readValue(transport.post(bytes), ChatCompletion.class);
            var choice = result.choicesOrThrow().getFirst();
            var message = choice.messageOrThrow();
            if (message.refusal().isPresent() || !choice.finishReasonOrThrow().equals(ChatCompletion.Choice.FinishReason.STOP))
                throw new IOException("Incomplete model response");
            return new ChatResponse(List.of(new Generation(new AssistantMessage(message.contentOrThrow()))));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
