import { handleRequest } from './app.ts';
import type { Env, QueueMessageBody } from './bindings.ts';
import { runCompatibilitySpike } from './compatibility.ts';
import { consumeMessage } from './queue-consumer.ts';
import type { QueueMessage } from './queue-consumer.ts';

export { AuditRunnerContainer } from './audit-runner-container.js';

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env, { compatibility: runCompatibilitySpike });
  },

  async queue(batch: MessageBatch, env: Env): Promise<void> {
    for (const message of batch.messages) await consumeMessage(message, env);
  },
};

interface MessageBatch {
  readonly messages: readonly QueueMessage<QueueMessageBody>[];
}
