'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  eventForFrame,
  normalizeThread,
  normalizeTurn,
  normalizeUsage,
  permissionMode,
  thinking,
} = require('../kimi-bridge');

test('Kimi permissions and reasoning map to native session settings', () => {
  assert.equal(permissionMode('restrictive'), 'manual');
  assert.equal(permissionMode('moderate'), 'yolo');
  assert.equal(permissionMode('yolo'), 'auto');
  assert.equal(thinking('low'), 'low');
  assert.equal(thinking('medium'), 'high');
  assert.equal(thinking('high'), 'high');
  assert.equal(thinking('xhigh'), 'max');
  assert.equal(thinking(''), undefined);
});

test('Kimi sessions and turns normalize into Modex threads', () => {
  const session = {
    id: 'session_1',
    cwd: '/workspace',
    title: 'Test',
    last_prompt: 'Hello',
    activity: 'turn',
    created_at: '2026-12-18T00:00:00Z',
    updated_at: '2026-12-18T00:01:00Z',
  };
  const thread = normalizeThread(session, [{
    turn_id: 'turn_1',
    status: 'ended',
    outcome: 'completed',
    usage: { output: 12 },
    items: [
      { type: 'user_message', item_id: 'user_1', text: 'Hello' },
      { type: 'assistant_message', item_id: 'assistant_1', text: 'Hi' },
      { type: 'tool_call', item_id: 'tool_1', name: 'Bash', input: { command: 'pwd' }, output: '/workspace' },
    ],
  }]);
  assert.equal(thread.provider, 'kimi');
  assert.equal(thread.status.type, 'active');
  assert.equal(thread.preview, 'Hello');
  assert.equal(thread.turns[0].id, 'turn_1');
  assert.equal(thread.turns[0].status, 'completed');
  assert.equal(thread.turns[0].items[0].type, 'userMessage');
  assert.equal(thread.turns[0].items[0].content[0].text, 'Hello');
  assert.equal(thread.turns[0].items[1].type, 'agentMessage');
  assert.equal(thread.turns[0].items[2].type, 'commandExecution');
  assert.equal(thread.turns[0].items[2].command, 'pwd');
});

test('Kimi stream frames map to existing Codex UI events', () => {
  assert.deepEqual(eventForFrame({
    type: 'turn.started',
    session_id: 'session_1',
    turn: { turn_id: 'turn_1', status: 'running' },
  }), {
    method: 'turn/started',
    params: { threadId: 'session_1', turn: normalizeTurn({ turn_id: 'turn_1', status: 'running', items: [] }) },
  });
  const item = { type: 'assistant_message', item_id: 'item_1' };
  assert.deepEqual(eventForFrame({
    type: 'item.delta',
    session_id: 'session_1',
    turn_id: 'turn_1',
    item_id: 'item_1',
    field: 'text',
    delta: 'Hello',
  }, item), {
    method: 'item/agentMessage/delta',
    params: { threadId: 'session_1', turnId: 'turn_1', itemId: 'item_1', delta: 'Hello' },
  });
  const completed = eventForFrame({
    type: 'item.ended',
    session_id: 'session_1',
    turn_id: 'turn_1',
    item: { ...item, text: 'Hello' },
  });
  assert.equal(completed.method, 'item/completed');
  assert.equal(completed.params.item.type, 'agentMessage');
});

test('Kimi OAuth usage maps to reset-aware rate limits', () => {
  const usage = normalizeUsage({
    quota: {
      usages: {
        limit5h: { usedRatio: 0.25, resetAt: '2026-12-18T01:00:00Z' },
        monthCode: { usedRatio: 0.5, resetAt: '2027-01-01T00:00:00Z' },
      },
    },
  });
  assert.equal(usage.rateLimits.primary.usedPercent, 25);
  assert.equal(usage.rateLimits.primary.resetsAt, '2026-12-18T01:00:00Z');
  assert.equal(usage.rateLimits.secondary.usedPercent, 50);
  assert.equal(usage.rateLimits.planType, 'Kimi Code');
});
