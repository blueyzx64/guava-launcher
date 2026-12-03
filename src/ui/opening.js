import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

/**
 * Which app something opens in, for the pill's "Opening <app>" status. Each returns {name, gicon} or null when the system has
 * no default for it.
 */
const describe = info => (info ? {name: info.get_display_name?.() || info.get_name(), gicon: info.get_icon()} : null);

/** The default app for a MIME type (a screenshot: image/png). */
export function appForType(type) {
    try { return describe(Gio.AppInfo.get_default_for_type(type, false)); } catch { return null; }
}

/** The default app for a URI: a web link by its scheme, a file by its content type. */
export function appForUri(uri) {
    try {
        const scheme = GLib.Uri.peek_scheme(uri);
        if (scheme && scheme !== 'file') return describe(Gio.AppInfo.get_default_for_uri_scheme(scheme));
        const type = Gio.File.new_for_uri(uri).query_info('standard::content-type', Gio.FileQueryInfoFlags.NONE, null).get_content_type();
        return appForType(type);
    } catch {
        return null;
    }
}
