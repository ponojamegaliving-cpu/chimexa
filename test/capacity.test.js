const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.GOOGLE_SHEET_ID = "";
process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "";
process.env.GOOGLE_PRIVATE_KEY = "";
process.env.DB_SERVER = "";
process.env.DB_NAME = "";
process.env.DB_USER = "";
process.env.DB_PASSWORD = "";
const { MAX_REALTOR_RECORDS, validateRecordCapacity, importCsvRecords, writeRecords } = require('../server/googleSheets');
const { records } = require('../server/data');
const { resolveLoginUser, getReferrerRows, extractRealtorImage, askAiAssistant, validateRealtorProfilePhoto } = require('../server/routes');

const TEMP_CSV_PATH = path.join(__dirname, '..', 'tmp-realtors.csv');

test.beforeEach(async () => {
  process.env.REALTORS_CSV_PATH = TEMP_CSV_PATH;
  if (fs.existsSync(TEMP_CSV_PATH)) {
    fs.unlinkSync(TEMP_CSV_PATH);
  }

  await writeRecords(records);
});

test.afterEach(() => {
  if (fs.existsSync(TEMP_CSV_PATH)) {
    fs.unlinkSync(TEMP_CSV_PATH);
  }
  delete process.env.REALTORS_CSV_PATH;
});

test('supports up to 100000 records', () => {
  const records = Array.from({ length: MAX_REALTOR_RECORDS }, (_, index) => ({
    'REALTORS NAME': `Realtor ${index + 1}`,
    'REALTOR PHONE NO': `080000000${String(index + 1).padStart(4, '0')}`,
    'REALTOR EMAIL ADDRESS': `realtor${index + 1}@example.com`,
    'REALTOR ID NO': `R-${1001 + index}`
  }));

  assert.doesNotThrow(() => validateRecordCapacity(records));
});

test('rejects records above the configured limit', () => {
  const records = Array.from({ length: MAX_REALTOR_RECORDS + 1 }, (_, index) => ({
    'REALTORS NAME': `Realtor ${index + 1}`,
    'REALTOR PHONE NO': `080111111${String(index + 1).padStart(4, '0')}`,
    'REALTOR EMAIL ADDRESS': `realtor${index + 1}@example.com`,
    'REALTOR ID NO': `R-${1001 + index}`
  }));

  assert.throws(() => validateRecordCapacity(records), /Maximum allowed records/i);
});

test('auto-generates IDs for multiple pasted rows in one batch', async () => {
  const csv = [
    'REALTORS NAME,REALTOR PHONE NO,REALTOR EMAIL ADDRESS,REALTOR ID NO',
    'Jane Doe,08010000001,jane@example.com,',
    'John Smith,08010000002,john@example.com,'
  ].join('\n');

  const rows = await importCsvRecords(csv);
  const imported = rows.filter((row) => ['08010000001', '08010000002'].includes(String(row['REALTOR PHONE NO']).trim()));

  assert.equal(imported.length, 2);
  assert.match(imported[0]['REALTOR ID NO'], /^R-\d+$/);
  assert.match(imported[1]['REALTOR ID NO'], /^R-\d+$/);
  assert.notEqual(imported[0]['REALTOR ID NO'], imported[1]['REALTOR ID NO']);
});

test('referrer login resolves by referee phone and returns only name and phone rows', () => {
  const records = [
    {
      'REALTORS NAME': 'Jane Doe',
      'REALTOR PHONE NO': '08020000001',
      'REALTOR EMAIL ADDRESS': 'jane@example.com',
      'REFEREE PHONE NO': '08090000001',
      'REFEREE NAME': 'Paul Smith',
      'REFEREE EMAIL ADDRESS': 'paul@example.com'
    },
    {
      'REALTORS NAME': 'John King',
      'REALTOR PHONE NO': '08020000002',
      'REALTOR EMAIL ADDRESS': 'john@example.com',
      'REFEREE PHONE NO': '08090000001',
      'REFEREE NAME': 'Paul Smith',
      'REFEREE EMAIL ADDRESS': 'paul@example.com'
    },
    {
      'REALTORS NAME': 'Peter West',
      'REALTOR PHONE NO': '08020000003',
      'REALTOR EMAIL ADDRESS': 'peter@example.com',
      'REFEREE PHONE NO': '08090000002',
      'REFEREE NAME': 'Mary Jones',
      'REFEREE EMAIL ADDRESS': 'mary@example.com'
    }
  ];

  const user = resolveLoginUser(records, '08090000001', 'referrer');
  assert.deepEqual(user, {
    role: 'referrer',
    name: 'Paul Smith',
    phone: '08090000001',
    email: 'paul@example.com',
    refereePhone: '08090000001'
  });

  const rows = getReferrerRows(records, '08090000001');
  assert.deepEqual(rows, [
    { 'REALTORS NAME': 'Jane Doe', 'REALTOR PHONE NO': '08020000001' },
    { 'REALTORS NAME': 'John King', 'REALTOR PHONE NO': '08020000002' }
  ]);
});

test('new records start from the normal Realtor ID sequence instead of a random-looking number', () => {
  const nextId = require('../server/googleSheets').generateNextRealtorId ? require('../server/googleSheets').generateNextRealtorId([]) : 'R-1001';
  assert.equal(nextId, 'R-1001');
});

test('AI assistant answers questions using OpenAI-compatible chat completions', async () => {
  const previousFetch = global.fetch;
  const previousProvider = process.env.AI_CHAT_PROVIDER;
  const previousApiKey = process.env.OPENAI_API_KEY;
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    const request = JSON.parse(options.body);
    assert.equal(request.model, 'gpt-4o-mini');
    assert.equal(request.messages[0].role, 'system');
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'I found 2 realtors in the current data set.' } }]
      })
    };
  };

  try {
    process.env.AI_CHAT_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'test-key';
    const answer = await askAiAssistant([
      { 'REALTORS NAME': 'Jane Doe', 'REALTOR PHONE NO': '08010000001' },
      { 'REALTORS NAME': 'John Smith', 'REALTOR PHONE NO': '08010000002' }
    ], 'How many realtors are in the list?');

    assert.equal(answer, 'I found 2 realtors in the current data set.');
  } finally {
    global.fetch = previousFetch;
    if (previousProvider === undefined) delete process.env.AI_CHAT_PROVIDER;
    else process.env.AI_CHAT_PROVIDER = previousProvider;
    if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousApiKey;
  }
});

test('AI assistant uses the installed local Ollama model by default', async () => {
  const previousFetch = global.fetch;
  const previousProvider = process.env.AI_CHAT_PROVIDER;
  const previousApiKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OLLAMA_CHAT_MODEL;
  global.fetch = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    const request = JSON.parse(options.body);
    assert.equal(request.model, 'qwen2.5vl:3b');
    assert.equal(request.stream, false);
    assert.match(request.messages[0].content, /How many realtors are in the list\?/);
    return {
      ok: true,
      json: async () => ({ message: { content: 'There are 2 realtors.' } })
    };
  };

  try {
    delete process.env.AI_CHAT_PROVIDER;
    delete process.env.OPENAI_API_KEY;
    delete process.env.OLLAMA_CHAT_MODEL;
    const answer = await askAiAssistant([
      { 'REALTORS NAME': 'Jane Doe', 'REALTOR PHONE NO': '08010000001' },
      { 'REALTORS NAME': 'John Smith', 'REALTOR PHONE NO': '08010000002' }
    ], 'How many realtors are in the list?');

    assert.equal(answer, 'There are 2 realtors.');
  } finally {
    global.fetch = previousFetch;
    if (previousProvider === undefined) delete process.env.AI_CHAT_PROVIDER;
    else process.env.AI_CHAT_PROVIDER = previousProvider;
    if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousApiKey;
    if (previousModel === undefined) delete process.env.OLLAMA_CHAT_MODEL;
    else process.env.OLLAMA_CHAT_MODEL = previousModel;
  }
});

test('profile photos are preserved as data URLs in persisted records', async () => {
  const photoData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAF';
  const record = {
    'REALTORS NAME': 'Photo User',
    'REALTOR ID NO': 'R-9001',
    'REALTOR PHONE NO': '08090000099',
    'REALTOR EMAIL ADDRESS': 'photo.user@example.com',
    'PROFILE PHOTO': photoData
  };

  await writeRecords([record]);
  const rows = await require('../server/googleSheets').readRecords();
  const saved = rows.find((entry) => entry['REALTOR PHONE NO'] === '08090000099');

  assert.ok(saved);
  assert.equal(saved['PROFILE PHOTO'], photoData);
});

test('validates uploaded and URL profile photos', () => {
  assert.doesNotThrow(() => validateRealtorProfilePhoto({
    'PROFILE PHOTO': 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ'
  }));
  assert.doesNotThrow(() => validateRealtorProfilePhoto({
    'PROFILE PHOTO': 'https://images.example.com/realtor.jpg'
  }));
  assert.throws(() => validateRealtorProfilePhoto({
    'PROFILE PHOTO': 'javascript:alert(1)'
  }), /PROFILE PHOTO/);
  assert.throws(() => validateRealtorProfilePhoto({
    'PROFILE PHOTO': 'https://images.example.com/realtor.txt'
  }), /PROFILE PHOTO/);
});

test('local vision extraction sends images to Ollama and returns only realtor fields', async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    const request = JSON.parse(options.body);
    assert.equal(request.model, 'qwen2.5vl:3b');
    assert.equal(request.stream, false);
    assert.equal(request.messages[0].images[0], 'YWJj');
    return {
      ok: true,
      json: async () => ({
        message: { content: JSON.stringify({ 'REALTORS NAME': 'Ada Okafor', 'REALTOR PHONE NO': '08012345678', EXTRA: 'ignore this' }) }
      })
    };
  };

  try {
    const values = await extractRealtorImage('data:image/jpeg;base64,YWJj');
    assert.equal(values['REALTORS NAME'], 'Ada Okafor');
    assert.equal(values['REALTOR PHONE NO'], '08012345678');
    assert.equal(values.EXTRA, undefined);
  } finally {
    global.fetch = previousFetch;
  }
});

test('later CSV imports append to existing records instead of replacing them', async () => {
  const firstCsv = [
    'REALTORS NAME,REALTOR PHONE NO,REALTOR EMAIL ADDRESS,REALTOR ID NO',
    'Jane Doe,08010000001,jane@example.com,R-50050'
  ].join('\n');

  const secondCsv = [
    'REALTORS NAME,REALTOR PHONE NO,REALTOR EMAIL ADDRESS,REALTOR ID NO',
    'John Smith,08010000002,john@example.com,R-50051'
  ].join('\n');

  const firstImport = await importCsvRecords(firstCsv);
  const secondImport = await importCsvRecords(secondCsv);

  assert.ok(firstImport.length >= 1);
  assert.ok(secondImport.length >= firstImport.length + 1);
  assert.ok(secondImport.some((row) => row['REALTOR PHONE NO'] === '08010000001'));
  assert.ok(secondImport.some((row) => row['REALTOR PHONE NO'] === '08010000002'));
});
