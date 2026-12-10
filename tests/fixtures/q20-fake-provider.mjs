// Q20 假 OpenAI provider：慢速 SSE，供真实 Pi PTY 在 busy 时测试快捷键与 overlay。
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const portFile = process.argv[2];
const stateFile = process.argv[3];
const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/v1/models') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ object: 'list', data: [{ id: 'q20-1', object: 'model' }] }));
    return;
  }
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404).end();
    return;
  }
  let body = '';
  request.on('data', (chunk) => { body += chunk; });
  request.on('end', () => {
    writeFileSync(stateFile, JSON.stringify({ phase: 'started', body: body.slice(0, 2000) }));
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    const chunks = ['Q20_', 'DONE'];
    let index = 0;
    const send = (value) => response.write(`data: ${JSON.stringify(value)}\n\n`);
    send({ id: 'q20', object: 'chat.completion.chunk', created: Date.now(), model: 'q20-1', choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
    const timer = setInterval(() => {
      if (index < chunks.length) {
        send({ id: 'q20', object: 'chat.completion.chunk', created: Date.now(), model: 'q20-1', choices: [{ index: 0, delta: { content: chunks[index] }, finish_reason: null }] });
        index += 1;
        return;
      }
      clearInterval(timer);
      send({ id: 'q20', object: 'chat.completion.chunk', created: Date.now(), model: 'q20-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } });
      response.write('data: [DONE]\n\n');
      response.end();
      writeFileSync(stateFile, JSON.stringify({ phase: 'completed' }));
    }, 400);
  });
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  writeFileSync(portFile, String(address.port));
});
