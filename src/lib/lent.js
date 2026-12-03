import Gio from 'gi://Gio';

/**
 * A GNOME setting Guava sets while it runs, only when the user never set it, and gives back (resets) when it stops. Which ones are
 * Guava's is kept in its own lent-settings key, so after a crash (no disable) the value it left is still known as its own and still
 * given back, never mistaken for the user's choice.
 */
export function lend(guava, disposer, schemaId, key, value) {
    let s;
    try { s = new Gio.Settings({schema_id: schemaId}); } catch { return; }
    if (!s.settings_schema.has_key(key)) return;
    const id = `${schemaId}:${key}`;
    const lent = () => guava.get_strv('lent-settings');
    const ours = lent().includes(id);
    if (!ours && s.get_user_value(key) !== null) return; // the user's own choice
    s.set_value(key, value);
    if (!ours) guava.set_strv('lent-settings', [...lent(), id]);
    disposer.add(() => {
        s.reset(key);
        guava.set_strv('lent-settings', lent().filter(x => x !== id));
    });
}
