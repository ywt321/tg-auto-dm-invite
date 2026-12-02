// Keep a short, deduplicated window shared by the accounts observing each group.
export function groupObservation() {
  const groups = new Map();
  function observe(groupId, message, account, accounts) {
    const at = Number(message.date) * 1000;
    if (!Number.isFinite(at) || at < Date.now() - 900_000 || !message.id) return;
    const sender = String(message.senderId || '');
    if (!/^\d+$/.test(sender) || message.sender?.bot || message.viaBotId) return;
    let events = groups.get(groupId);
    if (!events) groups.set(groupId, events = new Map());
    const managed = accounts.some(item => item.userId === sender);
    let entry = events.get(message.id);
    if (!entry) {
      entry = { id: message.id, at, sender, managed, addressed: new Set() };
      events.set(entry.id, entry);
      if (events.size > 5000) events.delete(events.keys().next().value);
    }
    if (managed) return;
    const reply = events.get(message.replyTo?.replyToMsgId);
    const named = account.username && (message.entities || []).some(entity =>
      entity.className === 'MessageEntityMention' && message.message?.slice(entity.offset, entity.offset + entity.length).toLowerCase() === '@' + account.username.toLowerCase());
    if (named || message.mentioned || reply?.sender === account.userId) {
      entry.addressed.add(account.id);
    }
  }
  function snapshot(row, at) {
    const events = groups.get(row.groupId);
    const people = new Set();
    let count = 0, trigger;
    for (const [id, event] of events || []) {
      if (event.at < at - 900_000) { events.delete(id); continue; }
      if (event.managed) continue;
      people.add(event.sender);
      count++;
      const accountId = row.accountIds.find(account => event.addressed.has(account));
      if (accountId && id > (row.lastReplyId || 0) && (!trigger || id > trigger.id)) trigger = { id, accountId };
    }
    if (events && !events.size) groups.delete(row.groupId);
    return { count, speakers: people.size, trigger };
  }
  return { observe, snapshot };
}
