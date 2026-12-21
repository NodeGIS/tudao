// What differs between Windows and a Mac on the window side.
export const isMac = window.api.platform === 'darwin'

/** A shortcut as this system writes it: "Ctrl+Shift+Z" on Windows, "⇧⌘Z" on a Mac. */
export const keys = (s: string): string => (isMac ? s.replace('Ctrl+Shift+', '⇧⌘').replace('Ctrl+', '⌘') : s)
