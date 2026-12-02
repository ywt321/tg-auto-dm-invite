import { readFile } from 'node:fs/promises';
import path from 'node:path';

// Loaded only in the test server. Every provider request stays in this process.
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.href === 'https://model.example.test/v1/chat/completions') {
    const input = JSON.parse(options.body);
    if (options.headers.Authorization !== 'Bearer test-upstream-key') return Response.json({}, {status:401});
    return Response.json({choices:[{message:{content:input.model + ' / ' + input.messages.at(-1).content}}]});
  }
  const match = url.pathname.match(/^\/bot(\d+):T+\/(getMe|getUpdates|sendMessage)$/);
  if (url.hostname !== 'api.telegram.org' || !match) throw new Error('Unexpected provider request');
  const [, bot, method] = match;
  const payload = JSON.parse(options.body);
  let result;
  if (method === 'getMe') {
    result = { id: Number(bot), first_name: 'Test ' + bot, username: 'test_' + bot };
  } else if (method === 'getUpdates') {
    const file = path.join(process.env.TG_DATA_DIR, 'fixture-updates.json');
    const updates = JSON.parse(await readFile(file, 'utf8'));
    result = updates.filter(update => update.update_id >= (payload.offset || 0));
  } else {
    result = { message_id: 100, date: Math.floor(Date.now() / 1000) };
  }
  return Response.json({ ok: true, result });
};
