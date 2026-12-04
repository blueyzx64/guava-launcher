// SPDX-License-Identifier: GPL-3.0-or-later
/** The terminal command that uninstalls an app, from what its .desktop file says about where it came from. */

/** `s` quoted for a POSIX shell. */
export const shq = s => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/** The AppImage an Exec or TryExec line runs, if any: TryExec is a bare path (spaces and all), Exec's first word (unquoted). */
export function appImageOf(...lines) {
    for (const line of lines) {
        if (/\.appimage$/i.test(line?.trim() ?? '') && !/^"/.test(line.trim())) return line.trim();
        const m = line?.trim().match(/^"([^"]+)"|^(\S+)/);
        const path = m?.[1] ?? m?.[2];
        if (path && /\.appimage$/i.test(path)) return path;
    }
    return null;
}

/**
 * Where the app came from, as far as its .desktop file tells: 'flatpak', 'appimage', 'rpm' (a system .desktop file, owner looked up
 * with rpm) or null (a hand-made launcher or a web app: nothing to uninstall).
 * @param {{file: string, flatpak?: string|null, exec?: string|null, tryExec?: string|null}} d
 */
export function sourceOf(d) {
    if (d.flatpak) return 'flatpak';
    if (appImageOf(d.tryExec, d.exec)) return 'appimage';
    if (/^\/usr\/(local\/)?share\/applications\//.test(d.file ?? '')) return 'rpm';
    return null;
}

/**
 * @param {{file: string, flatpak?: string|null, exec?: string|null, tryExec?: string|null, appImageId?: string|null,
 *   rpmName?: string|null, ostree?: boolean}} d  rpmName: the package owning the .desktop file; ostree: an rpm-ostree system
 * @returns {string|null}
 */
export function uninstallCommand(d) {
    switch (sourceOf(d)) {
    case 'flatpak': {
        const scope = /\/\.local\/share\/flatpak\//.test(d.file ?? '') ? '--user ' : /^\/var\/lib\/flatpak\//.test(d.file ?? '') ? '--system ' : '';
        return `flatpak uninstall ${scope}${shq(d.flatpak)}`;
    }
    case 'appimage': {
        const files = [appImageOf(d.tryExec, d.exec)];
        if (/\/\.local\/share\/applications\//.test(d.file ?? '')) files.push(d.file);
        let cmd = `rm -f ${files.map(shq).join(' ')}`;
        // AppImageLauncher's icons for it
        if (d.appImageId && /^[0-9a-f]+$/i.test(d.appImageId)) cmd += ` ~/.local/share/icons/hicolor/*/apps/appimagekit_${d.appImageId}_*`;
        return cmd;
    }
    case 'rpm':
        if (!d.rpmName) return null;
        return d.ostree ? `rpm-ostree uninstall ${shq(d.rpmName)}` : `sudo dnf remove ${shq(d.rpmName)}`;
    default:
        return null;
    }
}
