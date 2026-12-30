#!/usr/bin/env node
// A stand-in for signal-cli’s jsonRpc mode, for testing typing without Signal. The Signal person in
// mock-beeper starts typing after 2 seconds and stops at 12. What it’s asked to send goes to $MOCK_LOG.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const out = (m) => console.log(JSON.stringify({ jsonrpc: '2.0', ...m }));
const from = (more) => out({ method: 'receive', params: { envelope: { source: 'x', sourceNumber: '+15035550142', sourceUuid: '11111111-1111-4111-8111-111111111111', timestamp: 1, ...more }, account: '+15035550000' } });
const typing = (action, groupId) => from({ typingMessage: { action, timestamp: 1, ...(groupId ? { groupId } : {}) } });
setTimeout(() => typing('STARTED'), 2000);
setTimeout(() => typing('STOPPED'), 12_000);
createInterface({ input: process.stdin })
  .on('line', (l) => {
    const m = JSON.parse(l);
    if (m.method === 'listAccounts') return out({ id: m.id, result: [{ number: '+15035550000', aci: 'a' }] });
    if (process.env.MOCK_LOG) appendFileSync(process.env.MOCK_LOG, `${JSON.stringify({ method: m.method, params: m.params })}\n`);
    out({ id: m.id, result: { timestamp: 1 } });
  })
  .on('close', () => process.exit());
