const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { Redis } = require('ioredis');

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) {
  console.error('Укажите REDIS_URL');
  process.exit(1);
}

const redis = new Redis(redisUrl, {
  connectTimeout: 1000,
  commandTimeout: 1000,
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  maxRetriesPerRequest: 0,
  retryStrategy: () => 500,
});

function json(response, status, data, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...headers,
  });
  response.end(JSON.stringify(data) + '\n');
}

async function readNoteText(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) {
      request.resume();
      return '';
    }
    chunks.push(chunk);
  }

  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return typeof body?.text === 'string' ? body.text.trim() : '';
  } catch {
    return '';
  }
}

function databaseUnavailable(response, operation, error) {
  console.error(`Redis ${operation}: ${error.message}`);
  json(response, 503, { error: 'Redis недоступен' });
}

async function createNote(request, response) {
  const text = await readNoteText(request);
  if (!text || [...text].length > 500) {
    json(response, 400, { error: 'Передайте JSON с полем text длиной от 1 до 500 символов' });
    return;
  }

  const id = randomUUID();
  try {
    await redis.set(`note:${id}`, text);
  } catch (error) {
    databaseUnavailable(response, 'SET', error);
    return;
  }
  json(response, 201, { id, text }, { Location: `/notes/${id}` });
}

async function readNote(response, id) {
  let text;
  try {
    text = await redis.get(`note:${id}`);
  } catch (error) {
    databaseUnavailable(response, 'GET', error);
    return;
  }
  if (text === null) {
    json(response, 404, { error: 'Заметка не найдена' });
    return;
  }
  json(response, 200, { id, text });
}

async function handle(request, response) {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && pathname === '/healthz') {
    try {
      await redis.ping();
      json(response, 200, { status: 'ok' });
    } catch {
      json(response, 503, { error: 'Redis недоступен' });
    }
    return;
  }
  if (request.method === 'POST' && pathname === '/notes') {
    await createNote(request, response);
    return;
  }

  const notePath = /^\/notes\/([0-9a-f-]{36})$/.exec(pathname);
  if (request.method === 'GET' && notePath) {
    await readNote(response, notePath[1]);
    return;
  }
  json(response, 404, { error: 'Маршрут не найден' });
}

const server = http.createServer({ requestTimeout: 5000, headersTimeout: 4000 }, (request, response) => {
  handle(request, response).catch((error) => {
    console.error(error.message);
    if (!response.destroyed && !response.headersSent) {
      json(response, 500, { error: 'Внутренняя ошибка сервера' });
    }
  });
});

server.listen(8080, '0.0.0.0', () => {
  console.log('Сервис заметок слушает порт 8080');
});
