// The Anthropic API key for the AI debrief in the app. DOM-free: the storage is passed in (localStorage
// in the browser). By default the key is kept in memory for this tab only and is gone when the tab
// closes; "Remember on this device" also keeps it in storage under KEY_ITEM until Forget key. Nothing
// else holds it: it is never in a record, an export, the PDF, the trainee link or a log, and it is sent
// only to the Anthropic API (src/ai-transport.js). tests/unit/ai-key.test.js and the e2e tests check.
export const KEY_ITEM = 'atc.anthropicKey';

/** The key store of one page. storage: a Web Storage (getItem, setItem, removeItem), or null. */
export function keyStore(storage = null) {
  let memory = null;
  const stored = () => { try { return (storage && storage.getItem(KEY_ITEM)) || null; } catch { return null; } };
  return {
    /** The key, from memory or, when remembered, from storage; null when none is set. */
    get: () => memory || stored(),
    /** Whether the key is kept on this device (in storage), not only for this tab. */
    remembered: () => Boolean(stored()),
    /**
     * Set the key: in memory, and in storage too when remember is true (otherwise any key stored before
     * is removed, so unticking Remember forgets it on this device). Returns { ok, msg }.
     */
    set(key, { remember = false } = {}) {
      const k = String(key || '').trim();
      if (!k) return { ok: false, msg: 'Paste an API key first.' };
      if (/\s/.test(k)) return { ok: false, msg: 'An API key has no spaces in it: check what was pasted.' };
      memory = k;
      try {
        if (remember && storage) storage.setItem(KEY_ITEM, k);
        else if (storage) storage.removeItem(KEY_ITEM);
      } catch { return { ok: true, msg: 'Key set for this tab. This browser does not let the page store it, so it is not remembered.' }; }
      return { ok: true, msg: remember && storage ? 'Key set and remembered on this device.' : 'Key set for this tab only.' };
    },
    /** Forget the key, in memory and in storage. */
    forget() {
      memory = null;
      try { if (storage) storage.removeItem(KEY_ITEM); } catch { /* nothing stored */ }
    }
  };
}

/** The key shortened for display (the last four characters), never the key itself. */
export const keyHint = key => (key ? `…${String(key).slice(-4)}` : '');
