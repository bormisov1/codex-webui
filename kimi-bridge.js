'use strict';

const readline = require('node:readline');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

function timestamp(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function permissionMode(value) {
  if (value === 'restrictive') return 'manual';
  if (value === 'moderate') return 'yolo';
  return 'auto';
}

function thinking(value) {
  if (value === 'low') return 'low';
  if (value === 'xhigh') return 'max';
  if (value === 'medium' || value === 'high') return 'high';
  return undefined;
}

function normalizeItem(item) {
  const id = item.item_id || item.id || crypto.randomUUID();
  if (item.type === 'user_message') {
    return {
      ...item,
      id,
      type: 'userMessage',
      content: [{ type: 'text', text: item.text || '' }],
    };
  }
  if (item.type === 'assistant_message') return { ...item, id, type: 'agentMessage', text: item.text || '' };
  if (item.type === 'reasoning') return { ...item, id, type: 'reasoning' };
  if (item.type === 'tool_call') {
    const input = item.input || {};
    const command = typeof input === 'string' ? input : input.command || input.cmd || item.input_text || '';
    const type = /bash|shell|terminal|command/i.test(item.name || '')
      ? 'commandExecution'
      : /edit|write|patch|file/i.test(item.name || '') ? 'fileChange' : 'mcpToolCall';
    return { ...item, id, type, command, output: item.output || '' };
  }
  return { ...item, id, type: item.type || 'unknown' };
}

function normalizeTurn(turn) {
  return {
    ...turn,
    id: turn.turn_id || turn.id,
    status: turn.status === 'running' ? 'inProgress' : turn.outcome || 'completed',
    items: Array.isArray(turn.items) ? turn.items.map(normalizeItem) : [],
    tokenUsage: turn.usage || {},
  };
}

function normalizeThread(session, turns) {
  return {
    ...session,
    id: session.id,
    cwd: session.cwd || session.workspace_root,
    name: session.title || session.last_prompt || 'Kimi thread',
    preview: session.last_prompt || session.title || '',
    status: {
      type: session.activity && session.activity !== 'idle' ? 'active' : 'idle',
      activeFlags: session.activity === 'background' ? ['background'] : [],
    },
    createdAt: session.created_at ? timestamp(session.created_at) : undefined,
    updatedAt: session.updated_at ? timestamp(session.updated_at) : undefined,
    modelProvider: 'kimi',
    provider: 'kimi',
    ...(turns ? { turns: turns.map(normalizeTurn) } : {}),
  };
}

function normalizeUsage(data) {
  const usages = data?.quota?.usages || {};
  const window = (value) => value ? {
    usedPercent: Number(value.usedRatio || 0) * 100,
    resetsAt: value.resetAt,
  } : undefined;
  return {
    ok: true,
    rateLimits: {
      primary: window(usages.limit5h),
      secondary: window(usages.monthCode || usages.monthTotal),
      planType: 'Kimi Code',
    },
    kimi: data,
  };
}

function eventForFrame(frame, item) {
  const threadId = frame.session_id;
  if (frame.type === 'turn.started' || frame.type === 'turn.ended') {
    return {
      method: frame.type === 'turn.started' ? 'turn/started' : 'turn/completed',
      params: { threadId, turn: normalizeTurn({ ...frame.turn, items: [] }) },
    };
  }
  if (frame.type === 'item.started' || frame.type === 'item.ended') {
    return {
      method: frame.type === 'item.started' ? 'item/started' : 'item/completed',
      params: { threadId, turnId: frame.turn_id, item: normalizeItem(frame.item) },
    };
  }
  if (frame.type === 'item.updated') {
    return {
      method: frame.set?.status === 'ended' ? 'item/completed' : 'item/started',
      params: { threadId, turnId: frame.turn_id, item: normalizeItem(item) },
    };
  }
  if (frame.type === 'item.delta') {
    const method = item?.type === 'assistant_message' && frame.field === 'text'
      ? 'item/agentMessage/delta'
      : item?.type === 'reasoning' && frame.field === 'text'
        ? 'item/reasoning/summaryTextDelta'
        : 'item/commandExecution/outputDelta';
    return { method, params: { threadId, turnId: frame.turn_id, itemId: frame.item_id, delta: frame.delta || '' } };
  }
  if (frame.type === 'session') {
    return {
      method: 'thread/status/changed',
      params: { threadId, status: normalizeThread(frame.session).status },
    };
  }
  return null;
}

class KimiBridge {
  constructor({ cwd, broadcast, env = process.env, spawnProcess = spawn }) {
    this.cwd = cwd;
    this.broadcast = broadcast;
    this.env = env;
    this.spawnProcess = spawnProcess;
    this.port = Number(env.KIMI_PORT || 0);
    this.subscriptions = new Set();
    this.serverRequests = new Map();
    this.activeThreads = new Map();
    this.recentEvents = [];
    this.items = new Map();
    this.requestSequence = 0;
    this.stopped = false;
    this.ready = this.start();
  }

  start() {
    return new Promise((resolve, reject) => {
      let settled = false;
      this.proc = this.spawnProcess('kimi', ['web', '--port', String(this.port), '--json', '--no-open'], {
        cwd: this.cwd,
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.proc.stderr.on('data', (chunk) => console.error(`[kimi] ${chunk.toString().trim()}`));
      this.proc.once('error', (error) => {
        if (!settled) reject(error);
        settled = true;
      });
      this.proc.once('exit', (code, signal) => {
        this.wsOpen = false;
        const error = new Error(`Kimi web service exited (${code ?? signal})`);
        if (!settled) reject(error);
        settled = true;
        if (!this.stopped) this.broadcast({ type: 'bridge_error', provider: 'kimi', message: error.message });
      });
      readline.createInterface({ input: this.proc.stdout }).on('line', (line) => {
        if (settled) return;
        try {
          this.info = JSON.parse(line);
          if (!this.info.origin || !this.info.ws_url || !this.info.token) throw new Error('Incomplete Kimi startup response');
          settled = true;
          this.connect();
          resolve(this.info);
        } catch (error) {
          settled = true;
          reject(error);
          this.proc.kill();
        }
      });
    });
  }

  connect() {
    if (this.stopped || this.ws) return;
    this.ws = new WebSocket(this.info.ws_url, [`kimi-code.bearer.${this.info.token}`]);
    this.ws.addEventListener('open', () => {
      this.wsOpen = true;
      for (const id of this.subscriptions) this.sendSubscribe(id);
      this.listThreads(false).catch((error) => console.error(`[kimi] ${error.message}`));
    });
    this.ws.addEventListener('message', (event) => {
      try { this.onFrame(JSON.parse(String(event.data))); }
      catch (error) { console.error(`[kimi] ${error.message}`); }
    });
    this.ws.addEventListener('close', () => {
      this.ws = null;
      this.wsOpen = false;
      if (!this.stopped) setTimeout(() => this.connect(), 1000).unref();
    });
    this.ws.addEventListener('error', () => {});
  }

  sendSubscribe(id) {
    if (!this.wsOpen || !this.ws) return;
    this.ws.send(JSON.stringify({ type: 'subscribe', request_id: `modex-${++this.requestSequence}`, session_id: id }));
  }

  subscribe(id) {
    if (this.subscriptions.has(id)) return;
    this.subscriptions.add(id);
    this.sendSubscribe(id);
  }

  emit(event) {
    if (!event) return;
    const threadId = event.params?.threadId;
    if (threadId && ['turn/started', 'turn/completed', 'item/started', 'item/completed'].includes(event.method)) {
      this.recentEvents.push({ threadId, event, at: Date.now() });
      if (this.recentEvents.length > 300) this.recentEvents.splice(0, this.recentEvents.length - 300);
    }
    this.broadcast({ type: 'codex_event', provider: 'kimi', event });
  }

  onFrame(frame) {
    if (frame.type === 'response') {
      if (frame.code !== 0) console.error(`[kimi] WebSocket request failed: ${frame.msg || frame.code}`);
      return;
    }
    if (frame.type === 'session') {
      const id = frame.session?.id;
      if (!id) return;
      if (frame.change === 'deleted') {
        this.subscriptions.delete(id);
        this.activeThreads.delete(id);
      } else {
        this.subscribe(id);
        if (frame.session.activity && frame.session.activity !== 'idle') {
          this.activeThreads.set(id, {
            threadId: id,
            turnId: this.activeThreads.get(id)?.turnId || null,
            activeFlags: frame.session.activity === 'background' ? ['background'] : [],
            updatedAt: Date.now(),
          });
        } else this.activeThreads.delete(id);
      }
      this.emit(eventForFrame(frame));
      return;
    }
    if (frame.type === 'turn.started') {
      const id = frame.session_id;
      this.activeThreads.set(id, { threadId: id, turnId: frame.turn.turn_id, activeFlags: [], updatedAt: Date.now() });
      this.emit(eventForFrame(frame));
      return;
    }
    if (frame.type === 'turn.ended') {
      this.activeThreads.delete(frame.session_id);
      this.emit(eventForFrame(frame));
      return;
    }
    if (frame.type === 'item.started' || frame.type === 'item.ended') {
      this.items.set(`${frame.session_id}:${frame.item.item_id}`, frame.item);
      this.emit(eventForFrame(frame));
      return;
    }
    if (frame.type === 'item.updated') {
      const key = `${frame.session_id}:${frame.item_id}`;
      const item = { ...(this.items.get(key) || { item_id: frame.item_id, type: 'tool_call' }), ...frame.set };
      this.items.set(key, item);
      this.emit(eventForFrame(frame, item));
      return;
    }
    if (frame.type === 'item.delta') {
      this.emit(eventForFrame(frame, this.items.get(`${frame.session_id}:${frame.item_id}`)));
      return;
    }
    if (frame.type === 'interaction') {
      const key = `${frame.session_id}:${frame.interaction_id}`;
      if (frame.status === 'pending') {
        const approval = frame.kind === 'approval';
        const request = {
          id: key,
          provider: 'kimi',
          method: approval ? 'item/commandExecution/requestApproval' : 'tool/requestUserInput',
          params: {
            threadId: frame.session_id,
            interactionId: frame.interaction_id,
            command: frame.request?.action || '',
            description: frame.request?.tool_input_display || frame.request?.questions || '',
            request: frame.request,
          },
        };
        this.serverRequests.set(key, request);
        this.broadcast({ type: 'server_request', provider: 'kimi', request });
      } else {
        this.serverRequests.delete(key);
        this.broadcast({ type: 'server_request_closed', provider: 'kimi', id: key });
      }
      return;
    }
    if (frame.type === 'notice' && /error|failed/i.test(frame.level || frame.kind || '')) {
      this.broadcast({ type: 'bridge_error', provider: 'kimi', message: frame.message || frame.title || 'Kimi error' });
    }
  }

  async request(method, path, body) {
    await this.ready;
    const response = await fetch(`${this.info.origin}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.info.token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok || value.code !== 0) {
      throw Object.assign(new Error(value.msg || value.error || `Kimi request failed (${response.status})`), {
        status: response.status >= 400 && response.status < 500 ? response.status : 502,
        code: value.code,
      });
    }
    return value.data;
  }

  async listThreads(archived, cursor) {
    const params = new URLSearchParams({ archived: String(!!archived), page_size: '100', sort: 'updated_at_desc' });
    if (cursor) params.set('page_token', cursor);
    const data = await this.request('GET', `/api/v1/sessions?${params}`);
    for (const session of data.items || []) this.subscribe(session.id);
    return { data: (data.items || []).map((session) => normalizeThread(session)), nextCursor: data.next_page_token || null };
  }

  async createThread(cwd, mode) {
    const session = await this.request('POST', '/api/v1/sessions', {
      workspace_root: cwd,
      agent_config: { permission_mode: permissionMode(mode) },
    });
    this.subscribe(session.id);
    return { thread: normalizeThread(session) };
  }

  async readThread(id) {
    this.subscribe(id);
    const [session, history] = await Promise.all([
      this.request('GET', `/api/v1/sessions/${encodeURIComponent(id)}`),
      this.request('GET', `/api/v1/sessions/${encodeURIComponent(id)}/agents/main/turns?page_size=200`),
    ]);
    return { thread: normalizeThread(session, history.turns || []) };
  }

  async send(id, body, attachments) {
    const profile = { permission_mode: permissionMode(body.permissionMode) };
    const effort = thinking(body.effort);
    if (effort) profile.thinking = effort;
    await this.request('POST', `/api/v1/sessions/${encodeURIComponent(id)}/profile`, { agent_config: profile });
    const content = [];
    const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt.trim() : '';
    if (systemPrompt) content.push({ type: 'text', text: `[System instructions for this session — follow unless the user overrides]\n${systemPrompt.slice(0, 8000)}` });
    if (body.text.trim()) content.push({ type: 'text', text: body.text.trim() });
    for (const attachment of attachments) {
      if (attachment.isImage) {
        content.push({ type: 'image', source: { kind: 'path', path: attachment.path }, name: attachment.name });
      } else {
        content.push({
          type: 'file',
          path: attachment.path,
          name: attachment.name,
          media_type: attachment.mimeType,
          size: attachment.size,
        });
      }
    }
    const promptId = `modex-${crypto.randomUUID()}`;
    const result = await this.request('PUT', `/api/v1/sessions/${encodeURIComponent(id)}/prompts/${promptId}`, { content });
    const turnId = result.turn_id || promptId;
    this.activeThreads.set(id, { threadId: id, turnId, activeFlags: [], updatedAt: Date.now() });
    this.subscribe(id);
    return { turn: { id: turnId, status: 'inProgress', items: [] } };
  }

  async archive(ids, archived = true) {
    const result = { archived: [], failed: [] };
    for (const id of ids) {
      try {
        await this.request('POST', `/api/v1/sessions/${encodeURIComponent(id)}:${archived ? 'archive' : 'restore'}`, {});
        result.archived.push(id);
      } catch (error) {
        result.failed.push({ id, message: error.message });
      }
    }
    return result;
  }

  async command(id, action, body) {
    const encoded = encodeURIComponent(id);
    if (action === 'rename') {
      const data = await this.request('POST', `/api/v1/sessions/${encoded}/profile`, { title: body.name });
      return { thread: normalizeThread(data.session || data) };
    }
    if (action === 'fork') {
      const data = await this.request('POST', `/api/v1/sessions/${encoded}:fork`, {});
      const session = data.session || data;
      this.subscribe(session.id);
      return { thread: normalizeThread(session) };
    }
    if (action === 'archive') return this.archive([id], true);
    if (action === 'unarchive') return this.archive([id], false);
    if (action === 'compact') return this.request('POST', `/api/v1/sessions/${encoded}:compact`, { prompt_id: `modex-${crypto.randomUUID()}` });
    throw Object.assign(new Error(`/${action} is unavailable for Kimi threads`), { status: 400 });
  }

  async interrupt(id) {
    const result = await this.request('POST', `/api/v1/sessions/${encodeURIComponent(id)}:cancel`, { include_background: true });
    this.activeThreads.delete(id);
    return result;
  }

  async decide(key, decision) {
    const separator = key.indexOf(':');
    if (separator < 1) throw Object.assign(new Error('Invalid Kimi interaction'), { status: 400 });
    const sessionId = key.slice(0, separator);
    const interactionId = key.slice(separator + 1);
    if (!this.serverRequests.has(key)) throw Object.assign(new Error('Approval request is no longer pending'), { status: 404 });
    await this.request('POST', `/api/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}`, {
      kind: 'approval',
      decision: decision === 'decline' ? 'rejected' : decision === 'cancel' ? 'cancelled' : 'approved',
      ...(decision === 'acceptForSession' ? { scope: 'session' } : {}),
    });
    this.serverRequests.delete(key);
  }

  async rateLimits() {
    return normalizeUsage(await this.request('GET', '/api/v1/oauth/usage'));
  }

  stop() {
    this.stopped = true;
    this.ws?.close();
    this.proc?.kill();
  }
}

module.exports = {
  KimiBridge,
  eventForFrame,
  normalizeItem,
  normalizeThread,
  normalizeTurn,
  normalizeUsage,
  permissionMode,
  thinking,
};
